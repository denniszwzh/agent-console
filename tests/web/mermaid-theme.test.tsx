// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const FIRST = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><title>first</title></svg>';
const SECOND = '<svg xmlns="http://www.w3.org/2000/svg" width="100" height="50"><title>second</title></svg>';

const mermaidMock = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(),
}));
vi.mock('mermaid', () => ({ default: mermaidMock }));

import { Mermaid } from '../../src/web/components/Mermaid.js';
import { applyTheme } from '../../src/web/theme.js';

function decode(img: HTMLElement): string {
  const b64 = img.getAttribute('src')!.split(',')[1]!;
  return new TextDecoder().decode(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)));
}

beforeEach(() => {
  mermaidMock.initialize.mockReset();
  mermaidMock.render.mockReset();
});

afterEach(() => {
  cleanup();
  applyTheme('system');
  localStorage.clear();
});

describe('Mermaid when the page theme changes', () => {
  it('keeps a full-screen diagram open when the theme changes', async () => {
    mermaidMock.render.mockResolvedValueOnce({ svg: FIRST });
    render(<Mermaid code="graph TD; A-->B" />);
    const img = await screen.findByRole('img', { name: 'Mermaid diagram' });
    expect(decode(img)).toContain('first');
    fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
    expect(document.querySelector('.diagram-overlay')).not.toBeNull();

    mermaidMock.render.mockResolvedValueOnce({ svg: SECOND });
    act(() => applyTheme('dark'));
    expect(screen.queryByText(/Loading diagram/)).toBeNull();
    await waitFor(() => expect(mermaidMock.render).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      const shown = [...document.querySelectorAll<HTMLElement>('.diagram-overlay img')].map(decode);
      expect(shown.some((s) => s.includes('second'))).toBe(true);
    });
    expect(screen.queryByText(/Loading diagram/)).toBeNull();
    expect(document.querySelector('.diagram-overlay')).not.toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    const inline = screen.getAllByRole('img', { name: 'Mermaid diagram' }).map(decode);
    expect(inline.every((s) => s.includes('second'))).toBe(true);
  });

  it('keeps the drawing when drawing it again for the new theme fails', async () => {
    mermaidMock.render.mockResolvedValueOnce({ svg: FIRST });
    const { container } = render(<Mermaid code="graph TD; A-->B" />);
    await screen.findByRole('img', { name: 'Mermaid diagram' });

    mermaidMock.render.mockRejectedValueOnce(new Error('boom'));
    act(() => applyTheme('dark'));
    await waitFor(() => expect(mermaidMock.render).toHaveBeenCalledTimes(2));
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByRole('img', { name: 'Mermaid diagram' })).toBeTruthy();
    expect(container.querySelector('.mermaid-error')).toBeNull();
  });

  it('still shows the loading line and then the error for a diagram that never rendered', async () => {
    mermaidMock.render.mockRejectedValueOnce(new Error('Parse error on line 1'));
    const { container } = render(<Mermaid code="not a graph" />);
    expect(screen.getByText(/Loading diagram/)).toBeTruthy();
    await waitFor(() => expect(container.querySelector('.mermaid-error')).not.toBeNull());
    expect(screen.getByText(/Parse error on line 1/)).toBeTruthy();
  });

  it("starts from the loading line when the diagram's code changes", async () => {
    mermaidMock.render.mockResolvedValueOnce({ svg: FIRST });
    const { rerender } = render(<Mermaid code="graph TD; A-->B" />);
    await screen.findByRole('img', { name: 'Mermaid diagram' });

    mermaidMock.render.mockReturnValueOnce(new Promise(() => {}));
    rerender(<Mermaid code="graph TD; C-->D" />);
    expect(screen.getByText(/Loading diagram/)).toBeTruthy();
  });
});
