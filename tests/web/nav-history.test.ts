import { describe, expect, it } from 'vitest';
import { removeTab, renameTab, startHistory, step, visit, type NavHistory } from '../../src/web/nav-history.js';

const S = 'stream';
const opts = { streamTab: S };
const tabs = (h: NavHistory) => h.entries.map((e) => e.tab);
/** Visits each tab in turn, starting on the stream. */
function through(...list: string[]): NavHistory {
  let h = startHistory(S);
  for (const t of list) h = visit(h, h.entries[h.index], { tab: t }, opts);
  return h;
}
const all = () => true;

describe('nav-history', () => {
  it('visit appends and drops forward entries', () => {
    let h = through('a', 'b');
    h = step(h, { tab: 'b' }, -1, all)!.history;
    h = visit(h, { tab: 'a' }, { tab: 'c' }, opts);
    expect(tabs(h)).toEqual([S, 'a', 'c']);
    expect(h.index).toBe(2);
  });

  it('visit on the same tab only updates unless it is a jump on the conversation', () => {
    const anchor = { unitId: 'u1', offset: 40 };
    let h = visit(startHistory(S), { tab: S, anchor }, { tab: S }, opts);
    expect(h.entries).toEqual([{ tab: S, anchor }]);
    h = visit(h, { tab: S, anchor }, { tab: S }, { ...opts, jump: true });
    expect(tabs(h)).toEqual([S, S]);
    expect(h.index).toBe(1);
  });

  it('a jump within a file tab adds no step', () => {
    const h = through('a');
    expect(tabs(visit(h, { tab: 'a' }, { tab: 'a' }, { ...opts, jump: true }))).toEqual([S, 'a']);
  });

  it('keeps at most the limit, dropping the oldest', () => {
    let h = startHistory(S);
    for (const t of ['a', 'b', 'c', 'd', 'e']) h = visit(h, h.entries[h.index], { tab: t }, { ...opts, limit: 3 });
    expect(tabs(h)).toEqual(['c', 'd', 'e']);
    expect(h.index).toBe(2);
  });

  it('step records where it left and skips tabs that are gone', () => {
    const h = through('a', 'b');
    const back = step(h, { tab: 'b' }, -1, (t) => t !== 'a')!;
    expect(back.entry.tab).toBe(S);
    expect(back.history.index).toBe(0);
    const anchor = { unitId: 'u1', offset: 5 };
    const forward = step(back.history, { tab: S, anchor }, 1, (t) => t !== 'a')!;
    expect(forward.entry.tab).toBe('b');
    expect(forward.history.entries[0]).toEqual({ tab: S, anchor });
  });

  it('step returns null at either end', () => {
    const h = through('a');
    expect(step(h, { tab: 'a' }, 1, all)).toBeNull();
    expect(step(startHistory(S), { tab: S }, -1, all)).toBeNull();
  });

  it('does not change the history it was given', () => {
    const h = through('a', 'b');
    const copy = JSON.parse(JSON.stringify(h));
    visit(h, { tab: 'b' }, { tab: 'c' }, opts);
    step(h, { tab: 'b', anchor: null }, -1, all);
    renameTab(h, 'a', 'z');
    removeTab(h, 'a');
    expect(h).toEqual(copy);
  });

  it('renameTab merges with a neighbour on the same tab', () => {
    const h = renameTab(through('p1', 'x'), 'p1', 'x');
    expect(tabs(h)).toEqual([S, 'x']);
    expect(h.index).toBe(1);
  });

  it('removeTab moves the index to the previous surviving entry', () => {
    const h = removeTab(through('a', 'b', 'a'), 'a');
    expect(tabs(h)).toEqual([S, 'b']);
    expect(h.index).toBe(1);
  });

  it('removeTab of the current entry falls back to the one before it', () => {
    let h = through('a', 'b', 'c');
    h = step(h, { tab: 'c' }, -1, all)!.history;
    h = removeTab(h, 'b');
    expect(tabs(h)).toEqual([S, 'a', 'c']);
    expect(h.index).toBe(1);
  });

  it('removeTab merges entries that become neighbours', () => {
    const h = removeTab(through('a', 'b', 'a', 'c'), 'b');
    expect(tabs(h)).toEqual([S, 'a', 'c']);
    expect(h.index).toBe(2);
  });

  it('merged file places keep the position recorded last', () => {
    const a1 = { tab: 'a', file: { top: 100, height: 900 } };
    const a2 = { tab: 'a', file: { top: 500, height: 900 } };
    const h = removeTab({ entries: [{ tab: S }, a1, { tab: 'b' }, a2, { tab: 'c' }], index: 4 }, 'b');
    expect(h.entries).toEqual([{ tab: S }, a2, { tab: 'c' }]);
    expect(h.index).toBe(2);
  });

  it('a merged file place without a position keeps the one there was', () => {
    const a = { tab: 'a', file: { top: 100, height: 900 } };
    const h = removeTab({ entries: [a, { tab: 'b' }, { tab: 'a' }], index: 2 }, 'b');
    expect(h.entries).toEqual([a]);
  });
});
