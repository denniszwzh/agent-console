import { describe, expect, it } from 'vitest';
import { markdownImageRefs } from '../../src/server/images.js';

describe('markdownImageRefs', () => {
  it('collects inline and reference images', () => {
    expect(markdownImageRefs('![a](a.png)\n\n![b][r]\n\n[r]: b.png')).toEqual(['a.png', 'b.png']);
  });

  it('uses the first of two definitions with the same label, as the renderer does', () => {
    expect(markdownImageRefs('![b][r]\n\n[r]: first.png\n[R]: second.png')).toEqual(['first.png']);
  });
});
