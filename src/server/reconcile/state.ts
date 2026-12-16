import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from '../paths.js';
import { writeFileAtomic } from '../remote/fs-atomic.js';

export const FIRST_RUN_DAYS = 30;
export const WINDOW_SLACK_MS = 5 * 60_000;
export const HEARTBEAT_MS = 60_000;

export interface RetryEntry {
  path: string;
  /** ISO window start of the run that failed. */
  since: string;
}

export interface ReconcileState {
  lastSeenAt?: string;
  retry: RetryEntry[];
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
    const o = raw as { lastSeenAt?: unknown; retry?: unknown };
    const retry: RetryEntry[] = [];
    if (Array.isArray(o.retry)) {
      for (const e of o.retry) {
        const r = e as { path?: unknown; since?: unknown } | null;
        if (r && typeof r === 'object' && typeof r.path === 'string' && validIso(r.since)) {
          retry.push({ path: r.path, since: r.since });
        }
      }
    }
    return validIso(o.lastSeenAt) ? { lastSeenAt: o.lastSeenAt, retry } : { retry };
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

/** Write lastSeenAt at once and then every interval, keeping the retry list. Returns a stop function. */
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
