import type { ReviewUnit, Thread } from './types.js';

/**
 * What still runs once a turn expired. The main session has moved on, so forking it again would carry the later
 * turns into the answer; a thread's own fork session is independent of it and can keep going. Every check here is
 * true on an open unit.
 */

/** The thread forks (or forked) from another thread's session, not from the main session. */
export function forksFromThread(unit: ReviewUnit, thread: Thread): boolean {
  return !!thread.parentThreadId && thread.forkFromSessionId !== unit.sessionId;
}

/** The thread can be sent, followed up, retried or stopped: it has its own session, or forks from a thread's. */
export function canContinueThread(unit: ReviewUnit, thread: Thread): boolean {
  return unit.status === 'open' || !!thread.sessionId || forksFromThread(unit, thread);
}

/** A new child thread may hang from an answer of this thread: on an expired turn, only if it has its own session. */
export function canAskUnder(unit: ReviewUnit, parent: Thread | undefined): boolean {
  return unit.status === 'open' || !!parent?.sessionId;
}
