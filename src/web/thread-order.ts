import type { ReviewUnit, Thread } from '../shared/types.js';

const MESSAGE_PREFIX = 'msg:';

/** Stable sort by a numeric key; entries without a key keep their order after those with one. */
function sortedBy(threads: Thread[], key: (t: Thread) => number | null): Thread[] {
  const keyed = threads.map((t, i) => ({ t, i, k: key(t) }));
  keyed.sort((a, b) => {
    if (a.k === null || b.k === null) return a.k === b.k ? a.i - b.i : a.k === null ? 1 : -1;
    return a.k - b.k || a.i - b.i;
  });
  return keyed.map((x) => x.t);
}

/**
 * A unit's threads in reading order: the reply's before each file's (files in tab order); within a source by the
 * position of the block they hang from; a thread on an answer right after the thread it hangs under (by message, then
 * by block). Threads whose block or parent no longer exists come last, in their stored order.
 */
export function threadsInReadingOrder(unit: ReviewUnit): Thread[] {
  const byId = new Map(unit.threads.map((t) => [t.id, t]));
  const sources = [unit.reply, ...unit.files];
  const sourceIndex = new Map(sources.map((s, i) => [s.id, i]));
  const BLOCKS = 100_000;

  const rootKey = (t: Thread): number | null => {
    const at = sourceIndex.get(t.anchor.sourceId);
    if (at === undefined) return null;
    const block = sources[at].blocks.findIndex((b) => b.id === t.anchor.blockId);
    return block < 0 ? null : at * BLOCKS + block;
  };
  const childKey = (parent: Thread) => (t: Thread): number | null => {
    if (!t.anchor.sourceId.startsWith(MESSAGE_PREFIX)) return null;
    const id = t.anchor.sourceId.slice(MESSAGE_PREFIX.length);
    const message = parent.messages.findIndex((m) => m.id === id);
    if (message < 0) return null;
    const block = (parent.messages[message].blocks ?? []).findIndex((b) => b.id === t.anchor.blockId);
    return block < 0 ? null : message * BLOCKS + block;
  };

  const children = new Map<string, Thread[]>();
  const roots: Thread[] = [];
  const lost: Thread[] = [];
  for (const t of unit.threads) {
    if (t.parentThreadId === null) (rootKey(t) === null ? lost : roots).push(t);
    else if (byId.has(t.parentThreadId)) children.set(t.parentThreadId, [...(children.get(t.parentThreadId) ?? []), t]);
    else lost.push(t);
  }

  const out: Thread[] = [];
  const seen = new Set<string>();
  const visit = (t: Thread) => {
    if (seen.has(t.id)) return;
    seen.add(t.id);
    out.push(t);
    for (const child of sortedBy(children.get(t.id) ?? [], childKey(t))) visit(child);
  };

  for (const t of sortedBy(roots, rootKey)) visit(t);
  for (const t of lost) visit(t);
  // Threads naming each other as parent are reached from nowhere: keep them, in their stored order.
  for (const t of unit.threads) visit(t);
  return out;
}
