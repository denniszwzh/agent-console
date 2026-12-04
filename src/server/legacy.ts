import type { ReviewUnit } from '../shared/types.js';

type Rec = Record<string, unknown>;

/** Unit fields written by the removed "integrate conclusions" feature. */
const LEGACY_UNIT_KEYS = ['delivered', 'conclusionsPath', 'integrating', 'integrationError', 'delivery'];
/** Thread fields written by the same feature. */
const LEGACY_THREAD_KEYS = ['conclusion', 'noConclusion'];

/**
 * Brings a unit file written before conclusions were removed into the current shape: a unit whose
 * conclusions were sent is history like any superseded turn, and a concluded thread is just answered.
 * Returns the same object, changed in place.
 */
export function normalizeLegacyUnit(unit: ReviewUnit): ReviewUnit {
  const u = unit as unknown as Rec;
  if (u.status === 'submitted') u.status = 'stale';
  // A thread was 'answering' while its conclusion was written: it already has its answer.
  const concluding = u.integrating === true;
  for (const k of LEGACY_UNIT_KEYS) delete u[k];
  for (const t of (Array.isArray(u.threads) ? u.threads : []) as Rec[]) {
    if (t.status === 'resolved' || (concluding && t.status === 'answering')) t.status = 'awaiting';
    for (const k of LEGACY_THREAD_KEYS) delete t[k];
  }
  for (const p of (Array.isArray(u.prompts) ? u.prompts : []) as Rec[]) delete p.delivery;
  return unit;
}
