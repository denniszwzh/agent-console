import { useCallback, useEffect, useState, type CSSProperties } from 'react';

/**
 * The docked sidebar's width (wide layout), which the reader can change by dragging its edge.
 *
 * The width is stored in rem, never in pixels or as a share of the screen: the sidebar's content is sized in rem, so
 * a bigger root font widens the sidebar with its text. A smaller window shows at most half its width (the stylesheet
 * caps what is shown) without changing the stored value. The drawer of the compact layout has its own fixed width.
 */
export const SIDEBAR_WIDTH_KEY = 'agent-console.sidebarWidth';
/** Also written in styles.css as the fallback of --sidebar-width. */
export const DEFAULT_SIDEBAR_REM = 16.25;
export const MIN_SIDEBAR_REM = 14;
export const MAX_SIDEBAR_REM = 40;
export const SIDEBAR_STEP_REM = 1;
/** The share of the window the docked sidebar takes at most; styles.css has the same limit (50vw). */
const MAX_WINDOW_SHARE = 0.5;

/** Between the limits, on sixteenths of a rem (one pixel at the usual root font size). */
function tidy(rem: number): number {
  return Math.min(MAX_SIDEBAR_REM, Math.max(MIN_SIDEBAR_REM, Math.round(rem * 16) / 16));
}

export function parseSidebarWidth(text: string | null): number {
  const rem = text === null || text.trim() === '' ? NaN : Number(text);
  return Number.isFinite(rem) ? tidy(rem) : DEFAULT_SIDEBAR_REM;
}

/**
 * The widest the sidebar can show in a window `windowPx` wide. With a very big root font this is less than the
 * minimum: the stylesheet shows half the window whatever is stored.
 */
export function visibleMaxRem(windowPx: number, remPx: number): number {
  return Math.min(MAX_SIDEBAR_REM, Math.round(((windowPx * MAX_WINDOW_SHARE) / remPx) * 16) / 16);
}

/** The width for a sidebar edge `px` from the window's left edge. */
export function widthFromPointer(px: number, remPx: number, windowPx: number): number {
  return Math.min(tidy(px / remPx), visibleMaxRem(windowPx, remPx));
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

function readWidth(): number {
  try {
    return parseSidebarWidth(localStorage.getItem(SIDEBAR_WIDTH_KEY));
  } catch {
    return DEFAULT_SIDEBAR_REM;
  }
}

/** The docked sidebar's width, remembered per browser and shared by its windows. */
export function useSidebarWidth(): { width: number; setWidth(rem: number): void; reset(): void } {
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
    setState(DEFAULT_SIDEBAR_REM);
  }, []);

  return { width, setWidth, reset };
}
