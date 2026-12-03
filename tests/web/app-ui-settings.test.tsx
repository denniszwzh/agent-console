// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { SessionSummary } from '../../src/shared/types.js';
import { VIEW_STATE_KEY } from '../../src/web/view-state.js';

const DAY = 24 * 3600_000;
const sessions: SessionSummary[] = [
  { sessionId: 'fresh', agent: 'claude', cwd: 'C:/fresh-project', lastActivity: new Date().toISOString(), title: 'fresh' },
  { sessionId: 'old', agent: 'claude', cwd: 'C:/old-project', lastActivity: new Date(Date.now() - 10 * DAY).toISOString(), title: 'old' },
];

const h = vi.hoisted(() => ({
  onEvent: null as null | ((e: unknown) => void),
  onOpen: null as null | (() => void),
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
      sessions: async () => sessions,
      activity: async () => [],
      units: async () => [],
      uiSettings: (...a: unknown[]) => h.uiSettings(...a),
      saveUiSettings: (...a: unknown[]) => h.saveUiSettings(...a),
    },
    subscribeEvents: (onEvent: (e: unknown) => void, onOpen: () => void) => {
      h.onEvent = onEvent;
      h.onOpen = onOpen;
      return () => {};
    },
  };
});

const { App } = await import('../../src/web/App.js');

beforeAll(() => {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  h.uiSettings.mockReset().mockResolvedValue({ revision: 1, projectOrder: [], recentDays: 3 });
  h.saveUiSettings.mockReset().mockResolvedValue({ revision: 2, projectOrder: [], recentDays: null });
});
afterEach(cleanup);

const groupNames = () => document.body.textContent ?? '';

describe('App ui settings', () => {
  it('hides old sessions and their project', async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByLabelText<HTMLSelectElement>('Show conversations from').value).toBe('3'));
    await waitFor(() => expect(groupNames()).not.toContain('old-project'));
    expect(groupNames()).toContain('fresh-project');
  });

  it('keeps the selected old session visible', async () => {
    localStorage.setItem(VIEW_STATE_KEY, JSON.stringify({ session: 'old', anchor: null }));
    render(<App />);
    await waitFor(() => expect(screen.getByLabelText<HTMLSelectElement>('Show conversations from').value).toBe('3'));
    await waitFor(() => expect(groupNames()).toContain('old-project'));
  });

  it('applies a live settings event', async () => {
    render(<App />);
    await waitFor(() => expect(groupNames()).not.toContain('old-project'));
    h.onEvent!({ type: 'ui-settings.updated', settings: { revision: 2, projectOrder: [], recentDays: null } });
    await waitFor(() => expect(groupNames()).toContain('old-project'));
    expect(groupNames()).toContain('fresh-project');
  });

  it('saves a recent-days change', async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByLabelText<HTMLSelectElement>('Show conversations from').value).toBe('3'));
    fireEvent.change(screen.getByLabelText('Show conversations from'), { target: { value: 'all' } });
    await waitFor(() => expect(h.saveUiSettings).toHaveBeenCalledWith({ revision: 1, recentDays: null }));
  });

  it('reloads settings after a reconnect', async () => {
    render(<App />);
    await waitFor(() => expect(h.onOpen).not.toBeNull());
    h.onOpen!();
    await waitFor(() => expect(h.uiSettings).toHaveBeenCalledTimes(1));
    h.onOpen!();
    await waitFor(() => expect(h.uiSettings).toHaveBeenCalledTimes(2));
  });
});
