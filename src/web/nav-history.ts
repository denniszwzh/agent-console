import type { StreamAnchor } from './scroll.js';

/** Places kept for going back and forward; the oldest are dropped past this. */
export const NAV_LIMIT = 50;

/** Where the reader was in a file tab. */
export interface FilePlace {
  top: number;
  /** The content's height then: once it is as tall again, late content (diagrams, images) is in place. */
  height: number;
  /** What a preview showed then (part of the file, document or lines): the position means nothing in another view. */
  view?: string;
}

/** A place in one conversation view: a tab and the reading position in it. */
export interface NavEntry {
  tab: string;
  /** The conversation tab only: where the reader was (null = at the bottom; undefined = not recorded). */
  anchor?: StreamAnchor | null;
  /** File tabs only: where the reader was (undefined = not recorded). */
  file?: FilePlace;
}

/** Like a browser's history, but of the panel's own tabs and jumps. Every function returns a new value. */
export interface NavHistory {
  entries: NavEntry[];
  index: number;
}

export interface VisitOptions {
  /** A jump within the conversation tab (a notification, a thread-bar chip) is a step even on the same tab. */
  jump?: boolean;
  limit?: number;
  /** The conversation tab's id, where jumps count as steps. */
  streamTab?: string;
}

export function startHistory(tab: string): NavHistory {
  return { entries: [{ tab }], index: 0 };
}

function withCurrent(h: NavHistory, leaving: NavEntry): NavEntry[] {
  const entries = [...h.entries];
  if (h.index >= 0 && h.index < entries.length) entries[h.index] = leaving;
  return entries;
}

/**
 * Leaves the current place (recorded as `leaving`) for `next`: forward entries are dropped and the oldest past
 * the limit. Going to the tab already shown only records `leaving`, unless it is a jump on the conversation tab.
 */
export function visit(h: NavHistory, leaving: NavEntry, next: NavEntry, opts: VisitOptions = {}): NavHistory {
  const entries = withCurrent(h, leaving);
  const stepInPlace = opts.jump === true && opts.streamTab !== undefined && next.tab === opts.streamTab;
  if (next.tab === leaving.tab && !stepInPlace) return { entries, index: h.index };
  const kept = [...entries.slice(0, h.index + 1), next];
  const limit = opts.limit ?? NAV_LIMIT;
  const trimmed = kept.length > limit ? kept.slice(kept.length - limit) : kept;
  return { entries: trimmed, index: trimmed.length - 1 };
}

/** Back (-1) or forward (1) to the nearest place whose tab still `exists`; null when there is none. */
export function step(h: NavHistory, leaving: NavEntry, dir: -1 | 1, exists: (tab: string) => boolean): { history: NavHistory; entry: NavEntry } | null {
  for (let i = h.index + dir; i >= 0 && i < h.entries.length; i += dir) {
    if (!exists(h.entries[i].tab)) continue;
    const entries = withCurrent(h, leaving);
    return { history: { entries, index: i }, entry: entries[i] };
  }
  return null;
}

const sameAnchor = (a: StreamAnchor | null | undefined, b: StreamAnchor | null | undefined) =>
  a === b || (!!a && !!b && a.unitId === b.unitId && a.offset === b.offset);

/**
 * Merges neighbours that are the same place, keeping the index on the merged entry. Two visits to one file tab are
 * the same place wherever the reader was in it; the later position is kept.
 */
function collapse(entries: NavEntry[], index: number): NavHistory {
  const out: NavEntry[] = [];
  let at = 0;
  entries.forEach((e, i) => {
    const prev = out[out.length - 1];
    if (prev && prev.tab === e.tab && sameAnchor(prev.anchor, e.anchor)) {
      if (e.file) out[out.length - 1] = { ...prev, file: e.file };
      if (i === index) at = out.length - 1;
      return;
    }
    out.push(e);
    if (i === index) at = out.length - 1;
  });
  return { entries: out, index: out.length === 0 ? -1 : at };
}

/** A tab got a new id (a preview folded into another tab of the same file). */
export function renameTab(h: NavHistory, from: string, to: string): NavHistory {
  return collapse(
    h.entries.map((e) => (e.tab === from ? { ...e, tab: to } : e)),
    h.index,
  );
}

/** A tab was closed: its places go, and the index moves to the nearest surviving place before it. */
export function removeTab(h: NavHistory, tab: string): NavHistory {
  const entries: NavEntry[] = [];
  let index = 0;
  h.entries.forEach((e, i) => {
    if (e.tab !== tab) entries.push(e);
    if (i === h.index) index = Math.max(0, entries.length - 1);
  });
  return collapse(entries, index);
}
