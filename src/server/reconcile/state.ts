import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from '../paths.js';
import { writeFileAtomic } from '../remote/fs-atomic.js';

export const FIRST_RUN_DAYS = 30;
export const WINDOW_SLACK_MS = 5 * 60_000;
export const HEARTBEAT_MS = 60_000;
/** A file that fails this many reads in a row is given up. */
export const MAX_RETRY_ATTEMPTS = 5;

export interface RetryEntry {
  path: string;
  /** ISO window start of the run that failed. */
  since: string;
  /**
   * ISO cutoff of the run that failed (its start, or an earlier unfinished run's): units created at or after
   * it are live units, so the retry does not mistake them for the point the session was already handled to.
   */
  until?: string;
  /** Failed reads of this file so far; the entry is dropped when it reaches MAX_RETRY_ATTEMPTS. */
  attempts?: number;
}

export interface ReconcileState {
  lastSeenAt?: string;
  retry: RetryEntry[];
  /** Set before reconcile starts and cleared when it finishes: a run that never finished left it behind. */
  pending?: { startedAt: string };
}

const stateFile = () => path.join(dataDir(), 'reconcile.json');

function validIso(v: unknown): v is string {
  return typeof v === 'string' && Number.isFinite(Date.parse(v));
}

/** A missing or corrupt file reads as empty; an old-format retry list (plain strings) reads as no retries. */
export function readReconcileState(): ReconcileState {
  try {
    const raw = JSON.parse(fs.readFileSync(stateFile(), 'utf8')) as unknown;
    if (!raw || typeof raw !== 'object') return { retry: [] };
    const o = raw as { lastSeenAt?: unknown; retry?: unknown; pending?: unknown };
    const retry: RetryEntry[] = [];
    if (Array.isArray(o.retry)) {
      for (const e of o.retry) {
        const r = e as { path?: unknown; since?: unknown; until?: unknown; attempts?: unknown } | null;
        if (r && typeof r === 'object' && typeof r.path === 'string' && validIso(r.since)) {
          retry.push({
            path: r.path,
            since: r.since,
            ...(validIso(r.until) ? { until: r.until } : {}),
            ...(Number.isInteger(r.attempts) && (r.attempts as number) >= 0 ? { attempts: r.attempts as number } : {}),
          });
        }
      }
    }
    const p = o.pending as { startedAt?: unknown } | null | undefined;
    return {
      ...(validIso(o.lastSeenAt) ? { lastSeenAt: o.lastSeenAt } : {}),
      retry,
      ...(p && typeof p === 'object' && validIso(p.startedAt) ? { pending: { startedAt: p.startedAt } } : {}),
    };
  } catch {
    return { retry: [] };
  }
}

export function writeReconcileState(s: ReconcileState): void {
  writeFileAtomic(stateFile(), JSON.stringify(s, null, 2));
}

/** Start of the reconcile window: first run looks back 30 days; later runs resume from lastSeenAt (clamped to now). */
export function windowStartMs(s: ReconcileState, nowMs: number): number {
  const seen = s.lastSeenAt ? Date.parse(s.lastSeenAt) : NaN;
  if (!Number.isFinite(seen)) return nowMs - FIRST_RUN_DAYS * 86_400_000;
  return Math.min(seen, nowMs) - WINDOW_SLACK_MS;
}

/**
 * Write lastSeenAt at once and then every interval, keeping the retry list. It never writes `pending`, so its
 * first write marks the run as finished. Returns a stop function.
 */
export function startHeartbeat(retry: RetryEntry[], intervalMs = HEARTBEAT_MS, now: () => number = Date.now): () => void {
  const beat = () => {
    try {
      writeReconcileState({ lastSeenAt: new Date(now()).toISOString(), retry });
    } catch (e) {
      console.warn(`[reconcile] heartbeat write failed: ${(e as Error).message}`);
    }
  };
  beat();
  const timer = setInterval(beat, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
