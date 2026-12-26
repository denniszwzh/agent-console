import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AgentAdapter, AgentEvent, RunRequest } from '../../src/agents/adapter.js';
import { buildApp } from '../../src/server/app.js';
import { EventBus } from '../../src/server/events.js';
import { UnitStore } from '../../src/server/store.js';
import { questionPrompt } from '../../src/server/prompts.js';
import { DRAWING_RULES } from '../../src/shared/drawing.js';
import { ConflictError, ThreadEngine } from '../../src/server/threads.js';
import { announceSuperseded, supersedeOpenUnits } from '../../src/server/supersede.js';
import type { Anchor, ReviewUnit } from '../../src/shared/types.js';

let home: string;
let prev: string | undefined;
beforeEach(() => {
  prev = process.env.AGENT_CONSOLE_HOME;
  home = mkdtempSync(join(tmpdir(), 'ac-thr-'));
  process.env.AGENT_CONSOLE_HOME = home;
});
afterEach(() => {
  if (prev === undefined) delete process.env.AGENT_CONSOLE_HOME;
  else process.env.AGENT_CONSOLE_HOME = prev;
  rmSync(home, { recursive: true, force: true });
});

const anchor: Anchor = { sourceId: 'reply-1', blockId: 'b-0', quote: 'hello world', headingPath: [], startLine: 1, endLine: 1 };

/** The store of the unit made last; `sendAll` sends its unsent threads. */
let currentStore: UnitStore;

function makeUnit(store: UnitStore, over: Partial<ReviewUnit> = {}): ReviewUnit {
  currentStore = store;
  const unit: ReviewUnit = {
    id: 'unit-1',
    agent: 'claude',
    sessionId: 'main-sess',
    cwd: home,
    createdAt: new Date().toISOString(),
    reply: { id: 'reply-1', kind: 'reply', content: 'hello world', blocks: [] },
    files: [],
    threads: [],
    status: 'open',
    warnings: [],
    ...over,
  };
  store.save(unit);
  return unit;
}

/** Sends every unsent thread of unit-1, one by one (what pressing each thread's send button does). */
function sendAll(engine: ThreadEngine): void {
  for (const t of currentStore.get('unit-1')!.threads) if (t.status === 'draft') engine.sendThread(t.id);
}

type Script = (req: RunRequest, n: number) => AgentEvent[] | Promise<AgentEvent[]>;

class FakeAdapter implements AgentAdapter {
  kind = 'claude' as const;
  requests: RunRequest[] = [];
  running = 0;
  maxRunning = 0;
  constructor(private script: Script) {}
  async *run(req: RunRequest): AsyncIterable<AgentEvent> {
    const n = this.requests.push(req);
    this.running++;
    this.maxRunning = Math.max(this.maxRunning, this.running);
    try {
      for (const ev of await this.script(req, n)) yield ev;
    } finally {
      this.running--;
    }
  }
}

const answer = (sid: string, text = 'An answer'): AgentEvent[] => [
  { type: 'session', sessionId: sid },
  { type: 'text', text },
  { type: 'done', finalText: text },
];

function setup(
  script: Script,
  concurrency = 3,
  /** Returns raw `git status --porcelain -z` output for a repo rooted at `home`, or null (not a repo). */
  porcelainZ: (cwd: string) => Promise<string | null> = async () => null,
  statPath?: (abs: string) => { mtimeMs: number; size: number } | null,
) {
  const store = new UnitStore();
  const bus = new EventBus();
  const adapter = new FakeAdapter(script);
  const gitStatus = async (cwd: string) => {
    const status = await porcelainZ(cwd);
    return status === null ? null : { root: home, status };
  };
  const engine = new ThreadEngine(store, bus, { claude: adapter }, concurrency, { gitStatus, statPath });
  makeUnit(store);
  return { store, bus, adapter, engine };
}

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
};

describe('ThreadEngine', () => {
  it('a sent thread forks from the main session', async () => {
    const { engine, adapter, store } = setup((_r, n) => answer(`fork-${n}`));
    const t = engine.addDraft('unit-1', anchor, 'why?');
    expect(t.forkFromSessionId).toBe('main-sess');
    sendAll(engine);
    await engine.whenIdle();
    expect(adapter.requests[0]).toMatchObject({ parentSessionId: 'main-sess', fork: true, cwd: home });
    expect(adapter.requests[0].prompt).toContain('why?');
    expect(adapter.requests[0].prompt).toContain('agent reply');
    const saved = store.get('unit-1')!.threads[0];
    expect(saved.status).toBe('awaiting');
    expect(saved.sessionId).toBe('fork-1');
    expect(saved.messages.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(saved.messages[1].content).toBe('An answer');
    expect(saved.messages[1].blocks?.length).toBeGreaterThan(0);
  });

  it('joins streamed texts then takes finalText as authoritative', async () => {
    const { engine, store } = setup(() => [
      { type: 'session', sessionId: 's' },
      { type: 'text', text: 'one' },
      { type: 'text', text: 'two' },
      { type: 'done', finalText: 'final' },
    ]);
    const t = engine.addDraft('unit-1', anchor, 'q');
    sendAll(engine);
    await engine.whenIdle();
    expect(store.get('unit-1')!.threads.find((x) => x.id === t.id)!.messages[1].content).toBe('final');

    const { engine: e2, store: s2 } = setup(() => [
      { type: 'session', sessionId: 's' },
      { type: 'text', text: 'one' },
      { type: 'text', text: 'two' },
      { type: 'error', message: 'boom' },
    ]);
    e2.addDraft('unit-1', anchor, 'q');
    sendAll(e2);
    await e2.whenIdle();
    expect(s2.get('unit-1')!.threads[0].messages[1].content).toBe('one\n\ntwo');
  });

  it('followUp resumes the thread session without fork', async () => {
    const { engine, adapter, store } = setup((_r, n) => answer('fork-1', `a${n}`));
    const t = engine.addDraft('unit-1', anchor, 'q1');
    sendAll(engine);
    await engine.whenIdle();
    engine.followUp(t.id, 'and then?');
    await engine.whenIdle();
    expect(adapter.requests[1]).toMatchObject({ parentSessionId: 'fork-1', fork: false, prompt: 'and then?' });
    const saved = store.get('unit-1')!.threads[0];
    expect(saved.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(saved.status).toBe('awaiting');
  });

  it('child thread forks from parent thread session', async () => {
    const { engine, adapter } = setup((_r, n) => answer(`fork-${n}`));
    const parent = engine.addDraft('unit-1', anchor, 'q');
    expect(() => engine.addDraft('unit-1', anchor, 'child', parent.id)).toThrow(ConflictError);
    sendAll(engine);
    await engine.whenIdle();
    const child = engine.addDraft('unit-1', { ...anchor, sourceId: `msg:${parent.messages[0].id}` }, 'child', parent.id);
    expect(child.forkFromSessionId).toBe('fork-1');
    sendAll(engine);
    await engine.whenIdle();
    expect(adapter.requests[1]).toMatchObject({ parentSessionId: 'fork-1', fork: true });
    expect(adapter.requests[1].prompt).toContain('earlier answer in this review thread');
  });

  it('concurrency limit', async () => {
    const gate = deferred();
    const { engine, adapter } = setup(async (_r, n) => {
      await gate.promise;
      return answer(`fork-${n}`);
    }, 3);
    for (let i = 0; i < 5; i++) engine.addDraft('unit-1', anchor, `q${i}`);
    sendAll(engine);
    await new Promise((r) => setTimeout(r, 20));
    expect(adapter.running).toBe(3);
    gate.resolve();
    await engine.whenIdle();
    expect(adapter.requests).toHaveLength(5);
    expect(adapter.maxRunning).toBe(3);
  });

  it('writes on a stale unit throw ConflictError', () => {
    const { engine, store } = setup(() => answer('x'));
    const t = engine.addDraft('unit-1', anchor, 'q');
    const u = store.get('unit-1')!;
    u.status = 'stale';
    store.save(u);
    expect(() => engine.addDraft('unit-1', anchor, 'q2')).toThrow(ConflictError);
    expect(() => engine.sendThread(t.id)).toThrow(ConflictError);
    expect(() => engine.ask('unit-1', anchor, 'q3')).toThrow(ConflictError);
    expect(() => engine.deleteThread(t.id)).toThrow(ConflictError);
    expect(() => engine.followUp(t.id, 'x')).toThrow(ConflictError);
    expect(() => engine.retry(t.id)).toThrow(ConflictError);
  });

  it('deleteThread removes drafts but not answered threads', async () => {
    const { engine, store } = setup(() => answer('f'));
    const t = engine.addDraft('unit-1', anchor, 'q');
    engine.deleteThread(t.id);
    expect(store.get('unit-1')!.threads).toHaveLength(0);
    const t2 = engine.addDraft('unit-1', anchor, 'q');
    sendAll(engine);
    await engine.whenIdle();
    expect(() => engine.deleteThread(t2.id)).toThrow(ConflictError);
  });

  it('isForkSession recognizes thread session ids after store reload', async () => {
    const { engine, store, bus } = setup(() => answer('fork-xyz'));
    engine.addDraft('unit-1', anchor, 'q');
    expect(engine.isForkSession('fork-xyz')).toBe(false);
    sendAll(engine);
    await engine.whenIdle();
    expect(engine.isForkSession('fork-xyz')).toBe(true);
    const reloaded = new ThreadEngine(store, bus, {}, 3);
    expect(reloaded.isForkSession('fork-xyz')).toBe(true);
    expect(reloaded.isForkSession('main-sess')).toBe(false);
  });

  it('adapter error marks thread error and retry succeeds', async () => {
    const { engine, adapter } = setup((_r, n) =>
      n === 1 ? [{ type: 'error', message: 'cli failed' }] : answer('fork-2'),
    );
    const t = engine.addDraft('unit-1', anchor, 'q');
    sendAll(engine);
    await engine.whenIdle();
    expect(engine.getThread(t.id)).toMatchObject({ status: 'error', error: 'cli failed' });
    engine.retry(t.id);
    await engine.whenIdle();
    expect(adapter.requests[1]).toMatchObject({ parentSessionId: 'main-sess', fork: true });
    expect(adapter.requests[1].prompt).toContain('q');
    expect(engine.getThread(t.id)).toMatchObject({ status: 'awaiting', sessionId: 'fork-2' });
    expect(engine.getThread(t.id).error).toBeUndefined();
  });

  it('a thrown adapter exception marks the thread error', async () => {
    const { engine } = setup(() => {
      throw new Error('spawn failed');
    });
    const t = engine.addDraft('unit-1', anchor, 'q');
    sendAll(engine);
    await engine.whenIdle();
    expect(engine.getThread(t.id)).toMatchObject({ status: 'error', error: 'spawn failed' });
  });

  it('a unit whose agent has no adapter puts threads in error', async () => {
    const store = new UnitStore();
    makeUnit(store, { agent: 'codex' });
    const engine = new ThreadEngine(store, new EventBus(), {}, 3, { gitStatus: async () => null });
    const t = engine.addDraft('unit-1', anchor, 'q');
    sendAll(engine);
    await engine.whenIdle();
    expect(engine.getThread(t.id)).toMatchObject({ status: 'error', error: "No adapter for agent 'codex' yet" });
  });

  it('emits unit.updated on changes', async () => {
    const { engine, bus } = setup(() => answer('f'));
    let n = 0;
    bus.subscribe((e) => {
      if (e.type === 'unit.updated' && e.unitId === 'unit-1' && e.sessionId === 'main-sess') n++;
    });
    engine.addDraft('unit-1', anchor, 'q');
    sendAll(engine);
    await engine.whenIdle();
    expect(n).toBeGreaterThanOrEqual(5);
  });

  it('git status change during a run is recorded in unit.warnings', async () => {
    let calls = 0;
    const { engine, store } = setup(
      () => answer('f'),
      3,
      async () => (calls++ === 0 ? '' : ' M docs/spec.md\0R  new.md\0old.md\0'),
    );
    const t = engine.addDraft('unit-1', anchor, 'q');
    sendAll(engine);
    await engine.whenIdle();
    const w = store.get('unit-1')!.warnings;
    expect(w).toHaveLength(1);
    expect(w[0].threadId).toBe(t.id);
    expect(w[0].paths).toEqual(['docs/spec.md', 'new.md']);
  });

  it('warns when an already-listed (untracked or modified) file changes content during a run', async () => {
    const stats: Record<string, { mtimeMs: number; size: number }> = { 'docs/a.md': { mtimeMs: 1, size: 10 } };
    const { engine, store } = setup(
      () => {
        stats['docs/a.md'] = { mtimeMs: 2, size: 12 }; // edited while the fork runs
        return answer('f');
      },
      3,
      async () => '?? docs/a.md\0 M src/b.ts\0',
      (abs) => stats[abs.split(/[\\/]/).slice(-2).join('/')] ?? { mtimeMs: 5, size: 5 },
    );
    engine.addDraft('unit-1', anchor, 'q');
    sendAll(engine);
    await engine.whenIdle();
    expect(store.get('unit-1')!.warnings.map((w) => w.paths)).toEqual([['docs/a.md']]);
  });

  it('no warning when listed files are unchanged', async () => {
    const { engine, store } = setup(
      () => answer('f'),
      3,
      async () => '?? docs/a.md\0 M src/b.ts\0',
      () => ({ mtimeMs: 1, size: 1 }),
    );
    engine.addDraft('unit-1', anchor, 'q');
    sendAll(engine);
    await engine.whenIdle();
    expect(store.get('unit-1')!.warnings).toEqual([]);
  });

  it('non-git cwd skips the check', async () => {
    const { engine, store } = setup(() => answer('f'), 3, async () => null);
    engine.addDraft('unit-1', anchor, 'q');
    sendAll(engine);
    await engine.whenIdle();
    expect(store.get('unit-1')!.warnings).toEqual([]);
  });
});

describe('unit routes', () => {
  const TOKEN = 't';
  const headers = { host: '127.0.0.1:4317', authorization: `Bearer ${TOKEN}` };

  function app(script: Script) {
    const store = new UnitStore();
    const bus = new EventBus();
    const engine = new ThreadEngine(store, bus, { claude: new FakeAdapter(script) }, 3, { gitStatus: async () => null });
    makeUnit(store);
    return { app: buildApp({ store, token: TOKEN, port: 4317, bus, engine }), engine };
  }

  it('requires auth', async () => {
    const { app: a } = app(() => answer('f'));
    const res = await a.inject({ method: 'POST', url: '/api/units/unit-1/threads', headers: { host: headers.host }, payload: {} });
    expect(res.statusCode).toBe(401);
  });

  it('runs the full flow and maps errors', async () => {
    const { app: a, engine } = app((_r, n) => (n === 1 ? answer('fork-1') : answer('fork-1', 'ok')));
    const bad = await a.inject({ method: 'POST', url: '/api/units/unit-1/threads', headers, payload: { question: 'q' } });
    expect(bad.statusCode).toBe(400);
    const missing = await a.inject({ method: 'POST', url: '/api/units/nope/threads', headers, payload: { anchor, question: 'q' } });
    expect(missing.statusCode).toBe(404);

    const created = await a.inject({ method: 'POST', url: '/api/units/unit-1/threads', headers, payload: { anchor, question: 'q' } });
    expect(created.statusCode).toBe(200);
    const id = created.json().id as string;
    expect(created.json().status).toBe('answering');
    await engine.whenIdle();
    const fu = await a.inject({ method: 'POST', url: `/api/threads/${id}/messages`, headers, payload: { text: 'more' } });
    expect(fu.statusCode).toBe(202);
    await engine.whenIdle();
    expect((await a.inject({ method: 'POST', url: `/api/threads/${id}/retry`, headers })).statusCode).toBe(409);
    expect((await a.inject({ method: 'POST', url: `/api/threads/${id}/send`, headers })).statusCode).toBe(409);
    expect((await a.inject({ method: 'DELETE', url: `/api/threads/${id}`, headers })).statusCode).toBe(409);
    for (const removed of ['/api/units/unit-1/send', '/api/units/unit-1/submit', '/api/units/unit-1/integrate', `/api/threads/${id}/resolve`]) {
      expect((await a.inject({ method: 'POST', url: removed, headers })).statusCode).toBe(404);
    }
  });

  it('deletes a leftover draft', async () => {
    const { app: a, engine } = app(() => answer('f'));
    const d = engine.addDraft('unit-1', anchor, 'q');
    const del = await a.inject({ method: 'DELETE', url: `/api/threads/${d.id}`, headers });
    expect(del.statusCode).toBe(204);
  });
});

describe('ThreadEngine fix round 1', () => {
  it('reconciles threads left answering after a restart', () => {
    const store = new UnitStore();
    const { engine } = setup(() => answer('f'));
    const t = engine.addDraft('unit-1', anchor, 'q');
    const u = store.get('unit-1')!;
    u.threads[0].status = 'answering';
    store.save(u);
    const reloaded = new ThreadEngine(store, new EventBus(), {}, 3);
    expect(reloaded.getThread(t.id)).toMatchObject({ status: 'error', error: 'Interrupted by server restart' });
    expect(() => reloaded.retry(t.id)).not.toThrow();
  });

  it('an in-flight run does not resurrect an expired thread or touch a non-open unit', async () => {
    const gate = deferred();
    const { engine, store } = setup(async () => {
      await gate.promise;
      return answer('fork-1', 'late answer');
    });
    const t = engine.addDraft('unit-1', anchor, 'q');
    sendAll(engine);
    await new Promise((r) => setTimeout(r, 10));
    const u = store.get('unit-1')!;
    u.status = 'stale';
    u.threads[0].status = 'expired';
    store.save(u);
    gate.resolve();
    await engine.whenIdle();
    const saved = store.get('unit-1')!.threads.find((x) => x.id === t.id)!;
    expect(saved.status).toBe('expired');
    expect(saved.sessionId).toBe('fork-1');
    expect(saved.messages[1].content).toBe('late answer');
  });

  it('a failing store during fail() does not cause an unhandled rejection', async () => {
    let broken = false;
    class FlakyStore extends UnitStore {
      save(u: ReviewUnit): void {
        if (broken) throw new Error('EPERM');
        super.save(u);
      }
    }
    const store = new FlakyStore();
    makeUnit(store);
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const engine = new ThreadEngine(
      store,
      new EventBus(),
      {
        claude: new FakeAdapter(() => {
          broken = true;
          throw new Error('spawn failed');
        }),
      },
      3,
      { gitStatus: async () => null },
    );
    engine.addDraft('unit-1', anchor, 'q');
    sendAll(engine);
    await engine.whenIdle();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it('question prompt keeps the line range for file anchors without headings and msg anchors', () => {
    const a = { ...anchor, startLine: 3, endLine: 5 };
    expect(questionPrompt(a, 'file src/a.ts', 'q')).toContain('file src/a.ts lines 3\u20135');
    expect(questionPrompt({ ...a, headingPath: ['A', 'B'] }, 'file x.md', 'q')).toContain('file x.md \u00a7 A > B lines 3\u20135');
    expect(questionPrompt(a, 'earlier answer in this review thread', 'q')).toContain(
      'earlier answer in this review thread lines 3\u20135',
    );
    expect(questionPrompt(a, 'agent reply', 'q')).toContain('Source: agent reply');
  });

  it('question prompt tells the fork it can draw with svg and mermaid code blocks instead of files', () => {
    const p = questionPrompt(anchor, 'agent reply', 'q');
    expect(p).toContain('```svg');
    expect(p).toContain('```mermaid');
    expect(p).toContain('xmlns="http://www.w3.org/2000/svg"');
    // The hint must not weaken the read-only rule that precedes it.
    expect(p.indexOf('Do NOT modify, create or delete any files')).toBeLessThan(p.indexOf('```svg'));
    // The same static-svg rules the prompt hooks give main sessions.
    expect(p).toContain(DRAWING_RULES);
  });

  it('retry after a failed follow-up resends the follow-up text', async () => {
    const { engine, adapter } = setup((_r, n) => {
      if (n === 1) return answer('fork-1');
      if (n === 2) return [{ type: 'error', message: 'nope' }];
      return answer('fork-1', 'ok');
    });
    const t = engine.addDraft('unit-1', anchor, 'q');
    sendAll(engine);
    await engine.whenIdle();
    engine.followUp(t.id, 'again?');
    await engine.whenIdle();
    engine.retry(t.id);
    await engine.whenIdle();
    expect(adapter.requests[2]).toMatchObject({ parentSessionId: 'fork-1', fork: false, prompt: 'again?' });
  });

  it('retry after an answer that failed after partial text resends the question', async () => {
    const { engine, adapter } = setup((_r, n) =>
      n === 1 ? [{ type: 'session', sessionId: 'f1' }, { type: 'text', text: 'part' }, { type: 'error', message: 'x' }] : answer('f1'),
    );
    const t = engine.addDraft('unit-1', anchor, 'the question');
    sendAll(engine);
    await engine.whenIdle();
    engine.retry(t.id);
    await engine.whenIdle();
    expect(adapter.requests[1].prompt).toContain('the question');
    expect(engine.getThread(t.id).status).toBe('awaiting');
  });

  it('clamps concurrency to an integer >= 1', async () => {
    for (const [c, expected] of [[0, 1], ['abc', 3]] as const) {
      const gate = deferred();
      const store = new UnitStore();
      makeUnit(store);
      const adapter = new FakeAdapter(async (_r, n) => {
        await gate.promise;
        return answer(`f${n}`);
      });
      const engine = new ThreadEngine(store, new EventBus(), { claude: adapter }, c as unknown as number, {
        gitStatus: async () => null,
      });
      for (let i = 0; i < 4; i++) engine.addDraft('unit-1', anchor, `q${i}`);
      sendAll(engine);
      await new Promise((r) => setTimeout(r, 20));
      expect(adapter.running).toBe(expected);
      gate.resolve();
      await engine.whenIdle();
      expect(adapter.requests).toHaveLength(4);
      rmSync(join(home, 'units'), { recursive: true, force: true });
    }
  });
});

describe('ThreadEngine run timeout and expiry (final review item 3 / R-F2)', () => {
  /** Never yields and ignores its signal (a hung CLI): only the engine can free the slot. */
  class HangingAdapter implements AgentAdapter {
    kind = 'claude' as const;
    signals: (AbortSignal | undefined)[] = [];
    async *run(_req: RunRequest, signal?: AbortSignal): AsyncIterable<AgentEvent> {
      this.signals.push(signal);
      await new Promise(() => {});
    }
  }

  it('times out a hung run, marks the thread error and frees the slot', async () => {
    const store = new UnitStore();
    makeUnit(store);
    const hanging = new HangingAdapter();
    let n = 0;
    const adapter: AgentAdapter = {
      kind: 'claude',
      run: (req, signal) => (n++ === 0 ? hanging.run(req, signal) : new FakeAdapter(() => answer('fork-2')).run(req)),
    };
    const engine = new ThreadEngine(store, new EventBus(), { claude: adapter }, 1, { gitStatus: async () => null, runTimeoutMs: 50 });
    const a = engine.addDraft('unit-1', anchor, 'hangs');
    const b = engine.addDraft('unit-1', anchor, 'queued behind it');
    sendAll(engine);
    await engine.whenIdle();
    expect(engine.getThread(a.id).status).toBe('error');
    expect(engine.getThread(a.id).error).toMatch(/^Timed out after [\d.]+ min$/);
    expect(hanging.signals[0]?.aborted).toBe(true);
    expect(engine.getThread(b.id).status).toBe('awaiting');
  });

  it('formats the default timeout in whole minutes', async () => {
    const store = new UnitStore();
    makeUnit(store);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const engine = new ThreadEngine(store, new EventBus(), { claude: new HangingAdapter() }, 1, { gitStatus: async () => null });
      const t = engine.addDraft('unit-1', anchor, 'q');
      sendAll(engine);
      await vi.advanceTimersByTimeAsync(600_000);
      await engine.whenIdle();
      expect(engine.getThread(t.id).error).toBe('Timed out after 10 min');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a timed-out answer retried resends the question', async () => {
    const store = new UnitStore();
    makeUnit(store);
    const requests: RunRequest[] = [];
    const adapter: AgentAdapter = {
      kind: 'claude',
      async *run(req) {
        requests.push(req);
        if (requests.length === 1) {
          yield { type: 'session', sessionId: 'f1' };
          yield { type: 'text', text: 'partial' };
          await new Promise(() => {});
        }
        yield* answer('f1');
      },
    };
    const engine = new ThreadEngine(store, new EventBus(), { claude: adapter }, 1, { gitStatus: async () => null, runTimeoutMs: 50 });
    const t = engine.addDraft('unit-1', anchor, 'the question');
    sendAll(engine);
    await engine.whenIdle();
    expect(engine.getThread(t.id).status).toBe('error');
    engine.retry(t.id);
    await engine.whenIdle();
    expect(requests[1].prompt).toContain('the question');
    expect(engine.getThread(t.id).status).toBe('awaiting');
  });

  it('a new Stop for the session expires the unit and aborts its in-flight run', async () => {
    const store = new UnitStore();
    const bus = new EventBus();
    makeUnit(store);
    const hanging = new HangingAdapter();
    const engine = new ThreadEngine(store, bus, { claude: hanging }, 1, { gitStatus: async () => null });
    const app = buildApp({ store, token: 't', port: 4317, bus, engine, config: { port: 4317, concurrency: 1, hardGate: false, runTimeoutMs: 600_000 } });
    const t = engine.addDraft('unit-1', anchor, 'q');
    sendAll(engine);
    await new Promise((r) => setTimeout(r, 20));
    const res = await app.inject({
      method: 'POST',
      url: '/api/hooks/claude/stop',
      headers: { host: '127.0.0.1:4317', authorization: 'Bearer t' },
      payload: { session_id: 'main-sess', cwd: home, last_assistant_message: 'next turn' },
    });
    expect(res.statusCode).toBe(200);
    await engine.whenIdle(); // resolves only because the run was aborted
    expect(hanging.signals[0]?.aborted).toBe(true);
    expect(store.get('unit-1')!.threads.find((x) => x.id === t.id)!.status).toBe('expired');
  });

  it('a queued run of an expired unit never starts', async () => {
    const store = new UnitStore();
    const bus = new EventBus();
    makeUnit(store);
    const gate = deferred();
    const adapter = new FakeAdapter(async () => {
      await gate.promise;
      return answer('f');
    });
    const engine = new ThreadEngine(store, bus, { claude: adapter }, 1, { gitStatus: async () => null });
    engine.addDraft('unit-1', anchor, 'first');
    engine.addDraft('unit-1', anchor, 'second');
    sendAll(engine);
    await new Promise((r) => setTimeout(r, 10));
    const u = store.get('unit-1')!;
    u.status = 'stale';
    for (const t of u.threads) t.status = 'expired';
    store.save(u);
    engine.abortThreadRuns(u.threads.map((t) => t.id));
    gate.resolve();
    await engine.whenIdle();
    expect(adapter.requests).toHaveLength(1);
  });
});

describe('post-check with real git (final review item 4)', () => {
  const git = (cwd: string, ...args: string[]) =>
    execFileSync('git', ['-c', 'user.email=t@example.com', '-c', 'user.name=t', ...args], { cwd, encoding: 'utf8' });

  function repo() {
    const root = join(home, 'repo');
    mkdirSync(join(root, 'sub'), { recursive: true });
    git(root, 'init', '-q');
    writeFileSync(join(root, 'top.md'), 'top\n');
    writeFileSync(join(root, 'sub', 'inner.md'), 'inner\n');
    git(root, 'add', '.');
    git(root, 'commit', '-q', '-m', 'init');
    return root;
  }

  function engineFor(root: string, cwd: string, during: () => void) {
    const store = new UnitStore();
    makeUnit(store, { cwd });
    const adapter = new FakeAdapter(() => {
      during();
      return answer('f');
    });
    // No gitStatus seam: the real git implementation is under test.
    const engine = new ThreadEngine(store, new EventBus(), { claude: adapter }, 1);
    return { store, engine, root };
  }

  async function run(engine: ThreadEngine) {
    engine.addDraft('unit-1', anchor, 'q');
    sendAll(engine);
    await engine.whenIdle();
  }

  it('cwd in a subdirectory: a dirty file elsewhere in the repo re-edited during the run is detected', async () => {
    const root = repo();
    writeFileSync(join(root, 'top.md'), 'top dirty\n'); // already dirty before the run
    const { store, engine } = engineFor(root, join(root, 'sub'), () => writeFileSync(join(root, 'top.md'), 'top dirty and edited again\n'));
    await run(engine);
    expect(store.get('unit-1')!.warnings.map((w) => w.paths)).toEqual([['top.md']]);
  });

  it('a non-ASCII (Chinese) filename re-edited while already dirty is detected', async () => {
    const root = repo();
    const name = '設計說明.md';
    writeFileSync(join(root, 'sub', name), '初稿\n'); // untracked before the run
    const { store, engine } = engineFor(root, join(root, 'sub'), () => writeFileSync(join(root, 'sub', name), '初稿，之後又改了一次\n'));
    await run(engine);
    expect(store.get('unit-1')!.warnings.map((w) => w.paths)).toEqual([[`sub/${name}`]]);
  });

  it('reports a rename target and no warning when nothing changed', async () => {
    const root = repo();
    const quiet = engineFor(root, root, () => {});
    await run(quiet.engine);
    expect(quiet.store.get('unit-1')!.warnings).toEqual([]);
    rmSync(join(home, 'units'), { recursive: true, force: true });
    const { store, engine } = engineFor(root, root, () => git(root, 'mv', 'top.md', '名前.md'));
    await run(engine);
    expect(store.get('unit-1')!.warnings.map((w) => w.paths)).toEqual([['名前.md']]);
  });
});

describe('ThreadEngine stop', () => {
  /** Yields a session and some text, then waits until aborted (a real CLI killed mid-answer). */
  class StoppableAdapter implements AgentAdapter {
    kind = 'claude' as const;
    requests: RunRequest[] = [];
    signals: (AbortSignal | undefined)[] = [];
    constructor(private after: (n: number) => AgentEvent[] | null = () => null) {}
    async *run(req: RunRequest, signal?: AbortSignal): AsyncIterable<AgentEvent> {
      const n = this.requests.push(req);
      this.signals.push(signal);
      const scripted = this.after(n);
      if (scripted) {
        yield* scripted;
        return;
      }
      yield { type: 'session', sessionId: `fork-${n}` };
      yield { type: 'text', text: `partial ${n}` };
      await new Promise<void>((resolve) => {
        if (signal?.aborted) resolve();
        else signal?.addEventListener('abort', () => resolve(), { once: true });
      });
      yield { type: 'error', message: 'aborted' };
    }
  }

  const tick = () => new Promise((r) => setTimeout(r, 20));

  function engineWith(adapter: AgentAdapter, concurrency = 3) {
    const store = new UnitStore();
    const bus = new EventBus();
    makeUnit(store);
    const engine = new ThreadEngine(store, bus, { claude: adapter }, concurrency, { gitStatus: async () => null });
    return { store, bus, engine };
  }

  it('stops an answering thread: aborts its run, keeps the partial answer and frees the slot', async () => {
    const adapter = new StoppableAdapter((n) => (n === 2 ? answer('fork-2') : null));
    const { engine } = engineWith(adapter, 1);
    const a = engine.ask('unit-1', anchor, 'wrong question');
    const b = engine.ask('unit-1', anchor, 'queued behind it');
    await tick();
    expect(engine.getThread(a.id).messages[1]?.content).toBe('partial 1');
    const stopped = engine.stop(a.id);
    expect(stopped.status).toBe('stopped');
    await engine.whenIdle();
    expect(adapter.signals[0]?.aborted).toBe(true);
    const saved = engine.getThread(a.id);
    expect(saved.status).toBe('stopped');
    expect(saved.error).toBeUndefined();
    expect(saved.sessionId).toBe('fork-1');
    expect(saved.messages.map((m) => m.content)).toEqual(['wrong question', 'partial 1']);
    expect(engine.getThread(b.id).status).toBe('awaiting');
  });

  it('stops a thread that is still waiting for a slot: its run never starts', async () => {
    const adapter = new StoppableAdapter();
    const { engine } = engineWith(adapter, 1);
    const a = engine.ask('unit-1', anchor, 'first');
    const b = engine.ask('unit-1', anchor, 'second');
    await tick();
    engine.stop(b.id);
    engine.stop(a.id);
    await engine.whenIdle();
    expect(adapter.requests).toHaveLength(1);
    expect(engine.getThread(b.id).status).toBe('stopped');
    expect(engine.getThread(b.id).sessionId).toBeNull();
  });

  it('a final answer that arrives after the stop does not turn the thread back to answered', async () => {
    const gate = deferred();
    const adapter: AgentAdapter = {
      kind: 'claude',
      // Ignores its signal, like a CLI that is slow to die.
      async *run() {
        yield { type: 'session', sessionId: 'f1' };
        await gate.promise;
        yield { type: 'text', text: 'late text' };
        yield { type: 'done', finalText: 'late answer' };
      },
    };
    const { engine } = engineWith(adapter);
    const t = engine.ask('unit-1', anchor, 'q');
    await tick();
    engine.stop(t.id);
    gate.resolve();
    await engine.whenIdle();
    const saved = engine.getThread(t.id);
    expect(saved.status).toBe('stopped');
    expect(saved.messages).toHaveLength(1);
  });

  it('only an answering thread can be stopped', async () => {
    const { engine } = engineWith(new FakeAdapter(() => answer('f')));
    const t = engine.ask('unit-1', anchor, 'q');
    await engine.whenIdle();
    expect(() => engine.stop(t.id)).toThrow(ConflictError);
    const d = engine.addDraft('unit-1', anchor, 'draft');
    expect(() => engine.stop(d.id)).toThrow(ConflictError);
  });

  it('a follow-up after a stop tells the agent the stopped request was cut short, but shows only the text', async () => {
    const adapter = new StoppableAdapter((n) => (n === 2 ? answer('fork-1', 'fixed') : null));
    const { engine } = engineWith(adapter);
    const t = engine.ask('unit-1', anchor, 'q');
    await tick();
    engine.stop(t.id);
    await engine.whenIdle();
    engine.followUp(t.id, 'what I meant');
    await engine.whenIdle();
    expect(adapter.requests[1]).toMatchObject({ parentSessionId: 'fork-1', fork: false });
    expect(adapter.requests[1].prompt).toMatch(/stopped/i);
    expect(adapter.requests[1].prompt).toContain('what I meant');
    const saved = engine.getThread(t.id);
    expect(saved.status).toBe('awaiting');
    expect(saved.messages.at(-2)?.content).toBe('what I meant');
  });

  it('a stopped thread can be retried', async () => {
    const adapter = new StoppableAdapter((n) => (n === 2 ? answer('fork-1') : null));
    const { engine } = engineWith(adapter);
    const t = engine.ask('unit-1', anchor, 'the question');
    await tick();
    engine.stop(t.id);
    await engine.whenIdle();
    engine.retry(t.id);
    await engine.whenIdle();
    expect(adapter.requests[1].prompt).toContain('the question');
    expect(engine.getThread(t.id).status).toBe('awaiting');
  });

  it('a stopped thread can be deleted unless another thread hangs from it', async () => {
    const adapter = new StoppableAdapter();
    const { engine, store } = engineWith(adapter);
    const lone = engine.ask('unit-1', anchor, 'lone');
    await tick();
    engine.stop(lone.id);
    await engine.whenIdle();
    engine.deleteThread(lone.id);
    expect(store.get('unit-1')!.threads.some((t) => t.id === lone.id)).toBe(false);

    const parent = engine.ask('unit-1', anchor, 'parent');
    await tick();
    engine.stop(parent.id);
    await engine.whenIdle();
    engine.addDraft('unit-1', anchor, 'child', parent.id);
    expect(() => engine.deleteThread(parent.id)).toThrow(ConflictError);
  });

  it('a retry sent while the stopped run is still finishing is not marked failed by it', async () => {
    const gate = deferred();
    const retryGate = deferred();
    const adapter: AgentAdapter = {
      kind: 'claude',
      async *run(req, signal) {
        requests.push(req);
        if (requests.length === 1) yield* new StoppableAdapter().run(req, signal);
        else {
          // The retry is still answering when the stopped run finishes its cleanup.
          await retryGate.promise;
          yield* answer('fork-1', 'second try');
        }
      },
    };
    const requests: RunRequest[] = [];
    const store = new UnitStore();
    makeUnit(store);
    let calls = 0;
    // The stopped run's closing git check (the 2nd probe) is slow, as on a large repo.
    const gitStatus = async () => {
      calls += 1;
      if (calls === 2) await gate.promise;
      return null;
    };
    const engine = new ThreadEngine(store, new EventBus(), { claude: adapter }, 3, { gitStatus });
    const t = engine.ask('unit-1', anchor, 'q');
    await tick();
    engine.stop(t.id);
    await tick();
    engine.retry(t.id);
    await tick();
    gate.resolve();
    await tick();
    expect(engine.getThread(t.id).status).toBe('answering');
    retryGate.resolve();
    await engine.whenIdle();
    expect(requests).toHaveLength(2);
    expect(engine.getThread(t.id)).toMatchObject({ status: 'awaiting' });
    expect(engine.getThread(t.id).messages.at(-1)?.content).toBe('second try');
  });

  it('a stopped queued question stays cancelled when the thread is retried or followed up', async () => {
    const adapter = new StoppableAdapter((n) => (n === 2 ? null : answer('fork-t', `answer ${n}`)));
    const { engine } = engineWith(adapter, 1);
    const t = engine.ask('unit-1', anchor, 'first question');
    await engine.whenIdle();
    const blocker = engine.ask('unit-1', anchor, 'holds the only slot');
    await tick();
    engine.followUp(t.id, 'wrong follow-up');
    engine.stop(t.id);
    engine.followUp(t.id, 'right follow-up');
    engine.stop(blocker.id);
    await engine.whenIdle();
    // The stopped follow-up never ran; the corrected one did, once.
    expect(adapter.requests).toHaveLength(3);
    expect(adapter.requests[2].prompt).toContain('right follow-up');
    expect(engine.getThread(t.id).status).toBe('awaiting');
    expect(engine.getThread(t.id).messages.at(-1)?.content).toBe('answer 3');
  });

  it('POST /api/threads/:id/stop stops the thread; 409 when it is not answering', async () => {
    const adapter = new StoppableAdapter();
    const { engine, store, bus } = engineWith(adapter);
    const app = buildApp({ store, token: 't', port: 4317, bus, engine });
    const headers = { host: '127.0.0.1:4317', authorization: 'Bearer t' };
    const t = engine.ask('unit-1', anchor, 'q');
    await tick();
    const res = await app.inject({ method: 'POST', url: `/api/threads/${t.id}/stop`, headers });
    expect(res.statusCode).toBe(202);
    expect(res.json().status).toBe('stopped');
    await engine.whenIdle();
    const again = await app.inject({ method: 'POST', url: `/api/threads/${t.id}/stop`, headers });
    expect(again.statusCode).toBe(409);
    const missing = await app.inject({ method: 'POST', url: '/api/threads/nope/stop', headers });
    expect(missing.statusCode).toBe(404);
    const del = await app.inject({ method: 'DELETE', url: `/api/threads/${t.id}`, headers });
    expect(del.statusCode).toBe(204);
  });
});

describe('ThreadEngine startup', () => {
  it('reads only the units that have a run to unstick', () => {
    const store = new UnitStore();
    const thread = (id: string, status: string, sessionId?: string) =>
      ({ id, anchor, status, sessionId, messages: [] }) as unknown as ReviewUnit['threads'][number];
    makeUnit(store, { id: 'calm', sessionId: 's1', threads: [thread('t1', 'awaiting', 'fork-a')] });
    makeUnit(store, { id: 'stuck', sessionId: 's2', threads: [thread('t2', 'answering', 'fork-b')] });
    const get = vi.spyOn(store, 'get');
    const list = vi.spyOn(store, 'listBySession');
    const engine = new ThreadEngine(store, new EventBus(), {}, 3);
    expect(list).not.toHaveBeenCalled();
    expect(get.mock.calls.map((c) => c[0])).toEqual(['stuck']);
    get.mockRestore();
    list.mockRestore();
    expect(engine.isForkSession('fork-a')).toBe(true);
    expect(engine.isForkSession('fork-b')).toBe(true);
    expect(engine.getThread('t1').status).toBe('awaiting');
    expect(engine.getThread('t2')).toMatchObject({ status: 'error', error: 'Interrupted by server restart' });
  });

  it('starts the same from a persisted index as from a full read', () => {
    const seed = new UnitStore();
    const thread = (id: string, status: string, sessionId?: string) =>
      ({ id, anchor, status, sessionId, messages: [] }) as unknown as ReviewUnit['threads'][number];
    makeUnit(seed, { id: 'calm', sessionId: 's1', threads: [thread('t1', 'awaiting', 'fork-a')] });
    makeUnit(seed, { id: 'stuck', sessionId: 's2', threads: [thread('t2', 'answering', 'fork-b')] });
    // Old mtimes, recorded by a full read, so the next store trusts its index.
    const old = new Date(Date.now() - 60_000);
    for (const n of ['calm.json', 'stuck.json']) utimesSync(join(home, 'units', n), old, old);
    new UnitStore();
    const store = new UnitStore();
    const get = vi.spyOn(store, 'get');
    const engine = new ThreadEngine(store, new EventBus(), {}, 3);
    expect(get.mock.calls.map((c) => c[0])).toEqual(['stuck']);
    get.mockRestore();
    expect(engine.isForkSession('fork-a')).toBe(true);
    expect(engine.isForkSession('fork-b')).toBe(true);
    expect(engine.getThread('t1').status).toBe('awaiting');
    expect(new UnitStore().get('stuck')!.threads[0]).toMatchObject({ status: 'error', error: 'Interrupted by server restart' });
  });

  it('maps a thread id found in two units to the newer one, as the listing order gives', () => {
    const store = new UnitStore();
    const thread = (status: string) => ({ id: 'dup', anchor, status, messages: [] }) as unknown as ReviewUnit['threads'][number];
    makeUnit(store, { id: 'older', sessionId: 's1', createdAt: '2026-01-01T00:00:00.000Z', threads: [thread('awaiting')] });
    makeUnit(store, { id: 'newer', sessionId: 's1', createdAt: '2026-01-02T00:00:00.000Z', threads: [thread('error')] });
    const engine = new ThreadEngine(store, new EventBus(), {}, 3);
    expect(engine.getThread('dup').status).toBe('error');
  });
});

describe('ThreadEngine on an expired turn (issue #48)', () => {
  /** Yields a session at once, then waits for `release(n)` before it answers (or fails, when `fail` says so). */
  class GatedAdapter implements AgentAdapter {
    kind = 'claude' as const;
    requests: RunRequest[] = [];
    signals: (AbortSignal | undefined)[] = [];
    private gates: ReturnType<typeof deferred>[] = [];
    constructor(private opts: { session?: (n: number) => boolean; fail?: (n: number) => boolean } = {}) {}
    gate(n: number) {
      while (this.gates.length < n) this.gates.push(deferred());
      return this.gates[n - 1];
    }
    release(n: number) {
      this.gate(n).resolve();
    }
    async *run(req: RunRequest, signal?: AbortSignal): AsyncIterable<AgentEvent> {
      const n = this.requests.push(req);
      this.signals.push(signal);
      if (this.opts.session?.(n) ?? true) yield { type: 'session', sessionId: `fork-${n}` };
      await this.gate(n).promise;
      if (this.opts.fail?.(n)) {
        yield { type: 'error', message: `failed ${n}` };
        return;
      }
      yield { type: 'text', text: `answer ${n}` };
      yield { type: 'done', finalText: `answer ${n}` };
    }
  }

  const tick = () => new Promise((r) => setTimeout(r, 20));

  function engineWith(adapter: AgentAdapter) {
    const store = new UnitStore();
    const bus = new EventBus();
    makeUnit(store);
    const engine = new ThreadEngine(store, bus, { claude: adapter }, 3, { gitStatus: async () => null });
    /** What a newer turn of the main session does to this one. */
    const expire = () => announceSuperseded(supersedeOpenUnits(store, 'main-sess'), bus, engine);
    return { store, bus, engine, expire };
  }

  const thread = (store: UnitStore, id: string) => store.get('unit-1')!.threads.find((t) => t.id === id)!;
  const msgAnchor = (messageId: string): Anchor => ({ ...anchor, sourceId: `msg:${messageId}`, quote: 'answer 1' });
  const answerOf = (store: UnitStore, id: string) => thread(store, id).messages.find((m) => m.role === 'assistant')!;

  it('an answered thread can be followed up after its turn expired: it resumes its own fork session', async () => {
    const adapter = new FakeAdapter((_r, n) => answer('fork-1', `a${n}`));
    const { store, engine, expire } = engineWith(adapter);
    const t = engine.ask('unit-1', anchor, 'q1');
    await engine.whenIdle();
    expire();
    expect(store.get('unit-1')!.status).toBe('stale');
    engine.followUp(t.id, 'and then?');
    await engine.whenIdle();
    expect(adapter.requests[1]).toMatchObject({ parentSessionId: 'fork-1', fork: false, prompt: 'and then?' });
    const saved = thread(store, t.id);
    expect(saved.status).toBe('awaiting');
    expect(saved.anchor).toEqual(anchor);
    expect(saved.messages.map((m) => [m.role, m.content])).toEqual([
      ['user', 'q1'],
      ['assistant', 'a1'],
      ['user', 'and then?'],
      ['assistant', 'a2'],
    ]);
    expect(store.get('unit-1')!.threads).toHaveLength(1);
  });

  it('an in-flight answer with a session id finishes after the turn expires', async () => {
    const adapter = new GatedAdapter();
    const { store, engine, expire } = engineWith(adapter);
    const t = engine.ask('unit-1', anchor, 'q');
    await tick();
    expect(thread(store, t.id).sessionId).toBe('fork-1');
    expire();
    expect(thread(store, t.id).status).toBe('answering');
    adapter.release(1);
    await engine.whenIdle();
    expect(adapter.signals[0]?.aborted).toBe(false);
    expect(thread(store, t.id)).toMatchObject({ status: 'awaiting', sessionId: 'fork-1' });
    expect(answerOf(store, t.id).content).toBe('answer 1');
  });

  it('an in-flight answer with a session id that fails after the turn expired records the error', async () => {
    const adapter = new GatedAdapter({ fail: () => true });
    const { store, engine, expire } = engineWith(adapter);
    const t = engine.ask('unit-1', anchor, 'q');
    await tick();
    expire();
    adapter.release(1);
    await engine.whenIdle();
    expect(thread(store, t.id)).toMatchObject({ status: 'error', error: 'failed 1' });
  });

  it('an in-flight answer without a session id still expires and is aborted', async () => {
    const adapter = new GatedAdapter({ session: () => false });
    const { store, engine, expire } = engineWith(adapter);
    const t = engine.ask('unit-1', anchor, 'q');
    await tick();
    expire();
    expect(thread(store, t.id).status).toBe('expired');
    await engine.whenIdle();
    expect(adapter.signals[0]?.aborted).toBe(true);
    expect(thread(store, t.id).status).toBe('expired');
  });

  it('an answering thread of an expired turn can be stopped', async () => {
    const adapter = new GatedAdapter();
    const { store, engine, expire } = engineWith(adapter);
    const t = engine.ask('unit-1', anchor, 'q');
    await tick();
    expire();
    engine.stop(t.id);
    await engine.whenIdle();
    expect(adapter.signals[0]?.aborted).toBe(true);
    expect(thread(store, t.id).status).toBe('stopped');
  });

  it('a thread marked expired earlier accepts a follow-up when it has a fork session', async () => {
    const adapter = new FakeAdapter(() => answer('fork-old', 'resumed'));
    const { store, engine } = engineWith(adapter);
    const t = engine.addDraft('unit-1', anchor, 'q');
    const u = store.get('unit-1')!;
    // What an earlier version left behind: the run was cut off and the thread expired with its session id.
    u.status = 'stale';
    Object.assign(u.threads[0], { status: 'expired', sessionId: 'fork-old' });
    u.threads[0].messages.push({ id: 'partial', role: 'assistant', content: 'half an ans', createdAt: '' });
    store.save(u);
    engine.followUp(t.id, 'go on');
    await engine.whenIdle();
    expect(adapter.requests[0]).toMatchObject({ parentSessionId: 'fork-old', fork: false });
    expect(adapter.requests[0].prompt).toContain('cut off');
    expect(adapter.requests[0].prompt).toContain('go on');
    expect(thread(store, t.id).status).toBe('awaiting');
    expect(thread(store, t.id).messages.filter((m) => m.role === 'user').map((m) => m.content)).toEqual(['q', 'go on']);
  });

  it('an expired thread without a session id cannot be continued', () => {
    const { store, engine, expire } = engineWith(new FakeAdapter(() => answer('f')));
    const t = engine.addDraft('unit-1', anchor, 'q');
    expire();
    expect(thread(store, t.id)).toMatchObject({ status: 'expired', sessionId: null });
    expect(() => engine.sendThread(t.id)).toThrow(ConflictError);
    expect(() => engine.followUp(t.id, 'x')).toThrow(ConflictError);
    expect(() => engine.retry(t.id)).toThrow(ConflictError);
    expect(() => engine.deleteThread(t.id)).toThrow(ConflictError);
  });

  it('a failed or stopped thread with a session id can be retried after expiry; one without cannot', async () => {
    const adapter = new FakeAdapter((_r, n): AgentEvent[] => {
      if (n === 1) return [{ type: 'session', sessionId: 'fork-1' }, { type: 'error', message: 'boom' }];
      if (n === 2) return [{ type: 'error', message: 'no session' }];
      return answer('fork-1', 'ok');
    });
    const { store, engine, expire } = engineWith(adapter);
    const withSession = engine.ask('unit-1', anchor, 'q1');
    await engine.whenIdle();
    const without = engine.ask('unit-1', anchor, 'q2');
    await engine.whenIdle();
    expect(thread(store, withSession.id)).toMatchObject({ status: 'error', sessionId: 'fork-1' });
    expect(thread(store, without.id)).toMatchObject({ status: 'error', sessionId: null });
    expire();
    expect(() => engine.retry(without.id)).toThrow(ConflictError);
    engine.retry(withSession.id);
    await engine.whenIdle();
    expect(adapter.requests[2]).toMatchObject({ parentSessionId: 'fork-1', fork: false });
    expect(thread(store, withSession.id).status).toBe('awaiting');
  });

  it('the reply, the files and other threads of an expired turn stay read-only', async () => {
    const { store, engine, expire } = engineWith(new FakeAdapter((_r, n) => answer(`fork-${n}`, 'answer 1')));
    const t = engine.ask('unit-1', anchor, 'q');
    await engine.whenIdle();
    const stoppedLater = engine.addDraft('unit-1', anchor, 'q2');
    expire();
    expect(() => engine.ask('unit-1', anchor, 'about the reply')).toThrow(ConflictError);
    expect(() => engine.addDraft('unit-1', anchor, 'about the reply')).toThrow(ConflictError);
    expect(() => engine.deleteThread(t.id)).toThrow(ConflictError);
    expect(() => engine.deleteThread(stoppedLater.id)).toThrow(ConflictError);
    // A child must hang from an answer of the thread it names.
    expect(() => engine.ask('unit-1', anchor, 'child on the reply', t.id)).toThrow(ConflictError);
    expect(() => engine.ask('unit-1', msgAnchor('not-a-message'), 'child', t.id)).toThrow(ConflictError);
    expect(() => engine.ask('unit-1', msgAnchor(thread(store, t.id).messages[0].id), 'child on the question', t.id)).toThrow(ConflictError);
  });

  it('a child thread can be asked under an answer on an expired turn; it forks from the parent session', async () => {
    const adapter = new FakeAdapter((_r, n) => answer(`fork-${n}`, `answer ${n}`));
    const { store, engine, expire } = engineWith(adapter);
    const parent = engine.ask('unit-1', anchor, 'q');
    await engine.whenIdle();
    expire();
    const child = engine.ask('unit-1', msgAnchor(answerOf(store, parent.id).id), 'child', parent.id);
    expect(child.forkFromSessionId).toBe('fork-1');
    await engine.whenIdle();
    expect(adapter.requests[1]).toMatchObject({ parentSessionId: 'fork-1', fork: true });
    expect(thread(store, child.id)).toMatchObject({ status: 'awaiting', sessionId: 'fork-2', parentThreadId: parent.id });
    engine.followUp(child.id, 'more');
    await engine.whenIdle();
    expect(adapter.requests[2]).toMatchObject({ parentSessionId: 'fork-2', fork: false });
  });

  it('a child that has no session yet when the turn expires keeps running: it forks from its parent', async () => {
    // Run 2 (the child) yields its session only after the expiry.
    const adapter = new GatedAdapter({ session: (n) => n !== 2 });
    const { store, engine, expire } = engineWith(adapter);
    const parent = engine.ask('unit-1', anchor, 'q');
    await tick();
    adapter.release(1);
    await engine.whenIdle();
    const child = engine.ask('unit-1', msgAnchor(answerOf(store, parent.id).id), 'child', parent.id);
    await tick();
    expire();
    expect(thread(store, child.id)).toMatchObject({ status: 'answering', sessionId: null });
    adapter.release(2);
    await engine.whenIdle();
    expect(adapter.signals[1]?.aborted).toBe(false);
    expect(adapter.requests[1]).toMatchObject({ parentSessionId: 'fork-1', fork: true });
    expect(thread(store, child.id)).toMatchObject({ status: 'awaiting' });
    expect(answerOf(store, child.id).content).toBe('answer 2');
  });

  it('a queued child starts after the turn expired, and a top-level question queued with it expires', async () => {
    const adapter = new GatedAdapter();
    const store = new UnitStore();
    const bus = new EventBus();
    makeUnit(store);
    // One slot: another question holds it (in its own session) while both new questions wait.
    const engine = new ThreadEngine(store, bus, { claude: adapter }, 1, { gitStatus: async () => null });
    const parent = engine.ask('unit-1', anchor, 'q');
    await tick();
    adapter.release(1);
    await engine.whenIdle();
    const blocker = engine.ask('unit-1', anchor, 'blocker');
    await tick();
    const child = engine.ask('unit-1', msgAnchor(answerOf(store, parent.id).id), 'child', parent.id);
    const top = engine.ask('unit-1', anchor, 'top-level');
    announceSuperseded(supersedeOpenUnits(store, 'main-sess'), bus, engine);
    expect(thread(store, child.id).status).toBe('answering');
    expect(thread(store, top.id).status).toBe('expired');
    adapter.release(2);
    await tick();
    adapter.release(3);
    await engine.whenIdle();
    expect(adapter.requests.map((r) => [r.parentSessionId, r.fork])).toEqual([
      ['main-sess', true],
      ['main-sess', true],
      ['fork-1', true],
    ]);
    expect(thread(store, blocker.id).status).toBe('awaiting');
    expect(thread(store, child.id)).toMatchObject({ status: 'awaiting', sessionId: 'fork-3' });
    expect(thread(store, top.id).status).toBe('expired');
  });

  it('a child with no session yet on an expired turn can be stopped, and retried if it fails', async () => {
    const adapter = new GatedAdapter({ session: (n) => n !== 2 && n !== 3, fail: (n) => n === 3 });
    const { store, engine, expire } = engineWith(adapter);
    const parent = engine.ask('unit-1', anchor, 'q');
    await tick();
    adapter.release(1);
    await engine.whenIdle();
    const child = engine.ask('unit-1', msgAnchor(answerOf(store, parent.id).id), 'child', parent.id);
    await tick();
    expire();
    engine.stop(child.id);
    await engine.whenIdle();
    expect(adapter.signals[1]?.aborted).toBe(true);
    expect(thread(store, child.id)).toMatchObject({ status: 'stopped', sessionId: null });
    engine.retry(child.id);
    await tick();
    adapter.release(3);
    await engine.whenIdle();
    expect(thread(store, child.id)).toMatchObject({ status: 'error', error: 'failed 3', sessionId: null });
    engine.retry(child.id);
    await tick();
    adapter.release(4);
    await engine.whenIdle();
    expect(adapter.requests.slice(1).map((r) => [r.parentSessionId, r.fork])).toEqual([
      ['fork-1', true],
      ['fork-1', true],
      ['fork-1', true],
    ]);
    expect(thread(store, child.id)).toMatchObject({ status: 'awaiting', sessionId: 'fork-4' });
  });

  it('child drafts that exist when the turn expires still expire', async () => {
    const { store, engine, expire } = engineWith(new FakeAdapter((_r, n) => answer(`fork-${n}`, 'answer 1')));
    const parent = engine.ask('unit-1', anchor, 'q');
    await engine.whenIdle();
    const draft = engine.addDraft('unit-1', msgAnchor(answerOf(store, parent.id).id), 'child', parent.id);
    expire();
    expect(thread(store, draft.id).status).toBe('expired');
    expect(() => engine.sendThread(draft.id)).toThrow(ConflictError);
  });

  it('a child on an expired turn must hang from an answer of its own parent', async () => {
    const adapter = new FakeAdapter((_r, n) => answer(`fork-${n}`, `answer ${n}`));
    const { store, engine, expire } = engineWith(adapter);
    const a = engine.ask('unit-1', anchor, 'qa');
    const b = engine.ask('unit-1', anchor, 'qb');
    await engine.whenIdle();
    expire();
    expect(() => engine.ask('unit-1', msgAnchor(answerOf(store, b.id).id), 'child', a.id)).toThrow(ConflictError);
    expect(() => engine.ask('unit-1', msgAnchor(answerOf(store, a.id).id), 'child', a.id)).not.toThrow();
  });

  it('a child cannot be asked on an expired turn under a thread that has no session', async () => {
    const { store, engine } = engineWith(new FakeAdapter(() => answer('f')));
    const parent = engine.addDraft('unit-1', anchor, 'q');
    const u = store.get('unit-1')!;
    u.status = 'stale';
    u.threads[0].status = 'expired';
    u.threads[0].messages.push({ id: 'a1', role: 'assistant', content: 'answer 1', createdAt: '' });
    store.save(u);
    expect(() => engine.ask('unit-1', msgAnchor('a1'), 'child', parent.id)).toThrow(ConflictError);
  });

  it('a child draft created on an expired turn can be sent or deleted', async () => {
    const { store, engine, expire } = engineWith(new FakeAdapter((_r, n) => answer(`fork-${n}`, 'answer 1')));
    const parent = engine.ask('unit-1', anchor, 'q');
    await engine.whenIdle();
    expire();
    const a = engine.addDraft('unit-1', msgAnchor(answerOf(store, parent.id).id), 'child a', parent.id);
    const b = engine.addDraft('unit-1', msgAnchor(answerOf(store, parent.id).id), 'child b', parent.id);
    engine.deleteThread(a.id);
    expect(store.get('unit-1')!.threads.map((t) => t.id)).toEqual([parent.id, b.id]);
    engine.sendThread(b.id);
    await engine.whenIdle();
    expect(thread(store, b.id).status).toBe('awaiting');
    expect(() => engine.deleteThread(b.id)).toThrow(ConflictError);
  });

  it('a child that failed before it got a session id is retried from the parent session', async () => {
    const adapter = new FakeAdapter((_r, n): AgentEvent[] => (n === 2 ? [{ type: 'error', message: 'no session' }] : answer(`fork-${n}`, 'answer 1')));
    const { store, engine, expire } = engineWith(adapter);
    const parent = engine.ask('unit-1', anchor, 'q');
    await engine.whenIdle();
    expire();
    const child = engine.ask('unit-1', msgAnchor(answerOf(store, parent.id).id), 'child', parent.id);
    await engine.whenIdle();
    expect(thread(store, child.id)).toMatchObject({ status: 'error', sessionId: null });
    engine.retry(child.id);
    await engine.whenIdle();
    expect(adapter.requests[2]).toMatchObject({ parentSessionId: 'fork-1', fork: true });
    expect(adapter.requests[2].prompt).toContain('child');
    expect(thread(store, child.id)).toMatchObject({ status: 'awaiting', sessionId: 'fork-3' });
  });

  it('a run cut off by a restart on an expired turn is unstuck and can be retried', async () => {
    const { store, engine, expire } = engineWith(new FakeAdapter((_r, n) => answer(`fork-${n}`, 'answer 1')));
    const parent = engine.ask('unit-1', anchor, 'q');
    await engine.whenIdle();
    expire();
    const child = engine.addDraft('unit-1', msgAnchor(answerOf(store, parent.id).id), 'child', parent.id);
    const u = store.get('unit-1')!;
    // Both were mid-run when the server went down: the parent on a follow-up, the child before its session id.
    for (const t of u.threads) t.status = 'answering';
    store.save(u);
    expect(store.threadIndex().find((e) => e.unitId === 'unit-1')?.interrupted).toBe(true);

    const adapter = new FakeAdapter((_r, n) => answer(`fork-new-${n}`));
    const reloaded = new ThreadEngine(store, new EventBus(), { claude: adapter }, 3, { gitStatus: async () => null });
    expect(reloaded.getThread(parent.id)).toMatchObject({ status: 'error', error: 'Interrupted by server restart' });
    expect(reloaded.getThread(child.id)).toMatchObject({ status: 'error', error: 'Interrupted by server restart' });
    reloaded.retry(parent.id);
    reloaded.retry(child.id);
    await reloaded.whenIdle();
    expect(adapter.requests.map((r) => [r.parentSessionId, r.fork])).toEqual([
      ['fork-1', false],
      ['fork-1', true],
    ]);
  });

  it('a run that would fork the main session never starts once the turn expired', async () => {
    const gate = deferred();
    const adapter = new FakeAdapter(async (_r, n) => {
      if (n === 1) await gate.promise;
      return answer(`fork-${n}`);
    });
    const store = new UnitStore();
    makeUnit(store);
    const engine = new ThreadEngine(store, new EventBus(), { claude: adapter }, 1, { gitStatus: async () => null });
    engine.ask('unit-1', anchor, 'first');
    const queued = engine.ask('unit-1', anchor, 'second');
    await tick();
    // The unit expired but the queued thread was left answering (no supersede pass reached it).
    const u = store.get('unit-1')!;
    u.status = 'stale';
    store.save(u);
    gate.resolve();
    await engine.whenIdle();
    expect(adapter.requests).toHaveLength(1);
    expect(engine.getThread(queued.id).status).toBe('error');
  });
});

describe('unit routes on an expired turn (issue #48)', () => {
  const headers = { host: '127.0.0.1:4317', authorization: 'Bearer t' };

  it('POST /api/threads/:id/messages follows up an answered thread of an expired turn', async () => {
    const store = new UnitStore();
    const bus = new EventBus();
    makeUnit(store);
    const engine = new ThreadEngine(store, bus, { claude: new FakeAdapter((_r, n) => answer('fork-1', `a${n}`)) }, 3, { gitStatus: async () => null });
    const a = buildApp({ store, token: 't', port: 4317, bus, engine });
    const t = engine.ask('unit-1', anchor, 'q');
    await engine.whenIdle();
    announceSuperseded(supersedeOpenUnits(store, 'main-sess'), bus, engine);
    const fu = await a.inject({ method: 'POST', url: `/api/threads/${t.id}/messages`, headers, payload: { text: 'more' } });
    expect(fu.statusCode).toBe(202);
    await engine.whenIdle();
    expect(engine.getThread(t.id).messages.map((m) => m.content)).toEqual(['q', 'a1', 'more', 'a2']);
    const ask = await a.inject({ method: 'POST', url: '/api/units/unit-1/threads', headers, payload: { anchor, question: 'about the reply' } });
    expect(ask.statusCode).toBe(409);
    expect(ask.json().error).toBe('unit is stale');
  });

  it('retry, stop, delete and nested questions on an expired turn follow the same rules over HTTP', async () => {
    const store = new UnitStore();
    const bus = new EventBus();
    makeUnit(store);
    const hold = deferred();
    const script = async (_r: RunRequest, n: number): Promise<AgentEvent[]> => {
      if (n === 1) return [{ type: 'session', sessionId: 'fork-1' }, { type: 'error', message: 'boom' }];
      // The retry below is still running when it is stopped.
      if (n === 2) await hold.promise;
      return answer(`fork-${n}`, `answer ${n}`);
    };
    const engine = new ThreadEngine(store, bus, { claude: new FakeAdapter(script) }, 3, { gitStatus: async () => null });
    const a = buildApp({ store, token: 't', port: 4317, bus, engine });
    const failed = engine.ask('unit-1', anchor, 'q');
    await engine.whenIdle();
    const draft = engine.addDraft('unit-1', anchor, 'never sent');
    announceSuperseded(supersedeOpenUnits(store, 'main-sess'), bus, engine);

    expect((await a.inject({ method: 'DELETE', url: `/api/threads/${draft.id}`, headers })).statusCode).toBe(409);
    expect((await a.inject({ method: 'POST', url: `/api/threads/${draft.id}/send`, headers })).statusCode).toBe(409);
    expect((await a.inject({ method: 'POST', url: `/api/threads/${failed.id}/retry`, headers })).statusCode).toBe(202);
    expect((await a.inject({ method: 'POST', url: `/api/threads/${failed.id}/stop`, headers })).statusCode).toBe(202);
    expect((await a.inject({ method: 'DELETE', url: `/api/threads/${failed.id}`, headers })).statusCode).toBe(409);
    hold.resolve();
    await engine.whenIdle();
    engine.retry(failed.id);
    await engine.whenIdle();
    const answerId = engine.getThread(failed.id).messages.filter((m) => m.role === 'assistant').at(-1)!.id;
    const child = await a.inject({
      method: 'POST',
      url: '/api/units/unit-1/threads',
      headers,
      payload: { anchor: { ...anchor, sourceId: `msg:${answerId}` }, question: 'nested', parentThreadId: failed.id },
    });
    expect(child.statusCode).toBe(200);
    expect(child.json()).toMatchObject({ forkFromSessionId: engine.getThread(failed.id).sessionId, status: 'answering' });
    const file = await a.inject({ method: 'POST', url: '/api/units/unit-1/files', headers, payload: { path: 'x.md' } });
    expect(file.statusCode).toBe(409);
  });

  it('POST /api/threads/:id/stop stops a child of an expired turn that has no session yet', async () => {
    const store = new UnitStore();
    const bus = new EventBus();
    makeUnit(store);
    const hold = deferred();
    const engine = new ThreadEngine(
      store,
      bus,
      {
        claude: new FakeAdapter(async (_r, n) => {
          if (n === 2) await hold.promise;
          return answer(`fork-${n}`, `answer ${n}`);
        }),
      },
      3,
      { gitStatus: async () => null },
    );
    const a = buildApp({ store, token: 't', port: 4317, bus, engine });
    const parent = engine.ask('unit-1', anchor, 'q');
    await engine.whenIdle();
    const answerId = engine.getThread(parent.id).messages.find((m) => m.role === 'assistant')!.id;
    const child = engine.ask('unit-1', { ...anchor, sourceId: `msg:${answerId}` }, 'child', parent.id);
    await new Promise((r) => setTimeout(r, 20));
    announceSuperseded(supersedeOpenUnits(store, 'main-sess'), bus, engine);
    const res = await a.inject({ method: 'POST', url: `/api/threads/${child.id}/stop`, headers });
    expect(res.statusCode).toBe(202);
    expect(res.json()).toMatchObject({ status: 'stopped', sessionId: null });
    hold.resolve();
    await engine.whenIdle();
    expect(engine.getThread(child.id).status).toBe('stopped');
    expect((await a.inject({ method: 'DELETE', url: `/api/threads/${child.id}`, headers })).statusCode).toBe(409);
  });
});

describe('a turn whose folder was deleted', () => {
  const NOTE = 'no longer exists';
  /** unit-1 ran in a folder that is gone; `repo` is the main repository known for it. */
  function setupGone(repo: string | null | undefined, over: Partial<ReviewUnit> = {}, script: Script = (_r, n) => answer(`fork-${n}`)) {
    const store = new UnitStore();
    const adapter = new FakeAdapter(script);
    const probed: string[] = [];
    const gitStatus = async (cwd: string) => (probed.push(cwd), null);
    const engine = new ThreadEngine(store, new EventBus(), { claude: adapter }, 3, { gitStatus, repoOfDeletedWorktree: () => repo });
    const gone = join(home, 'gone');
    makeUnit(store, { cwd: gone, ...over });
    return { store, adapter, engine, probed, gone, thread: (i = 0) => store.get('unit-1')!.threads[i] };
  }

  it('first question, follow-up, nested question and retry all run in the main repository', async () => {
    const { engine, adapter, probed, thread } = setupGone(home, {}, (_r, n) =>
      n === 4 ? [{ type: 'error', message: 'boom' }] : answer(`fork-${n}`),
    );
    const t = engine.ask('unit-1', anchor, 'why?');
    await engine.whenIdle();
    engine.followUp(t.id, 'and?');
    await engine.whenIdle();
    const inner = { ...anchor, sourceId: `msg:${thread().messages[1].id}` };
    engine.ask('unit-1', inner, 'nested?', t.id);
    await engine.whenIdle();
    engine.followUp(t.id, 'fails');
    await engine.whenIdle();
    engine.retry(t.id);
    await engine.whenIdle();
    expect(adapter.requests).toHaveLength(5);
    for (const r of adapter.requests) {
      expect(r).toMatchObject({ cwd: home, folderGone: true });
      expect(r.prompt).toContain(NOTE);
    }
    expect(new Set(probed)).toEqual(new Set([home]));
  });

  it('follows up an expired turn in the main repository', async () => {
    const { engine, adapter, store, thread } = setupGone(home);
    const t = engine.ask('unit-1', anchor, 'why?');
    await engine.whenIdle();
    store.save({ ...store.get('unit-1')!, status: 'stale' });
    engine.followUp(t.id, 'and?');
    await engine.whenIdle();
    expect(adapter.requests[1]).toMatchObject({ cwd: home, fork: false, folderGone: true });
    expect(thread().status).toBe('awaiting');
  });

  it('says so once per thread, at the start of the answer', async () => {
    const { engine, thread } = setupGone(home);
    const t = engine.ask('unit-1', anchor, 'why?');
    await engine.whenIdle();
    engine.followUp(t.id, 'and?');
    await engine.whenIdle();
    const [first, second] = thread().messages.filter((m) => m.role === 'assistant');
    expect(first.content).toMatch(/^> .*no longer exists.*main folder.*\n\nAn answer$/s);
    expect(first.blocks!.length).toBeGreaterThan(1);
    expect(second.content).toBe('An answer');
  });

  it('does the same when the folder exists again but still counts as a deleted worktree', async () => {
    const { engine, adapter, gone, thread } = setupGone(home);
    mkdirSync(gone);
    engine.ask('unit-1', anchor, 'why?');
    await engine.whenIdle();
    expect(adapter.requests[0]).toMatchObject({ cwd: home, folderGone: true });
    expect(thread().messages[1].content).toContain(NOTE);
  });

  it('says that the folder is gone when there is no other', async () => {
    const { engine, adapter, thread, gone } = setupGone(undefined);
    engine.ask('unit-1', anchor, 'why?');
    await engine.whenIdle();
    expect(adapter.requests).toHaveLength(0);
    expect(thread()).toMatchObject({ status: 'error', error: `The folder of this conversation no longer exists: ${gone}` });
  });

  it('says the same when the folder exists again but its repository cannot be used', async () => {
    const { engine, adapter, thread, gone } = setupGone(null);
    mkdirSync(gone);
    engine.ask('unit-1', anchor, 'why?');
    await engine.whenIdle();
    expect(adapter.requests).toHaveLength(0);
    expect(thread()).toMatchObject({ status: 'error', error: `The folder of this conversation no longer exists: ${gone}` });
  });

  it('changes nothing while the folder exists', async () => {
    const { engine, adapter, thread } = setupGone(undefined, { cwd: home });
    engine.ask('unit-1', anchor, 'why?');
    await engine.whenIdle();
    expect(adapter.requests[0].cwd).toBe(home);
    expect(adapter.requests[0].folderGone).toBeUndefined();
    expect(adapter.requests[0].prompt).not.toContain(NOTE);
    expect(thread().messages[1].content).toBe('An answer');
  });
});
