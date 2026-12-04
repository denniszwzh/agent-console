// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import {
  DEFAULT_DRAWER_REM,
  DEFAULT_SIDEBAR_REM,
  MAX_SIDEBAR_REM,
  MIN_SIDEBAR_REM,
  SIDEBAR_WIDTH_KEY,
  parseSidebarWidth,
  sidebarWidthOr,
  sidebarWidthStyle,
  useSidebarWidth,
  visibleMaxRem,
  widthFromKey,
  widthFromPointer,
} from '../../src/web/sidebar-width.js';

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe('parseSidebarWidth', () => {
  it('is null when nothing usable is stored, so the defaults apply', () => {
    for (const text of [null, '', 'wide', 'null', '{}', 'NaN', 'Infinity']) expect(parseSidebarWidth(text)).toBeNull();
  });
  it('reads a stored width, kept between the limits and on sixteenths of a rem', () => {
    expect(parseSidebarWidth('20')).toBe(20);
    expect(parseSidebarWidth('20.03')).toBe(20);
    expect(parseSidebarWidth('20.0625')).toBe(20.0625);
    expect(parseSidebarWidth('3')).toBe(MIN_SIDEBAR_REM);
    expect(parseSidebarWidth('900')).toBe(MAX_SIDEBAR_REM);
  });
});

describe('sidebarWidthOr', () => {
  it('is the stored width, or the default of the sidebar beside the content or of the drawer', () => {
    expect(sidebarWidthOr(22, false)).toBe(22);
    expect(sidebarWidthOr(22, true)).toBe(22);
    expect(sidebarWidthOr(null, false)).toBe(DEFAULT_SIDEBAR_REM);
    expect(sidebarWidthOr(null, true)).toBe(DEFAULT_DRAWER_REM);
    expect([DEFAULT_SIDEBAR_REM, DEFAULT_DRAWER_REM]).toEqual([16.25, 20]);
  });
});

describe('visibleMaxRem', () => {
  it('leaves the content beside the sidebar at least 30rem: a portrait window gets less than half', () => {
    // 864px (a 1080px portrait monitor at 125%): half is 27rem, but 54rem - 30rem leaves 24rem.
    expect(visibleMaxRem(864, 16)).toBe(24);
    expect(visibleMaxRem(720, 16)).toBe(15);
    // From 60rem on, half the window is the smaller limit.
    expect(visibleMaxRem(960, 16)).toBe(30);
  });
  it('lets the drawer cover 85% of the window', () => {
    expect(visibleMaxRem(375, 16, true)).toBe(19.9375);
    expect(visibleMaxRem(864, 16, true)).toBe(40);
    expect(visibleMaxRem(600, 16, true)).toBe(31.875);
    expect(widthFromPointer(500, 16, 375, true)).toBe(19.9375);
    expect(widthFromPointer(300, 16, 375, true)).toBe(18.75);
  });
  it('never squeezes the sidebar beside the content below its minimum, however small the window or big the font', () => {
    expect(visibleMaxRem(300, 16)).toBe(MIN_SIDEBAR_REM);
    expect(visibleMaxRem(1000, 40)).toBe(MIN_SIDEBAR_REM);
    expect(widthFromPointer(900, 40, 1000)).toBe(MIN_SIDEBAR_REM);
  });
  it('can be less than the minimum for the drawer: the stylesheet shows 85% of the window whatever is stored', () => {
    // A 320px phone with a 20px root font: 85% of the window is 13.6rem.
    expect(visibleMaxRem(320, 20, true)).toBe(13.625);
    expect(widthFromPointer(300, 20, 320, true)).toBe(13.625);
  });
  it('is half the window and never more than the maximum', () => {
    expect(visibleMaxRem(1024, 16)).toBe(32);
    expect(visibleMaxRem(4000, 16)).toBe(MAX_SIDEBAR_REM);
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
  it('starts with no width of its own and remembers a change', () => {
    const first = renderHook(() => useSidebarWidth());
    expect(first.result.current.width).toBeNull();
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
  it('forgets the stored width on reset, so the defaults apply again', () => {
    localStorage.setItem(SIDEBAR_WIDTH_KEY, '30');
    const { result } = renderHook(() => useSidebarWidth());
    expect(result.current.width).toBe(30);
    act(() => result.current.reset());
    expect(result.current.width).toBeNull();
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
