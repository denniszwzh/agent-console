// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { SessionSummary } from '../../src/shared/types.js';
import { makeUnit } from './fixtures.js';

let sessions: SessionSummary[] = [];
/** Held open by a test to stand in for a slow server. */
let unitsGate: Promise<void> = Promise.resolve();
/** Set by a test to stand in for a server that cannot be reached. */
let failSessions = false;
/** Held open by a test to keep the session list itself from arriving. */
let sessionsGate: Promise<void> = Promise.resolve();
/** The event stream's "connected" callback; a test calls it again to stand in for a reconnect. */
let streamOpened: (() => void) | undefined;

vi.mock('../../src/web/api.js', async (orig) => ({
  ...(await orig<typeof import('../../src/web/api.js')>()),
  api: {
    uiSettings: async () => ({ revision: 0, projectOrder: [], recentDays: null, recentDaysOptions: [1, 3, 7, 14, 30], theme: 'system' }),
    saveUiSettings: async () => ({ revision: 0, projectOrder: [], recentDays: null, recentDaysOptions: [1, 3, 7, 14, 30], theme: 'system' }),
    authMode: async () => ({ mode: 'token' }),
    sessions: async () => {
      await sessionsGate;
      if (failSessions) throw new Error('server unreachable');
      return sessions;
    },
    activity: async () => [],
    units: async (sid: string) => {
      await unitsGate;
      return [makeUnit({ id: `${sid}-u1`, sessionId: sid })];
    },
  },
  subscribeEvents: (_onEvent: unknown, onOpen?: () => void) => {
    streamOpened = onOpen;
    return () => {};
  },
}));

const { App } = await import('../../src/web/App.js');

beforeAll(() => {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  sessions = [{ sessionId: 's1', agent: 'claude', cwd: 'C:/work', lastActivity: '2026-11-16T05:00:00.000Z', title: 'one' }];
  unitsGate = Promise.resolve();
  failSessions = false;
  sessionsGate = Promise.resolve();
  streamOpened = undefined;
});
afterEach(cleanup);

const pause = (ms: number) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

describe('App while loading', () => {
  it('shows the conversation skeleton only after 300 ms, then the conversation in its place', async () => {
    let open!: () => void;
    unitsGate = new Promise<void>((r) => {
      open = r;
    });
    render(<App />);
    const skeleton = () => document.querySelector('.skeleton-conversation');
    expect(skeleton()!.getAttribute('aria-busy')).toBe('true');
    expect(document.querySelector('.skeleton-line')).toBeNull();
    expect(screen.queryByText('Loading…')).toBeNull();
    await pause(350);
    expect(document.querySelectorAll('.skeleton-line').length).toBeGreaterThan(0);
    await act(async () => {
      open();
    });
    await waitFor(() => expect(document.querySelector('.conversation')).not.toBeNull());
    expect(skeleton()).toBeNull();
  });

  it('says so and offers Retry when the first load fails, instead of looking busy for ever', async () => {
    failSessions = true;
    render(<App />);
    expect(await screen.findByText('Could not load the conversations.')).toBeTruthy();
    expect(document.querySelector('.skeleton')).toBeNull();
    expect(document.querySelector('.main [aria-busy]')).toBeNull();
    // Still nothing drawn as loading after the skeleton's delay.
    await pause(350);
    expect(document.querySelector('.skeleton')).toBeNull();

    failSessions = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(document.querySelector('.conversation')).not.toBeNull());
    expect(screen.queryByText('Could not load the conversations.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
  });

  it('pin: with nothing to load, asks to pick a conversation instead of looking busy', async () => {
    sessions = [];
    render(<App />);
    expect(await screen.findByText('Select a conversation in the sidebar to start reviewing.')).toBeTruthy();
    expect(document.querySelector('.skeleton')).toBeNull();
  });

  it('shows the sidebar as loading until the list arrives, never "No replies yet"', async () => {
    let open!: () => void;
    sessionsGate = new Promise<void>((r) => {
      open = r;
    });
    render(<App />);
    expect(document.querySelector('.sidebar .skeleton-sidebar')!.getAttribute('aria-busy')).toBe('true');
    expect(screen.queryByText(/No replies yet/)).toBeNull();
    await act(async () => {
      open();
    });
    await screen.findByText('work', { selector: '.project-name' });
    expect(document.querySelector('.skeleton-sidebar')).toBeNull();
  });

  it('says in the sidebar that the load failed, and loads again on Retry', async () => {
    failSessions = true;
    render(<App />);
    expect(await screen.findByText('The conversations could not be loaded.')).toBeTruthy();
    expect(screen.queryByText(/No replies yet/)).toBeNull();
    failSessions = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByText('work', { selector: '.project-name' });
    expect(screen.queryByText('The conversations could not be loaded.')).toBeNull();
  });

  it('keeps what has loaded when a later reload fails, instead of saying the load failed', async () => {
    // An empty list is where the sidebar's own message shows: with sessions listed it never would.
    sessions = [];
    render(<App />);
    expect(await screen.findByText(/^No replies yet\./)).toBeTruthy();
    failSessions = true;
    await act(async () => {
      streamOpened!(); // first connection
      streamOpened!(); // a reconnect resyncs everything
    });
    await pause(50);
    expect(screen.queryByText('The conversations could not be loaded.')).toBeNull();
    expect(screen.getByText(/^No replies yet\./)).toBeTruthy();
  });

  it('pin: with no sessions at all, the sidebar says so once the load is done', async () => {
    sessions = [];
    render(<App />);
    expect(await screen.findByText(/^No replies yet\./)).toBeTruthy();
    expect(document.querySelector('.skeleton-sidebar')).toBeNull();
  });
});
