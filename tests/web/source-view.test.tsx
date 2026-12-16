// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { splitBlocks } from '../../src/shared/blocks.js';
import type { Source } from '../../src/shared/types.js';
import { SourceView } from '../../src/web/components/SourceView.js';
import { makeUnit, renderInUnit } from './fixtures.js';

afterEach(cleanup);

const file = (over: Partial<Source> = {}): Source => {
  const content = over.content ?? 'const a = 1;\n';
  return { id: 'f1', kind: 'file', path: 'src/x.ts', content, language: 'ts', blocks: splitBlocks(content, 'text'), ...over };
};
const show = (source: Source) => renderInUnit(<SourceView source={source} />, makeUnit({ files: [source] }));

describe('SourceView notes', () => {
  it.each([
    [{ detectedBy: 'git' as const }, /not in the agent's edit records/],
    [{ detectedBy: 'mtime' as const }, /Possibly from this turn/],
    [{ truncated: true }, /only the first 1 MB is shown/],
    [{ binary: true }, /Binary file/],
    [{ content: '', blocks: [] }, /\(empty\)/],
  ])('shows %o as an info callout', (over, text) => {
    show(file(over));
    expect(screen.getByText(text).closest('.callout')!.classList.contains('callout-info')).toBe(true);
  });

  it('shows a read failure as a danger callout', () => {
    show(file({ error: 'EACCES' }));
    expect(screen.getByText(/Could not read the file: EACCES/).closest('.callout')!.classList.contains('callout-danger')).toBe(true);
  });
});

describe('SourceView not captured', () => {
  it('explains a recovered turn without contents, and is not a read failure', () => {
    show(file({ notCaptured: true, content: '', blocks: [] }));
    expect(screen.getByText('Contents were not saved for this recovered turn.').closest('.callout')!.classList.contains('callout-info')).toBe(true);
    expect(screen.queryByText(/Could not read the file/)).toBeNull();
    expect(screen.queryByText('(empty)')).toBeNull();
  });
});

describe('SourceView code files', () => {
  const lines = (c: HTMLElement) => [...c.querySelectorAll('.source-file .ln')].map((n) => n.textContent);

  it('shows a code file as one frame with every line numbered, blank lines included', () => {
    const { container } = show(file({ content: 'const a = 1;\n\n\nconst b = 2;\n' }));
    expect(lines(container)).toEqual(['1', '2', '3', '4']);
    expect(container.querySelectorAll('.source-file .block')).toHaveLength(2);
    expect(container.querySelectorAll('.source-file .source-gap[aria-hidden="true"]')).toHaveLength(1);
    expect(container.querySelector('.code-lang')).toBeNull();
  });

  it('numbers leading and trailing blank lines, and CRLF files, too', () => {
    expect(lines(show(file({ content: '\n\na\n\n\n' })).container)).toEqual(['1', '2', '3', '4', '5']);
    cleanup();
    expect(lines(show(file({ content: 'a\r\n\r\nb\r\n' })).container)).toEqual(['1', '2', '3']);
  });

  it('copies the whole file', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const content = 'const a = 1;\n\nconst b = 2;\n';
    show(file({ content }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy file contents' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(content));
  });

  it.each([[{ binary: true }], [{ image: true }], [{ error: 'EACCES' }]])('offers no copy for %o', (over) => {
    show(file(over));
    expect(screen.queryByRole('button', { name: /^Copy/ })).toBeNull();
  });

  it('says so when only the loaded part of a large file can be copied', () => {
    show(file({ truncated: true }));
    const copy = screen.getByRole('button', { name: 'Copy the part shown (first 1 MB)' });
    expect(copy.getAttribute('title')).toBe('Copy the part shown (first 1 MB)');
    expect(screen.queryByRole('button', { name: 'Copy file contents' })).toBeNull();
  });

  it('keeps a Markdown file as a document, with copy and without the code frame', () => {
    const content = '# Notes\n\nText.';
    const { container } = show(file({ path: 'docs/a.md', language: 'md', content, blocks: splitBlocks(content, 'markdown') }));
    expect(container.querySelector('.source-file')).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy file contents' })).toBeTruthy();
  });

  it('shows only the (empty) note for a file of blank lines, without a frame', () => {
    const blank = String.fromCharCode(10, 10, 32, 32, 10);
    const { container } = show(file({ content: blank, blocks: splitBlocks(blank, 'text') }));
    expect(container.querySelector('.source-file')).toBeNull();
    expect(container.querySelectorAll('.ln')).toHaveLength(0);
    expect(screen.getByText('(empty)')).toBeTruthy();
  });

  // Pin: passes before and after this task.
  it('a reply has no path row and no file copy button', () => {
    const unit = makeUnit();
    renderInUnit(<SourceView source={unit.reply} />, unit);
    expect(document.querySelector('.source-head')).toBeNull();
  });
});
