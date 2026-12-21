import type { ActivityTracker } from '../activity.js';
import { recoverActivity, startRecoveredTurns } from '../activity-recovery.js';
import type { ForkRegistry } from '../app.js';
import type { EventBus } from '../events.js';
import { PromptBackfill, type TranscriptLocator } from '../prompt-backfill.js';
import type { SessionQueue } from '../session-queue.js';
import type { UnitStore } from '../store.js';
import { findCandidates } from './candidates.js';
import { reconcile, type ReconcileResult } from './reconcile.js';
import { readReconcileState, startHeartbeat, WINDOW_SLACK_MS, windowStartMs, writeReconcileState } from './state.js';

export interface StartupDeps {
  store: UnitStore;
  bus: EventBus;
  queue: SessionQueue;
  activity: ActivityTracker;
  forks?: ForkRegistry;
  locate: TranscriptLocator;
  claudeHome: string;
  codexHome: string;
  /** Taken just before the server started listening. */
  startedAtMs: number;
  log?: (s: string) => void;
  now?: () => number;
  /** Test seam: replaces reconcile so a failure can be injected. */
  reconcileFn?: typeof reconcile;
}

const warn = (step: string, e: unknown) => console.warn(`[startup] ${step} failed: ${e instanceof Error ? e.message : String(e)}`);

/**
 * Everything the server does about the time it was down, in the background: known sessions that are
 * mid-turn, turns finished while down, sessions mid-turn that have no unit yet, and missing prompts.
 * Each step is isolated; the heartbeat starts only when reconcile ran to the end, so a failed run is
 * repeated from the same window next time. Before reconcile starts, `pending` records this run's start;
 * the heartbeat's first write clears it. Left behind, it widens the next start's window to cover this run's.
 */
export async function runStartupRecovery(deps: StartupDeps): Promise<{ stopHeartbeat: () => void }> {
  const { store, bus, queue, activity, forks, locate } = deps;
  const log = deps.log ?? console.log;
  const now = deps.now ?? Date.now;
  const run = deps.reconcileFn ?? reconcile;
  let stopHeartbeat = () => {};

  try {
    await recoverActivity(store, activity, locate);
  } catch (e) {
    warn('activity recovery', e);
  }

  let result: ReconcileResult | undefined;
  let sinceMs = 0;
  // Every turn that ended before this time is checked by this run; later ones are the live hook's.
  const checkedUntil = new Date(deps.startedAtMs).toISOString();
  try {
    const state = readReconcileState();
    const nowMs = now();
    sinceMs = windowStartMs(state, nowMs);
    // An earlier run that never finished: cover its whole window again, and keep its start as the mark.
    const unfinishedMs = state.pending ? Date.parse(state.pending.startedAt) : undefined;
    if (unfinishedMs !== undefined) sinceMs = Math.min(sinceMs, unfinishedMs - WINDOW_SLACK_MS);
    try {
      const startedAt = new Date(Math.min(unfinishedMs ?? Infinity, deps.startedAtMs)).toISOString();
      writeReconcileState({ ...state, pending: { startedAt } });
    } catch (e) {
      warn('reconcile state write', e);
    }
    const candidates = await findCandidates({ claudeHome: deps.claudeHome, codexHome: deps.codexHome, sinceMs, retry: state.retry });
    result = await run(candidates, { store, bus, queue, forks, startedAtMs: deps.startedAtMs, nowMs });
  } catch (e) {
    warn('transcript reconcile', e);
  }

  if (result) {
    try {
      startRecoveredTurns(activity, store, result.open, { now });
    } catch (e) {
      warn('responding recovery', e);
    }
  }

  try {
    new PromptBackfill(store, bus, locate).start();
  } catch (e) {
    warn('prompt backfill', e);
  }

  if (result) {
    try {
      stopHeartbeat = startHeartbeat(result.failed, checkedUntil);
    } catch (e) {
      warn('heartbeat', e);
    }
    try {
      log(`Recovered ${result.turns} turns in ${result.sessions} sessions from transcripts (since ${new Date(sinceMs).toISOString()}).`);
      const skipped = Object.entries(result.excludedSources);
      if (skipped.length > 0) log(`Skipped non-interactive Codex sessions: ${skipped.map(([k, n]) => `${k}=${n}`).join(', ')}.`);
    } catch (e) {
      warn('log', e);
    }
  }
  return { stopHeartbeat };
}
