import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Portrait screens (a monitor rotated 90 degrees) and narrow windows use the compact layout:
 * the sidebar becomes an overlay drawer so the content gets the full width.
 */
export const COMPACT_QUERY = '(orientation: portrait), (max-width: 900px)';

/**
 * The compact layout offers to pin the sidebar beside the content in a window at least this wide (720px at the usual
 * font size): the narrowest sidebar (14rem) and the narrowest content the stylesheet lays out well beside it (30rem)
 * fit in it. In rem, like those two: a bigger browser font asks for a wider window.
 */
export const PINNABLE_QUERY = '(min-width: 45rem)';

/** localStorage key remembering that the docked (wide-layout) sidebar was hidden. */
export const SIDEBAR_COLLAPSED_KEY = 'agent-console.sidebarCollapsed';

/** localStorage key remembering that the sidebar is pinned beside the content in the compact layout. */
export const SIDEBAR_PINNED_KEY = 'agent-console.sidebarPinned';

function matches(query: string): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
}

export function useMediaQuery(query: string): boolean {
  const [value, setValue] = useState(() => matches(query));
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mql = window.matchMedia(query);
    const onChange = (e: { matches: boolean }) => setValue(e.matches);
    setValue(mql.matches);
    mql.addEventListener('change', onChange);
    return () => mql.removeEventListener('change', onChange);
  }, [query]);
  return value;
}

function readFlag(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeFlag(key: string, on: boolean): void {
  try {
    localStorage.setItem(key, on ? '1' : '0');
  } catch {
    // Storage unavailable: the choice just is not remembered.
  }
}

export interface SidebarLayout {
  /** True in the portrait / narrow layout, where the content is laid out for a narrow column. */
  compact: boolean;
  /** Whether the sidebar is visible (beside the content, or as the open drawer). */
  open: boolean;
  /** The sidebar is a drawer over the content when it is open: the compact layout, unless it is pinned. */
  overlay: boolean;
  /** The sidebar is open beside the content: the wide layout, or pinned in the compact one. */
  docked: boolean;
  /** Compact layout only: the sidebar is pinned beside the content instead of being a drawer. */
  pinned: boolean;
  /** Whether pinning is on offer: the compact layout, in a window wide enough for sidebar and content. */
  canPin: boolean;
  show(): void;
  hide(): void;
  /** Show or hide the sidebar for a moment (the tour) without changing the remembered choice. */
  peek(open: boolean): void;
  setPinned(pinned: boolean): void;
}

/**
 * Wide layout: the sidebar is docked and can be hidden; that choice persists.
 * Compact layout: the sidebar is a drawer, closed by default and on every switch into compact. In a window wide
 * enough it can be pinned instead: then it sits beside the content like the docked one, open when the page loads,
 * and that choice persists too.
 */
export function useSidebarLayout(): SidebarLayout {
  const compact = useMediaQuery(COMPACT_QUERY);
  const roomy = useMediaQuery(PINNABLE_QUERY);
  const [dockedOpen, setDockedOpen] = useState(() => !readFlag(SIDEBAR_COLLAPSED_KEY));
  const [pinChosen, setPinChosen] = useState(() => readFlag(SIDEBAR_PINNED_KEY));
  /** The same choice for the effect below, which must not run again when it changes. Storage may refuse to keep it. */
  const pinChosenRef = useRef(pinChosen);
  const canPin = compact && roomy;
  const pinned = canPin && pinChosen;
  /** The compact layout's sidebar: the drawer, or the pinned sidebar. */
  const [compactOpen, setCompactOpen] = useState(() => matches(COMPACT_QUERY) && matches(PINNABLE_QUERY) && pinChosen);

  // Entering the compact layout, or crossing the width that allows pinning: a pinned sidebar is shown (also one that
  // was hidden), a drawer is closed. Pinning and unpinning by hand leave it as it is (it is open: the button is in it).
  useEffect(() => {
    if (compact) setCompactOpen(roomy && pinChosenRef.current);
  }, [compact, roomy]);

  const overlay = compact && !pinned;

  useEffect(() => {
    if (!overlay || !compactOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setCompactOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [overlay, compactOpen]);

  const show = useCallback(() => {
    if (compact) setCompactOpen(true);
    else {
      setDockedOpen(true);
      writeFlag(SIDEBAR_COLLAPSED_KEY, false);
    }
  }, [compact]);

  const hide = useCallback(() => {
    if (compact) setCompactOpen(false);
    else {
      setDockedOpen(false);
      writeFlag(SIDEBAR_COLLAPSED_KEY, true);
    }
  }, [compact]);

  const peek = useCallback(
    (next: boolean) => {
      if (compact) setCompactOpen(next);
      else setDockedOpen(next);
    },
    [compact],
  );

  const setPinned = useCallback((next: boolean) => {
    writeFlag(SIDEBAR_PINNED_KEY, next);
    pinChosenRef.current = next;
    setPinChosen(next);
  }, []);

  const open = compact ? compactOpen : dockedOpen;
  return { compact, open, overlay, docked: open && !overlay, pinned, canPin, show, hide, peek, setPinned };
}
