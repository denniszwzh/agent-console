// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, screen } from '@testing-library/react';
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
