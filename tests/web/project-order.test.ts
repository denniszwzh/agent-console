import { describe, expect, it } from 'vitest';
import { applyMove, dropPlace, orderGroups, presentProjectKeys } from '../../src/web/project-order.js';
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

describe('dropPlace', () => {
  it('splits the target rectangle at its middle', () => {
    const rect = { top: 0, height: 40 };
    expect(dropPlace(10, rect)).toBe('before');
    expect(dropPlace(20, rect)).toBe('after');
    expect(dropPlace(30, rect)).toBe('after');
  });
});
