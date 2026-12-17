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

  it('uses lastSeenAt minus 5 minutes', () => {
    const now = Date.parse('2026-12-16T00:00:00Z');
    const last = '2026-12-15T10:00:00.000Z';
    expect(windowStartMs({ version: STATE_VERSION, lastSeenAt: last, retry: [] }, now)).toBe(Date.parse(last) - WINDOW_SLACK_MS);
  });

  it('a state from before the per-turn check looks back 30 days once', () => {
    const now = Date.parse('2026-12-16T00:00:00Z');
    expect(windowStartMs({ lastSeenAt: '2026-12-15T10:00:00.000Z', retry: [] }, now)).toBe(now - FIRST_RUN_DAYS * 86_400_000);
  });

  it('round-trips the version and drops an invalid one', () => {
    writeReconcileState({ version: STATE_VERSION, lastSeenAt: '2026-12-15T10:00:00.000Z', retry: [] });
    expect(readReconcileState()).toEqual({ version: STATE_VERSION, lastSeenAt: '2026-12-15T10:00:00.000Z', retry: [] });
    fs.writeFileSync(file(), JSON.stringify({ version: 'two', retry: [] }));
    expect(readReconcileState()).toEqual({ retry: [] });
  });

  it('a lastSeenAt in the future is clamped to now', () => {
    const now = Date.parse('2026-12-16T00:00:00Z');
    expect(windowStartMs({ version: STATE_VERSION, lastSeenAt: '2027-01-01T00:00:00Z', retry: [] }, now)).toBe(now - WINDOW_SLACK_MS);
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
    const stop = startHeartbeat([], HEARTBEAT_MS, () => Date.parse('2026-12-16T00:00:00Z'));
    expect(readReconcileState().pending).toBeUndefined();
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(readReconcileState().pending).toBeUndefined();
    stop();
  });

  it('heartbeat writes lastSeenAt and keeps retry', () => {
    vi.useFakeTimers();
    let t = Date.parse('2026-12-16T00:00:00Z');
    const retry = [{ path: '/a.jsonl', since: '2026-12-01T00:00:00.000Z' }];
    const stop = startHeartbeat(retry, HEARTBEAT_MS, () => t);
    expect(readReconcileState()).toEqual({ version: STATE_VERSION, lastSeenAt: new Date(t).toISOString(), retry });
    t += HEARTBEAT_MS;
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(readReconcileState().lastSeenAt).toBe(new Date(t).toISOString());
    stop();
    t += HEARTBEAT_MS;
    vi.advanceTimersByTime(HEARTBEAT_MS);
    expect(readReconcileState().lastSeenAt).toBe(new Date(t - HEARTBEAT_MS).toISOString());
    expect(readReconcileState().retry).toEqual(retry);
  });
});
