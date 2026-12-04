import type { SessionSummary } from '../shared/types.js';
import { lastChanged } from './labels.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Keep the sessions that changed within the last `recentDays` days. Sessions whose id is in `keep`
 * (responding, selected, ...) and sessions with an unparsable time are always kept.
 * Input order is preserved; with `recentDays === null` the input array itself is returned.
 */
export function filterRecent(
  sessions: SessionSummary[],
  recentDays: number | null,
  nowMs: number,
  keep: ReadonlySet<string>,
): SessionSummary[] {
  if (recentDays === null) return sessions;
  const cutoff = nowMs - recentDays * DAY_MS;
  return sessions.filter((s) => {
    if (keep.has(s.sessionId)) return true;
    const t = Date.parse(lastChanged(s));
    return Number.isNaN(t) || t >= cutoff;
  });
}
