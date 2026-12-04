// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { CodeBlock } from '../../src/web/components/CodeBlock.js';
import { Markdown } from '../../src/web/components/Markdown.js';

afterEach(cleanup);

describe('CodeBlock', () => {
  it('with a head, puts the language and a copy button in a row above the code', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const { container } = render(<CodeBlock code={'const a = 1;'} lang="ts" head />);
    const frame = container.querySelector('.code-frame')!;
    expect([...frame.children].map((c) => c.className)).toEqual(['code-head', 'code-block']);
    expect([...frame.querySelector('.code-head')!.children].map((c) => c.className)).toEqual(['code-lang', 'icon-btn copy-btn', 'sr-only']);
    expect(frame.querySelector('.code-block .code-lang')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Copy code' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('const a = 1;'));
  });

  it('with a head but no language, still has the row and the copy button', () => {
    const { container } = render(<CodeBlock code="plain" head />);
    expect(container.querySelector('.code-head .code-lang')).toBeNull();
    expect(screen.getByRole('button', { name: 'Copy code' })).toBeTruthy();
  });

  it('without a head, is only the code: the caller shows the language', () => {
    const { container } = render(<CodeBlock code="x" lang="ts" startLine={1} />);
    expect(container.firstElementChild!.tagName).toBe('PRE');
    expect(container.querySelector('.code-lang')).toBeNull();
  });

  it('fenced code in Markdown gets the head', () => {
    const { container } = render(<Markdown content={'```ts\nconst a = 1;\n```'} />);
    expect(container.querySelector('.code-frame .code-head .code-lang')!.textContent).toBe('ts');
  });
});
