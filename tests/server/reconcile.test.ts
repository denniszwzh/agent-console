import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UnitStore } from '../../src/server/store.js';
import { EventBus } from '../../src/server/events.js';
import { SessionQueue } from '../../src/server/session-queue.js';
import { reconcile, type ReconcileDeps } from '../../src/server/reconcile/reconcile.js';
import type { ParsedTranscript, ParsedTurn } from '../../src/server/reconcile/turns.js';
import type { Candidate, CandidateFile } from '../../src/server/reconcile/candidates.js';
import type { AgentKind, ReviewUnit, ServerEvent, Thread, ThreadStatus } from '../../src/shared/types.js';

const STARTED = Date.parse('2026-12-10T12:00:00.000Z');
/** ISO time `min` minutes before startup (negative: after). */
const ago = (min: number) => new Date(STARTED - min * 60_000).toISOString();
const atMs = (ms: number) => new Date(ms).toISOString();
const WINDOW = STARTED - 24 * 60 * 60_000;

let home: string;
let dir: string;
const prevHome = process.env.AGENT_CONSOLE_HOME;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-console-test-'));
  process.env.AGENT_CONSOLE_HOME = home;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-reconcile-'));
});

afterEach(() => {
  if (prevHome === undefined) delete process.env.AGENT_CONSOLE_HOME;
  else process.env.AGENT_CONSOLE_HOME = prevHome;
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const file = (name: string) => path.join(dir, `${name}.jsonl`);

function turn(key: string, endMin: number, extra: Partial<ParsedTurn> = {}): ParsedTurn {
  return { key, start: ago(endMin + 1), end: ago(endMin), reply: `reply ${key}`, cwd: '/work', editedPaths: [], ...extra };
}

function parsed(turns: ParsedTurn[], extra: Partial<ParsedTranscript> = {}): ParsedTranscript {
  return { interactive: true, cwd: '/work', turns, prompts: [], starts: turns.map((t) => t.start), ...extra };
}

function candidate(sessionId: string, files: (string | CandidateFile)[], agent: AgentKind = 'claude'): Candidate {
  return { agent, sessionId, files: files.map((f) => (typeof f === 'string' ? { path: f, sinceMs: WINDOW } : f)) };
}

/** parse stub: one result (or error) per file path. */
function parseFrom(map: Record<string, ParsedTranscript | Error>): NonNullable<ReconcileDeps['parse']> {
  return vi.fn(async (_agent: AgentKind, f: string) => {
    const r = map[f];
    if (r === undefined) throw Object.assign(new Error(`ENOENT: ${f}`), { code: 'ENOENT' });
    if (r instanceof Error) throw r;
    return r;
  });
}

function thread(id: string, status: ThreadStatus): Thread {
  return {
    id,
    unitId: 'x',
    parentThreadId: null,
    anchor: { sourceId: 'r', blockId: 'b', quote: '', headingPath: [], startLine: 1, endLine: 1 },
    forkFromSessionId: 's1',
    sessionId: null,
    status,
    messages: [],
  };
}

function unit(id: string, createdAt: string, extra: Partial<ReviewUnit> = {}): ReviewUnit {
  return {
    id,
    agent: 'claude',
    sessionId: 's1',
    cwd: '/old',
    createdAt,
    reply: { id: `${id}-reply`, kind: 'reply', content: `live ${id}`, blocks: [] },
    files: [{ id: `${id}-f`, kind: 'file', path: 'a.ts', content: 'A', blocks: [] }],
    threads: [],
    status: 'stale',
    warnings: [],
    prompts: [{ text: 'live prompt', at: createdAt }],
    ...extra,
  };
}

function setup(parse: NonNullable<ReconcileDeps['parse']>, extra: Partial<ReconcileDeps> = {}) {
  const store = new UnitStore();
  const bus = new EventBus();
  const events: ServerEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const abortThreadRuns = vi.fn();
  const forks = { isForkSession: (id: string) => id === 'fork', abortThreadRuns };
  const deps: ReconcileDeps = { store, bus, queue: new SessionQueue(), forks, startedAtMs: STARTED, nowMs: STARTED, parse, ...extra };
  return { store, events, abortThreadRuns, deps };
}

const recovered = (store: UnitStore, sessionId = 's1') => store.listBySession(sessionId).filter((u) => u.origin === 'recovered');

describe('reconcile', () => {
  it('creates units for turns after the window on a new session', async () => {
    const f = file('s1');
    const prompts = [
      { text: 'p1', at: ago(32) },
      { text: 'p2', at: ago(22) },
      { text: 'p3a', at: ago(13) },
      { text: 'p3b', at: ago(12) },
    ];
    const { store, events, deps } = setup(parseFrom({ [f]: parsed([turn('k1', 30), turn('k2', 20), turn('k3', 10)], { prompts }) }));

    const result = await reconcile([candidate('s1', [f])], deps);

    const units = store.listBySession('s1');
    expect(units.map((u) => u.reply.content)).toEqual(['reply k1', 'reply k2', 'reply k3']);
    expect(units.map((u) => u.createdAt)).toEqual([ago(30), ago(20), ago(10)]);
    expect(units.map((u) => u.status)).toEqual(['stale', 'stale', 'open']);
    expect(units.every((u) => u.origin === 'recovered' && u.cwd === '/work' && u.transcriptPath === f)).toBe(true);
    expect(units.every((u) => u.agent === 'claude' && u.threads.length === 0 && u.warnings.length === 0)).toBe(true);
    expect(units[0].reply.blocks.length).toBeGreaterThan(0);
    // The first one has no earlier unit: only its last prompt; later ones use the previous unit's time.
    expect(units.map((u) => u.prompts)).toEqual([[prompts[0]], [prompts[1]], [prompts[2], prompts[3]]]);
    expect(events).toEqual(units.map((u) => ({ type: 'unit.created', unitId: u.id, sessionId: 's1', recovered: true })));
    expect(result).toEqual({ turns: 3, sessions: 1, failed: [], excludedSources: {}, open: [] });
  });

  it('a known session gets the turns after its units, and its open unit is superseded', async () => {
    const f = file('s1');
    const old = unit('old', ago(50));
    const latest = unit('latest', ago(25), { status: 'open', threads: [thread('t1', 'answering'), thread('t2', 'awaiting')] });
    const prompts = [
      { text: 'before latest', at: ago(26) },
      { text: 'after latest a', at: ago(24) },
      { text: 'after latest b', at: ago(21) },
    ];
    const { store, events, abortThreadRuns, deps } = setup(
      parseFrom({ [f]: parsed([turn('k1', 60), turn('k2', 25), turn('k3', 20), turn('k4', 10)], { prompts }) }),
    );
    store.save(old);
    store.save(latest);

    const result = await reconcile([candidate('s1', [f])], deps);

    expect(recovered(store).map((u) => u.reply.content)).toEqual(['reply k3', 'reply k4']);
    expect(recovered(store).map((u) => u.status)).toEqual(['stale', 'open']);
    // The pre-startup unit bounds the first recovered turn's prompts.
    expect(recovered(store)[0].prompts).toEqual([prompts[1], prompts[2]]);
    const after = store.get('latest')!;
    expect(after.status).toBe('stale');
    expect(after.threads.map((t) => t.status)).toEqual(['expired', 'awaiting']);
    expect(after.reply).toEqual(latest.reply);
    expect(after.files).toEqual(latest.files);
    expect(after.prompts).toEqual(latest.prompts);
    expect(store.get('old')).toEqual(old);
    expect(abortThreadRuns).toHaveBeenCalledWith(['t1']);
    // The superseded unit is announced before the new ones.
    expect(events[0]).toEqual({ type: 'unit.updated', unitId: 'latest', sessionId: 's1' });
    expect(events.slice(1).map((e) => e.type)).toEqual(['unit.created', 'unit.created']);
    expect(result.turns).toBe(2);
  });

  it('a superseded unit keeps a thread answering in its own fork session running (issue #48)', async () => {
    const f = file('s1');
    const latest = unit('latest', ago(25), {
      status: 'open',
      threads: [
        thread('t1', 'answering'),
        { ...thread('t2', 'answering'), sessionId: 'fork-2' },
        { ...thread('t3', 'answering'), parentThreadId: 't2', forkFromSessionId: 'fork-2' },
        { ...thread('t4', 'draft'), parentThreadId: 't2', forkFromSessionId: 'fork-2' },
      ],
    });
    const { store, abortThreadRuns, deps } = setup(parseFrom({ [f]: parsed([turn('k2', 25), turn('k3', 20)]) }));
    store.save(latest);

    await reconcile([candidate('s1', [f])], deps);

    expect(store.get('latest')!.threads.map((t) => t.status)).toEqual(['expired', 'answering', 'answering', 'expired']);
    expect(abortThreadRuns).toHaveBeenCalledWith(['t1', 't4']);
  });

  it('a live Stop for a later turn does not hide offline turns', async () => {
    const f = file('s1');
    // The parse ran while the live turn's Stop hook was still running: that turn is still open in the file.
    const p = parsed([turn('k1', 30), turn('k2', 20)], { open: { since: atMs(STARTED + 1_000), prompt: 'now' } });
    const { store, events, abortThreadRuns, deps } = setup(parseFrom({ [f]: p }));
    const live = unit('live', atMs(STARTED + 5_000), { status: 'open', threads: [thread('t1', 'answering')] });
    store.save(live);

    const result = await reconcile([candidate('s1', [f])], deps);

    expect(recovered(store).map((u) => [u.reply.content, u.status])).toEqual([
      ['reply k1', 'stale'],
      ['reply k2', 'stale'],
    ]);
    expect(store.get('live')).toEqual(live);
    expect(abortThreadRuns).not.toHaveBeenCalled();
    expect(events.every((e) => e.type === 'unit.created')).toBe(true);
    expect(result.turns).toBe(2);
    // The running turn is older than the live unit: not reported as open.
    expect(result.open).toEqual([]);
  });

  it('a live Stop for a later turn that already ended in the file does not hide offline turns', async () => {
    const f = file('s1');
    const p = parsed([turn('k1', 30), turn('k2', 20), { ...turn('k3', 0), start: atMs(STARTED + 1_000), end: atMs(STARTED + 3_000) }]);
    const { store, deps } = setup(parseFrom({ [f]: p }));
    store.save(unit('live', atMs(STARTED + 5_000), { status: 'open' }));

    await reconcile([candidate('s1', [f])], deps);

    expect(recovered(store).map((u) => u.reply.content)).toEqual(['reply k1', 'reply k2']);
    expect(store.get('live')!.status).toBe('open');
  });

  it('a live Stop for the turn that ended just before startup is not duplicated', async () => {
    const f = file('s1');
    const t2 = { ...turn('k2', 0), start: atMs(STARTED - 60_000), end: atMs(STARTED - 100) };
    const { store, deps } = setup(parseFrom({ [f]: parsed([turn('k1', 30), t2]) }));
    const live = unit('live', atMs(STARTED + 200), { status: 'open' });
    store.save(live);

    const result = await reconcile([candidate('s1', [f])], deps);

    expect(recovered(store).map((u) => [u.reply.content, u.status])).toEqual([['reply k1', 'stale']]);
    expect(store.get('live')).toEqual(live);
    expect(result.turns).toBe(1);
  });

  it('a live Stop queued while the file is parsed is seen before deciding', async () => {
    const f = file('s1');
    const t2 = { ...turn('k2', 0), start: atMs(STARTED - 60_000), end: atMs(STARTED - 100) };
    const { store, events, deps } = setup(parseFrom({ [f]: parsed([turn('k1', 30), t2]) }));
    // A live Stop holds the session's queue (its scan is still running) when reconcile wants it.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    const live = unit('live', atMs(STARTED + 200), { status: 'open' });
    const ingest = deps.queue.run('s1', async () => {
      await held;
      store.save(live);
    });

    const running = reconcile([candidate('s1', [f])], deps);
    await new Promise((r) => setTimeout(r, 20));
    expect(store.listBySession('s1')).toEqual([]);
    release();
    const [result] = await Promise.all([running, ingest]);

    expect(store.listBySession('s1').map((u) => [u.reply.content, u.status])).toEqual([
      ['reply k1', 'stale'],
      ['live live', 'open'],
    ]);
    expect(store.get('live')).toEqual(live);
    expect(events.map((e) => e.type)).toEqual(['unit.created']);
    expect(result.turns).toBe(1);
  });

  it('stores createdAt in the same format as live units', async () => {
    const f = file('s1');
    const { store, deps } = setup(parseFrom({ [f]: parsed([turn('k1', 0, { start: '2026-12-10T09:59:00Z', end: '2026-12-10T10:00:00Z' })]) }));

    await reconcile([candidate('s1', [f])], deps);

    expect(store.listBySession('s1').map((u) => u.createdAt)).toEqual(['2026-12-10T10:00:00.000Z']);
  });

  it('running twice creates nothing new', async () => {
    const f = file('s1');
    const parse = parseFrom({ [f]: parsed([turn('k1', 30), turn('k2', 20), turn('k3', 10)]) });
    const { store, events, deps } = setup(parse);

    await reconcile([candidate('s1', [f])], deps);
    const first = store.listBySession('s1');
    events.length = 0;

    // Same startup again, then a later restart over the same window.
    const again = await reconcile([candidate('s1', [f])], deps);
    const later = await reconcile([candidate('s1', [f])], { ...deps, startedAtMs: STARTED + 60 * 60_000, nowMs: STARTED + 60 * 60_000 });

    expect(store.listBySession('s1')).toEqual(first);
    expect(events).toEqual([]);
    expect(again.turns + later.turns).toBe(0);
    expect(again.sessions + later.sessions).toBe(0);
  });

  it('a run interrupted after some units resumes without duplicates', async () => {
    const f = file('s1');
    const all = [turn('k1', 30), turn('k2', 20), turn('k3', 10)];
    const { store, deps } = setup(parseFrom({ [f]: parsed(all.slice(0, 1)) }));
    await reconcile([candidate('s1', [f])], deps);

    await reconcile([candidate('s1', [f])], { ...deps, parse: parseFrom({ [f]: parsed(all) }) });

    expect(store.listBySession('s1').map((u) => u.reply.content)).toEqual(['reply k1', 'reply k2', 'reply k3']);
    expect(store.listBySession('s1').map((u) => u.status)).toEqual(['stale', 'stale', 'open']);
  });

  it('merges turns from every copy of a session', async () => {
    const older = file('copy-old');
    const newer = file('copy-new');
    fs.writeFileSync(older, '');
    fs.writeFileSync(newer, '');
    fs.utimesSync(older, new Date(STARTED - 3_600_000), new Date(STARTED - 3_600_000));
    fs.utimesSync(newer, new Date(STARTED - 60_000), new Date(STARTED - 60_000));
    const prompts = [{ text: 'p2', at: ago(22) }];
    const parse = parseFrom({
      [older]: parsed([turn('k1', 30), turn('k2', 20, { reply: 'old copy' })], { prompts }),
      [newer]: parsed([turn('k2', 20, { reply: 'new copy' }), turn('k3', 10)], { prompts: [...prompts, { text: 'p3', at: ago(12) }] }),
    });
    const { store, deps } = setup(parse);

    const result = await reconcile([candidate('s1', [newer, older])], deps);

    const units = store.listBySession('s1');
    expect(units.map((u) => u.reply.content)).toEqual(['reply k1', 'new copy', 'reply k3']);
    expect(units.map((u) => u.transcriptPath)).toEqual([older, newer, newer]);
    expect(units.map((u) => u.prompts)).toEqual([[], [{ text: 'p2', at: ago(22) }], [{ text: 'p3', at: ago(12) }]]);
    expect(result).toMatchObject({ turns: 3, sessions: 1 });
  });

  it('a retried file uses its own window', async () => {
    const retried = file('retried');
    const fresh = file('fresh');
    const parse = parseFrom({
      [retried]: parsed([turn('r1', 300)]),
      [fresh]: parsed([turn('f1', 300), turn('f2', 30)]),
    });
    const { store, deps } = setup(parse);

    await reconcile(
      [candidate('s1', [{ path: retried, sinceMs: STARTED - 10 * 3_600_000 }, { path: fresh, sinceMs: STARTED - 3_600_000 }])],
      deps,
    );

    expect(store.listBySession('s1').map((u) => u.reply.content)).toEqual(['reply r1', 'reply f2']);
  });

  it('a turn in a retried file keeps the retry window when a newer copy also has it', async () => {
    const retried = file('retried');
    const newer = file('newer');
    fs.writeFileSync(retried, '');
    fs.writeFileSync(newer, '');
    fs.utimesSync(retried, new Date(STARTED - 3_600_000), new Date(STARTED - 3_600_000));
    fs.utimesSync(newer, new Date(STARTED - 60_000), new Date(STARTED - 60_000));
    const parse = parseFrom({ [retried]: parsed([turn('k1', 300)]), [newer]: parsed([turn('k1', 300), turn('k2', 30)]) });
    const { store, deps } = setup(parse);

    await reconcile(
      [candidate('s1', [{ path: retried, sinceMs: STARTED - 10 * 3_600_000 }, { path: newer, sinceMs: STARTED - 3_600_000 }])],
      deps,
    );

    const units = store.listBySession('s1');
    expect(units.map((u) => u.reply.content)).toEqual(['reply k1', 'reply k2']);
    expect(units.map((u) => u.transcriptPath)).toEqual([newer, newer]);
  });

  it('only the open recovered unit has file contents', async () => {
    const cwd = fs.mkdtempSync(path.join(dir, 'cwd-'));
    fs.writeFileSync(path.join(cwd, 'a.ts'), 'export const a = 1;\n');
    const f = file('s1');
    const p = parsed([turn('k1', 30, { cwd, editedPaths: ['a.ts'] }), turn('k2', 20, { cwd, editedPaths: ['a.ts', 'b.ts'] })]);
    const { store, deps } = setup(parseFrom({ [f]: p }));

    await reconcile([candidate('s1', [f])], deps);

    const [first, last] = store.listBySession('s1');
    expect(first.files).toEqual([{ id: expect.any(String), kind: 'file', path: 'a.ts', content: '', blocks: [], notCaptured: true }]);
    expect(last.files.map((s) => s.path)).toEqual(['a.ts', 'b.ts']);
    expect(last.files[0].content).toBe('export const a = 1;\n');
    expect(last.files[0].notCaptured).toBeUndefined();
    expect(last.files.every((s) => s.notCaptured === undefined)).toBe(true);
  });

  it('a running turn of a brand-new session is reported as open', async () => {
    const f = file('s1');
    const open = { since: ago(2), prompt: 'still going', cwd: '/fresh' };
    const { store, deps } = setup(parseFrom({ [f]: parsed([], { open }) }));

    const result = await reconcile([candidate('s1', [f])], deps);

    expect(store.listBySession('s1')).toEqual([]);
    expect(result.open).toEqual([{ agent: 'claude', sessionId: 's1', transcriptPath: f, since: ago(2), prompt: 'still going', cwd: '/fresh' }]);
    expect(result.sessions).toBe(0);
  });

  it('a running turn after the recovered ones is reported as open with the session cwd', async () => {
    const f = file('s1');
    const { deps } = setup(parseFrom({ [f]: parsed([turn('k1', 30)], { open: { since: ago(5), turnId: 'tid' } }) }));

    const result = await reconcile([candidate('s1', [f], 'codex')], deps);

    expect(result.open).toEqual([{ agent: 'codex', sessionId: 's1', transcriptPath: f, since: ago(5), turnId: 'tid', cwd: '/work' }]);
  });

  it('skips non-interactive sessions and counts Codex sources', async () => {
    const a = file('a');
    const b = file('b');
    const c = file('c');
    const d = file('d');
    const parse = parseFrom({
      [a]: parsed([turn('k1', 10)], { interactive: false, source: 'exec' }),
      [b]: parsed([turn('k1', 10)], { interactive: false, source: 'exec' }),
      [c]: parsed([turn('k1', 10)], { interactive: false }),
      [d]: parsed([turn('k1', 10)], { interactive: false, source: 'object' }),
    });
    const { store, deps } = setup(parse);

    const result = await reconcile(
      [candidate('ca', [a], 'codex'), candidate('cb', [b], 'codex'), candidate('cc', [c]), candidate('cd', [d], 'codex')],
      deps,
    );

    expect(['ca', 'cb', 'cc', 'cd'].flatMap((id) => store.listBySession(id))).toEqual([]);
    expect(result.excludedSources).toEqual({ exec: 2, object: 1 });
    expect(result.turns).toBe(0);
  });

  it('one non-interactive copy excludes the whole session', async () => {
    const a = file('a');
    const b = file('b');
    const { store, deps } = setup(parseFrom({ [a]: parsed([turn('k1', 10)]), [b]: parsed([], { interactive: false }) }));

    await reconcile([candidate('s1', [a, b])], deps);

    expect(store.listBySession('s1')).toEqual([]);
  });

  it('skips fork sessions', async () => {
    const f = file('fork');
    const parse = parseFrom({ [f]: parsed([turn('k1', 10)]) });
    const { store, deps } = setup(parse);

    const result = await reconcile([candidate('fork', [f])], deps);

    expect(parse).not.toHaveBeenCalled();
    expect(store.listBySession('fork')).toEqual([]);
    expect(result.turns).toBe(0);
  });

  it('a failing file is reported with its window and others continue', async () => {
    const bad = file('bad');
    const good = file('good');
    const gone = file('gone');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const parse = parseFrom({
      [bad]: Object.assign(new Error('EACCES: denied'), { code: 'EACCES' }),
      [good]: parsed([turn('k1', 10)]),
    });
    const { store, deps } = setup(parse);
    const since = STARTED - 7 * 3_600_000;

    const result = await reconcile([candidate('s-bad', [{ path: bad, sinceMs: since }]), candidate('s1', [good, gone])], deps);

    expect(result.failed).toEqual([{ path: bad, since: atMs(since), attempts: 1 }]);
    expect(store.listBySession('s1').map((u) => u.reply.content)).toEqual(['reply k1']);
    expect(result).toMatchObject({ turns: 1, sessions: 1 });
  });

  it('a session with a failing copy is left for the retry as a whole', async () => {
    const bad = file('bad');
    const good = file('good');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const parse = parseFrom({ [bad]: new Error('EIO: read failed'), [good]: parsed([turn('k1', 10)]) });
    const { store, deps } = setup(parse);

    const result = await reconcile([candidate('s1', [bad, good])], deps);

    // Recovering from the readable copy now would move the session's window past the unread copy's turns.
    expect(store.listBySession('s1')).toEqual([]);
    expect(result.failed).toEqual([
      { path: bad, since: atMs(WINDOW), attempts: 1 },
      { path: good, since: atMs(WINDOW) },
    ]);
  });

  it('a session that cannot be saved goes to the retry list and the others continue', async () => {
    const bad = file('bad');
    const good = file('good');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { store, deps } = setup(parseFrom({ [bad]: parsed([turn('b1', 20), turn('b2', 10)]), [good]: parsed([turn('k1', 10)]) }));
    const save = store.save.bind(store);
    vi.spyOn(store, 'save').mockImplementation((u) => {
      if (u.sessionId === 's-bad') throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
      save(u);
    });
    const since = STARTED - 5 * 3_600_000;

    const result = await reconcile([candidate('s-bad', [{ path: bad, sinceMs: since }]), candidate('s1', [good])], deps);

    expect(store.listBySession('s1').map((u) => u.reply.content)).toEqual(['reply k1']);
    expect(result.failed).toEqual([{ path: bad, since: atMs(since), attempts: 1 }]);
    expect(result).toMatchObject({ turns: 1, sessions: 1 });
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/s-bad.*EPERM/));
  });

  it('units saved by an earlier run that did not finish do not hide the turns around them', async () => {
    // The earlier run started at T0 and could not read this session; it kept running for a while and a live
    // Stop created a unit; then the server was down again until STARTED.
    const T0 = STARTED - 2 * 3_600_000;
    const f = file('s1');
    const p = parsed([
      turn('k1', 150), // ended T0 - 30 min, offline
      turn('k2', 140), // ended T0 - 20 min, offline
      { ...turn('k3', 0), start: atMs(T0 + 58 * 60_000), end: atMs(T0 + 59 * 60_000) }, // live Stop below
      turn('k4', 10), // ended after the earlier run stopped, offline
    ]);
    const { store, deps } = setup(parseFrom({ [f]: p }));
    const live = unit('live', atMs(T0 + 60 * 60_000), { status: 'open' });
    store.save(live);

    const result = await reconcile([candidate('s1', [{ path: f, sinceMs: WINDOW }])], deps);

    expect(recovered(store).map((u) => [u.reply.content, u.status])).toEqual([
      ['reply k1', 'stale'],
      ['reply k2', 'stale'],
      ['reply k4', 'open'],
    ]);
    expect(store.get('live')!.status).toBe('stale');
    expect(store.get('live')!.reply).toEqual(live.reply);
    expect(result.turns).toBe(3);
  });

  it('a file that fails a fifth time is given up and the session recovers from the readable copies', async () => {
    const bad = file('bad');
    const good = file('good');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { store, deps } = setup(parseFrom({ [bad]: new Error('EBUSY: busy'), [good]: parsed([turn('k1', 10)]) }));

    const result = await reconcile([candidate('s1', [{ path: bad, sinceMs: WINDOW, attempts: 4 }, good])], deps);

    expect(result.failed).toEqual([]);
    expect(store.listBySession('s1').map((u) => u.reply.content)).toEqual(['reply k1']);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/giving up.*bad\.jsonl/i));
  });

  it('a turn that looks ended but is still in its grace is retried on the next start', async () => {
    const sid = '11111111-2222-3333-4444-666666666666';
    const f = file(sid);
    const rec = (o: Record<string, unknown>) => JSON.stringify({ sessionId: sid, cwd: dir, ...o });
    fs.writeFileSync(
      f,
      [
        rec({ type: 'user', timestamp: ago(30), message: { role: 'user', content: 'first' } }),
        rec({ type: 'assistant', timestamp: ago(29), uuid: 'a1', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'one' }] } }),
        rec({ type: 'system', subtype: 'stop_hook_summary', timestamp: ago(28.9) }),
        rec({ type: 'user', timestamp: ago(5), message: { role: 'user', content: 'second' } }),
        rec({ type: 'assistant', timestamp: ago(2), uuid: 'a2', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'two' }] } }),
      ].join('\n') + '\n',
    );
    const { store, deps } = setup(undefined as never);
    delete deps.parse;
    const first = await reconcile([candidate(sid, [f])], deps);
    expect(store.listBySession(sid).map((u) => u.reply.content)).toEqual(['one']);
    expect(first.failed).toEqual([{ path: f, since: ago(5) }]);

    // Next start, an hour later, with no Stop in between: only the retry entry lists the file.
    const later = STARTED + 3_600_000;
    const e = first.failed[0];
    const second = await reconcile([candidate(sid, [{ path: e.path, sinceMs: Date.parse(e.since) }])], {
      ...deps,
      startedAtMs: later,
      nowMs: later,
    });

    expect(store.listBySession(sid).map((u) => [u.reply.content, u.status])).toEqual([
      ['one', 'stale'],
      ['two', 'open'],
    ]);
    expect(second.failed).toEqual([]);
  });

  it('a turn retried for its grace is not duplicated when its Stop arrived live', async () => {
    const sid = '11111111-2222-3333-4444-777777777777';
    const f = file(sid);
    const rec = (o: Record<string, unknown>) => JSON.stringify({ sessionId: sid, cwd: dir, ...o });
    fs.writeFileSync(
      f,
      [
        rec({ type: 'user', timestamp: ago(30), message: { role: 'user', content: 'first' } }),
        rec({ type: 'assistant', timestamp: ago(29), uuid: 'a1', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'one' }] } }),
        rec({ type: 'system', subtype: 'stop_hook_summary', timestamp: ago(28.9) }),
        rec({ type: 'user', timestamp: ago(5), message: { role: 'user', content: 'second' } }),
        rec({ type: 'assistant', timestamp: ago(2), uuid: 'a2', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'two' }] } }),
      ].join('\n') + '\n',
    );
    const { store, deps } = setup(undefined as never);
    delete deps.parse;
    const first = await reconcile([candidate(sid, [f])], deps);
    expect(first.failed).toHaveLength(1);
    // The Stop hook ran right after startup.
    store.save(unit('live', atMs(STARTED + 10_000), { sessionId: sid, status: 'open' }));

    const later = STARTED + 3_600_000;
    const e = first.failed[0];
    await reconcile([candidate(sid, [{ path: e.path, sinceMs: Date.parse(e.since) }])], {
      ...deps,
      startedAtMs: later,
      nowMs: later,
    });

    expect(store.listBySession(sid).map((u) => u.reply.content)).toEqual(['one', 'live live']);
  });

  it('a turn without any cwd is skipped', async () => {
    const f = file('s1');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { store, deps } = setup(parseFrom({ [f]: parsed([turn('k1', 20, { cwd: undefined }), turn('k2', 10)], { cwd: undefined }) }));

    const result = await reconcile([candidate('s1', [f])], deps);

    expect(store.listBySession('s1').map((u) => u.reply.content)).toEqual(['reply k2']);
    expect(warn).toHaveBeenCalledOnce();
    expect(result.turns).toBe(1);
  });

  it('a turn without its own cwd uses the transcript or an existing unit', async () => {
    const a = file('a');
    const b = file('b');
    const { store, deps } = setup(
      parseFrom({
        [a]: parsed([turn('k1', 20, { cwd: undefined })], { cwd: '/from-file' }),
        [b]: parsed([turn('k2', 20, { cwd: undefined })], { cwd: undefined }),
      }),
    );
    store.save(unit('old', ago(50), { sessionId: 's2', cwd: '/from-unit' }));

    await reconcile([candidate('s1', [a]), candidate('s2', [b])], deps);

    expect(store.listBySession('s1').map((u) => u.cwd)).toEqual(['/from-file']);
    expect(recovered(store, 's2').map((u) => u.cwd)).toEqual(['/from-unit']);
  });

  it('recovers turns from a real Claude transcript', async () => {
    const f = file('11111111-2222-3333-4444-555555555555');
    const sid = '11111111-2222-3333-4444-555555555555';
    const rec = (o: Record<string, unknown>) => JSON.stringify({ sessionId: sid, cwd: dir, ...o });
    const lines = [
      rec({ type: 'user', timestamp: ago(30), message: { role: 'user', content: 'first' } }),
      rec({ type: 'assistant', timestamp: ago(29), uuid: 'a1', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: '# One\n\nfirst reply' }] } }),
      rec({ type: 'system', subtype: 'stop_hook_summary', timestamp: ago(28.9) }),
      rec({ type: 'user', timestamp: ago(20), message: { role: 'user', content: 'second' } }),
      rec({ type: 'assistant', timestamp: ago(19), uuid: 'a2', message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'second reply' }] } }),
      rec({ type: 'system', subtype: 'stop_hook_summary', timestamp: ago(18.9) }),
    ];
    fs.writeFileSync(f, `${lines.join('\n')}\n`);
    const { store, events, deps } = setup(undefined as never);
    delete deps.parse;

    const result = await reconcile([candidate(sid, [f])], deps);

    const units = store.listBySession(sid);
    expect(units.map((u) => [u.reply.content, u.createdAt, u.status])).toEqual([
      ['# One\n\nfirst reply', ago(29), 'stale'],
      ['second reply', ago(19), 'open'],
    ]);
    expect(units.map((u) => u.prompts)).toEqual([[{ text: 'first', at: ago(30) }], [{ text: 'second', at: ago(20) }]]);
    expect(units.every((u) => u.cwd === dir && u.transcriptPath === f && u.origin === 'recovered')).toBe(true);
    expect(events.filter((e) => e.type === 'unit.created')).toHaveLength(2);
    expect(result).toEqual({ turns: 2, sessions: 1, failed: [], excludedSources: {}, open: [] });
  });
});

describe('reconcile: sessions with partial history (#32)', () => {
  /** A unit saved by a live Stop: created a few seconds after its turn's final reply, with that reply. */
  const hookUnit = (id: string, t: ParsedTurn, extra: Partial<ReviewUnit> = {}) =>
    unit(id, atMs(Date.parse(t.end) + 3_000), { reply: { id: `${id}-reply`, kind: 'reply', content: t.reply, blocks: [] }, ...extra });

  it('recovers turns older than the captured ones after an upgrade, as stale units', async () => {
    const f = file('s1');
    const [a, b, c, d] = [turn('a', 60), turn('b', 50), turn('c', 30), turn('d', 20)];
    const prompts = [
      { text: 'pa', at: ago(61) },
      { text: 'pb', at: ago(51) },
      { text: 'pc', at: ago(31) },
      { text: 'pd', at: ago(21) },
    ];
    const { store, events, abortThreadRuns, deps } = setup(parseFrom({ [f]: parsed([a, b, c, d], { prompts }) }));
    const uc = hookUnit('uc', c);
    const ud = hookUnit('ud', d, { status: 'open', threads: [thread('t1', 'answering')] });
    store.save(uc);
    store.save(ud);

    const result = await reconcile([candidate('s1', [f])], deps);

    expect(recovered(store).map((u) => [u.reply.content, u.status, u.createdAt])).toEqual([
      ['reply a', 'stale', ago(60)],
      ['reply b', 'stale', ago(50)],
    ]);
    // Older turns never become the session's open unit, and the captured ones are left as they were.
    expect(store.get('uc')).toEqual(uc);
    expect(store.get('ud')).toEqual(ud);
    expect(abortThreadRuns).not.toHaveBeenCalled();
    expect(events.every((e) => e.type === 'unit.created')).toBe(true);
    expect(recovered(store).map((u) => u.prompts)).toEqual([[prompts[0]], [prompts[1]]]);
    // Only the open recovered unit gets file contents: none here.
    expect(store.listBySession('s1').map((u) => u.id).slice(-2)).toEqual(['uc', 'ud']);
    expect(result.turns).toBe(2);
  });

  it('fills a gap between captured turns', async () => {
    const f = file('s1');
    const [a, b, c] = [turn('a', 60), turn('b', 50), turn('c', 30)];
    const { store, deps } = setup(parseFrom({ [f]: parsed([a, b, c]) }));
    store.save(hookUnit('ua', a));
    store.save(hookUnit('uc', c, { status: 'open' }));

    await reconcile([candidate('s1', [f])], deps);

    expect(recovered(store).map((u) => [u.reply.content, u.status])).toEqual([['reply b', 'stale']]);
    expect(store.get('uc')!.status).toBe('open');
  });

  it('a gap plus newer offline turns: only the newest recovered turn becomes open', async () => {
    const f = file('s1');
    const [a, b, c, d] = [turn('a', 60), turn('b', 50), turn('c', 30), turn('d', 20)];
    const { store, deps } = setup(parseFrom({ [f]: parsed([a, b, c, d]) }));
    store.save(hookUnit('ua', a));
    store.save(hookUnit('uc', c, { status: 'open' }));

    await reconcile([candidate('s1', [f])], deps);

    expect(recovered(store).map((u) => [u.reply.content, u.status])).toEqual([
      ['reply b', 'stale'],
      ['reply d', 'open'],
    ]);
    expect(store.get('uc')!.status).toBe('stale');
  });

  it('running again after the backfill creates nothing new', async () => {
    const f = file('s1');
    const [a, b, c, d] = [turn('a', 60), turn('b', 50), turn('c', 30), turn('d', 20)];
    const { store, deps } = setup(parseFrom({ [f]: parsed([a, b, c, d]) }));
    store.save(hookUnit('ua', a));
    store.save(hookUnit('uc', c, { status: 'open' }));

    await reconcile([candidate('s1', [f])], deps);
    const first = store.listBySession('s1');
    const again = await reconcile([candidate('s1', [f])], deps);

    expect(again.turns).toBe(0);
    expect(store.listBySession('s1')).toEqual(first);
  });

  it('a captured turn whose unit cannot be placed by time is matched by its reply', async () => {
    const f = file('s1');
    const [a, b] = [turn('a', 60), turn('b', 50)];
    // The next prompt started before this Stop was saved, so time alone cannot tell which turn it belongs to.
    const prompts = [{ text: 'next', at: atMs(Date.parse(b.end) + 1_000) }];
    const { store, deps } = setup(parseFrom({ [f]: parsed([a, b], { prompts }) }));
    store.save(unit('ub', atMs(Date.parse(b.end) + 5_000), { reply: { id: 'r', kind: 'reply', content: 'reply b', blocks: [] } }));

    await reconcile([candidate('s1', [f])], deps);

    expect(recovered(store).map((u) => u.reply.content)).toEqual(['reply a']);
  });

  it('one unit with a repeated reply stands for one turn only', async () => {
    const f = file('s1');
    const [a, b, c] = [turn('a', 60, { reply: 'Done.' }), turn('b', 50), turn('c', 40, { reply: 'Done.' })];
    const prompts = [{ text: 'next', at: atMs(Date.parse(c.end) + 1_000) }];
    const { store, deps } = setup(parseFrom({ [f]: parsed([a, b, c], { prompts }) }));
    store.save(unit('ub', atMs(Date.parse(b.end) + 3_000), { reply: { id: 'r', kind: 'reply', content: 'reply b', blocks: [] } }));
    store.save(unit('uc', atMs(Date.parse(c.end) + 5_000), { reply: { id: 'r2', kind: 'reply', content: 'Done.', blocks: [] } }));

    await reconcile([candidate('s1', [f])], deps);

    expect(recovered(store).map((u) => [u.reply.content, u.createdAt])).toEqual([['Done.', ago(60)]]);
  });

  it('turns that ended before the window are left alone', async () => {
    const f = file('s1');
    const [a, b] = [turn('a', 60), turn('b', 30)];
    const { store, deps } = setup(parseFrom({ [f]: parsed([a, b]) }));
    store.save(hookUnit('ub', b, { status: 'open' }));

    await reconcile([candidate('s1', [{ path: f, sinceMs: STARTED - 40 * 60_000 }])], deps);

    expect(recovered(store)).toEqual([]);
  });
});

describe('reconcile: turns copied into another session (resume, fork)', () => {
  it('a copied turn that the original session already has a unit for is not recovered again', async () => {
    const parent = file('parent');
    const child = file('child');
    const k1 = turn('k1', 60);
    const { store, deps } = setup(parseFrom({ [parent]: parsed([k1]), [child]: parsed([k1, turn('k3', 30)]) }));
    store.save(unit('u1', atMs(Date.parse(k1.end) + 3_000), { sessionId: 'parent', reply: { id: 'r', kind: 'reply', content: 'reply k1', blocks: [] } }));

    await reconcile([candidate('parent', [parent]), candidate('child', [child])], deps);

    expect(recovered(store, 'parent')).toEqual([]);
    expect(recovered(store, 'child').map((u) => u.reply.content)).toEqual(['reply k3']);
  });

  it('a copied turn that no session has a unit for is recovered once, in the session that started first', async () => {
    const parent = file('parent');
    const child = file('child');
    const [k1, k2] = [turn('k1', 60), turn('k2', 50)];
    // The child's copy starts at k2 (a resume after compaction copies only the recent history).
    const { store, deps } = setup(parseFrom({ [parent]: parsed([k1, k2]), [child]: parsed([k2, turn('k3', 30)]) }));

    // The child is listed first: the choice does not depend on the order of the candidates.
    await reconcile([candidate('child', [child]), candidate('parent', [parent])], deps);

    expect(recovered(store, 'parent').map((u) => u.reply.content)).toEqual(['reply k1', 'reply k2']);
    expect(recovered(store, 'child').map((u) => u.reply.content)).toEqual(['reply k3']);
  });

  it('the same key in sessions of different agents is not treated as a copy', async () => {
    const a = file('a');
    const b = file('b');
    const { store, deps } = setup(parseFrom({ [a]: parsed([turn('k1', 60)]), [b]: parsed([turn('k1', 50)]) }));

    await reconcile([candidate('a', [a], 'claude'), candidate('b', [b], 'codex')], deps);

    expect(recovered(store, 'a')).toHaveLength(1);
    expect(recovered(store, 'b')).toHaveLength(1);
  });
});

describe('reconcile: matching by reply', () => {
  it('matches a unit saved a few seconds before the transcript end of its turn', async () => {
    const f = file('s1');
    // Codex can date a turn's end by a record written after its Stop arrived.
    const [a, b] = [turn('a', 60), turn('b', 50)];
    const { store, deps } = setup(parseFrom({ [f]: parsed([a, b]) }));
    store.save(unit('ub', atMs(Date.parse(b.end) - 5_000), { reply: { id: 'r', kind: 'reply', content: 'reply b', blocks: [] } }));

    await reconcile([candidate('s1', [f])], deps);

    expect(recovered(store).map((u) => u.reply.content)).toEqual(['reply a']);
  });
});

describe('reconcile: prompts of turns filled in between captured ones (#41)', () => {
  const hookUnit = (id: string, t: ParsedTurn, extra: Partial<ReviewUnit> = {}) =>
    unit(id, atMs(Date.parse(t.end) + 3_000), { reply: { id: `${id}-reply`, kind: 'reply', content: t.reply, blocks: [] }, ...extra });
  const names = ['a', 'b', 'c', 'd', 'e', 'f'];
  const turns = names.map((n, i) => turn(n, 60 - i * 10, { start: ago(60 - i * 10 + 2) }));
  const prompts = names.map((n, i) => ({ text: `Question ${n}`, at: ago(60 - i * 10 + 1) }));

  it('takes the recovered turns\u2019 prompts off the captured unit after them', async () => {
    const f = file('s1');
    const { store, events, deps } = setup(parseFrom({ [f]: parsed(turns, { prompts }) }));
    const ua = hookUnit('ua', turns[0], { prompts: [prompts[0]] });
    // Saved by a live Stop while b-e had no unit: their questions went to f as well.
    const uf = hookUnit('uf', turns[5], {
      status: 'open',
      prompts: prompts.slice(1),
      promptsOmitted: 2,
      threads: [thread('t1', 'awaiting')],
    });
    store.save(ua);
    store.save(uf);

    const result = await reconcile([candidate('s1', [f], 'codex')], deps);

    expect(result.turns).toBe(4);
    const units = store.listBySession('s1');
    expect(units.map((u) => u.prompts?.map((p) => p.text))).toEqual(names.map((n) => [`Question ${n}`]));
    const after = store.get('uf')!;
    expect(after).toEqual({ ...uf, prompts: [prompts[5]], promptsOmitted: undefined });
    expect('promptsOmitted' in after).toBe(false);
    expect(store.get('ua')).toEqual(ua);
    expect(events.filter((e) => e.type === 'unit.updated')).toEqual([{ type: 'unit.updated', unitId: 'uf', sessionId: 's1' }]);

    // Running again changes nothing.
    const before = store.listBySession('s1');
    const again = await reconcile([candidate('s1', [f], 'codex')], deps);
    expect(again.turns).toBe(0);
    expect(store.listBySession('s1')).toEqual(before);
  });

  it('recounts the left-out prompts when only they belonged to the recovered turns', async () => {
    const f = file('s1');
    const [a, b] = [turn('a', 60), turn('b', 50, { start: ago(58) })];
    // b's own turn has six prompts: five are kept, one is left out; a's question was counted as left out too.
    const own = [57, 56, 55, 54, 53, 52].map((m, i) => ({ text: `b${i}`, at: ago(m) }));
    const prompts = [{ text: 'pa', at: ago(61) }, ...own];
    const { store, deps } = setup(parseFrom({ [f]: parsed([a, b], { prompts }) }));
    const ub = hookUnit('ub', b, { status: 'open', prompts: own.slice(1), promptsOmitted: 2 });
    store.save(ub);

    await reconcile([candidate('s1', [f])], deps);

    expect(recovered(store).map((u) => u.prompts)).toEqual([[prompts[0]]]);
    expect(store.get('ub')).toEqual({ ...ub, promptsOmitted: 1 });
  });

  it('a captured unit whose prompts are all its own is left alone, and one without prompts is left to the backfill', async () => {
    const f = file('s1');
    const { store, deps } = setup(parseFrom({ [f]: parsed(turns.slice(0, 3), { prompts: prompts.slice(0, 3) }) }));
    const ua = hookUnit('ua', turns[0], { prompts: undefined });
    const uc = hookUnit('uc', turns[2], { prompts: [prompts[2]], status: 'open' });
    store.save(ua);
    store.save(uc);

    await reconcile([candidate('s1', [f])], deps);

    expect(recovered(store).map((u) => u.prompts)).toEqual([[prompts[1]]]);
    expect(store.get('uc')).toEqual(uc);
    expect(store.get('ua')).toEqual(ua);
  });

  it('puts right a unit an earlier version left with the recovered turns\u2019 prompts, with nothing to recover', async () => {
    // b-e were recovered by a version that did not take their prompts off f.
    const f = file('s1');
    const { store, events, deps } = setup(parseFrom({ [f]: parsed(turns, { prompts }) }));
    store.save(hookUnit('ua', turns[0], { prompts: [prompts[0]] }));
    for (const i of [1, 2, 3, 4]) {
      store.save(unit(`r${i}`, turns[i].end, { origin: 'recovered', prompts: [prompts[i]], reply: { id: `r${i}-r`, kind: 'reply', content: turns[i].reply, blocks: [] } }));
    }
    const uf = hookUnit('uf', turns[5], { status: 'open', prompts: prompts.slice(1), promptsOmitted: 1 });
    store.save(uf);

    for (const agent of ['claude', 'codex'] as const) {
      const result = await reconcile([candidate('s1', [f], agent)], deps);
      expect(result.turns).toBe(0);
      expect(store.get('uf')).toEqual({ ...uf, prompts: [prompts[5]], promptsOmitted: undefined });
    }
    expect(events.filter((e) => e.type === 'unit.updated')).toEqual([{ type: 'unit.updated', unitId: 'uf', sessionId: 's1' }]);
  });

  it('a run that failed before taking the prompts off is finished by the next one', async () => {
    const f = file('s1');
    const { store, deps } = setup(parseFrom({ [f]: parsed(turns, { prompts }) }));
    store.save(hookUnit('ua', turns[0], { prompts: [prompts[0]] }));
    store.save(hookUnit('uf', turns[5], { status: 'open', prompts: prompts.slice(1) }));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const save = store.save.bind(store);
    let fail = true;
    vi.spyOn(store, 'save').mockImplementation((u: ReviewUnit) => {
      if (u.id === 'uf' && fail) {
        fail = false;
        throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
      }
      save(u);
    });

    const first = await reconcile([candidate('s1', [f])], deps);
    expect(first.turns).toBe(4);
    expect(first.failed.map((r) => r.path)).toEqual([f]);
    expect(store.get('uf')!.prompts).toEqual(prompts.slice(1));

    const second = await reconcile([candidate('s1', [f])], deps);
    expect(second.turns).toBe(0);
    expect(second.failed).toEqual([]);
    expect(store.get('uf')!.prompts).toEqual([prompts[5]]);
  });

  it('fills several gaps at once and trims each captured unit after one', async () => {
    // a, c and f captured; b, d and e missed.
    const f = file('s1');
    const { store, deps } = setup(parseFrom({ [f]: parsed(turns, { prompts }) }));
    store.save(hookUnit('ua', turns[0], { prompts: [prompts[0]] }));
    store.save(hookUnit('uc', turns[2], { prompts: prompts.slice(1, 3) }));
    store.save(hookUnit('uf', turns[5], { status: 'open', prompts: prompts.slice(3) }));

    const result = await reconcile([candidate('s1', [f], 'codex')], deps);

    expect(result.turns).toBe(3);
    expect(store.listBySession('s1').map((u) => [u.reply.content, u.prompts?.map((p) => p.text)])).toEqual(
      names.map((n) => [`reply ${n}`, [`Question ${n}`]]),
    );
  });

  it('a gap at the start of the session: the first captured unit keeps only its own question', async () => {
    const f = file('s1');
    const { store, deps } = setup(parseFrom({ [f]: parsed(turns.slice(0, 2), { prompts: prompts.slice(0, 2) }) }));
    // Saved when the session had no unit: its window had no start.
    store.save(hookUnit('ub', turns[1], { status: 'open', prompts: prompts.slice(0, 2) }));

    await reconcile([candidate('s1', [f])], deps);

    expect(store.listBySession('s1').map((u) => [u.id === 'ub' ? 'ub' : 'recovered', u.prompts?.map((p) => p.text)])).toEqual([
      ['recovered', ['Question a']],
      ['ub', ['Question b']],
    ]);
  });

  it('a prompt at the very end of the turn before belongs to that turn; one a millisecond later is kept', async () => {
    const f = file('s1');
    const [a, b] = [turn('a', 60), turn('b', 50)];
    const atEnd = { text: 'typed as a ended', at: a.end };
    const justAfter = { text: 'typed just after', at: atMs(Date.parse(a.end) + 1) };
    const own = { text: 'b own', at: ago(51) };
    const { store, deps } = setup(parseFrom({ [f]: parsed([a, b], { prompts: [atEnd, justAfter, own] }) }));
    // a has no unit and ended before the window, so only its end bounds b's window.
    store.save(unit('ub', atMs(Date.parse(b.end) + 3_000), { status: 'open', prompts: [atEnd, justAfter, own], reply: { id: 'rb', kind: 'reply', content: 'reply b', blocks: [] } }));

    const result = await reconcile([candidate('s1', [{ path: f, sinceMs: Date.parse(a.end) + 1 }])], deps);

    expect(result.turns).toBe(0);
    expect(store.get('ub')!.prompts).toEqual([justAfter, own]);
  });

  it('a resumed session\u2019s first unit drops the questions of the turns it copied from the parent', async () => {
    const parentFile = file('parent');
    const childFile = file('child');
    const k1 = turn('k1', 60);
    const k2 = turn('k2', 30);
    const q1 = { text: 'parent question', at: ago(61) };
    const q2 = { text: 'child question', at: ago(31) };
    const { store, deps } = setup(
      parseFrom({ [parentFile]: parsed([k1], { prompts: [q1] }), [childFile]: parsed([k1, k2], { prompts: [q1, q2] }) }),
    );
    store.save(unit('p1', atMs(Date.parse(k1.end) + 3_000), { sessionId: 'parent', prompts: [q1], reply: { id: 'r', kind: 'reply', content: 'reply k1', blocks: [] } }));
    // The resumed session's first Stop had no unit before it: every prompt of the file was in its window.
    store.save(unit('c2', atMs(Date.parse(k2.end) + 3_000), { sessionId: 'child', status: 'open', prompts: [q1, q2], reply: { id: 'r2', kind: 'reply', content: 'reply k2', blocks: [] } }));

    const result = await reconcile([candidate('parent', [parentFile]), candidate('child', [childFile])], deps);

    expect(result.turns).toBe(0);
    expect(store.get('c2')!.prompts).toEqual([q2]);
    expect(store.get('p1')!.prompts).toEqual([q1]);
  });

  it('a recovered turn never gets the prompts of an earlier turn that has no unit', async () => {
    // b ended before the window: it is not recovered, but its question is still not c's.
    const f = file('s1');
    const { store, deps } = setup(parseFrom({ [f]: parsed(turns.slice(0, 4), { prompts: prompts.slice(0, 4) }) }));
    store.save(hookUnit('ua', turns[0], { prompts: [prompts[0]] }));
    store.save(hookUnit('ud', turns[3], { prompts: [prompts[3]], status: 'open' }));

    await reconcile([candidate('s1', [{ path: f, sinceMs: Date.parse(turns[1].end) + 1_000 }])], deps);

    expect(recovered(store).map((u) => [u.reply.content, u.prompts])).toEqual([['reply c', [prompts[2]]]]);
  });
});
