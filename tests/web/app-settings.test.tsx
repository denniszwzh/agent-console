// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { SessionSummary } from '../../src/shared/types.js';

const sessions: SessionSummary[] = [
  { sessionId: 's1', agent: 'claude', cwd: 'C:/alpha', lastActivity: new Date().toISOString(), title: 'alpha' },
];

const h = vi.hoisted(() => ({
  saveUiSettings: null as unknown as ReturnType<typeof vi.fn>,
  compact: false,
}));

vi.mock('../../src/web/api.js', async (orig) => {
  const { vi: v } = await import('vitest');
  h.saveUiSettings = v.fn();
  return {
    ...(await orig<typeof import('../../src/web/api.js')>()),
    api: {
      sessions: async () => sessions,
      activity: async () => [],
      units: async () => [],
      uiSettings: async () => ({ revision: 1, projectOrder: [], recentDays: null, recentDaysOptions: [1, 3, 7, 14, 30], theme: 'system' }),
      saveUiSettings: (...a: unknown[]) => h.saveUiSettings(...a),
    },
    subscribeEvents: () => () => {},
  };
});

const { App } = await import('../../src/web/App.js');

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  h.compact = false;
  window.matchMedia = ((q: string) => ({
    // Compact layout on request; no reduced motion.
    matches: h.compact && !q.includes('reduced-motion'),
    media: q,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
  h.saveUiSettings
    .mockReset()
    .mockResolvedValue({ revision: 2, projectOrder: [], recentDays: null, recentDaysOptions: [1, 3, 7, 10, 14, 30], theme: 'system' });
});
afterEach(cleanup);

async function openSettings() {
  const gear = await screen.findByRole('button', { name: 'Settings' });
  gear.focus();
  fireEvent.click(gear);
  return gear;
}

describe('App settings panel', () => {
  it('saves an added day option', async () => {
    render(<App />);
    await screen.findByText('alpha', { selector: '.project-name' });
    await openSettings();
    const box = screen.getByLabelText('Days to add');
    fireEvent.change(box, { target: { value: '10' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    await waitFor(() => expect(h.saveUiSettings).toHaveBeenCalledWith({ revision: 1, recentDaysOptions: [1, 3, 7, 10, 14, 30] }));
    await waitFor(() => expect(screen.getByRole('option', { name: 'Last 10 days' })).toBeTruthy());
  });

  it('Escape in the drawer closes only the settings and returns focus to the gear', async () => {
    h.compact = true;
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show sidebar' }));
    const gear = await openSettings();
    fireEvent.keyDown(screen.getByLabelText('Days to add'), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('.sidebar-drawer')).not.toBeNull();
    expect(document.activeElement).toBe(gear);
  });

  it('Alt+S does not open the switcher over the settings', async () => {
    render(<App />);
    await openSettings();
    fireEvent.keyDown(window, { key: 's', code: 'KeyS', altKey: true });
    expect(document.querySelector('.switcher')).toBeNull();
    fireEvent.keyUp(window, { key: 'Alt' });
    fireEvent.click(screen.getByRole('button', { name: 'Close settings' }));
    fireEvent.keyDown(window, { key: 's', code: 'KeyS', altKey: true });
    expect(document.querySelector('.switcher')).not.toBeNull();
  });
  it('shows a failed save inside the settings, where it can be seen and heard, and keeps its card for afterwards', async () => {
    h.saveUiSettings.mockReset().mockRejectedValue(new Error('offline'));
    render(<App />);
    await screen.findByText('alpha', { selector: '.project-name' });
    await openSettings();
    const box = screen.getByLabelText('Days to add');
    fireEvent.change(box, { target: { value: '10' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    const dialog = screen.getByRole('dialog', { name: 'Settings' });
    await waitFor(() => expect(dialog.querySelector('.dialog-errors')?.textContent).toBe('offline'));
    expect(dialog.querySelector('.dialog-error')!.getAttribute('role')).toBe('alert');
    fireEvent.keyDown(box, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.querySelector('.dialog-errors')).toBeNull();
    expect(document.querySelector('.notification-error .notification-message')!.textContent).toBe('offline');
  });
});
