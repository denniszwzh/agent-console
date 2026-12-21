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
    expect(readReconcileState().checkedUntil).toBe(new Date(startedAtMs).toISOString());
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

  it('recovers turns a failed live hook left out while the server ran, Claude and Codex', async () => {
    // The last finished run started 3 days ago; the server ran until 10 minutes ago. Live hooks captured a and f
    // but failed for b-e, all of which ended while the server was running.
    const DAY = 24 * 60;
    const sid = '66666666-6666-4666-8666-666666666666';
    const ends = [2 * DAY + 60, 2 * DAY, DAY, 240, 120, 60];
    const names = ['a', 'b', 'c', 'd', 'e', 'f'];
    const f = writeTranscript('proj', sid, names.flatMap((n, i) => turnLines(sid, n, ends[i])));

    const cid = '77777777-7777-4777-8777-777777777777';
    const ev = (at: string, payload: Record<string, unknown>) => line({ timestamp: at, type: 'event_msg', payload });
    const item = (at: string, payload: Record<string, unknown>) => line({ timestamp: at, type: 'response_item', payload });
    const codexLines = [line({ timestamp: ago(3 * DAY), type: 'session_meta', payload: { id: cid, source: 'cli', cwd: '/codex' } })];
    names.forEach((n, i) => {
      const end = ends[i];
      codexLines.push(
        ev(ago(end + 1), { type: 'task_started', turn_id: `t-${n}` }),
        item(ago(end + 0.9), { type: 'message', role: 'user', content: [{ type: 'input_text', text: `${n} question` }] }),
        item(ago(end), { type: 'message', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: `${n} answer` }] }),
        ev(ago(end - 0.05), { type: 'task_complete', turn_id: `t-${n}`, last_agent_message: `${n} answer` }),
      );
    });
    const dir = path.join(codexHome, 'sessions', '2026', '12', '15');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `rollout-2026-12-15T00-00-00-${cid}.jsonl`), codexLines.join('\n') + '\n');

    writeReconcileState({ version: STATE_VERSION, lastSeenAt: ago(10), checkedUntil: ago(3 * DAY), retry: [] });
    const { store, activity, files, deps } = setup();
    files.set(sid, f);
    const live = (id: string, s: string, agent: 'claude' | 'codex', n: string, end: number, status: 'open' | 'stale') =>
      unitAt(id, s, ago(end - 0.02), { agent, status, reply: { id: `${id}-r`, kind: 'reply', content: `${n} answer`, blocks: [] } });
    store.save(live('ca', sid, 'claude', 'a', ends[0], 'stale'));
    store.save(live('cf', sid, 'claude', 'f', ends[5], 'open'));
    store.save(live('xa', cid, 'codex', 'a', ends[0], 'stale'));
    store.save(live('xf', cid, 'codex', 'f', ends[5], 'open'));
    stops.push((await runStartupRecovery(deps)).stopHeartbeat);

    for (const s of [sid, cid]) {
      const units = store.listBySession(s);
      expect(units.map((u) => u.reply.content)).toEqual(names.map((n) => `${n} answer`));
      // Filling in older history leaves the latest live unit the open one.
      expect(units.filter((u) => u.status === 'open').map((u) => u.reply.content)).toEqual(['f answer']);
    }

    // The next start checks only from this run on and adds nothing.
    const next = setup();
    next.files.set(sid, f);
    stops.push((await runStartupRecovery(next.deps)).stopHeartbeat);
    expect(next.logs[0]).toMatch(/^Recovered 0 turns/);
    expect(next.logs[0]).toContain(`(since ${new Date(startedAtMs - 5 * MIN).toISOString()})`);
    activity.close();
    next.activity.close();
  });

  it('#40, #41 and #42 together: failed, missed and captured turns of a Claude and a Codex session', async () => {
    // The last finished run started 3 hours ago and the server ran until 5 minutes ago. Turns ended 2 hours ago,
    // more than the heartbeat slack before the server was last seen.
    const at = (min: number) => ago(120 - min);
    const sid = '88888888-8888-4888-8888-888888888888';
    const cid = '99999999-9999-4999-8999-999999999999';
    const prompt = (name: string, min: number) => ({ text: `${name} question`, at: at(min) });

    // Claude: A captured; B failed with an API error after commentary; C missed; D captured (took B-D);
    // E missed; F captured (took E-F).
    const claudeLines: string[] = [];
    const cTurn = (name: string, min: number, failed = false) => {
      claudeLines.push(userRec(sid, `${name} question`, at(min)), assistantRec(sid, `${name} commentary`, at(min + 0.2), 'tool_use'));
      if (failed) {
        claudeLines.push(line({ ...base(sid, at(min + 0.4)), type: 'assistant', isApiErrorMessage: true, message: { role: 'assistant', stop_reason: 'stop_sequence', content: [{ type: 'text', text: 'API Error: 529' }] } }));
        return;
      }
      claudeLines.push(assistantRec(sid, `${name} answer`, at(min + 0.4), 'end_turn'), stopRec(sid, at(min + 0.5)));
    };
    cTurn('A', 0);
    cTurn('B', 1, true);
    cTurn('C', 2);
    cTurn('D', 3);
    cTurn('E', 4);
    cTurn('F', 5);
    const f = writeTranscript('proj', sid, claudeLines);

    // Codex: A captured; B failed with an error; C failed on an error Codex left out of task_complete;
    // D missed; E captured (took B-E).
    const ev = (t: string, payload: Record<string, unknown>) => line({ timestamp: t, type: 'event_msg', payload });
    const item = (t: string, payload: Record<string, unknown>) => line({ timestamp: t, type: 'response_item', payload });
    const say = (t: string, text: string, phase: string) =>
      item(t, { type: 'message', role: 'assistant', phase, content: [{ type: 'output_text', text }] });
    const codexLines = [line({ timestamp: at(-1), type: 'session_meta', payload: { id: cid, source: 'cli', cwd: '/codex' } })];
    const xTurn = (name: string, min: number, end: 'ok' | 'error' | 'no-error-field') => {
      codexLines.push(
        ev(at(min - 0.1), { type: 'task_started', turn_id: `t-${name}` }),
        item(at(min), { type: 'message', role: 'user', content: [{ type: 'input_text', text: `${name} question` }] }),
        say(at(min + 0.2), `${name} commentary`, 'commentary'),
      );
      if (end === 'ok') {
        codexLines.push(say(at(min + 0.4), `${name} answer`, 'final_answer'), ev(at(min + 0.5), { type: 'task_complete', turn_id: `t-${name}`, last_agent_message: `${name} answer` }));
      } else {
        const error = end === 'error' ? { error: { message: 'Usage limit reached', codex_error_info: 'usage_limit_exceeded' } } : {};
        codexLines.push(ev(at(min + 0.5), { type: 'task_complete', turn_id: `t-${name}`, last_agent_message: null, ...error }));
      }
    };
    xTurn('A', 0, 'ok');
    xTurn('B', 1, 'error');
    xTurn('C', 2, 'no-error-field');
    xTurn('D', 3, 'ok');
    xTurn('E', 4, 'ok');
    const dir = path.join(codexHome, 'sessions', '2026', '12', '20');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `rollout-2026-12-20T00-00-00-${cid}.jsonl`), codexLines.join('\n') + '\n');
    // The files were last written when the session ended, not now.
    fs.utimesSync(f, new Date(at(6)), new Date(at(6)));

    writeReconcileState({ version: STATE_VERSION, lastSeenAt: ago(5), checkedUntil: ago(180), retry: [] });
    const { store, activity, files, deps } = setup();
    files.set(sid, f);
    const live = (id: string, s: string, agent: 'claude' | 'codex', name: string, min: number, prompts: ReturnType<typeof prompt>[], status: 'open' | 'stale') =>
      unitAt(id, s, at(min + 0.45), { agent, status, prompts, reply: { id: `${id}-r`, kind: 'reply', content: `${name} answer`, blocks: [] } });
    store.save(live('ca', sid, 'claude', 'A', 0, [prompt('A', 0)], 'stale'));
    store.save(live('cd', sid, 'claude', 'D', 3, [prompt('B', 1), prompt('C', 2), prompt('D', 3)], 'stale'));
    store.save(live('cf', sid, 'claude', 'F', 5, [prompt('E', 4), prompt('F', 5)], 'open'));
    store.save(live('xa', cid, 'codex', 'A', 0, [prompt('A', 0)], 'stale'));
    store.save(live('xe', cid, 'codex', 'E', 4, ['B', 'C', 'D', 'E'].map((n, i) => prompt(n, i + 1)), 'open'));

    stops.push((await runStartupRecovery(deps)).stopHeartbeat);

    const cards = (s: string) => store.listBySession(s).map((u) => [u.reply.content, u.prompts?.map((p) => p.text)]);
    // #40: the missed turns are back; #42: no card for a failed turn; #41: every card keeps its own question.
    // A failed turn's question stays with the next card, as a live Stop would have put it.
    expect(cards(sid)).toEqual([
      ['A answer', ['A question']],
      ['C answer', ['B question', 'C question']],
      ['D answer', ['D question']],
      ['E answer', ['E question']],
      ['F answer', ['F question']],
    ]);
    expect(cards(cid)).toEqual([
      ['A answer', ['A question']],
      ['D answer', ['B question', 'C question', 'D question']],
      ['E answer', ['E question']],
    ]);
    expect(store.listBySession(sid).filter((u) => u.status === 'open').map((u) => u.id)).toEqual(['cf']);
    expect(store.listBySession(cid).filter((u) => u.status === 'open').map((u) => u.id)).toEqual(['xe']);

    // The next start finds nothing new and changes nothing.
    const before = [cards(sid), cards(cid)];
    const next = setup();
    next.files.set(sid, f);
    for (const u of [...store.listBySession(sid), ...store.listBySession(cid)]) next.store.save(u);
    stops.push((await runStartupRecovery(next.deps)).stopHeartbeat);
    expect(next.logs[0]).toMatch(/^Recovered 0 turns/);
    expect([sid, cid].map((s) => next.store.listBySession(s).map((u) => [u.reply.content, u.prompts?.map((p) => p.text)]))).toEqual(before);
    activity.close();
    next.activity.close();
  });

  it('a retried file recovers its turns without duplicating a live unit', async () => {
    // The earlier run started 120 min ago and could not read this file; a live Stop created a unit 60 min ago.
    const sid = '33333333-3333-4333-8333-333333333333';
    const f = writeTranscript('proj', sid, [...turnLines(sid, 'a', 150), ...turnLines(sid, 'b', 140), ...turnLines(sid, 'c', 61)]);
    writeReconcileState({ version: STATE_VERSION, lastSeenAt: ago(30), checkedUntil: ago(30), retry: [{ path: f, since: ago(180), attempts: 1 }] });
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
    writeReconcileState({ version: STATE_VERSION, lastSeenAt: ago(180), checkedUntil: ago(180), retry: [], pending: { startedAt: ago(120) } });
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
    writeReconcileState({ version: STATE_VERSION, lastSeenAt: ago(60), checkedUntil: ago(60), retry: [], pending: { startedAt: ago(120) } });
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
