import { describe, expect, it } from 'vitest';
import { markdownImageRefs } from '../../src/server/images.js';

describe('markdownImageRefs', () => {
  it('collects inline and reference images', () => {
    expect(markdownImageRefs('![a](a.png)\n\n![b][r]\n\n[r]: b.png')).toEqual(['a.png', 'b.png']);
  });

  it('uses the first of two definitions with the same label, as the renderer does', () => {
    expect(markdownImageRefs('![b][r]\n\n[r]: first.png\n[R]: second.png')).toEqual(['first.png']);
  });

  // The panel shows a link to a local image file as the image (agents often link the chart they saved).
  it('collects links to local image files, inline and by reference', () => {
    const md = [
      '[chart](reports/wave.PNG) and [open](<C:/Users/me/My Charts/a.jpg>)',
      '',
      '[ref][c]',
      '',
      '[c]: /C:/out/c.webp',
    ].join('\n');
    expect(markdownImageRefs(md)).toEqual(['reports/wave.PNG', 'C:/Users/me/My Charts/a.jpg', '/C:/out/c.webp']);
  });

  it('skips links that are not local image files', () => {
    const md = '[code](src/a.ts) [web](https://example.com/a.png) [line](img/a.png:3) [dir](img/) [none](img/a) [proto](a.constructor) [unc](//host/share/a.png) [unc2](<\\\\\\\\host\\\\share\\\\a.png>)';
    expect(markdownImageRefs(md)).toEqual([]);
  });
});
