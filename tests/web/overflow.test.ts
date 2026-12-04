import { describe, expect, it } from 'vitest';
import { overflowEdges } from '../../src/web/overflow.js';

describe('overflowEdges', () => {
  it.each([
    [0, 100, 100, null],
    [0, 300, 100, 'end'],
    [200, 300, 100, 'start'],
    [50, 300, 100, 'both'],
    [0, 100.6, 100, null],
    [199.5, 300, 100, 'start'],
    [0.4, 300, 100, 'end'],
  ] as const)('scrollLeft %d of %d in %d gives %s', (left, width, client, expected) => {
    expect(overflowEdges(left, width, client)).toBe(expected);
  });
});
