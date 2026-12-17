import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from '../paths.js';
import { writeFileAtomic } from '../remote/fs-atomic.js';

export const FIRST_RUN_DAYS = 30;
/**
 * Written by the heartbeat. A state without it (or with an older one) came from a version that took a session's
 * latest unit as the point its history was complete; the next run looks back FIRST_RUN_DAYS once, so turns that
 * version skipped are checked one by one.
 */
export const STATE_VERSION = 2;
export const WINDOW_SLACK_MS = 5 * 60_000;
export const HEARTBEAT_MS = 60_000;
/** A file that fails this many reads in a row is given up. */
export const MAX_RETRY_ATTEMPTS = 5;

export interface RetryEntry {
  path: string;
  /** ISO window start of the run that failed. */
  since: string;
  /** Failed reads of this file so far; the entry is dropped when it reaches MAX_RETRY_ATTEMPTS. */
  attempts?: number;
}

export interface ReconcileState {
  version?: number;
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
    const o = raw as { version?: unknown; lastSeenAt?: unknown; retry?: unknown; pending?: unknown };
    const retry: RetryEntry[] = [];
    if (Array.isArray(o.retry)) {
      for (const e of o.retry) {
        // An older version also wrote `until`; it is no longer needed and is left out.
        const r = e as { path?: unknown; since?: unknown; attempts?: unknown } | null;
        if (r && typeof r === 'object' && typeof r.path === 'string' && validIso(r.since)) {
          retry.push({
            path: r.path,
            since: r.since,
            ...(Number.isInteger(r.attempts) && (r.attempts as number) >= 0 ? { attempts: r.attempts as number } : {}),
          });
        }
      }
    }
    const p = o.pending as { startedAt?: unknown } | null | undefined;
    return {
      ...(Number.isInteger(o.version) ? { version: o.version as number } : {}),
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

/**
 * Start of the reconcile window: the first run, and the first after an upgrade from an older state version, look
 * back 30 days; later runs resume from lastSeenAt (clamped to now).
 */
export function windowStartMs(s: ReconcileState, nowMs: number): number {
  const seen = s.lastSeenAt ? Date.parse(s.lastSeenAt) : NaN;
  if (!Number.isFinite(seen) || s.version !== STATE_VERSION) return nowMs - FIRST_RUN_DAYS * 86_400_000;
  return Math.min(seen, nowMs) - WINDOW_SLACK_MS;
}

/**
 * Write lastSeenAt at once and then every interval, keeping the retry list. It never writes `pending`, so its
 * first write marks the run as finished. Returns a stop function.
 */
export function startHeartbeat(retry: RetryEntry[], intervalMs = HEARTBEAT_MS, now: () => number = Date.now): () => void {
  const beat = () => {
    try {
      writeReconcileState({ version: STATE_VERSION, lastSeenAt: new Date(now()).toISOString(), retry });
    } catch (e) {
      console.warn(`[reconcile] heartbeat write failed: ${(e as Error).message}`);
    }
  };
  beat();
  const timer = setInterval(beat, intervalMs);
  timer.unref();
  return () => clearInterval(timer);
}
