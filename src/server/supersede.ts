import type { ReviewUnit } from '../shared/types.js';
import type { EventBus } from './events.js';
import type { UnitStore } from './store.js';
import type { ForkRegistry } from './app.js';

/**
 * Marks every open unit of a session stale. Unsent and unfinished threads expire; answers stay
 * readable as they were. Returns the changed units; announce them with announceSuperseded.
 */
export function supersedeOpenUnits(store: UnitStore, sessionId: string): ReviewUnit[] {
  const staled: ReviewUnit[] = [];
  for (const prev of store.listBySession(sessionId)) {
    if (prev.status !== 'open') continue;
    prev.status = 'stale';
    for (const t of prev.threads) {
      if (t.status === 'draft' || t.status === 'answering') t.status = 'expired';
    }
    store.save(prev);
    staled.push(prev);
  }
  return staled;
}

/** Aborts in-flight fork runs of the superseded units and tells the panel they changed. */
export function announceSuperseded(units: ReviewUnit[], bus: EventBus, forks?: ForkRegistry): void {
  for (const unit of units) {
    forks?.abortUnitRuns?.(unit.id);
    bus.emit({ type: 'unit.updated', unitId: unit.id, sessionId: unit.sessionId });
  }
}
