// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { SessionSummary } from '../../src/shared/types.js';
import { DEFAULT_UI_SETTINGS, type UiSettings } from '../../src/shared/ui-settings.js';
import { App } from '../../src/web/App.js';

const sessions: SessionSummary[] = [{ sessionId: 's1', agent: 'claude', cwd: 'C:/a', lastActivity: '2026-11-16T05:00:00.000Z', title: 'one' }];

class FakeEventSource {
  static all: FakeEventSource[] = [];
  onmessage: ((m: { data: string }) => void) | null = null;
  onopen: (() => void) | null = null;
  onerror: (() => void) | null = null;
  readyState = 1;
  closed = false;
  constructor(readonly url: string) {
    FakeEventSource.all.push(this);
  }
  close() {
    this.closed = true;
  }
}

interface Server {
  signedIn: boolean;
  login: () => { status: number; body?: unknown };
  calls: string[];
  settings: UiSettings;
}
let server: Server;

const json = (status: number, body?: unknown) =>
  new Response(body === undefined ? null : JSON.stringify(body), { status, headers: body === undefined ? undefined : { 'Content-Type': 'application/json' } });

/** A password-mode external entry backed by `server`. */
const passwordEntry = () =>
  vi.fn(async (url: string, init?: RequestInit) => {
    server.calls.push(`${init?.method ?? 'GET'} ${url}`);
    if (url === '/auth/mode') return json(200, { mode: 'password', signedIn: server.signedIn });
    if (url === '/auth/login') {
      const r = server.login();
      if (r.status === 204) server.signedIn = true;
      return json(r.status, r.body);
    }
    if (url === '/auth/logout') {
      server.signedIn = false;
      return json(204);
    }
    if (url.startsWith('/api/')) {
      if (!server.signedIn) return json(401, { error: 'Not signed in' });
      if (url === '/api/sessions') return json(200, sessions);
      if (url === '/api/ui-settings') return json(200, server.settings);
      return json(200, []);
    }
    return json(404, { error: 'not found' });
  });

/** A token-mode local entry; `signedIn` decides whether /api answers. */
const tokenEntry = (signedIn: boolean) =>
  vi.fn(async (url: string) => {
    if (url === '/auth/mode') return json(200, { mode: 'token' });
    if (!signedIn) return json(401, { error: 'Unauthorized' });
    return json(200, url === '/api/sessions' ? sessions : []);
  });

beforeAll(() => {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  FakeEventSource.all = [];
  vi.stubGlobal('EventSource', FakeEventSource);
  server = { signedIn: false, login: () => ({ status: 204 }), calls: [], settings: { ...DEFAULT_UI_SETTINGS, tourSkipped: true } };
  vi.stubGlobal('fetch', passwordEntry());
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const typeCredentials = (user: string, pass: string) => {
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: user } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: pass } });
};
const firstSession = () => document.querySelector('.session-project')?.textContent;

describe('sign-in screen', () => {
  it('token mode keeps the existing not-signed-in message', async () => {
    vi.stubGlobal('fetch', tokenEntry(false));
    render(<App />);
    expect(await screen.findByText('Not signed in')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
  });

  it('password mode shows the login form', async () => {
    render(<App />);
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy();
    expect(screen.getByLabelText('Username').getAttribute('autocomplete')).toBe('username');
    expect(screen.getByLabelText('Password').getAttribute('autocomplete')).toBe('current-password');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
  });

  it('a successful login loads the panel without a reload', async () => {
    render(<App />);
    await screen.findByRole('heading', { name: 'Sign in' });
    typeCredentials('me', 'correct horse battery');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(firstSession()).toBe('one'));
    expect(screen.queryByRole('heading', { name: 'Sign in' })).toBeNull();
    // A fresh event subscription is open after the login.
    expect(FakeEventSource.all.some((s) => !s.closed)).toBe(true);
  });

  it('a successful login loads the stored ui settings', async () => {
    server.settings = { revision: 1, projectOrder: [], recentDays: 3, recentDaysOptions: [1, 3, 7, 14, 30], theme: 'system' };
    render(<App />);
    await screen.findByRole('heading', { name: 'Sign in' });
    typeCredentials('me', 'correct horse battery');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(firstSession()).toBe('one'));
    await waitFor(() => expect(screen.getByLabelText<HTMLSelectElement>('Show conversations from').value).toBe('3'));
    const login = server.calls.indexOf('POST /auth/login');
    expect(server.calls.slice(login + 1)).toContain('GET /api/ui-settings');
  });

  it('a wrong password shows "Wrong username or password"', async () => {
    server.login = () => ({ status: 401, body: { error: 'Wrong username or password' } });
    render(<App />);
    await screen.findByRole('heading', { name: 'Sign in' });
    typeCredentials('me', 'nope');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Wrong username or password');
    expect((screen.getByRole('button', { name: 'Sign in' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('a 429 shows how many minutes to wait', async () => {
    server.login = () => ({ status: 429, body: { error: 'Too many failed sign-ins. Try again in 15 minute(s).', retryAfterSec: 900 } });
    render(<App />);
    await screen.findByRole('heading', { name: 'Sign in' });
    typeCredentials('me', 'nope');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect((await screen.findByRole('alert')).textContent).toContain('15 minute(s)');
  });

  it('Sign out appears only in password mode and returns to the login form', async () => {
    server.signedIn = true;
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy();
    expect(server.calls).toContain('POST /auth/logout');
    cleanup();

    vi.stubGlobal('fetch', tokenEntry(true));
    render(<App />);
    await waitFor(() => expect(firstSession()).toBe('one'));
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
  });

  it('an auth.revoked event shows the login form', async () => {
    server.signedIn = true;
    render(<App />);
    await waitFor(() => expect(firstSession()).toBe('one'));
    const source = FakeEventSource.all.find((s) => !s.closed)!;
    server.signedIn = false;
    source.onmessage?.({ data: JSON.stringify({ type: 'auth.revoked' }) });
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy();
    expect(source.closed).toBe(true);
  });

  it('signing back in after a revoke does not bring the settings back', async () => {
    server.signedIn = true;
    render(<App />);
    await waitFor(() => expect(firstSession()).toBe('one'));
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy();
    server.signedIn = false;
    FakeEventSource.all.find((s) => !s.closed)!.onmessage?.({ data: JSON.stringify({ type: 'auth.revoked' }) });
    await screen.findByRole('heading', { name: 'Sign in' });
    typeCredentials('me', 'correct horse battery');
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(firstSession()).toBe('one'));
    expect(screen.queryByRole('dialog', { name: 'Settings' })).toBeNull();
  });

  it('keeps the password mode it knew when /auth/mode fails after a revoke', async () => {
    server.signedIn = true;
    const base = passwordEntry();
    let modeDown = false;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/auth/mode' && modeDown) throw new TypeError('network down');
        return base(url, init);
      }),
    );
    render(<App />);
    await waitFor(() => expect(firstSession()).toBe('one'));
    modeDown = true;
    server.signedIn = false;
    FakeEventSource.all.find((s) => !s.closed)!.onmessage?.({ data: JSON.stringify({ type: 'auth.revoked' }) });
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy();
    expect(screen.queryByText('Not signed in')).toBeNull();
  });

  it('shows a neutral retry state when the mode was never known, and Retry recovers', async () => {
    let modeDown = true;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/auth/mode' && modeDown) throw new TypeError('network down');
        return passwordEntry()(url, init);
      }),
    );
    render(<App />);
    expect(await screen.findByRole('heading', { name: "Can't reach Agent Console." })).toBeTruthy();
    expect(screen.queryByText('Not signed in')).toBeNull();
    modeDown = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy();
  });

  it('retries the mode lookup after the API answers when it failed at startup', async () => {
    server.signedIn = true;
    let modeDown = true;
    const base = passwordEntry();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/auth/mode' && modeDown) {
          modeDown = false;
          throw new TypeError('network down');
        }
        return base(url, init);
      }),
    );
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Sign out' })).toBeTruthy();
  });

  it('a refused event stream (no auth.revoked) shows the login form', async () => {
    server.signedIn = true;
    render(<App />);
    await waitFor(() => expect(firstSession()).toBe('one'));
    server.signedIn = false;
    const source = FakeEventSource.all.find((s) => !s.closed)!;
    source.readyState = 2;
    source.onerror?.();
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy();
  });

  it('never shows the unreachable message while the first mode lookup is still pending', async () => {
    let answer!: () => void;
    const gate = new Promise<void>((r) => (answer = r));
    const base = passwordEntry();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/auth/mode') await gate;
        return base(url, init);
      }),
    );
    render(<App />);
    // The first 401 arrives while /auth/mode has not answered yet.
    await waitFor(() => expect(document.querySelector('.gate[aria-busy="true"]')).not.toBeNull());
    expect(screen.queryByText("Can't reach Agent Console.")).toBeNull();
    answer();
    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeTruthy();
  });

  it('Retry shows it is working and a failed retry keeps the message', async () => {
    let release!: () => void;
    let gate = Promise.resolve();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/auth/mode') {
          await gate;
          throw new TypeError('network down');
        }
        return json(401, { error: 'Not signed in' });
      }),
    );
    render(<App />);
    await screen.findByRole('heading', { name: "Can't reach Agent Console." });
    gate = new Promise<void>((r) => (release = r));
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    const busy = await screen.findByRole('button', { name: 'Retrying…' });
    expect((busy as HTMLButtonElement).disabled).toBe(true);
    release();
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: "Can't reach Agent Console." })).toBeTruthy();
  });

  it('a refused stream with the API still answering is not treated as signed out', async () => {
    server.signedIn = true;
    render(<App />);
    await waitFor(() => expect(firstSession()).toBe('one'));
    const source = FakeEventSource.all.find((s) => !s.closed)!;
    source.readyState = 2;
    source.onerror?.();
    await waitFor(() => expect(server.calls.filter((c) => c === 'GET /api/sessions').length).toBeGreaterThan(1));
    expect(screen.queryByRole('heading', { name: 'Sign in' })).toBeNull();
    expect(firstSession()).toBe('one');
  });
});
