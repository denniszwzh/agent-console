// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { SKELETON_DELAY_MS, Skeleton } from '../../src/web/components/Skeleton.js';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const wait = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });

describe('Skeleton', () => {
  it('draws nothing for the first 300 ms, so a quick load never flashes', () => {
    const { container } = render(<Skeleton kind="conversation" />);
    expect(SKELETON_DELAY_MS).toBe(300);
    expect(container.querySelector('.skeleton-body')).toBeNull();
    wait(299);
    expect(container.querySelector('.skeleton-body')).toBeNull();
    wait(1);
    expect(container.querySelector('.skeleton-body')).not.toBeNull();
  });

  it('is marked busy and readable as "Loading" from the first moment, and the bars stay out of the way of screen readers', () => {
    const { container } = render(<Skeleton kind="file" />);
    const root = container.firstElementChild!;
    expect(root.className).toBe('skeleton skeleton-file');
    expect(root.getAttribute('aria-busy')).toBe('true');
    expect(root.querySelector('.sr-only')!.textContent).toBe('Loading');
    wait(300);
    expect(root.querySelector('.skeleton-body')!.getAttribute('aria-hidden')).toBe('true');
    expect(root.textContent).toBe('Loading');
  });

  it('draws a title bar and lines of different lengths for each kind', () => {
    const count = (kind: 'conversation' | 'file' | 'sidebar') => {
      const { container, unmount } = render(<Skeleton kind={kind} />);
      wait(300);
      const widths = [...container.querySelectorAll<HTMLElement>('.skeleton-line')].map((l) => l.style.width);
      const heads = container.querySelectorAll('.skeleton-head').length;
      unmount();
      return { heads, lines: widths.length, distinct: new Set(widths).size };
    };
    expect(count('conversation')).toEqual({ heads: 1, lines: 6, distinct: 6 });
    expect(count('file')).toEqual({ heads: 1, lines: 8, distinct: 8 });
    expect(count('sidebar')).toEqual({ heads: 1, lines: 4, distinct: 4 });
  });

  it('cancels its own timer when the load finishes before the delay, and draws nothing afterwards', () => {
    // Its own timer, by id: React and the test library may schedule timers of their own.
    const set = vi.spyOn(globalThis, 'setTimeout');
    const clear = vi.spyOn(globalThis, 'clearTimeout');
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { unmount } = render(<Skeleton kind="conversation" />);
    const call = set.mock.calls.findIndex((args) => args[1] === SKELETON_DELAY_MS);
    expect(call).toBeGreaterThanOrEqual(0);
    const timer = set.mock.results[call]!.value;
    unmount();
    expect(clear).toHaveBeenCalledWith(timer);
    wait(1000);
    expect(document.querySelector('.skeleton-body')).toBeNull();
    expect(errors).not.toHaveBeenCalled();
  });
});
