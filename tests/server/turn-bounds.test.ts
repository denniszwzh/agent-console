import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventBus } from '../../src/server/events.js';
import { PromptBackfill } from '../../src/server/prompt-backfill.js';
import { UnitStore } from '../../src/server/store.js';
import { parseTranscript } from '../../src/server/reconcile/turns.js';
import { promptsBetween, readTurnSpans, windowStart, type TurnSpans } from '../../src/server/turn-bounds.js';
import type { ReviewUnit, TurnPrompt } from '../../src/shared/types.js';

const T = (min: number) => new Date(Date.parse('2026-11-16T10:00:00.000Z') + min * 60_000).toISOString();
const p = (text: string, min: number): TurnPrompt => ({ text, at: T(min) });

describe('windowStart', () => {
  const all = [p('a', 0), p('b', 10), p('c', 20), p('c2', 21)];
  // a: 0-1, b: 10-11 (no unit), c: started at 20, running.
  const spans = (over: Partial<TurnSpans> = {}): TurnSpans => ({ starts: [T(0), T(10), T(20)], ends: [T(1), T(11)], ...over });
  const texts = (after: string | undefined, s: TurnSpans | null) => promptsBetween(all, windowStart(all, after, T(25), s), T(25)).map((x) => x.text);

  it('keeps the previous unit as the start without spans or with one prompt in the window', () => {
    expect(windowStart(all, T(5), T(25), null)).toBe(T(5));
    expect(windowStart(all, T(15), T(25), null)).toBe(T(15));
    expect(windowStart(all, T(20.5), T(25), spans())).toBe(T(20.5));
  });

  it('starts after the last finished turn before the turn holding the latest prompt', () => {
    expect(windowStart(all, T(5), T(25), spans())).toBe(T(11));
    expect(texts(T(5), spans())).toEqual(['c', 'c2']);
  });

  it('keeps prompts typed while the turn ran, also when the file shows it finished before them', () => {
    // c finished at 20.5 (its last reply text), and c2 was typed into it later.
    expect(texts(T(5), spans({ ends: [T(1), T(11), T(20.5)] }))).toEqual(['c', 'c2']);
  });

  it('a failed turn before the reply is no finished turn: its prompt stays', () => {
    // b started at 10 and failed (no end); c started at 20.
    expect(texts(T(5), spans({ ends: [T(1)] }))).toEqual(['b', 'c', 'c2']);
  });

  it('the reply\u2019s own turn dropped from the file (failed) keeps the window at the turn before', () => {
    // b finished at 11 without a unit; c started at 20 but has no end: only c's prompts.
    expect(texts(T(5), spans({ starts: [T(0), T(10), T(20)], ends: [T(1), T(11)] }))).toEqual(['c', 'c2']);
  });

  it('never moves the start back before the previous unit', () => {
    expect(windowStart(all, T(15), T(25), spans())).toBe(T(15));
  });

  it('gives the first unit of a session a start when an earlier turn finished', () => {
    expect(windowStart(all, undefined, T(25), spans())).toBe(T(11));
    expect(windowStart(all, undefined, T(25), { starts: [], ends: [] })).toBeUndefined();
  });

  it('without the turn starts, falls back to the last end before the latest prompt', () => {
    expect(texts(T(5), { starts: [], ends: [T(1), T(11)] })).toEqual(['c', 'c2']);
  });

  it('a prompt at the very end of the turn before goes with that turn, as in startup recovery', () => {
    expect(texts(T(5), { starts: [T(0), T(10), T(20)], ends: [T(1), T(20)] })).toEqual(['c2']);
  });
});

describe('readTurnSpans', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ac-bounds-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reads every turn\u2019s start and the finished turns\u2019 ends, and null for a missing file', async () => {
    const f = join(dir, 't.jsonl');
    const rec = (o: Record<string, unknown>) => JSON.stringify({ sessionId: 's1', cwd: '/w', ...o });
    writeFileSync(f, [
      rec({ type: 'user', timestamp: T(0), message: { role: 'user', content: 'a' } }),
      rec({ type: 'assistant', uuid: 'x', timestamp: T(1), message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'A' }] } }),
      rec({ type: 'system', subtype: 'stop_hook_summary', timestamp: T(1.1) }),
      rec({ type: 'user', timestamp: T(10), message: { role: 'user', content: 'b' } }),
    ].join('\n') + '\n');
    expect(await readTurnSpans('claude', f, 's1')).toEqual({ starts: [T(0), T(10)], ends: [T(1)] });
    expect(await readTurnSpans('claude', join(dir, 'none.jsonl'), 's1')).toBeNull();
  });
});

describe('parseTranscript skipEdits', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ac-skip-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('gives the same turns, starts and prompts, only without edited paths', async () => {
    const f = join(dir, 't.jsonl');
    const rec = (o: Record<string, unknown>) => JSON.stringify({ sessionId: 's1', cwd: '/w', ...o });
    writeFileSync(f, [
      rec({ type: 'user', timestamp: T(0), message: { role: 'user', content: 'a' } }),
      rec({ type: 'assistant', uuid: 'e', timestamp: T(0.5), message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'x', name: 'Edit', input: { file_path: '/w/a.ts', old_string: 'a', new_string: 'b' } }] } }),
      rec({ type: 'assistant', uuid: 'r', timestamp: T(1), message: { stop_reason: 'end_turn', content: [{ type: 'text', text: 'A' }] } }),
      rec({ type: 'system', subtype: 'stop_hook_summary', timestamp: T(1.1) }),
    ].join('\n') + '\n');
    const full = await parseTranscript('claude', f, 's1');
    const light = await parseTranscript('claude', f, 's1', { skipEdits: true });
    expect(full.turns[0].editedPaths.length).toBeGreaterThan(0);
    expect(light).toEqual({ ...full, turns: full.turns.map((t) => ({ ...t, editedPaths: [] })) });
  });
});

describe('PromptBackfill with turn ends', () => {
  let home: string;
  let prev: string | undefined;
  beforeEach(() => {
    prev = process.env.AGENT_CONSOLE_HOME;
    home = mkdtempSync(join(tmpdir(), 'ac-backfill-ends-'));
    process.env.AGENT_CONSOLE_HOME = home;
  });
  afterEach(() => {
    if (prev === undefined) delete process.env.AGENT_CONSOLE_HOME;
    else process.env.AGENT_CONSOLE_HOME = prev;
    rmSync(home, { recursive: true, force: true });
  });

  const unit = (id: string, min: number, over: Partial<ReviewUnit> = {}): ReviewUnit => ({
    id, agent: 'codex', sessionId: 's1', cwd: 'C:/w', createdAt: T(min),
    reply: { id: `r-${id}`, kind: 'reply', content: id, blocks: [] }, files: [], threads: [], status: 'stale', warnings: [], ...over,
  });

  it('bounds a unit\u2019s window by the turn before it, read once and only when needed', async () => {
    const store = new UnitStore();
    store.save(unit('ua', 1.05, { prompts: [p('a', 0)] }));
    // b's turn (ended at 11) has no unit; c's unit has no prompts yet.
    store.save(unit('uc', 21.05, { status: 'open' }));
    const readEnds = vi.fn(async () => ({ starts: [T(0), T(10), T(20)], ends: [T(1), T(11)] }));
    const backfill = new PromptBackfill(store, new EventBus(), () => 'C:/t.jsonl', async () => [p('a', 0), p('b', 10), p('c', 20)], readEnds);
    expect(await backfill.runOnce()).toBe(1);
    expect(store.get('uc')!.prompts!.map((x) => x.text)).toEqual(['c']);
    expect(readEnds).toHaveBeenCalledTimes(1);
  });

  it('does not read the turn ends when every window has one prompt at most', async () => {
    const store = new UnitStore();
    store.save(unit('ua', 1.05, { prompts: [p('a', 0)] }));
    store.save(unit('ub', 11.05, { status: 'open' }));
    const readEnds = vi.fn(async () => ({ starts: [T(0), T(10)], ends: [T(1)] }));
    const backfill = new PromptBackfill(store, new EventBus(), () => 'C:/t.jsonl', async () => [p('a', 0), p('b', 10)], readEnds);
    await backfill.runOnce();
    expect(store.get('ub')!.prompts!.map((x) => x.text)).toEqual(['b']);
    expect(readEnds).not.toHaveBeenCalled();
  });
});
