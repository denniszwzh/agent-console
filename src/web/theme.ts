import { useSyncExternalStore } from 'react';
import { isValidTheme, type Theme } from '../shared/ui-settings.js';

/** localStorage key of the theme applied last in this browser. public/theme-init.js reads the same key before the first paint. */
export const THEME_STORAGE_KEY = 'agent-console.theme';

const DARK_QUERY = '(prefers-color-scheme: dark)';
const listeners = new Set<() => void>();

function darkQuery(): MediaQueryList | null {
  return typeof window.matchMedia === 'function' ? window.matchMedia(DARK_QUERY) : null;
}

/** The theme this browser applied last; `system` when there is none, it is not a theme, or storage cannot be read. */
export function readCachedTheme(): Theme {
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    return isValidTheme(stored) ? stored : 'system';
  } catch {
    return 'system';
  }
}

/**
 * Puts the theme on the page and remembers it for the next load. Light and dark are forced with <html data-theme>,
 * and the root's inline color-scheme says the same, so what the browser draws itself (the canvas before the
 * stylesheet is in, scrollbars, form controls) matches. `system` removes both, so tokens.css follows the system.
 */
export function applyTheme(theme: Theme): void {
  const root = document.documentElement;
  if (theme === 'system') {
    root.removeAttribute('data-theme');
    root.style.removeProperty('color-scheme');
  } else {
    root.setAttribute('data-theme', theme);
    // Always the same value as data-theme, written in the same step, so the two cannot disagree.
    root.style.colorScheme = theme;
  }
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Storage unavailable: the theme is just not remembered for the next load.
  }
  listeners.forEach((notify) => notify());
}

/** Whether the page is dark right now: the forced theme if there is one, else the system's. */
export function isDarkTheme(): boolean {
  const forced = document.documentElement.getAttribute('data-theme');
  if (forced === 'dark') return true;
  if (forced === 'light') return false;
  return darkQuery()?.matches ?? false;
}

function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  const q = darkQuery();
  q?.addEventListener?.('change', onChange);
  return () => {
    listeners.delete(onChange);
    q?.removeEventListener?.('change', onChange);
  };
}

/** The effective theme, for what CSS cannot theme (Mermaid diagrams are rendered with fixed colours). */
export function useDarkTheme(): boolean {
  return useSyncExternalStore(subscribe, isDarkTheme);
}
