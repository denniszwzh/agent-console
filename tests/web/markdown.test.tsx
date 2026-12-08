// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const mermaidMock = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(async (_id: string, _code: string) => ({ svg: '<svg xmlns="http://www.w3.org/2000/svg"></svg>' })),
}));
vi.mock('mermaid', () => ({ default: mermaidMock }));

import { Markdown } from '../../src/web/components/Markdown.js';

afterEach(cleanup);

describe('Markdown', () => {
  it('Markdown does not render raw html', () => {
    const { container } = render(<Markdown content={'Hello <script>alert(1)</script> <b>bold</b>'} />);
    expect(container.querySelector('script')).toBeNull();
    expect(container.querySelector('b')).toBeNull();
    expect(container.textContent).toContain('<script>');
  });

  it('mermaid block renders via Mermaid component', async () => {
    render(<Markdown content={'```mermaid\ngraph TD; A-->B\n```'} />);
    await waitFor(() => expect(mermaidMock.render).toHaveBeenCalled());
    expect(mermaidMock.render.mock.calls[0][1]).toBe('graph TD; A-->B');
    expect(mermaidMock.initialize).toHaveBeenCalledWith(expect.objectContaining({ securityLevel: 'strict', look: 'neo', theme: 'base', themeVariables: expect.objectContaining({ primaryBorderColor: '#2f6f8f' }) }));
    const img = await screen.findByRole('img', { name: 'Mermaid diagram' });
    expect(img.getAttribute('src')).toMatch(/^data:image\/svg\+xml;base64,/);
  });

  it('a diagram with HTML line breaks in its labels becomes an image the browser can load', async () => {
    mermaidMock.render.mockResolvedValueOnce({
      svg:
        '<svg xmlns="http://www.w3.org/2000/svg" style="max-width: 120px;"><foreignObject><div xmlns="http://www.w3.org/1999/xhtml"><p>CLI<br>主工作階段</p></div></foreignObject></svg>',
    });
    render(<Markdown content={'```mermaid\nflowchart TB\n  A["CLI<br/>主工作階段"]\n```'} />);
    const img = await screen.findByRole('img', { name: 'Mermaid diagram' });
    const b64 = img.getAttribute('src')!.split(',')[1];
    const svg = new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
    expect(new DOMParser().parseFromString(svg, 'image/svg+xml').getElementsByTagName('parsererror')).toHaveLength(0);
    expect(svg).toContain('<br />');
    expect(img.style.width).toBe('120px');
  });

  it('uses the dark panel colours in dark mode and re-renders when the OS scheme changes', async () => {
    let dark = true;
    const listeners = new Set<() => void>();
    vi.stubGlobal('matchMedia', (q: string) => ({
      get matches() {
        return q.includes('dark') && dark;
      },
      addEventListener: (_: string, l: () => void) => listeners.add(l),
      removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    }));
    try {
      mermaidMock.initialize.mockClear();
      render(<Markdown content={'```mermaid\ngraph TD; X-->Y\n```'} />);
      await waitFor(() => expect(mermaidMock.initialize).toHaveBeenLastCalledWith(expect.objectContaining({ themeVariables: expect.objectContaining({ darkMode: true, background: '#1f2226' }) })));
      dark = false;
      act(() => listeners.forEach((l) => l()));
      await waitFor(() => expect(mermaidMock.initialize).toHaveBeenLastCalledWith(expect.objectContaining({ themeVariables: expect.objectContaining({ background: '#fffefb' }) })));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('shows source and error when mermaid fails', async () => {
    mermaidMock.render.mockRejectedValueOnce(new Error('Parse error on line 1'));
    render(<Markdown content={'```mermaid\nnot a graph\n```'} />);
    expect(await screen.findByText(/Parse error on line 1/)).toBeTruthy();
    expect(screen.getByText('not a graph')).toBeTruthy();
  });

  it('svg block renders as a data image', () => {
    render(<Markdown content={'```svg\n<svg xmlns="http://www.w3.org/2000/svg"><circle r="4"/></svg>\n```'} />);
    const img = screen.getByRole('img');
    expect(img.getAttribute('src')).toMatch(/^data:image\/svg\+xml;base64,/);
  });

  it('svg block with a script runs in a sandboxed frame instead of an image', () => {
    const code =
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 600"><g id="p"/><script><![CDATA[draw()]]></script></svg>';
    const { container } = render(<Markdown content={'```svg\n' + code + '\n```'} />);
    expect(container.querySelector('img')).toBeNull();
    const frame = container.querySelector('iframe')!;
    expect(frame.getAttribute('src')).toBe('/svg-frame');
    // allow-scripts without allow-same-origin: an opaque origin with no access to the panel.
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    expect(frame.style.aspectRatio).toBe('1200 / 600');
    const post = vi.fn();
    Object.defineProperty(frame, 'contentWindow', { value: { postMessage: post } });
    fireEvent.load(frame);
    // The frame's origin is opaque ("null"), so the target origin can only be '*'.
    expect(post.mock.calls).toEqual([[code, '*']]);
    expect(container.textContent).toMatch(/isolated frame/i);
    // A second load means the svg's script navigated the frame: it is removed, never fed again.
    fireEvent.load(frame);
    expect(post).toHaveBeenCalledTimes(1);
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.textContent).toMatch(/navigate away/i);
  });

  it('a changed svg gets a fresh frame', () => {
    const svg = (n: number) => '```svg\n<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><script>' + n + '</script></svg>\n```';
    const { container, rerender } = render(<Markdown content={svg(1)} />);
    const first = container.querySelector('iframe')!;
    rerender(<Markdown content={svg(2)} />);
    expect(container.querySelector('iframe')).not.toBe(first);
  });

  it('svg with an event handler attribute also goes to the frame; plain svg stays an image', () => {
    const { container } = render(
      <Markdown content={'```svg\n<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20" onload="x()"><circle r="4"/></svg>\n```'} />,
    );
    const frame = container.querySelector('iframe')!;
    expect(frame.style.aspectRatio).toBe('40 / 20');
    cleanup();
    const plain = render(<Markdown content={'```svg\n<svg xmlns="http://www.w3.org/2000/svg"><text>onboarding = 1</text></svg>\n```'} />);
    expect(plain.container.querySelector('iframe')).toBeNull();
    expect(plain.container.querySelector('img')).not.toBeNull();
  });

  it('rewrites local images and refuses remote ones', () => {
    const { container } = render(
      <Markdown
        content={'![local](img/a.png) ![win](<C:\\pics\\b.png>) ![remote](https://example.com/c.png)'}
        imageUrl={(p) => `/api/units/u1/image?path=${encodeURIComponent(p)}`}
      />,
    );
    const srcs = [...container.querySelectorAll('img')].map((i) => i.getAttribute('src'));
    expect(srcs).toEqual([
      '/api/units/u1/image?path=img%2Fa.png',
      `/api/units/u1/image?path=${encodeURIComponent('C:\\pics\\b.png')}`,
    ]);
    expect(container.textContent).toContain('remote');
  });

  it('an image reference uses the first of two definitions with the same label, like a link', () => {
    const { container } = render(
      <Markdown content={'![pic][r]\n\n[r]: img/first.png\n[R]: img/second.png'} imageUrl={(p) => `/img?path=${encodeURIComponent(p)}`} />,
    );
    expect(container.querySelector('img')!.getAttribute('src')).toBe('/img?path=img%2Ffirst.png');
  });

  it('keeps the rendered code block and link DOM across re-renders (a text selection survives)', () => {
    const content = '```ts\nconst a = 1;\n```\n\n[link](https://example.com)';
    const { container, rerender } = render(<Markdown content={content} imageUrl={(p) => `/a/${p}`} />);
    const pre = container.querySelector('pre');
    const link = container.querySelector('a');
    rerender(<Markdown content={content} imageUrl={(p) => `/b/${p}`} />);
    expect(container.querySelector('pre')).toBe(pre);
    expect(container.querySelector('a')).toBe(link);
  });

  it('uses the latest imageUrl after a re-render', () => {
    const { container, rerender } = render(<Markdown content={'![x](img/a.png)'} imageUrl={(p) => `/a/${p}`} />);
    rerender(<Markdown content={'![x](img/a.png)'} imageUrl={(p) => `/b/${p}`} />);
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/b/img/a.png');
  });

  it('file links call onFileLink instead of opening a tab', () => {
    const onFileLink = vi.fn();
    const { container } = render(<Markdown content="[a](src/a.ts:42)" onFileLink={onFileLink} />);
    expect(container.querySelector('a')).toBeNull();
    const btn = container.querySelector('button.file-link') as HTMLButtonElement;
    fireEvent.click(btn);
    expect(onFileLink).toHaveBeenCalledWith('src/a.ts:42', { path: 'src/a.ts', line: 42 });
  });

  it('Windows paths survive URL sanitising', () => {
    const onFileLink = vi.fn();
    const { container } = render(<Markdown content={'[w](<C:\\x\\a.ts>)'} onFileLink={onFileLink} />);
    fireEvent.click(container.querySelector('button.file-link')!);
    expect(onFileLink.mock.calls[0][0]).toBe('C:\\x\\a.ts');
  });

  it('reference-style file links in the same block work', () => {
    const onFileLink = vi.fn();
    const { container } = render(<Markdown content={'See [a][r].\n\n[r]: src/a.ts:7'} onFileLink={onFileLink} />);
    fireEvent.click(container.querySelector('button.file-link')!);
    expect(onFileLink).toHaveBeenCalledWith('src/a.ts:7', { path: 'src/a.ts', line: 7 });
  });

  it('a reference uses the first of two definitions with the same label', () => {
    const onFileLink = vi.fn();
    const { container } = render(
      <Markdown content={'See [a][r].\n\n[r]: src/first.ts:1\n[R]: src/second.ts:2'} onFileLink={onFileLink} />,
    );
    fireEvent.click(container.querySelector('button.file-link')!);
    expect(onFileLink).toHaveBeenCalledWith('src/first.ts:1', { path: 'src/first.ts', line: 1 });
  });

  it('web links still open in a new tab', () => {
    const onFileLink = vi.fn();
    const { container } = render(<Markdown content="[x](https://x.dev)" onFileLink={onFileLink} />);
    const a = container.querySelector('a')!;
    expect(a.getAttribute('target')).toBe('_blank');
    fireEvent.click(a);
    expect(onFileLink).not.toHaveBeenCalled();
  });

  it('without onFileLink a file link is plain text', () => {
    const { container } = render(<Markdown content="[a](src/a.ts:42)" />);
    const span = container.querySelector('span.file-link-disabled')!;
    expect(span.textContent).toBe('a');
    expect(span.getAttribute('title')).toBe("Links inside a preview can't be opened");
    expect(container.querySelector('a')).toBeNull();
  });

  describe('a link to a local image file', () => {
    const url = (p: string) => `/img?path=${encodeURIComponent(p)}`;

    it('shows the image, with the link as its caption', () => {
      const onFileLink = vi.fn();
      const { container } = render(
        <Markdown content={'Chart: [wave chart](<C:/out/My Charts/wave.png>) done.'} imageUrl={url} onFileLink={onFileLink} />,
      );
      const box = container.querySelector('p > span.linked-image')!;
      const img = box.querySelector('img')!;
      expect(img.getAttribute('src')).toBe(url('C:/out/My Charts/wave.png'));
      // The caption names the image; the alt text does not repeat it.
      expect(img.getAttribute('alt')).toBe('');
      const link = box.querySelector('.linked-image-caption button.file-link') as HTMLButtonElement;
      expect(link.textContent).toBe('wave chart');
      fireEvent.click(link);
      expect(onFileLink).toHaveBeenCalledWith('C:/out/My Charts/wave.png', { path: 'C:/out/My Charts/wave.png' });
    });

    it('also by reference', () => {
      const { container } = render(<Markdown content={'See [it][c].\n\n[c]: reports/c.jpg'} imageUrl={url} onFileLink={vi.fn()} />);
      expect(container.querySelector('.linked-image img')?.getAttribute('src')).toBe(url('reports/c.jpg'));
    });

    it('passes Windows paths through unchanged: leading slash, backslashes in angle brackets', () => {
      const { container } = render(
        <Markdown content={'[a](/C:/out/a.png) [b](<C:\\out\\My Charts\\b.webp>)'} imageUrl={url} onFileLink={vi.fn()} />,
      );
      const srcs = [...container.querySelectorAll('.linked-image img')].map((i) => i.getAttribute('src'));
      expect(srcs).toEqual([url('/C:/out/a.png'), url('C:\\out\\My Charts\\b.webp')]);
    });

    it('shows one picture for a link that wraps an image', () => {
      const { container } = render(<Markdown content="[![thumb](img/a.png)](img/b.png)" imageUrl={url} onFileLink={vi.fn()} />);
      expect(container.querySelector('.linked-image')).toBeNull();
      expect([...container.querySelectorAll('img')].map((i) => i.getAttribute('src'))).toEqual([url('img/a.png')]);
    });

    it('falls back to the plain link when the image does not load', () => {
      const { container } = render(<Markdown content="[chart](img/gone.png)" imageUrl={url} onFileLink={vi.fn()} />);
      fireEvent.error(container.querySelector('.linked-image img')!);
      expect(container.querySelector('.linked-image')).toBeNull();
      expect(container.querySelector('button.file-link')?.textContent).toBe('chart');
    });

    it('stays a plain link for a line link, another file type, a web URL, or without imageUrl', () => {
      const { container } = render(
        <Markdown
          content="[a](img/a.png:3) [b](src/b.ts) [c](https://x.dev/c.png)"
          imageUrl={url}
          onFileLink={vi.fn()}
        />,
      );
      expect(container.querySelector('.linked-image')).toBeNull();
      cleanup();
      const plain = render(<Markdown content="[d](img/d.png)" onFileLink={vi.fn()} />);
      expect(plain.container.querySelector('.linked-image')).toBeNull();
      expect(plain.container.querySelector('button.file-link')?.textContent).toBe('d');
    });
  });
});
