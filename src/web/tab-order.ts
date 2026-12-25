import type { ReviewUnit, Thread } from '../shared/types.js';
import { rootSourceId } from './unit-context.js';

export interface SourceStats {
  /** Threads answered and waiting for the reader ('awaiting'), as the thread bar's "answered" counts them. */
  answered: number;
  /** Threads whose fork is answering right now. */
  answering: number;
  /**
   * When a question was last sent on this source (ms since epoch), or null when no sent question has a valid
   * time. Answers do not move it, so tabs stay put while the reader reads. Sending an old draft or retrying a
   * question keeps the time it was first written; that is accepted.
   */
  lastAsked: number | null;
}

const rootedOn = (unit: ReviewUnit, sourceId: string): Thread[] => unit.threads.filter((t) => rootSourceId(unit, t) === sourceId);

/** The threads under one tab (a unit's reply or one of its files), nested threads included. */
export function sourceStats(unit: ReviewUnit, sourceId: string): SourceStats {
  let answered = 0;
  let answering = 0;
  let lastAsked: number | null = null;
  for (const t of rootedOn(unit, sourceId)) {
    if (t.status === 'awaiting') answered++;
    else if (t.status === 'answering') answering++;
    if (t.status === 'draft') continue;
    for (const m of t.messages) {
      if (m.role !== 'user') continue;
      const at = Date.parse(m.createdAt);
      if (!Number.isNaN(at) && (lastAsked === null || at > lastAsked)) lastAsked = at;
    }
  }
  return { answered, answering, lastAsked };
}

/** The unit's files (in file order) with at least one sent question rooted on them. */
export function askedFileIds(unit: ReviewUnit): string[] {
  const asked = new Set(unit.threads.filter((t) => t.status !== 'draft').map((t) => rootSourceId(unit, t)));
  return unit.files.filter((f) => asked.has(f.id)).map((f) => f.id);
}

export interface OrderItem {
  group: 'latest' | 'temp' | 'preview';
  lastAsked: number | null;
}

const GROUP_RANK: Record<OrderItem['group'], number> = { latest: 0, temp: 1, preview: 2 };

/**
 * Tabs after the pinned conversation tab: those asked about first, newest question first; then the latest
 * turn's files, earlier turns' files and file previews, each in the order given. Stable.
 */
export function orderTabs<T extends OrderItem>(items: T[]): T[] {
  return items
    .map((item, i) => ({ item, i }))
    .sort((a, b) => {
      const ka = a.item.lastAsked;
      const kb = b.item.lastAsked;
      if (ka !== null || kb !== null) {
        if (ka === null) return 1;
        if (kb === null) return -1;
        return kb - ka || a.i - b.i;
      }
      return GROUP_RANK[a.item.group] - GROUP_RANK[b.item.group] || a.i - b.i;
    })
    .map((x) => x.item);
}
