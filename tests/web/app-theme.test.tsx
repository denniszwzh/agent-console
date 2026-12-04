// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { SessionSummary } from '../../src/shared/types.js';
import { THEME_STORAGE_KEY } from '../../src/web/theme.js';

const sessions: SessionSummary[] = [{ sessionId: 's1', agent: 'claude', cwd: 'C:/alpha', lastActivity: new Date().toISOString(), title: 'alpha' }];
const settings = (revision: number, theme: string) => ({ revision, projectOrder: [], recentDays: null, recentDaysOptions: [1, 3, 7, 14, 30], theme });

const h = vi.hoisted(() => ({
  onEvent: null as null | ((e: unknown) => void),
  uiSettings: null as unknown as ReturnType<typeof vi.fn>,
  saveUiSettings: null as unknown as ReturnType<typeof vi.fn>,
}));

vi.mock('../../src/web/api.js', async (orig) => {
  const { vi: v } = await import('vitest');
  h.uiSettings = v.fn();
  h.saveUiSettings = v.fn();
  return {
    ...(await orig<typeof import('../../src/web/api.js')>()),
    api: {
      authMode: async () => ({ mode: 'token' }),
      sessions: async () => sessions,
      activity: async () => [],
      units: async () => [],
      uiSettings: (...a: unknown[]) => h.uiSettings(...a),
      saveUiSettings: (...a: unknown[]) => h.saveUiSettings(...a),
    },
    subscribeEvents: (onEvent: (e: unknown) => void) => {
      h.onEvent = onEvent;
      return () => {};
    },
  };
});

const { App } = await import('../../src/web/App.js');
const theme = () => document.documentElement.getAttribute('data-theme');
const scheme = () => document.documentElement.style.getPropertyValue('color-scheme');

beforeAll(() => {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  document.documentElement.removeAttribute('data-theme');
  document.documentElement.style.removeProperty('color-scheme');
  h.onEvent = null;
  h.uiSettings.mockReset().mockResolvedValue(settings(1, 'system'));
  h.saveUiSettings.mockReset().mockResolvedValue(settings(2, 'dark'));
});
afterEach(cleanup);

describe('App theme', () => {
  it('keeps the remembered theme while the settings load, then takes the one the server has', async () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    let answer!: (v: unknown) => void;
    h.uiSettings.mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    render(<App />);
    expect(theme()).toBe('dark');
    await screen.findByText('alpha', { selector: '.project-name' });
    expect(theme()).toBe('dark');
    await act(async () => answer(settings(4, 'light')));
    await waitFor(() => expect(theme()).toBe('light'));
    expect(scheme()).toBe('light');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
  });

  it('leaves a remembered theme for the system one when the server says so', async () => {
    localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    render(<App />);
    expect(theme()).toBe('dark');
    expect(scheme()).toBe('dark');
    // The page starts dark, so this can only become true once the server's settings are in.
    await waitFor(() => expect(theme()).toBeNull());
    expect(scheme()).toBe('');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('system');
  });

  it('follows a theme picked in another panel', async () => {
    h.uiSettings.mockResolvedValue(settings(1, 'light'));
    render(<App />);
    // Light is not what the page starts with, so this waits for the server's settings, not for the first render.
    await waitFor(() => expect(theme()).toBe('light'));
    await waitFor(() => expect(h.onEvent).not.toBeNull());
    act(() => h.onEvent!({ type: 'ui-settings.updated', settings: settings(2, 'dark') }));
    await waitFor(() => expect(theme()).toBe('dark'));
    expect(scheme()).toBe('dark');
  });

  it('applies a picked theme at once and saves it', async () => {
    h.uiSettings.mockResolvedValue(settings(1, 'light'));
    render(<App />);
    await screen.findByText('alpha', { selector: '.project-name' });
    // Light is not what the page starts with, so this waits for the server's settings, not for the first render.
    await waitFor(() => expect(theme()).toBe('light'));
    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }));
    expect(theme()).toBe('dark');
    expect(scheme()).toBe('dark');
    expect(screen.getByRole('radio', { name: 'Dark' }).getAttribute('aria-checked')).toBe('true');
    await waitFor(() => expect(h.saveUiSettings).toHaveBeenCalledWith({ revision: 1, theme: 'dark' }));
    await waitFor(() => expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark'));
    expect(theme()).toBe('dark');
  });

  it('goes back to the stored theme and says why when the save fails', async () => {
    h.uiSettings.mockResolvedValue(settings(1, 'light'));
    h.saveUiSettings.mockReset().mockRejectedValue(new Error('offline'));
    render(<App />);
    await screen.findByText('alpha', { selector: '.project-name' });
    await waitFor(() => expect(theme()).toBe('light'));
    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }));
    expect(theme()).toBe('dark');
    expect(await screen.findByText('offline')).toBeTruthy();
    // Back to what the server has, which is light here: not the system theme the page would fall back to by default.
    await waitFor(() => expect(theme()).toBe('light'));
    expect(scheme()).toBe('light');
    expect(screen.getByRole('radio', { name: 'Light' }).getAttribute('aria-checked')).toBe('true');
  });

  it('shows the theme switch on the local entry too, which has no Sign out', async () => {
    render(<App />);
    await screen.findByText('alpha', { selector: '.project-name' });
    expect(document.querySelector('.sidebar-foot [role="radiogroup"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
  });
});
