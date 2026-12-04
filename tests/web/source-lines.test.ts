import { describe, expect, it } from 'vitest';
import { countLines, uncoveredLines } from '../../src/web/source-lines.js';

describe('countLines', () => {
  it.each([['', 0], ['a', 1], ['a\n', 1], ['a\n\n', 2], ['\n\na\n\n\n', 5], ['a\r\n\r\nb\r\n', 3]] as const)('%j has %i lines', (text, n) => {
    expect(countLines(text)).toBe(n);
  });
});

describe('uncoveredLines', () => {
  it('lists the blank lines before each block and after the last', () => {
    expect(uncoveredLines([{ startLine: 3, endLine: 4 }, { startLine: 7, endLine: 7 }], 9)).toEqual({ before: [[1, 2], [5, 6]], tail: [8, 9] });
  });
  it('lists nothing when the blocks cover every line', () => {
    expect(uncoveredLines([{ startLine: 1, endLine: 2 }, { startLine: 3, endLine: 3 }], 3)).toEqual({ before: [[], []], tail: [] });
  });
  it('handles an empty file', () => {
    expect(uncoveredLines([], 0)).toEqual({ before: [], tail: [] });
  });
  it('never invents lines when the content is shorter than the blocks say', () => {
    expect(uncoveredLines([{ startLine: 1, endLine: 5 }], 3)).toEqual({ before: [[]], tail: [] });
  });
});
