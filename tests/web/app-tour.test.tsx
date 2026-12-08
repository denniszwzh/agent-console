// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ReviewUnit, SessionActivity, SessionSummary } from '../../src/shared/types.js';
import type { UiSettings } from '../../src/shared/ui-settings.js';
import { SIDEBAR_COLLAPSED_KEY } from '../../src/web/layout.js';
import { TOUR_IDLE_MS, TOUR_POLL_MS, TOUR_STEPS } from '../../src/web/tour.js';
import { makeUnit } from './fixtures.js';

const sessions: SessionSummary[] = [{ sessionId: 's1', agent: 'claude', cwd: 'C:/alpha', lastActivity: new Date().toISOString(), title: 'alpha' }];
const base: UiSettings = { revision: 1, projectOrder: [], recentDays: null, recentDaysOptions: [1, 3, 7, 14, 30], theme: 'system' };

const h = vi.hoisted(() => ({
  settings: null as unknown as UiSettings,
  units: [] as ReviewUnit[],
  sessions: [] as SessionSummary[],
  activity: [] as SessionActivity[],
  saveUiSettings: null as unknown as ReturnType<typeof vi.fn>,
  compact: false,
}));

vi.mock('../../src/web/api.js', async (orig) => {
  const { vi: v } = await import('vitest');
  h.saveUiSettings = v.fn();
  return {
    ...(await orig<typeof import('../../src/web/api.js')>()),
    api: {
      sessions: async () => h.sessions,
      activity: async () => h.activity,
      units: async () => h.units,
      uiSettings: async () => h.settings,
      saveUiSettings: (...a: unknown[]) => h.saveUiSettings(...a),
    },
    subscribeEvents: () => () => {},
  };
});

const { App } = await import('../../src/web/App.js');

const fresh = (over: Partial<UiSettings> = {}): UiSettings => ({ ...base, tourSeen: [], tourSkipped: false, ...over });

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  localStorage.clear();
  sessionStorage.clear();
  h.compact = false;
  h.settings = fresh();
  h.units = [];
  h.sessions = sessions;
  h.activity = [];
  window.matchMedia = ((q: string) => ({
    matches: h.compact && !q.includes('reduced-motion') && !q.includes('min-width'),
    media: q,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
  // jsdom lays nothing out: every element counts as rendered.
  Element.prototype.getClientRects = function () {
    return [{ top: 0, left: 0, right: 10, bottom: 10, width: 10, height: 10 }] as unknown as DOMRectList;
  };
  Element.prototype.scrollIntoView = vi.fn();
  // Echo each save back with the next revision, like the server.
  h.saveUiSettings.mockReset().mockImplementation(async (patch: Partial<UiSettings> & { revision: number }) => {
    h.settings = { ...h.settings, ...patch, revision: patch.revision + 1 };
    return h.settings;
  });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  delete (Element.prototype as unknown as Record<string, unknown>).getClientRects;
  delete (Element.prototype as unknown as Record<string, unknown>).scrollIntoView;
});

/** Let the panel load, then leave it alone long enough for a part to start. */
async function loadAndIdle() {
  await screen.findByText('alpha', { selector: '.project-name' });
  // Let the remaining loads (units, settings) settle before the clock moves.
  await act(async () => {
    vi.advanceTimersByTime(100);
  });
  await act(async () => {
    vi.advanceTimersByTime(TOUR_IDLE_MS + TOUR_POLL_MS * 2);
  });
}

const tourCard = () => screen.queryByRole('dialog');
const patches = () => h.saveUiSettings.mock.calls.map((c) => c[0] as Record<string, unknown>);

describe('App tour', () => {
  it('starts the basics on first use and records them as seen at once', async () => {
    render(<App />);
    await loadAndIdle();
    expect(await screen.findByText('Welcome to Agent Console')).toBeTruthy();
    expect(patches()).toContainEqual(expect.objectContaining({ tourSeen: ['basics'], tourSkipped: false }));
  });

  it('starts nothing when the server does not store tour progress, and the Tour button saves nothing', async () => {
    h.settings = { ...base };
    render(<App />);
    await loadAndIdle();
    expect(tourCard()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Tour' }));
    expect(screen.getByText('Welcome to Agent Console')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }));
    expect(tourCard()).toBeNull();
    expect(h.saveUiSettings).not.toHaveBeenCalled();
  });

  it('starts nothing after a skip', async () => {
    h.settings = fresh({ tourSkipped: true });
    render(<App />);
    await loadAndIdle();
    expect(tourCard()).toBeNull();
  });

  it('records Skip tour so no part starts on its own again', async () => {
    render(<App />);
    await loadAndIdle();
    fireEvent.click(await screen.findByRole('button', { name: 'Skip tour' }));
    await act(async () => {});
    expect(patches()).toContainEqual(expect.objectContaining({ tourSkipped: true }));
  });

  it('ends with Escape without skipping', async () => {
    render(<App />);
    await loadAndIdle();
    fireEvent.keyDown(await screen.findByRole('dialog'), { key: 'Escape' });
    await act(async () => {});
    expect(tourCard()).toBeNull();
    expect(patches().some((p) => p.tourSkipped === true)).toBe(false);
  });

  it('plays the basics and the reading part together when a reply is already open', async () => {
    h.units = [makeUnit({ sessionId: 's1' })];
    render(<App />);
    await loadAndIdle();
    const total = TOUR_STEPS.basics.length + TOUR_STEPS.reading.length;
    expect(await screen.findByText(`1 / ${total}`)).toBeTruthy();
  });

  it('does not start again on this page when saving failed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    h.saveUiSettings.mockReset().mockRejectedValue(new Error('offline'));
    render(<App />);
    await loadAndIdle();
    fireEvent.keyDown(await screen.findByRole('dialog'), { key: 'Escape' });
    await act(async () => {
      vi.advanceTimersByTime((TOUR_IDLE_MS + TOUR_POLL_MS) * 3);
    });
    expect(screen.queryByText('Welcome to Agent Console')).toBeNull();
    error.mockRestore();
  });

  it('waits while the open conversation is responding', async () => {
    h.activity = [{ sessionId: 's1', agent: 'claude', cwd: 'C:/alpha', since: new Date().toISOString(), lastChange: new Date().toISOString() } as SessionActivity];
    render(<App />);
    await loadAndIdle();
    expect(tourCard()).toBeNull();
  });

  it('waits while the settings are open, and starts once they are closed', async () => {
    render(<App />);
    await screen.findByText('alpha', { selector: '.project-name' });
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await act(async () => {
      vi.advanceTimersByTime(TOUR_IDLE_MS * 2);
    });
    expect(screen.queryByText('Welcome to Agent Console')).toBeNull();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await act(async () => {
      vi.advanceTimersByTime(TOUR_IDLE_MS + TOUR_POLL_MS * 2);
    });
    expect(await screen.findByText('Welcome to Agent Console')).toBeTruthy();
  });

  it('waits while the user is typing', async () => {
    const box = document.createElement('textarea');
    document.body.append(box);
    render(<App />);
    box.focus();
    await loadAndIdle();
    expect(tourCard()).toBeNull();
    box.blur();
    box.remove();
    // Once the user stops typing, the full idle time runs again before the tour starts.
    await act(async () => {
      vi.advanceTimersByTime(TOUR_POLL_MS * 2);
    });
    expect(tourCard()).toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(TOUR_IDLE_MS);
    });
    expect(await screen.findByText('Welcome to Agent Console')).toBeTruthy();
  });

  it('opens the drawer only for sidebar steps and closes it afterwards', async () => {
    h.compact = true;
    render(<App />);
    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    await act(async () => {
      vi.advanceTimersByTime(TOUR_IDLE_MS + TOUR_POLL_MS * 2);
    });
    expect(await screen.findByText('Welcome to Agent Console')).toBeTruthy();
    expect(document.querySelector('.sidebar-drawer')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(document.querySelector('.sidebar-drawer')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }));
    expect(document.querySelector('.sidebar-drawer')).toBeNull();
  });

  it('shows a hidden docked sidebar for its steps, hides it again and keeps it remembered as hidden', async () => {
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, '1');
    render(<App />);
    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    await act(async () => {
      vi.advanceTimersByTime(TOUR_IDLE_MS + TOUR_POLL_MS * 2);
    });
    expect(await screen.findByText('Welcome to Agent Console')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(document.getElementById('sidebar')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }));
    expect(document.getElementById('sidebar')).toBeNull();
    expect(localStorage.getItem(SIDEBAR_COLLAPSED_KEY)).toBe('1');
  });

  it('replays from the Tour button even after a skip, and keeps the skip', async () => {
    h.settings = fresh({ tourSkipped: true, tourSeen: ['basics'] });
    render(<App />);
    await screen.findByText('alpha', { selector: '.project-name' });
    fireEvent.click(screen.getByRole('button', { name: 'Tour' }));
    expect(screen.getByText('Welcome to Agent Console')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Skip tour' }));
    await act(async () => {});
    expect(patches().some((p) => p.tourSkipped === false)).toBe(false);
  });

  it('replays from the keyboard shortcut list', async () => {
    h.settings = fresh({ tourSkipped: true });
    render(<App />);
    await screen.findByText('alpha', { selector: '.project-name' });
    fireEvent.keyDown(window, { key: '?' });
    fireEvent.click(screen.getByRole('button', { name: 'Take the tour' }));
    expect(screen.getByText('Welcome to Agent Console')).toBeTruthy();
  });

  it('keeps the switcher closed while the tour shows', async () => {
    h.settings = fresh({ tourSkipped: true });
    render(<App />);
    await screen.findByText('alpha', { selector: '.project-name' });
    fireEvent.click(screen.getByRole('button', { name: 'Tour' }));
    fireEvent.keyDown(window, { key: 's', code: 'KeyS', altKey: true });
    expect(document.querySelector('.switcher')).toBeNull();
  });
});
