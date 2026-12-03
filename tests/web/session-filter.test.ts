import { describe, expect, it } from 'vitest';
import { filterRecent } from '../../src/web/session-filter.js';
import type { SessionSummary } from '../../src/shared/types.js';

const now = Date.parse('2026-12-04T12:00:00.000Z');
const s = (sessionId: string, lastActivity: string, over: Partial<SessionSummary> = {}): SessionSummary => ({
  sessionId,
  agent: 'claude',
  cwd: 'C:\p\repo',
  lastActivity,
  ...over,
});

describe('filterRecent', () => {
  it('returns the same array for all time', () => {
    const list = [s('a', '2020-01-01T00:00:00.000Z')];
    expect(filterRecent(list, null, now, new Set())).toBe(list);
  });

  it('keeps sessions changed within the window', () => {
    const list = [s('in', '2026-12-01T12:00:01.000Z'), s('out', '2026-12-01T11:59:59.000Z')];
    expect(filterRecent(list, 3, now, new Set()).map((x) => x.sessionId)).toEqual(['in']);
  });

  it('uses lastModified when present', () => {
    const list = [s('a', '2020-01-01T00:00:00.000Z', { lastModified: '2026-12-04T00:00:00.000Z' })];
    expect(filterRecent(list, 1, now, new Set())).toHaveLength(1);
  });

  it('keeps sessions in the keep set', () => {
    const list = [s('a', '2020-01-01T00:00:00.000Z'), s('b', '2020-01-01T00:00:00.000Z')];
    expect(filterRecent(list, 1, now, new Set(['b'])).map((x) => x.sessionId)).toEqual(['b']);
  });

  it('keeps sessions with an unparsable time', () => {
    expect(filterRecent([s('a', 'garbage')], 1, now, new Set())).toHaveLength(1);
  });

  it('keeps input order', () => {
    const list = [s('x', '2026-12-04T01:00:00.000Z'), s('y', '2026-12-04T03:00:00.000Z'), s('z', '2026-12-04T02:00:00.000Z')];
    expect(filterRecent(list, 1, now, new Set()).map((v) => v.sessionId)).toEqual(['x', 'y', 'z']);
  });
});
