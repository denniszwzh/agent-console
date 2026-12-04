import { useCallback, useEffect, useState, type CSSProperties } from 'react';

/**
 * The sidebar's width, which the reader can change by dragging its edge. One width for the sidebar beside the
 * content (the wide layout, or pinned in the compact one) and for the drawer of the compact layout.
 *
 * The width is stored in rem, never in pixels or as a share of the screen: the sidebar's content is sized in rem, so
 * a bigger root font widens the sidebar with its text. A smaller window shows less (the stylesheet caps what is
 * shown, see `visibleMaxRem`) without changing the stored value. Until a width is chosen, the sidebar beside the
 * content and the drawer each have their own default.
 */
export const SIDEBAR_WIDTH_KEY = 'agent-console.sidebarWidth';
/** The sidebar beside the content. Also written in styles.css as the fallback of --sidebar-width. */
export const DEFAULT_SIDEBAR_REM = 16.25;
/** The drawer, which covers the content anyway. Also written in styles.css. */
export const DEFAULT_DRAWER_REM = 20;
export const MIN_SIDEBAR_REM = 14;
export const MAX_SIDEBAR_REM = 40;
export const SIDEBAR_STEP_REM = 1;
/** Beside the content the sidebar takes at most half the window and leaves the content this much; styles.css has the same limits. */
const DOCKED_WINDOW_SHARE = 0.5;
const CONTENT_MIN_REM = 30;
/** The drawer covers at most this share of the window; styles.css has the same limit (85vw). */
const DRAWER_WINDOW_SHARE = 0.85;

/** Between the limits, on sixteenths of a rem (one pixel at the usual root font size). */
function tidy(rem: number): number {
  return Math.min(MAX_SIDEBAR_REM, Math.max(MIN_SIDEBAR_REM, Math.round(rem * 16) / 16));
}

/** The stored width, or null when none (or nothing usable) is stored: the defaults apply. */
export function parseSidebarWidth(text: string | null): number | null {
  const rem = text === null || text.trim() === '' ? NaN : Number(text);
  return Number.isFinite(rem) ? tidy(rem) : null;
}

/** The width to show for a stored one: the drawer (`overlay`) and the sidebar beside the content have their own default. */
export function sidebarWidthOr(stored: number | null, overlay: boolean): number {
  return stored ?? (overlay ? DEFAULT_DRAWER_REM : DEFAULT_SIDEBAR_REM);
}

/**
 * The widest the sidebar can show in a window `windowPx` wide; the stylesheet shows no more, whatever is stored.
 * Beside the content: half the window, and not so much that the content gets less than 30rem, but always at least
 * the minimum width. As the drawer (`overlay`): 85% of the window, which on a small screen is less than the minimum.
 */
export function visibleMaxRem(windowPx: number, remPx: number, overlay = false): number {
  const windowRem = windowPx / remPx;
  const room = overlay
    ? windowRem * DRAWER_WINDOW_SHARE
    : Math.max(MIN_SIDEBAR_REM, Math.min(windowRem * DOCKED_WINDOW_SHARE, windowRem - CONTENT_MIN_REM));
  return Math.min(MAX_SIDEBAR_REM, Math.round(room * 16) / 16);
}

/** The width for a sidebar edge `px` from the window's left edge. */
export function widthFromPointer(px: number, remPx: number, windowPx: number, overlay = false): number {
  return Math.min(tidy(px / remPx), visibleMaxRem(windowPx, remPx, overlay));
}

/**
 * The width a key press on the resizer asks for, or null when it changes nothing. Steps start from the width on
 * screen (a stored width can be wider than the window shows). A width already at or past what the window can show is
 * kept when asked for more: widening in a small window must not overwrite a width tuned on a bigger one.
 */
export function widthFromKey(key: string, stored: number, maxRem: number): number | null {
  const shown = Math.min(stored, maxRem);
  if (key === 'ArrowLeft') return tidy(shown - SIDEBAR_STEP_REM);
  if (key === 'Home') return MIN_SIDEBAR_REM;
  if (key === 'ArrowRight') return stored >= maxRem ? null : tidy(Math.min(shown + SIDEBAR_STEP_REM, maxRem));
  if (key === 'End') return stored >= maxRem ? null : maxRem;
  return null;
}

export function sidebarWidthStyle(width: number): CSSProperties {
  return { '--sidebar-width': `${width}rem` } as CSSProperties;
}

function readWidth(): number | null {
  try {
    return parseSidebarWidth(localStorage.getItem(SIDEBAR_WIDTH_KEY));
  } catch {
    return null;
  }
}

/** The sidebar's width (null until one is chosen), remembered per browser and shared by its windows. */
export function useSidebarWidth(): { width: number | null; setWidth(rem: number): void; reset(): void } {
  const [width, setState] = useState(readWidth);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === SIDEBAR_WIDTH_KEY || e.key === null) setState(readWidth());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const setWidth = useCallback((rem: number) => {
    const next = tidy(rem);
    try {
      localStorage.setItem(SIDEBAR_WIDTH_KEY, String(next));
    } catch {
      // Storage unavailable: the width just is not remembered.
    }
    setState(next);
  }, []);

  const reset = useCallback(() => {
    try {
      localStorage.removeItem(SIDEBAR_WIDTH_KEY);
    } catch {
      // Storage unavailable: nothing was remembered.
    }
    setState(null);
  }, []);

  return { width, setWidth, reset };
}
