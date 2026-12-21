// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { FilePreview } from '../../src/shared/types.js';
import {
  FilePreviewView,
  PREVIEW_HIGHLIGHT_MAX_CHARS,
  PREVIEW_HIGHLIGHT_MAX_LINE_CHARS,
  PREVIEW_HIGHLIGHT_MAX_LINES,
  highlightable,
} from '../../src/web/components/FilePreview.js';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

function preview(over: Partial<FilePreview> = {}): FilePreview {
  const content = over.content ?? 'one\ntwo\nthree\nfour\nfive';
  return {
    path: 'src/a.txt',
    absolutePath: '/repo/src/a.txt',
    key: 'k',
    content,
    startLine: 1,
    lineCount: content.split('\n').length,
    ...over,
  };
}

describe('FilePreviewView', () => {
  it('shows a skeleton only after 300 ms while the file loads', () => {
    vi.useFakeTimers();
    const { container } = render(<FilePreviewView preview={null} target={{ path: 'src/a.txt' }} />);
    const skeleton = container.querySelector('.skeleton-file')!;
    expect(skeleton.getAttribute('aria-busy')).toBe('true');
    expect(skeleton.textContent).toBe('Loading');
    expect(container.querySelector('.skeleton-line')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(container.querySelectorAll('.skeleton-line').length).toBeGreaterThan(0);
  });

  it('shows the error instead of a skeleton when the file could not be loaded', () => {
    const { container } = render(<FilePreviewView preview={null} error="File not found or not readable" target={{ path: 'src/a.txt' }} />);
    expect(screen.getByText('File not found or not readable')).toBeTruthy();
    expect(container.querySelector('.skeleton')).toBeNull();
  });

  it('highlights the target line and scrolls it into view', () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const { container } = render(<FilePreviewView preview={preview()} target={{ path: 'src/a.txt', line: 3 }} />);
    const hl = container.querySelectorAll('.line.hl');
    expect(hl).toHaveLength(1);
    expect(hl[0]!.querySelector('.ln')!.textContent).toBe('3');
    expect(scroll).toHaveBeenCalledWith({ block: 'center' });
  });

  it('highlights a range', () => {
    const { container } = render(<FilePreviewView preview={preview()} target={{ path: 'src/a.txt', line: 2, endLine: 4 }} />);
    expect(container.querySelectorAll('.line.hl')).toHaveLength(3);
  });

  it('line past the end shows a note', () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const past = preview({ totalLines: 5, missedLine: { line: 9, reason: 'past-end' } });
    const { container } = render(<FilePreviewView preview={past} target={{ path: 'src/a.txt', line: 9 }} />);
    expect(screen.getByText('Line 9 is past the end of the file (5 lines)')).toBeTruthy();
    expect(container.querySelectorAll('.line.hl')).toHaveLength(0);
    expect(scroll).toHaveBeenCalledWith({ block: 'center' });
  });

  it('says when a line is too far into the file to search', () => {
    render(
      <FilePreviewView
        preview={preview({ truncated: true, content: 'x', lineCount: 1, missedLine: { line: 9000000, reason: 'too-far' } })}
        target={{ path: 'src/a.txt', line: 9000000 }}
      />,
    );
    expect(screen.getByText('Line 9,000,000 is too far into the file to find; only its first 256 MB are searched')).toBeTruthy();
  });

  describe('a window into a large file (issue #45)', () => {
    // Lines 7,333 to 8,000 of the issue's 8,000-line log.
    const content = Array.from({ length: 668 }, (_, i) => `line ${7333 + i}`).join('\n') + '\n';
    const tail = preview({ content, startLine: 7333, lineCount: 668, totalLines: 8000 });

    it('numbers the lines as in the file and highlights the target', () => {
      const scroll = vi.fn();
      Element.prototype.scrollIntoView = scroll;
      const { container } = render(<FilePreviewView preview={tail} target={{ path: 'large-preview.log', line: 7533 }} />);
      expect(container.querySelector('.line .ln')!.textContent).toBe('7333');
      const hl = container.querySelectorAll('.line.hl');
      expect(hl).toHaveLength(1);
      expect(hl[0]!.querySelector('.ln')!.textContent).toBe('7533');
      expect(hl[0]!.textContent).toContain('line 7533');
      expect(scroll).toHaveBeenCalledWith({ block: 'center' });
      expect(screen.queryByText(/past the end/)).toBeNull();
      expect(screen.getAllByText('Lines 7,333–8,000 of 8,000')).toHaveLength(2);
    });

    it('highlights the shown part of a range that starts before the window', () => {
      const { container } = render(<FilePreviewView preview={tail} target={{ path: 'large-preview.log', line: 7330, endLine: 7334 }} />);
      expect(Array.from(container.querySelectorAll('.line.hl')).map((l) => l.querySelector('.ln')!.textContent)).toEqual(['7333', '7334']);
    });

    it('pages to earlier lines and lands at the bottom of the new window', () => {
      const onPage = vi.fn();
      const { container, rerender } = render(
        <div className="file-pane">
          <FilePreviewView preview={tail} target={{ path: 'large-preview.log' }} onPage={onPage} />
        </div>,
      );
      expect(screen.queryByRole('button', { name: 'Later lines' })).toBeNull();
      fireEvent.click(screen.getAllByRole('button', { name: 'Earlier lines' })[0]!);
      expect(onPage).toHaveBeenCalledWith({ until: 7332 });
      const pane = container.querySelector('.file-pane') as HTMLElement;
      Object.defineProperty(pane, 'scrollHeight', { value: 5000, configurable: true });
      const earlier = preview({ content: 'line 3237\nline 3238', startLine: 3237, lineCount: 2, truncated: true });
      rerender(
        <div className="file-pane">
          <FilePreviewView preview={earlier} target={{ path: 'large-preview.log' }} onPage={onPage} />
        </div>,
      );
      expect(pane.scrollTop).toBe(5000);
      expect(container.querySelector('.line .ln')!.textContent).toBe('3237');
    });

    it('offers later lines at the start of a partial file and lands at the top', () => {
      const onPage = vi.fn();
      const head = preview({ content: 'a\nb\nc\n', lineCount: 3, truncated: true });
      const { container, rerender } = render(
        <div className="file-pane">
          <FilePreviewView preview={head} target={{ path: 'large-preview.log' }} onPage={onPage} />
        </div>,
      );
      expect(screen.getAllByText('Lines 1–3; the file goes on')).toHaveLength(2);
      expect(screen.queryByRole('button', { name: 'Earlier lines' })).toBeNull();
      fireEvent.click(screen.getAllByRole('button', { name: 'Later lines' })[1]!);
      expect(onPage).toHaveBeenCalledWith({ from: 4 });
      const pane = container.querySelector('.file-pane') as HTMLElement;
      pane.scrollTop = 900;
      rerender(
        <div className="file-pane">
          <FilePreviewView preview={preview({ content: 'd\n', startLine: 4, lineCount: 1, totalLines: 4 })} target={{ path: 'large-preview.log' }} onPage={onPage} />
        </div>,
      );
      expect(pane.scrollTop).toBe(0);
    });

    it('disables the buttons while a window loads and shows a failed load', () => {
      render(<FilePreviewView preview={tail} target={{ path: 'large-preview.log' }} onPage={() => {}} paging pageError="File not found or not readable" />);
      for (const b of screen.getAllByRole('button', { name: 'Earlier lines' })) expect((b as HTMLButtonElement).disabled).toBe(true);
      // Announced once, by the top bar.
      expect(screen.getByRole('alert').textContent).toBe('Could not load those lines: File not found or not readable');
      const top = screen.getByRole('navigation', { name: 'Lines shown' });
      expect(within(top).getByRole('status').textContent).toBe('Lines 7,333–8,000 of 8,000');
      expect(within(screen.getByRole('navigation', { name: 'Lines shown, at the end' })).queryByRole('status')).toBeNull();
    });

    it('says when the window ends inside a line longer than 1 MB', () => {
      render(<FilePreviewView preview={preview({ content: 'hhhh', startLine: 5, lineCount: 1, truncated: true })} target={{ path: 'a.txt', line: 5 }} />);
      expect(screen.getByText('Line 5 is longer than 1 MB; only its start is shown.')).toBeTruthy();
      cleanup();
      render(<FilePreviewView preview={preview({ content: 'a\nb\n', lineCount: 2, truncated: true })} target={{ path: 'a.txt' }} />);
      expect(screen.queryByText(/longer than 1 MB/)).toBeNull();
    });

    it('shows no paging for a whole file', () => {
      render(<FilePreviewView preview={preview({ totalLines: 5 })} target={{ path: 'src/a.txt' }} onPage={() => {}} />);
      expect(document.querySelector('.file-preview-range')).toBeNull();
    });
  });

  it('markdown without a line renders the document', () => {
    const md = preview({ path: 'a.md', language: 'md', content: '# Title\n\ntext' });
    const a = render(<FilePreviewView preview={md} target={{ path: 'a.md' }} />);
    expect(a.container.querySelector('.markdown')).not.toBeNull();
    expect(a.container.querySelector('.code-block')).toBeNull();
    cleanup();
    const b = render(<FilePreviewView preview={md} target={{ path: 'a.md', line: 1 }} />);
    expect(b.container.querySelector('.markdown')).toBeNull();
    expect(b.container.querySelector('.code-block')).not.toBeNull();
  });

  it("treats the 'markdown' language like 'md'", () => {
    const md = preview({ path: 'a.markdown', language: 'markdown', content: '# Title\n\ntext' });
    const a = render(<FilePreviewView preview={md} target={{ path: 'a.markdown' }} />);
    expect(a.container.querySelector('.markdown')).not.toBeNull();
    expect(a.container.querySelector('.code-block')).toBeNull();
    cleanup();
    const b = render(<FilePreviewView preview={md} target={{ path: 'a.markdown', line: 1 }} />);
    expect(b.container.querySelector('.markdown')).toBeNull();
    expect(b.container.querySelector('.code-block')).not.toBeNull();
  });

  it('styles the review button as a primary action and disables it while busy', () => {
    const { rerender } = render(
      <FilePreviewView preview={preview()} target={{ path: 'src/a.txt' }} review={{ label: 'Add to review', onClick: vi.fn() }} />,
    );
    const btn = screen.getByRole('button', { name: 'Add to review' }) as HTMLButtonElement;
    expect(btn.className).toBe('btn primary');
    expect(btn.disabled).toBe(false);
    rerender(
      <FilePreviewView preview={preview()} target={{ path: 'src/a.txt' }} review={{ label: 'Add to review', onClick: vi.fn(), busy: true }} />,
    );
    expect((screen.getByRole('button', { name: 'Add to review' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows the on-disk note, the path and the review button', () => {
    const onClick = vi.fn();
    render(<FilePreviewView preview={preview()} target={{ path: 'src/a.txt' }} review={{ label: 'Add to review', onClick }} />);
    expect(screen.getByText('Showing the file as it is now; lines may have moved since this reply.')).toBeTruthy();
    expect(screen.getByText('/repo/src/a.txt')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add to review' }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('hides the review button when review is absent', () => {
    render(<FilePreviewView preview={preview()} target={{ path: 'src/a.txt' }} />);
    expect(screen.queryByRole('button', { name: /review/i })).toBeNull();
  });

  it('binary and error states', () => {
    render(<FilePreviewView preview={preview({ binary: true, content: '' })} target={{ path: 'src/a.txt' }} />);
    expect(screen.getByText('Binary file; the content is not shown.')).toBeTruthy();
    cleanup();
    const { container } = render(
      <FilePreviewView preview={preview()} error="File not found or not readable" target={{ path: 'src/a.txt' }} />,
    );
    expect(screen.getByText('File not found or not readable').closest('.callout')!.classList.contains('callout-danger')).toBe(true);
    expect(container.querySelector('.code-block')).toBeNull();
  });

  it('an image file shows the picture, and the binary note if it does not load', () => {
    const { container } = render(
      <FilePreviewView
        preview={preview({ binary: true, content: '', lineCount: 0, path: 'out/wave.png', absolutePath: 'C:/r/out/wave.png' })}
        target={{ path: 'out/wave.png' }}
        imageSrc="/api/units/u1/image?source=reply-1&path=out%2Fwave.png"
      />,
    );
    const img = container.querySelector('.file-preview-image img')!;
    expect(img.getAttribute('src')).toBe('/api/units/u1/image?source=reply-1&path=out%2Fwave.png');
    expect(img.getAttribute('alt')).toBe('C:/r/out/wave.png');
    expect(screen.queryByText('Binary file; the content is not shown.')).toBeNull();
    fireEvent.error(img);
    expect(container.querySelector('.file-preview-image')).toBeNull();
    expect(screen.getByText('Binary file; the content is not shown.')).toBeTruthy();
  });

  it('tries again when a later link brings a different image src', () => {
    const p = preview({ binary: true, content: '', lineCount: 0, path: 'out/wave.png', absolutePath: 'C:/r/out/wave.png' });
    const { container, rerender } = render(<FilePreviewView preview={p} target={{ path: 'out/wave.png' }} imageSrc="/first" />);
    fireEvent.error(container.querySelector('.file-preview-image img')!);
    expect(container.querySelector('.file-preview-image')).toBeNull();
    rerender(<FilePreviewView preview={p} target={{ path: 'out/wave.png' }} imageSrc="/second" />);
    expect(container.querySelector('.file-preview-image img')?.getAttribute('src')).toBe('/second');
  });

  it('ignores imageSrc for a text preview', () => {
    const { container } = render(<FilePreviewView preview={preview()} target={{ path: 'src/a.txt' }} imageSrc="/x.png" />);
    expect(container.querySelector('.file-preview-image')).toBeNull();
    expect(container.querySelector('.code-block')).not.toBeNull();
  });

  it('a binary preview shows neither the past-end note nor paging', () => {
    render(
      <FilePreviewView preview={preview({ binary: true, truncated: true, content: '', lineCount: 0 })} target={{ path: 'src/a.bin', line: 9 }} onPage={() => {}} />,
    );
    expect(screen.getByText('Binary file; the content is not shown.')).toBeTruthy();
    expect(screen.queryByText(/Line 9/)).toBeNull();
    expect(screen.queryByText(/^Lines /)).toBeNull();
  });

  it('colours a small file but not one with a very long line (minified code)', () => {
    const lang = (content: string) => {
      const { container } = render(<FilePreviewView preview={preview({ language: 'js', content })} target={{ path: 'src/a.js' }} />);
      const shown = container.querySelector('.code-lang')?.textContent;
      cleanup();
      return shown;
    };
    expect(lang('const a = 1;\n')).toBe('js');
    expect(lang('x'.repeat(PREVIEW_HIGHLIGHT_MAX_LINE_CHARS + 1))).toBeUndefined();
  });

  it('highlightable refuses many lines, many characters, or one very long line anywhere', () => {
    expect(highlightable('a\nb', 2)).toBe(true);
    expect(highlightable('a', PREVIEW_HIGHLIGHT_MAX_LINES + 1)).toBe(false);
    expect(highlightable('ab\n'.repeat(PREVIEW_HIGHLIGHT_MAX_CHARS / 3 + 1), PREVIEW_HIGHLIGHT_MAX_LINES)).toBe(false);
    expect(highlightable(`a\n${'x'.repeat(PREVIEW_HIGHLIGHT_MAX_LINE_CHARS + 1)}`, 2)).toBe(false);
    expect(highlightable(`${'x'.repeat(PREVIEW_HIGHLIGHT_MAX_LINE_CHARS)}\nb`, 2)).toBe(true);
  });

  it('CRLF content counts lines like the server', () => {
    const { container } = render(
      <FilePreviewView preview={preview({ content: 'a\r\nb\r\nc', lineCount: 3 })} target={{ path: 'src/a.txt', line: 3 }} />,
    );
    const hl = container.querySelectorAll('.line.hl');
    expect(hl).toHaveLength(1);
    expect(hl[0]!.textContent).toContain('c');
    expect(hl[0]!.textContent).not.toContain('b');
  });

  it('scrolls again only when the target changes, not when an equal object is passed', () => {
    const scroll = vi.fn();
    Element.prototype.scrollIntoView = scroll;
    const p = preview();
    const { container, rerender } = render(<FilePreviewView preview={p} target={{ path: 'src/a.txt', line: 2 }} />);
    expect(scroll).toHaveBeenCalledTimes(1);
    rerender(<FilePreviewView preview={p} target={{ path: 'src/a.txt', line: 2 }} />);
    expect(scroll).toHaveBeenCalledTimes(1);
    rerender(<FilePreviewView preview={p} target={{ path: 'src/a.txt', line: 4 }} />);
    expect(scroll).toHaveBeenCalledTimes(2);
    expect(container.querySelector('.line.hl .ln')!.textContent).toBe('4');
  });

  it('offers to copy the previewed file, with the language label to the left of the button', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    render(<FilePreviewView preview={preview({ language: 'js', content: 'const a = 1;' })} target={{ path: 'src/a.js' }} />);
    const copy = screen.getByRole('button', { name: 'Copy file contents' });
    const bar = copy.closest('.file-preview-bar')!;
    const lang = bar.querySelector('.code-lang')!;
    expect(lang.textContent).toBe('js');
    expect(lang.compareDocumentPosition(copy) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(document.querySelector('.code-block .code-lang')).toBeNull();
    fireEvent.click(copy);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('const a = 1;'));
  });

  // Pin: passes before and after this task (it guards the conditions on the two new bar items).
  it('offers no copy and no language label for a binary preview', () => {
    render(<FilePreviewView preview={preview({ binary: true, language: 'js', content: '' })} target={{ path: 'src/a.bin' }} />);
    expect(screen.queryByRole('button', { name: /^Copy/ })).toBeNull();
    expect(document.querySelector('.code-lang')).toBeNull();
  });

  it('says so when only the loaded part of a large file can be copied', () => {
    render(<FilePreviewView preview={preview({ truncated: true })} target={{ path: 'src/a.txt' }} />);
    const copy = screen.getByRole('button', { name: 'Copy the lines shown' });
    expect(copy.getAttribute('title')).toBe('Copy the lines shown');
    expect(screen.queryByRole('button', { name: 'Copy file contents' })).toBeNull();
  });
});
