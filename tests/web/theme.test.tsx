// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook } from '@testing-library/react';
import { THEME_STORAGE_KEY, applyTheme, isDarkTheme, readCachedTheme, useDarkTheme } from '../../src/web/theme.js';

const read = (path: string) => readFileSync(resolve(process.cwd(), 'src/web', path), 'utf8');
const attr = () => document.documentElement.getAttribute('data-theme');
/** The root's inline color-scheme: '' when there is none. */
const scheme = () => document.documentElement.style.getPropertyValue('color-scheme');
/** Stands in for the system colour scheme. */
function system(dark: boolean) {
  window.matchMedia = ((q: string) => ({ matches: dark && q.includes('dark'), media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
}

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.style.removeProperty('color-scheme');
  system(false);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('applyTheme', () => {
  it('forces light or dark on the page root and remembers it', () => {
    applyTheme('dark');
    expect(attr()).toBe('dark');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    applyTheme('light');
    expect(attr()).toBe('light');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
  });
  it('leaves the page to the system for "system", and remembers that too', () => {
    applyTheme('dark');
    applyTheme('system');
    expect(attr()).toBeNull();
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('system');
  });
  it.each(['light', 'dark'] as const)("sets the root's inline color-scheme to a forced %s theme", (theme) => {
    applyTheme(theme);
    expect(scheme()).toBe(theme);
  });
  it('sets no inline color-scheme for "system", so the stylesheet and the system decide', () => {
    applyTheme('system');
    expect(scheme()).toBe('');
    expect(document.documentElement.getAttribute('style') ?? '').toBe('');
  });
  it.each(['light', 'dark'] as const)('removes the inline color-scheme when a forced %s theme goes back to "system"', (theme) => {
    applyTheme(theme);
    applyTheme('system');
    expect(scheme()).toBe('');
    expect(document.documentElement.getAttribute('style') ?? '').toBe('');
  });
  it('still themes the page when storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(() => applyTheme('dark')).not.toThrow();
    expect(attr()).toBe('dark');
    expect(scheme()).toBe('dark');
  });
});

describe('readCachedTheme', () => {
  it('returns the remembered theme', () => {
    for (const theme of ['system', 'light', 'dark'] as const) {
      localStorage.setItem(THEME_STORAGE_KEY, theme);
      expect(readCachedTheme()).toBe(theme);
    }
  });
  it('is "system" when nothing is remembered or the value is not a theme', () => {
    expect(readCachedTheme()).toBe('system');
    for (const junk of ['blue', 'Dark', '', '{"theme":"dark"}']) {
      localStorage.setItem(THEME_STORAGE_KEY, junk);
      expect(readCachedTheme()).toBe('system');
    }
  });
  it('is "system" when storage cannot be read', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(readCachedTheme()).toBe('system');
  });
});

describe('the effective theme', () => {
  it('is the system theme while nothing is forced', () => {
    expect(isDarkTheme()).toBe(false);
    system(true);
    expect(isDarkTheme()).toBe(true);
  });
  it('is the forced theme whatever the system says', () => {
    system(true);
    applyTheme('light');
    expect(isDarkTheme()).toBe(false);
    system(false);
    applyTheme('dark');
    expect(isDarkTheme()).toBe(true);
  });
  it('works without matchMedia', () => {
    (window as { matchMedia?: unknown }).matchMedia = undefined;
    expect(isDarkTheme()).toBe(false);
  });
  it('useDarkTheme changes when a theme is applied', () => {
    system(true);
    const { result } = renderHook(() => useDarkTheme());
    expect(result.current).toBe(true);
    act(() => applyTheme('light'));
    expect(result.current).toBe(false);
    act(() => applyTheme('system'));
    expect(result.current).toBe(true);
  });
});

describe('theme-init.js, the script that runs before the first paint', () => {
  const code = read('public/theme-init.js');
  const run = () => new Function(code)();

  it.each(['light', 'dark'])('forces a remembered %s theme', (theme) => {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
    run();
    expect(attr()).toBe(theme);
    expect(scheme()).toBe(theme);
  });
  it.each([['nothing', null], ['"system"', 'system'], ['a value that is not a theme', 'blue'], ['another case', 'Dark']])(
    'leaves the page to the system when it remembers %s',
    (_, stored) => {
      if (stored !== null) localStorage.setItem(THEME_STORAGE_KEY, stored);
      run();
      expect(attr()).toBeNull();
      expect(scheme()).toBe('');
    },
  );
  it('does nothing, without throwing, when storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(run).not.toThrow();
    expect(attr()).toBeNull();
    expect(scheme()).toBe('');
  });
  it('reads the key the panel writes', () => {
    expect(code).toContain(`'${THEME_STORAGE_KEY}'`);
  });
});

describe('index.html', () => {
  const html = read('index.html');
  it('loads the theme script in the head, before the panel itself', () => {
    const tag = '<script src="/theme-init.js"></script>';
    expect(html).toContain(tag);
    expect(html.indexOf(tag)).toBeLessThan(html.indexOf('</head>'));
    expect(html.indexOf(tag)).toBeLessThan(html.indexOf('type="module"'));
  });
  it('has no inline script: the server allows scripts from its own origin only', () => {
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
    expect(scripts).toHaveLength(2);
    for (const [, attrs, body] of scripts) {
      expect(attrs).toMatch(/\bsrc=/);
      expect(body!.trim()).toBe('');
    }
  });
  it('pin: has no style attribute on the root element: the inline color-scheme is only ever written by script', () => {
    const root = html.match(/<html\b[^>]*>/);
    expect(root).not.toBeNull();
    expect(root![0]).not.toContain('style=');
  });
  it('pin: still tells the browser that both schemes are supported, for a page that follows the system', () => {
    expect(html).toContain('<meta name="color-scheme" content="light dark" />');
  });
});

describe('Mermaid', () => {
  it('asks the theme module whether the page is dark, not the system', () => {
    const src = read('components/Mermaid.tsx');
    expect(src).toContain('useDarkTheme()');
    expect(src).not.toContain('prefers-color-scheme');
  });
});
