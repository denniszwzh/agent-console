import { describe, expect, it } from 'vitest';
import { applyMove, dragShift, dragTargetIndex, orderGroups, presentProjectKeys, settleOffset } from '../../src/web/project-order.js';
import type { ProjectGroup } from '../../src/web/grouping.js';

const g = (key: string): ProjectGroup => ({ key, root: key, name: key, sessions: [] });
const keys = (groups: ProjectGroup[]) => groups.map((x) => x.key);

describe('orderGroups', () => {
  it('puts unordered groups first in their auto order', () => {
    const groups = [g('n1'), g('a'), g('n2'), g('b')];
    expect(keys(orderGroups(groups, ['b', 'a']))).toEqual(['n1', 'n2', 'b', 'a']);
  });

  it('ignores order keys with no group', () => {
    expect(keys(orderGroups([g('a'), g('b')], ['gone', 'b', 'a']))).toEqual(['b', 'a']);
  });
});

describe('presentProjectKeys', () => {
  it('lists shown groups first', () => {
    expect(presentProjectKeys([g('b'), g('a')], [g('a'), g('h'), g('b')])).toEqual(['b', 'a', 'h']);
  });
});

describe('applyMove', () => {
  it('moves before and after a target', () => {
    expect(applyMove(['a', 'b', 'c'], ['a', 'b', 'c'], { key: 'c', target: 'a', place: 'before' })).toEqual(['c', 'a', 'b']);
    expect(applyMove(['a', 'b', 'c'], ['a', 'b', 'c'], { key: 'a', target: 'c', place: 'after' })).toEqual(['b', 'c', 'a']);
  });

  it('swaps with a visible neighbour and leaves hidden keys in place', () => {
    expect(applyMove(['a', 'h', 'b'], ['a', 'h', 'b'], { key: 'b', target: 'a', place: 'swap' })).toEqual(['b', 'h', 'a']);
  });

  it('writes new projects into the order', () => {
    expect(applyMove(['a'], ['n', 'a'], { key: 'a', target: 'n', place: 'before' })).toEqual(['a', 'n']);
  });

  it('keeps stale keys in place when moving', () => {
    expect(applyMove(['a', 'gone', 'b', 'c'], ['a', 'b', 'c'], { key: 'c', target: 'b', place: 'before' })).toEqual([
      'a',
      'gone',
      'c',
      'b',
    ]);
  });

  it('is a no-op for unknown keys or self moves', () => {
    expect(applyMove(['a', 'b'], ['a', 'b'], { key: 'x', target: 'a', place: 'before' })).toEqual(['a', 'b']);
    expect(applyMove(['a', 'b'], ['a', 'b'], { key: 'a', target: 'x', place: 'after' })).toEqual(['a', 'b']);
    expect(applyMove(['a', 'b'], ['a', 'b'], { key: 'a', target: 'a', place: 'swap' })).toEqual(['a', 'b']);
  });

  it('drops stale keys from the end past the cap', () => {
    const order = ['a', ...Array.from({ length: 999 }, (_, i) => `s${i}`)];
    expect(order).toHaveLength(1000);
    const result = applyMove(order, ['n', 'a'], { key: 'a', target: 'n', place: 'before' });
    expect(result).toHaveLength(1000);
    expect(result.slice(0, 3)).toEqual(['a', 'n', 's0']);
    expect(result).not.toContain('s998');
    expect(result).toContain('s997');
  });
});

// Three groups 40px tall with 6px gaps: a 0-40, b 46-86, c 92-132.
const SPANS = [
  { top: 0, bottom: 40 },
  { top: 46, bottom: 86 },
  { top: 92, bottom: 132 },
];

describe('dragTargetIndex', () => {
  it("stays put until the leading edge passes a neighbour's middle", () => {
    expect(dragTargetIndex(SPANS, 0, 0)).toBe(0);
    expect(dragTargetIndex(SPANS, 0, 25)).toBe(0); // bottom at 65, b's middle is 66
    expect(dragTargetIndex(SPANS, 0, 27)).toBe(1);
    expect(dragTargetIndex(SPANS, 0, 73)).toBe(2); // bottom at 113, c's middle is 112
  });

  it('moves up by the top edge', () => {
    expect(dragTargetIndex(SPANS, 2, -25)).toBe(2); // top at 67
    expect(dragTargetIndex(SPANS, 2, -27)).toBe(1); // top at 65
    expect(dragTargetIndex(SPANS, 2, -73)).toBe(0); // top at 19, a's middle is 20
  });

  it('clamps past either end', () => {
    expect(dragTargetIndex(SPANS, 1, 1000)).toBe(2);
    expect(dragTargetIndex(SPANS, 1, -1000)).toBe(0);
  });

  it('lets a tall group pass a short neighbour quickly', () => {
    const spans = [
      { top: 0, bottom: 400 },
      { top: 406, bottom: 446 },
    ];
    expect(dragTargetIndex(spans, 0, 27)).toBe(1);
  });
});

describe('dragShift and settleOffset', () => {
  it('slides the passed groups up by one slot when dragging down', () => {
    expect([0, 1, 2].map((j) => dragShift(SPANS, 0, 2, j))).toEqual([0, -46, -46]);
    expect(settleOffset(SPANS, 0, 2)).toBe(92);
  });

  it('slides the passed groups down by one slot when dragging up', () => {
    expect([0, 1, 2].map((j) => dragShift(SPANS, 2, 0, j))).toEqual([46, 46, 0]);
    expect(settleOffset(SPANS, 2, 0)).toBe(-92);
  });

  it('moves nothing while over its own slot', () => {
    expect([0, 1, 2].map((j) => dragShift(SPANS, 1, 1, j))).toEqual([0, 0, 0]);
    expect(settleOffset(SPANS, 1, 1)).toBe(0);
  });
});
