// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { FilePreview } from '../../src/shared/types.js';
import { FilePreviewView } from '../../src/web/components/FilePreview.js';

afterEach(() => {
  cleanup();
  delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
});

function preview(over: Partial<FilePreview> = {}): FilePreview {
  const content = over.content ?? 'one\ntwo\nthree\nfour\nfive';
  return {
    path: 'src/a.txt',
    absolutePath: '/repo/src/a.txt',
    key: 'k',
    content,
    lineCount: content.split('\n').length,
    ...over,
  };
}

describe('FilePreviewView', () => {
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
    const { container } = render(<FilePreviewView preview={preview()} target={{ path: 'src/a.txt', line: 9 }} />);
    expect(screen.getByText('Line 9 is past the end of the file (5 lines)')).toBeTruthy();
    expect(container.querySelectorAll('.line.hl')).toHaveLength(0);
    expect(scroll).toHaveBeenCalledWith({ block: 'center' });
  });

  it('truncated preview says the line is beyond the shown part', () => {
    render(<FilePreviewView preview={preview({ truncated: true, content: 'x', lineCount: 1 })} target={{ path: 'src/a.txt', line: 9 }} />);
    expect(screen.getByText('Line 9 is beyond the first 1 MB shown')).toBeTruthy();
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
    render(<FilePreviewView preview={null} error="File not found or not readable" target={{ path: 'src/a.txt' }} />);
    expect(screen.getByText('File not found or not readable')).toBeTruthy();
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
});
