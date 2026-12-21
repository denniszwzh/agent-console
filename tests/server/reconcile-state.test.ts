import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dataDir } from '../../src/server/paths.js';
import {
  FIRST_RUN_DAYS,
  HEARTBEAT_MS,
  STATE_VERSION,
  WINDOW_SLACK_MS,
  readReconcileState,
  startHeartbeat,
  windowStartMs,
  writeReconcileState,
} from '../../src/server/reconcile/state.js';

const file = () => path.join(dataDir(), 'reconcile.json');

beforeEach(() => fs.rmSync(file(), { force: true }));
afterEach(() => vi.useRealTimers());

describe('reconcile state', () => {
  it('no file means 30 days back', () => {
    const now = Date.parse('2026-12-16T00:00:00Z');
    expect(windowStartMs(readReconcileState(), now)).toBe(now - FIRST_RUN_DAYS * 86_400_000);
  });

  const DAY = 86_400_000;
  const now = Date.parse('2026-12-16T00:00:00Z');
  const state = (lastSeenAt: string, checkedUntil: string | undefined, version: number | undefined = STATE_VERSION) => ({
    ...(version !== undefined ? { version } : {}),
    lastSeenAt,
    ...(checkedUntil !== undefined ? { checkedUntil } : {}),
    retry: [],
  });

  it('resumes from the last finished run, not from when the server was last seen', () => {
    // The server ran on after that run; a live hook may have failed meanwhile.
    const checked = '2026-12-15T08:00:00.000Z';
    expect(windowStartMs(state('2026-12-15T23:59:00.000Z', checked), now)).toBe(Date.parse(checked) - WINDOW_SLACK_MS);
  });

  it('checks the time the server was running at most 30 days back', () => {
    expect(windowStartMs(state('2026-12-15T23:59:00.000Z', '2026-10-01T00:00:00.000Z'), now)).toBe(now - FIRST_RUN_DAYS * DAY);
  });

  it('covers the whole time the server was down, even past 30 days', () => {
    const seen = '2026-10-01T00:00:00.000Z';
    expect(windowStartMs(state(seen, '2026-09-30T00:00:00.000Z'), now)).toBe(Date.parse(seen) - WINDOW_SLACK_MS);
  });

  it('a state from before the per-turn check, or from before checkedUntil, looks back 30 days once', () => {
    expect(windowStartMs(state('2026-12-15T10:00:00.000Z', undefined, undefined), now)).toBe(now - FIRST_RUN_DAYS * DAY);
    // Version 2: the heartbeat moved the window on past turns a failed live hook left out.
    expect(windowStartMs(state('2026-12-15T10:00:00.000Z', undefined, 2), now)).toBe(now - FIRST_RUN_DAYS * DAY);
    expect(windowStartMs(state('2026-12-15T10:00:00.000Z', '2026-12-15T09:00:00.000Z', 2), now)).toBe(now - FIRST_RUN_DAYS * DAY);
    expect(windowStartMs(state('2026-12-15T10:00:00.000Z', undefined), now)).toBe(now - FIRST_RUN_DAYS * DAY);
  });

  it('round-trips the version and checkedUntil and drops invalid ones', () => {
    const s = state('2026-12-15T10:00:00.000Z', '2026-12-15T09:00:00.000Z');
    writeReconcileState(s);
    expect(readReconcileState()).toEqual(s);
    fs.writeFileSync(file(), JSON.stringify({ version: 'two', checkedUntil: 'soon', retry: [] }));
    expect(readReconcileState()).toEqual({ retry: [] });
  });

  it('times in the future are clamped to now', () => {
    expect(windowStartMs(state('2027-01-01T00:00:00Z', '2027-01-01T00:00:00Z'), now)).toBe(now - WINDOW_SLACK_MS);
  });

  it('round-trips through the file', () => {
    writeReconcileState({ lastSeenAt: '2026-12-15T10:00:00.000Z', retry: [{ path: '/a.jsonl', since: '2026-12-01T00:00:00.000Z' }] });
    expect(readReconcileState()).toEqual({ lastSeenAt: '2026-12-15T10:00:00.000Z', retry: [{ path: '/a.jsonl', since: '2026-12-01T00:00:00.000Z' }] });
  });

  it('a corrupt file reads as empty', () => {
    fs.writeFileSync(file(), '{not json');
    expect(readReconcileState()).toEqual({ retry: [] });
  });

  it('an old retry format (plain strings) reads as empty retry', () => {
    fs.writeFileSync(file(), JSON.stringify({ lastSeenAt: '2026-12-15T10:00:00.000Z', retry: ['/a.jsonl'] }));
    expect(readReconcileState()).toEqual({ lastSeenAt: '2026-12-15T10:00:00.000Z', retry: [] });
  });

  it('round-trips attempts and pending', () => {
    const s = {
      lastSeenAt: '2026-12-15T10:00:00.000Z',
      retry: [{ path: '/a.jsonl', since: '2026-12-01T00:00:00.000Z', attempts: 3 }],
      pending: { startedAt: '2026-12-15T09:00:00.000Z' },
    };
    writeReconcileState(s);
    expect(readReconcileState()).toEqual(s);
  });

  it('drops an invalid attempts or pending, and the until an older version wrote', () => {
    fs.writeFileSync(
      file(),
      JSON.stringify({
        retry: [{ path: '/a.jsonl', since: '2026-12-01T00:00:00.000Z', until: '2026-12-14T00:00:00.000Z', attempts: -1 }],
        pending: { startedAt: 42 },
      }),
    );
    expect(readReconcileState()).toEqual({ retry: [{ path: '/a.jsonl', since: '2026-12-01T00:00:00.000Z' }] });
  });

  it('the heartbeat clears pending', () => {
    vi.useFakeTimers();
    writeReconcileState({ retry: [], pending: { startedAt: '2026-12-15T09:00:00.000Z' } });
    const stop = startHeartbeat([], '2026-12-15T23:00:00.000Z', HEARTBEAT_MS, () => Date.parse('2026-12-16T00:00:00Z'));
    expect(readReconcileState().pending).toBeUndefined();
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(readReconcileState().pending).toBeUndefined();
    stop();
  });

  it('heartbeat writes lastSeenAt and keeps checkedUntil and retry', () => {
    vi.useFakeTimers();
    let t = Date.parse('2026-12-16T00:00:00Z');
    const retry = [{ path: '/a.jsonl', since: '2026-12-01T00:00:00.000Z' }];
    const checkedUntil = '2026-12-15T23:00:00.000Z';
    const stop = startHeartbeat(retry, checkedUntil, HEARTBEAT_MS, () => t);
    expect(readReconcileState()).toEqual({ version: STATE_VERSION, lastSeenAt: new Date(t).toISOString(), checkedUntil, retry });
    t += HEARTBEAT_MS;
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(readReconcileState().lastSeenAt).toBe(new Date(t).toISOString());
    stop();
    t += HEARTBEAT_MS;
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(readReconcileState().lastSeenAt).toBe(new Date(t - HEARTBEAT_MS).toISOString());
    expect(readReconcileState().retry).toEqual(retry);
    expect(readReconcileState().checkedUntil).toBe(checkedUntil);
  });
});
