import { forksFromThread } from '../shared/continuation.js';
import type { ReviewUnit } from '../shared/types.js';
import type { EventBus } from './events.js';
import type { UnitStore } from './store.js';
import type { ForkRegistry } from './app.js';

/**
 * Marks every open unit of a session stale. Unsent threads expire, and so do unfinished ones that would fork from
 * the main session, which has moved on. A thread already answering in its own session keeps running, and so does a
 * nested one forking from another thread's session, queued or not. Returns the changed units; announce them with
 * announceSuperseded.
 */
export function supersedeOpenUnits(store: UnitStore, sessionId: string): ReviewUnit[] {
  const staled: ReviewUnit[] = [];
  for (const prev of store.listBySession(sessionId)) {
    if (prev.status !== 'open') continue;
    prev.status = 'stale';
    for (const t of prev.threads) {
      if (t.status === 'draft' || (t.status === 'answering' && !t.sessionId && !forksFromThread(prev, t))) t.status = 'expired';
    }
    store.save(prev);
    staled.push(prev);
  }
  return staled;
}

/**
 * Aborts the fork runs of the superseded units' expired threads and tells the panel they changed. Which threads
 * expired is read from the units as supersedeOpenUnits left them: a run may record its session id in between.
 */
export function announceSuperseded(units: ReviewUnit[], bus: EventBus, forks?: ForkRegistry): void {
  for (const unit of units) {
    forks?.abortThreadRuns?.(unit.threads.filter((t) => t.status === 'expired').map((t) => t.id));
    bus.emit({ type: 'unit.updated', unitId: unit.id, sessionId: unit.sessionId });
  }
}
