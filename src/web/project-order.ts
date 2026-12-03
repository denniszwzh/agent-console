import { MAX_PROJECT_ORDER } from '../shared/ui-settings.js';
import type { ProjectGroup } from './grouping.js';

export interface ProjectMove {
  key: string;
  target: string;
  place: 'before' | 'after' | 'swap';
}

/** Groups missing from `projectOrder` come first (auto order), then the ordered ones; unknown order keys are ignored. */
export function orderGroups(groups: ProjectGroup[], projectOrder: readonly string[]): ProjectGroup[] {
  const rank = new Map<string, number>();
  projectOrder.forEach((key, i) => {
    if (!rank.has(key)) rank.set(key, i);
  });
  const fresh = groups.filter((g) => !rank.has(g.key));
  const ordered = groups.filter((g) => rank.has(g.key)).sort((a, b) => rank.get(a.key)! - rank.get(b.key)!);
  return [...fresh, ...ordered];
}

/** Keys of the groups on screen (in screen order), followed by the hidden groups' keys (in `allGroups` order). */
export function presentProjectKeys(shownGroups: ProjectGroup[], allGroups: ProjectGroup[]): string[] {
  const keys = shownGroups.map((g) => g.key);
  const seen = new Set(keys);
  for (const g of allGroups) {
    if (!seen.has(g.key)) {
      seen.add(g.key);
      keys.push(g.key);
    }
  }
  return keys;
}

/** Apply a move to the stored order; new (unordered) projects are written in at the top first. */
export function applyMove(projectOrder: readonly string[], presentKeys: readonly string[], move: ProjectMove): string[] {
  const known = new Set(projectOrder);
  const fresh = presentKeys.filter((k) => !known.has(k));
  const full = [...fresh, ...projectOrder];
  const from = full.indexOf(move.key);
  const to = full.indexOf(move.target);
  if (from < 0 || to < 0 || move.key === move.target) return full;

  if (move.place === 'swap') {
    full[from] = move.target;
    full[to] = move.key;
  } else {
    full.splice(from, 1);
    const at = full.indexOf(move.target);
    full.splice(move.place === 'before' ? at : at + 1, 0, move.key);
  }

  const present = new Set(presentKeys);
  while (full.length > MAX_PROJECT_ORDER) {
    let i = full.length - 1;
    while (i >= 0 && present.has(full[i])) i--;
    if (i < 0) break;
    full.splice(i, 1);
  }
  return full;
}

/** Vertical extent of one project group, measured when a drag starts. */
export interface Span {
  top: number;
  bottom: number;
}

const middle = (s: Span) => (s.top + s.bottom) / 2;

/**
 * Where the group at `index`, dragged by `dy` pixels, would land. It takes a neighbour's slot once its leading edge
 * (bottom when moving down, top when moving up) passes that neighbour's middle, so tall groups move as easily as
 * short ones.
 */
export function dragTargetIndex(spans: readonly Span[], index: number, dy: number): number {
  let target = index;
  if (dy > 0) {
    const edge = spans[index].bottom + dy;
    for (let j = index + 1; j < spans.length && edge > middle(spans[j]); j++) target = j;
  } else if (dy < 0) {
    const edge = spans[index].top + dy;
    for (let j = index - 1; j >= 0 && edge < middle(spans[j]); j--) target = j;
  }
  return target;
}

/** How far group `j` slides to make room while the group at `index` hovers over slot `target`. */
export function dragShift(spans: readonly Span[], index: number, target: number, j: number): number {
  if (target > index && j > index && j <= target) return spans[index].top - spans[index + 1].top;
  if (target < index && j >= target && j < index) return spans[index].bottom - spans[index - 1].bottom;
  return 0;
}

/** The offset that puts the dragged group exactly into slot `target`. */
export function settleOffset(spans: readonly Span[], index: number, target: number): number {
  if (target > index) return spans[target].bottom - spans[index].bottom;
  if (target < index) return spans[target].top - spans[index].top;
  return 0;
}
