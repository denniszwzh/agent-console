// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { splitBlocks } from '../../src/shared/blocks.js';
import type { FilePreview, ReviewUnit, SessionSummary, Source } from '../../src/shared/types.js';
import { makeUnit } from './fixtures.js';

const { ApiError } = await import('../../src/web/api.js');

const sessions: SessionSummary[] = [{ sessionId: 's1', agent: 'claude', cwd: 'C:/work', lastActivity: '2026-11-16T05:00:00.000Z', title: 'one' }];
const content = 'See [a](src/a.ts:2)';
const file: Source = { id: 'file-9', kind: 'file', path: 'src/a.ts', content: 'one\ntwo', blocks: [] };
let unit: ReviewUnit;
let addFile: (unitId: string, path: string) => Promise<Source>;
const textPreview: FilePreview = { path: 'src/a.ts', absolutePath: 'C:/work/src/a.ts', key: 'c:/work/src/a.ts', content: 'one\ntwo', startLine: 1, lineCount: 2 };
let previewResult: FilePreview = textPreview;

vi.mock('../../src/web/api.js', async (orig) => ({
  ...(await orig<typeof import('../../src/web/api.js')>()),
  api: {
    uiSettings: async () => ({ revision: 0, projectOrder: [], recentDays: null, recentDaysOptions: [1, 3, 7, 14, 30], theme: 'system' }),
    saveUiSettings: async () => ({ revision: 0, projectOrder: [], recentDays: null, recentDaysOptions: [1, 3, 7, 14, 30], theme: 'system' }),
    sessions: async () => sessions,
    activity: async () => [],
    units: async () => [unit],
    filePreview: async (): Promise<FilePreview> => previewResult,
    addFile: (unitId: string, path: string) => addFile(unitId, path),
  },
  subscribeEvents: () => () => {},
}));

const { App } = await import('../../src/web/App.js');

beforeAll(() => {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  unit = makeUnit({ id: 'u1', sessionId: 's1', reply: { id: 'reply-1', kind: 'reply', content, blocks: splitBlocks(content, 'markdown') }, files: [file] });
  previewResult = textPreview;
});
afterEach(() => {
  cleanup();
  delete (Element.prototype as unknown as Record<string, unknown>).scrollIntoView;
});

describe('App "Add to review"', () => {
  it('a file already in the review opens its tab without an error', async () => {
    addFile = vi.fn(async () => {
      throw new ApiError('file is already part of this review', 409, undefined, { error: 'file is already part of this review', fileId: 'file-9' });
    });
    render(<App />);
    await waitFor(() => expect(document.querySelector('.stream button.file-link')).not.toBeNull());
    await act(async () => {
      fireEvent.click(document.querySelector('.stream button.file-link')!);
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Add to review' }));
    });
    expect(addFile).toHaveBeenCalledWith('u1', 'C:/work/src/a.ts');
    await waitFor(() => expect(screen.getByRole('tab', { name: 'a.ts' }).getAttribute('aria-selected')).toBe('true'));
    expect(screen.queryByText(/already part of this review/)).toBeNull();
  });

  it('other failures are reported', async () => {
    addFile = vi.fn(async () => {
      throw new ApiError("This file may hold secrets and is not shown", 403, undefined, { error: "This file may hold secrets and is not shown" });
    });
    render(<App />);
    await waitFor(() => expect(document.querySelector('.stream button.file-link')).not.toBeNull());
    await act(async () => {
      fireEvent.click(document.querySelector('.stream button.file-link')!);
    });
    await act(async () => {
      fireEvent.click(await screen.findByRole('button', { name: 'Add to review' }));
    });
    expect(await screen.findByText(/may hold secrets and is not shown/)).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'a.ts:2' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('button', { name: 'Add to review' })).toBeTruthy();
  });
});

describe('App: a link to an image file', () => {
  it('shows the image in the reply, and in the preview it opens', async () => {
    const md = 'Saved [the wave chart](out/wave.png).';
    unit = makeUnit({ id: 'u1', sessionId: 's1', reply: { id: 'reply-1', kind: 'reply', content: md, blocks: splitBlocks(md, 'markdown') } });
    previewResult = { path: 'out/wave.png', absolutePath: 'C:/work/out/wave.png', key: 'c:/work/out/wave.png', content: '', lineCount: 0, binary: true };
    const src = '/api/units/u1/image?source=reply-1&path=out%2Fwave.png';
    render(<App />);
    await waitFor(() => expect(document.querySelector('.stream .linked-image img')?.getAttribute('src')).toBe(src));
    await act(async () => {
      fireEvent.click(document.querySelector('.stream .linked-image button.file-link')!);
    });
    await waitFor(() => expect(document.querySelector('.file-pane .file-preview-image img')?.getAttribute('src')).toBe(src));
    expect(screen.queryByText('Binary file; the content is not shown.')).toBeNull();
  });
});
