// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { COPIED_MS, CopyButton } from '../../src/web/components/CopyButton.js';
import { ICON_PATHS } from '../../src/web/components/Icon.js';

const clipboard = (value: unknown) => Object.defineProperty(navigator, 'clipboard', { value, configurable: true });
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});
const d = (el: Element) => el.querySelector('path')!.getAttribute('d');

describe('CopyButton', () => {
  it('text variant reads Copy, then Copied', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    clipboard({ writeText });
    render(<CopyButton text="abc" />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await screen.findByRole('button', { name: 'Copied' });
    expect(writeText).toHaveBeenCalledWith('abc');
  });

  it('icon variant keeps its name, shows a check and announces Copied, then goes back', async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    clipboard({ writeText });
    render(<CopyButton variant="icon" text="abc" label="Copy code" />);
    const btn = screen.getByRole('button', { name: 'Copy code' });
    expect(btn.classList.contains('icon-btn')).toBe(true);
    expect(d(btn)).toBe(ICON_PATHS.copy);
    await act(async () => {
      fireEvent.click(btn);
    });
    expect(writeText).toHaveBeenCalledWith('abc');
    expect(d(btn)).toBe(ICON_PATHS.check);
    expect(screen.getByRole('status').textContent).toBe('Copied');
    expect(screen.getByRole('button', { name: 'Copy code' })).toBe(btn);
    act(() => {
      vi.advanceTimersByTime(COPIED_MS);
    });
    expect(d(btn)).toBe(ICON_PATHS.copy);
    expect(screen.getByRole('status').textContent).toBe('');
  });

  it.each([['is missing', undefined], ['refuses', { writeText: vi.fn().mockRejectedValue(new Error('denied')) }]])('does not claim success when the Clipboard API %s', async (_, value) => {
    clipboard(value);
    render(<CopyButton variant="icon" text="abc" label="Copy code" />);
    const btn = screen.getByRole('button', { name: 'Copy code' });
    await act(async () => {
      fireEvent.click(btn);
    });
    await waitFor(() => expect(d(btn)).toBe(ICON_PATHS.copy));
    expect(screen.getByRole('status').textContent).toBe('');
  });
});
