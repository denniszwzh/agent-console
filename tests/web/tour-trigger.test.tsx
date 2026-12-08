// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { useIdleStart } from '../../src/web/tour-trigger.js';
import { TOUR_IDLE_MS, TOUR_POLL_MS } from '../../src/web/tour.js';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
});

function setup(armed = true, eligible = () => true) {
  const start = vi.fn();
  const hook = renderHook((p: { armed: boolean; eligible: () => boolean }) => useIdleStart(p.armed, p.eligible, start), {
    initialProps: { armed, eligible },
  });
  return { start, hook };
}

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

describe('useIdleStart', () => {
  it('starts once the user has been idle long enough', () => {
    const { start } = setup();
    wait(TOUR_IDLE_MS - TOUR_POLL_MS);
    expect(start).not.toHaveBeenCalled();
    wait(TOUR_POLL_MS * 2);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('starts only once while it stays armed', () => {
    const { start } = setup();
    wait(TOUR_IDLE_MS * 4);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('waits again after a key press', () => {
    const { start } = setup();
    wait(TOUR_IDLE_MS - 500);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
    });
    wait(TOUR_IDLE_MS - 500);
    expect(start).not.toHaveBeenCalled();
    wait(TOUR_POLL_MS * 2);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('waits again after a scroll or a pointer press', () => {
    const { start } = setup();
    wait(TOUR_IDLE_MS - 500);
    act(() => {
      document.dispatchEvent(new Event('scroll'));
    });
    wait(TOUR_IDLE_MS - 500);
    act(() => {
      window.dispatchEvent(new Event('pointerdown'));
    });
    wait(TOUR_IDLE_MS - 500);
    expect(start).not.toHaveBeenCalled();
  });

  it('checks again later when it was not the moment, and waits the idle time once it is', () => {
    let ok = false;
    const { start } = setup(true, () => ok);
    wait(TOUR_IDLE_MS * 2);
    expect(start).not.toHaveBeenCalled();
    // The conditions just became right (a reply arrived, an answer came in): not at once, the user may be reading it.
    ok = true;
    wait(TOUR_POLL_MS);
    expect(start).not.toHaveBeenCalled();
    wait(TOUR_IDLE_MS - TOUR_POLL_MS);
    expect(start).not.toHaveBeenCalled();
    wait(TOUR_POLL_MS * 2);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('waits the idle time again when the tab comes back into view', () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    const { start } = setup();
    wait(TOUR_IDLE_MS * 2);
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    wait(TOUR_POLL_MS);
    expect(start).not.toHaveBeenCalled();
    wait(TOUR_IDLE_MS + TOUR_POLL_MS);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('does not start in a hidden tab', () => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    const { start } = setup();
    wait(TOUR_IDLE_MS * 2);
    expect(start).not.toHaveBeenCalled();
  });

  it('does nothing while not armed, and stops when disarmed', () => {
    const { start, hook } = setup(false);
    wait(TOUR_IDLE_MS * 2);
    expect(start).not.toHaveBeenCalled();
    hook.rerender({ armed: true, eligible: () => true });
    wait(TOUR_IDLE_MS - 500);
    hook.rerender({ armed: false, eligible: () => true });
    wait(TOUR_IDLE_MS * 2);
    expect(start).not.toHaveBeenCalled();
  });

  it('can start again after being disarmed and armed', () => {
    const { start, hook } = setup();
    wait(TOUR_IDLE_MS + TOUR_POLL_MS);
    hook.rerender({ armed: false, eligible: () => true });
    hook.rerender({ armed: true, eligible: () => true });
    wait(TOUR_IDLE_MS + TOUR_POLL_MS);
    expect(start).toHaveBeenCalledTimes(2);
  });
});
