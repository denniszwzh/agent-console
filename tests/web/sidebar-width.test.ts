// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import {
  DEFAULT_SIDEBAR_REM,
  MAX_SIDEBAR_REM,
  MIN_SIDEBAR_REM,
  SIDEBAR_WIDTH_KEY,
  parseSidebarWidth,
  sidebarWidthStyle,
  useSidebarWidth,
  visibleMaxRem,
  widthFromKey,
  widthFromPointer,
} from '../../src/web/sidebar-width.js';

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe('parseSidebarWidth', () => {
  it('is the default when nothing usable is stored', () => {
    for (const text of [null, '', 'wide', 'null', '{}', 'NaN', 'Infinity']) expect(parseSidebarWidth(text)).toBe(DEFAULT_SIDEBAR_REM);
    expect(DEFAULT_SIDEBAR_REM).toBe(16.25);
  });
  it('reads a stored width, kept between the limits and on sixteenths of a rem', () => {
    expect(parseSidebarWidth('20')).toBe(20);
    expect(parseSidebarWidth('20.03')).toBe(20);
    expect(parseSidebarWidth('20.0625')).toBe(20.0625);
    expect(parseSidebarWidth('3')).toBe(MIN_SIDEBAR_REM);
    expect(parseSidebarWidth('900')).toBe(MAX_SIDEBAR_REM);
  });
});

describe('visibleMaxRem', () => {
  it('is half the window and never more than the maximum', () => {
    expect(visibleMaxRem(1024, 16)).toBe(32);
    expect(visibleMaxRem(4000, 16)).toBe(MAX_SIDEBAR_REM);
  });
  it('can be less than the minimum, as the stylesheet shows half the window whatever is stored', () => {
    // A 1000px window with a 40px root font: half the window is 12.5rem.
    expect(visibleMaxRem(1000, 40)).toBe(12.5);
    expect(widthFromPointer(900, 40, 1000)).toBe(12.5);
  });
});

describe('widthFromPointer', () => {
  it('is the distance from the left edge in rem', () => {
    expect(widthFromPointer(320, 16, 1280)).toBe(20);
    expect(widthFromPointer(321, 16, 1280)).toBe(20.0625);
    // A bigger root font: the same pixels are fewer rem.
    expect(widthFromPointer(400, 20, 1280)).toBe(20);
  });
  it('stops at the minimum and at half the window', () => {
    expect(widthFromPointer(40, 16, 1280)).toBe(MIN_SIDEBAR_REM);
    expect(widthFromPointer(900, 16, 1024)).toBe(32);
    expect(widthFromPointer(5000, 16, 4000)).toBe(MAX_SIDEBAR_REM);
  });
});

describe('widthFromKey', () => {
  it('moves one rem with the arrow keys, from the width on screen', () => {
    expect(widthFromKey('ArrowRight', 16.25, 32)).toBe(17.25);
    expect(widthFromKey('ArrowLeft', 16.25, 32)).toBe(15.25);
    expect(widthFromKey('ArrowLeft', 14.5, 32)).toBe(MIN_SIDEBAR_REM);
    expect(widthFromKey('ArrowRight', 31.5, 32)).toBe(32);
    // Stored wider than this window shows: narrowing starts from what is on screen.
    expect(widthFromKey('ArrowLeft', 40, 32)).toBe(31);
  });
  it('goes to the narrowest with Home and to the widest that fits with End', () => {
    expect(widthFromKey('Home', 20, 32)).toBe(MIN_SIDEBAR_REM);
    expect(widthFromKey('End', 20, 32)).toBe(32);
  });
  it('keeps a width tuned on a bigger screen when this window cannot show more', () => {
    expect(widthFromKey('ArrowRight', 40, 32)).toBeNull();
    expect(widthFromKey('ArrowRight', 32, 32)).toBeNull();
    expect(widthFromKey('End', 40, 32)).toBeNull();
  });
  it('leaves every other key alone', () => {
    for (const key of ['ArrowUp', 'ArrowDown', 'Enter', ' ', 'a', 'Tab']) expect(widthFromKey(key, 20, 32)).toBeNull();
  });
});

describe('sidebarWidthStyle', () => {
  it('is the custom property the stylesheet reads', () => {
    expect(sidebarWidthStyle(20)).toEqual({ '--sidebar-width': '20rem' });
  });
});

describe('useSidebarWidth', () => {
  it('starts at the default and remembers a change', () => {
    const first = renderHook(() => useSidebarWidth());
    expect(first.result.current.width).toBe(DEFAULT_SIDEBAR_REM);
    act(() => first.result.current.setWidth(22.26));
    expect(first.result.current.width).toBe(22.25);
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe('22.25');
    first.unmount();
    expect(renderHook(() => useSidebarWidth()).result.current.width).toBe(22.25);
  });
  it('keeps a change between the limits', () => {
    const { result } = renderHook(() => useSidebarWidth());
    act(() => result.current.setWidth(2));
    expect(result.current.width).toBe(MIN_SIDEBAR_REM);
    act(() => result.current.setWidth(500));
    expect(result.current.width).toBe(MAX_SIDEBAR_REM);
  });
  it('forgets the stored width on reset, so the default applies again', () => {
    localStorage.setItem(SIDEBAR_WIDTH_KEY, '30');
    const { result } = renderHook(() => useSidebarWidth());
    expect(result.current.width).toBe(30);
    act(() => result.current.reset());
    expect(result.current.width).toBe(DEFAULT_SIDEBAR_REM);
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBeNull();
  });
  it('follows a width another window of this browser saved', () => {
    const { result } = renderHook(() => useSidebarWidth());
    act(() => {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, '25');
      window.dispatchEvent(new StorageEvent('storage', { key: SIDEBAR_WIDTH_KEY }));
    });
    expect(result.current.width).toBe(25);
    act(() => {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, '26');
      window.dispatchEvent(new StorageEvent('storage', { key: 'something-else' }));
    });
    expect(result.current.width).toBe(25);
  });
});
