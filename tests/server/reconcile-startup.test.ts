import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ActivityTracker } from '../../src/server/activity.js';
import { EventBus } from '../../src/server/events.js';
import { UnitStore } from '../../src/server/store.js';
import { SessionQueue } from '../../src/server/session-queue.js';
import { runStartupRecovery, type StartupDeps } from '../../src/server/reconcile/startup.js';
import { readReconcileState } from '../../src/server/reconcile/state.js';
import type { ReviewUnit } from '../../src/shared/types.js';

const MIN = 60_000;
let root: string;
let claudeHome: string;
let codexHome: string;
let startedAtMs: number;
const stops: (() => void)[] = [];

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-startup-'));
  claudeHome = path.join(root, 'claude');
  codexHome = path.join(root, 'codex');
  fs.mkdirSync(path.join(claudeHome, 'projects'), { recursive: true });
  fs.mkdirSync(codexHome, { recursive: true });
  startedAtMs = Date.now();
  fs.rmSync(path.join(process.env.AGENT_CONSOLE_HOME!, 'reconcile.json'), { force: true });
});

afterEach(() => {
  while (stops.length) stops.pop()!();
  fs.rmSync(root, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const ago = (min: number) => new Date(startedAtMs - min * MIN).toISOString();
const line = (o: unknown) => JSON.stringify(o);
const base = (sessionId: string, at: string) => ({ sessionId, cwd: '/work', timestamp: at });
const userRec = (sid: string, text: string, at: string) => line({ ...base(sid, at), type: 'user', message: { role: 'user', content: text } });
const assistantRec = (sid: string, text: string, at: string, stop: string) =>
  line({ ...base(sid, at), type: 'assistant', uuid: `${sid}-${at}`, message: { role: 'assistant', stop_reason: stop, content: [{ type: 'text', text }] } });
const stopRec = (sid: string, at: string) => line({ ...base(sid, at), type: 'system', subtype: 'stop_hook_summary' });

function writeTranscript(project: string, sid: string, lines: string[]): string {
  const dir = path.join(claudeHome, 'projects', project);
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${sid}.jsonl`);
  fs.writeFileSync(f, lines.join('\n') + '\n');
  return f;
}

function setup(over: Partial<StartupDeps> = {}) {
  const store = new UnitStore();
  const bus = new EventBus();
  const activity = new ActivityTracker(bus);
  const files = new Map<string, string>();
  const logs: string[] = [];
  const deps: StartupDeps = {
    store, bus, queue: new SessionQueue(), activity, claudeHome, codexHome, startedAtMs,
    locate: (_agent, sid) => files.get(sid),
    log: (s) => logs.push(s),
    ...over,
  };
  return { store, activity, files, logs, deps };
}

describe('runStartupRecovery', () => {
  it('recreates a finished turn, marks the running one as responding, writes the heartbeat and logs', async () => {
    const sid = '11111111-1111-4111-8111-111111111111';
    const f = writeTranscript('proj', sid, [
      userRec(sid, 'first question', ago(30)),
      assistantRec(sid, 'first answer', ago(29), 'end_turn'),
      stopRec(sid, ago(29)),
      userRec(sid, 'second question', ago(1)),
      assistantRec(sid, 'working', ago(0.5), 'tool_use'),
    ]);
    const { store, activity, files, logs, deps } = setup();
    files.set(sid, f);
    const { stopHeartbeat } = await runStartupRecovery(deps);
    stops.push(stopHeartbeat);
    expect(store.listBySession(sid)).toHaveLength(1);
    expect(store.listBySession(sid)[0]).toMatchObject({ origin: 'recovered' });
    expect(activity.list().map((a) => a.sessionId)).toEqual([sid]);
    expect(readReconcileState().lastSeenAt).toBeTruthy();
    expect(logs[0]).toMatch(/^Recovered 1 turns in 1 sessions from transcripts \(since \d{4}-.*Z\)\.$/);
    activity.close();
  });

  it('logs skipped non-interactive Codex sources only when there are some', async () => {
    const { activity, logs, deps } = setup({
      reconcileFn: async () => ({ turns: 0, sessions: 0, failed: [], excludedSources: { exec: 2, mcp: 1 }, open: [] }),
    });
    stops.push((await runStartupRecovery(deps)).stopHeartbeat);
    expect(logs).toEqual([expect.stringContaining('Recovered 0 turns in 0 sessions'), 'Skipped non-interactive Codex sessions: exec=2, mcp=1.']);
    activity.close();
  });

  it('a failing reconcile still runs the later steps but writes no heartbeat', async () => {
    const sid = '22222222-2222-4222-8222-222222222222';
    const f = writeTranscript('proj', sid, [
      userRec(sid, 'old question', ago(20)),
      assistantRec(sid, 'old answer', ago(19), 'end_turn'),
      stopRec(sid, ago(19)),
    ]);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { store, activity, files, logs, deps } = setup({
      reconcileFn: async () => {
        throw new Error('boom');
      },
    });
    files.set(sid, f);
    store.save({
      id: 'u1', agent: 'claude', sessionId: sid, cwd: '/work', createdAt: ago(19),
      reply: { id: 'r1', kind: 'reply', content: 'old answer', blocks: [] }, files: [], threads: [], status: 'open', warnings: [],
    } as ReviewUnit);
    stops.push((await runStartupRecovery(deps)).stopHeartbeat);
    await vi.waitFor(() => expect(store.get('u1')?.prompts).toBeDefined());
    expect(readReconcileState().lastSeenAt).toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('boom'));
    expect(logs).toEqual([]);
    activity.close();
  });

  it('keeps the event loop responsive during startup recovery', { timeout: 180_000 }, async () => {
    const filler = 'The quick brown fox jumps over the lazy dog. '.repeat(40);
    const fixtureStart = startedAtMs - 6 * 3600_000;
    for (let i = 0; i < 300; i++) fs.mkdirSync(path.join(claudeHome, 'projects', `-work-project-${i}`), { recursive: true });
    for (let n = 0; n < 20; n++) {
      const sid = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
      const out: string[] = [];
      let size = 0;
      let t = fixtureStart;
      const push = (s: string) => {
        out.push(s);
        size += s.length + 1;
      };
      while (size < 5 * 1024 * 1024) {
        const at = () => new Date((t += 1000)).toISOString();
        push(userRec(sid, `question ${out.length} ${filler}`, at()));
        for (let k = 0; k < 8; k++) push(assistantRec(sid, `step ${k} ${filler}`, at(), 'tool_use'));
        push(assistantRec(sid, `answer ${filler}`, at(), 'end_turn'));
        push(stopRec(sid, at()));
      }
      writeTranscript(`-work-project-${n}`, sid, out);
    }
    const { activity, deps } = setup();
    let max = 0;
    let last = performance.now();
    const timer = setInterval(() => {
      const t = performance.now();
      max = Math.max(max, t - last);
      last = t;
    }, 10);
    last = performance.now();
    const result = await runStartupRecovery(deps);
    clearInterval(timer);
    stops.push(result.stopHeartbeat);
    process.stderr.write(`max event-loop gap: ${max.toFixed(0)} ms\n`);
    expect(max).toBeLessThan(500);
    activity.close();
  });
});
