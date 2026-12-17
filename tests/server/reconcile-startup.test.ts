import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ActivityTracker } from '../../src/server/activity.js';
import { EventBus } from '../../src/server/events.js';
import { UnitStore } from '../../src/server/store.js';
import { SessionQueue } from '../../src/server/session-queue.js';
import { runStartupRecovery, type StartupDeps } from '../../src/server/reconcile/startup.js';
import { readReconcileState, STATE_VERSION, writeReconcileState } from '../../src/server/reconcile/state.js';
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
    // The run is marked as unfinished, so the next start keeps treating later units as live.
    expect(readReconcileState().pending).toEqual({ startedAt: new Date(startedAtMs).toISOString() });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('boom'));
    expect(logs).toEqual([]);
    activity.close();
  });
  const unitAt = (id: string, sid: string, at: string, extra: Partial<ReviewUnit> = {}) =>
    ({
      id, agent: 'claude', sessionId: sid, cwd: '/work', createdAt: at,
      reply: { id: `${id}-r`, kind: 'reply', content: `live ${id}`, blocks: [] }, files: [], threads: [], status: 'open', warnings: [],
      ...extra,
    }) as ReviewUnit;
  const turnLines = (sid: string, name: string, endMin: number) => [
    userRec(sid, `${name} question`, ago(endMin + 1)),
    assistantRec(sid, `${name} answer`, ago(endMin), 'end_turn'),
    stopRec(sid, ago(endMin - 0.1)),
  ];

  it('after an upgrade, recovers earlier turns of a session whose later turns were captured', async () => {
    // State written by a version without the per-turn check: a recent lastSeenAt and no version.
    const sid = '55555555-5555-4555-8555-555555555555';
    const f = writeTranscript('proj', sid, [
      ...turnLines(sid, 'a', 3 * 24 * 60),
      ...turnLines(sid, 'b', 2 * 24 * 60),
      ...turnLines(sid, 'c', 60),
      ...turnLines(sid, 'd', 30),
    ]);
    writeReconcileState({ lastSeenAt: ago(10), retry: [] });
    const { store, activity, files, deps } = setup();
    files.set(sid, f);
    store.save(unitAt('uc', sid, ago(59.9), { status: 'stale', reply: { id: 'rc', kind: 'reply', content: 'c answer', blocks: [] } }));
    store.save(unitAt('ud', sid, ago(29.9), { reply: { id: 'rd', kind: 'reply', content: 'd answer', blocks: [] } }));
    stops.push((await runStartupRecovery(deps)).stopHeartbeat);
    expect(store.listBySession(sid).map((u) => [u.reply.content, u.status])).toEqual([
      ['a answer', 'stale'],
      ['b answer', 'stale'],
      ['c answer', 'stale'],
      ['d answer', 'open'],
    ]);
    expect(readReconcileState().version).toBe(STATE_VERSION);

    // The next start is incremental again and finds nothing new.
    const next = setup();
    next.files.set(sid, f);
    stops.push((await runStartupRecovery(next.deps)).stopHeartbeat);
    expect(next.logs[0]).toMatch(/^Recovered 0 turns/);
    expect(next.store.listBySession(sid)).toHaveLength(4);
    activity.close();
    next.activity.close();
  });

  it('a retried file recovers its turns without duplicating a live unit', async () => {
    // The earlier run started 120 min ago and could not read this file; a live Stop created a unit 60 min ago.
    const sid = '33333333-3333-4333-8333-333333333333';
    const f = writeTranscript('proj', sid, [...turnLines(sid, 'a', 150), ...turnLines(sid, 'b', 140), ...turnLines(sid, 'c', 61)]);
    writeReconcileState({ version: STATE_VERSION, lastSeenAt: ago(30), retry: [{ path: f, since: ago(180), attempts: 1 }] });
    const { store, activity, deps } = setup();
    store.save(unitAt('live', sid, ago(60)));
    stops.push((await runStartupRecovery(deps)).stopHeartbeat);
    expect(store.listBySession(sid).map((u) => u.reply.content)).toEqual(['a answer', 'b answer', 'live live']);
    expect(readReconcileState().retry).toEqual([]);
    activity.close();
  });

  it('after an unfinished run, units saved since it started count as live', async () => {
    const sid = '44444444-4444-4444-8444-444444444444';
    const f = writeTranscript('proj', sid, [
      ...turnLines(sid, 'a', 150),
      ...turnLines(sid, 'b', 140),
      ...turnLines(sid, 'c', 90),
      ...turnLines(sid, 'd', 10),
    ]);
    // The previous run started 120 min ago and never finished reconcile; the server ran on for a while.
    writeReconcileState({ version: STATE_VERSION, lastSeenAt: ago(180), retry: [], pending: { startedAt: ago(120) } });
    const { store, activity, files, deps } = setup();
    files.set(sid, f);
    store.save(unitAt('live', sid, ago(89.9)));
    stops.push((await runStartupRecovery(deps)).stopHeartbeat);
    expect(store.listBySession(sid).map((u) => u.reply.content)).toEqual(['a answer', 'b answer', 'live live', 'd answer']);
    // A finished run clears the mark.
    expect(readReconcileState().pending).toBeUndefined();
    expect(readReconcileState().lastSeenAt).toBeTruthy();
    activity.close();
  });

  it('an unfinished run keeps the earliest mark and widens the window to it', async () => {
    writeReconcileState({ version: STATE_VERSION, lastSeenAt: ago(60), retry: [], pending: { startedAt: ago(120) } });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { activity, logs, deps } = setup({
      reconcileFn: async () => {
        throw new Error('again');
      },
    });
    stops.push((await runStartupRecovery(deps)).stopHeartbeat);
    expect(readReconcileState().pending).toEqual({ startedAt: ago(120) });
    expect(logs).toEqual([]);

    const ok = setup({ reconcileFn: async () => ({ turns: 0, sessions: 0, failed: [], excludedSources: {}, open: [] }) });
    stops.push((await runStartupRecovery(ok.deps)).stopHeartbeat);
    expect(ok.logs[0]).toContain(`(since ${ago(125)})`);
    expect(readReconcileState().pending).toBeUndefined();
    activity.close();
    ok.activity.close();
  });
});
