// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { ServerEvent, SessionSummary } from '../../src/shared/types.js';
import { makeUnit } from './fixtures.js';

const sessions: SessionSummary[] = [{ sessionId: 's1', agent: 'claude', cwd: 'C:/alpha', lastActivity: new Date().toISOString(), title: 'alpha' }];
let emit: (e: ServerEvent) => void = () => {};

vi.mock('../../src/web/api.js', async (orig) => ({
  ...(await orig<typeof import('../../src/web/api.js')>()),
  api: {
    uiSettings: async () => ({ revision: 1, projectOrder: [], recentDays: null, recentDaysOptions: [1, 3, 7, 14, 30], theme: 'system' }),
    saveUiSettings: async () => ({ revision: 1, projectOrder: [], recentDays: null, recentDaysOptions: [1, 3, 7, 14, 30], theme: 'system' }),
    sessions: async () => sessions,
    activity: async () => [],
    units: async () => [makeUnit({ id: 'u1', sessionId: 's1' })],
    authMode: async () => ({ mode: 'password', signedIn: true }),
    login: async () => {},
    logout: async () => {},
  },
  subscribeEvents: (onEvent: (e: ServerEvent) => void) => {
    emit = onEvent;
    return () => {};
  },
}));

const { App } = await import('../../src/web/App.js');

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  Element.prototype.scrollIntoView = vi.fn();
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  cleanup();
  delete (Element.prototype as unknown as Record<string, unknown>).scrollIntoView;
});

const list = () => screen.queryByRole('dialog', { name: 'Keyboard shortcuts' });
/** The header button; it is there once the conversation is shown. */
// The first render loads the whole panel; with every test file running at once that can pass the default 1 s.
const ready = () => screen.findByRole('button', { name: 'Keyboard shortcuts' }, { timeout: 4000 });
const press = (init: KeyboardEventInit = {}, on: Element = document.body) => fireEvent.keyDown(on, { key: '?', shiftKey: true, ...init });

describe('App keyboard shortcut list', () => {
  it('? opens the list, Escape closes it and focus goes back to where it was', async () => {
    render(<App />);
    const button = await ready();
    button.focus();
    press();
    expect(list()).not.toBeNull();
    expect(document.activeElement).toBe(list());
    fireEvent.keyDown(list()!, { key: 'Escape' });
    expect(list()).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it('the keyboard button in the header opens it too', async () => {
    render(<App />);
    fireEvent.click(await ready());
    expect(list()).not.toBeNull();
  });

  it('? typed into a text field stays in the field', async () => {
    render(<App />);
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Add file' }));
    press({}, screen.getByPlaceholderText(/^File path/));
    expect(list()).toBeNull();
  });

  it('? with Ctrl, Alt or Meta, or repeating from a held key, does nothing', async () => {
    render(<App />);
    await ready();
    press({ ctrlKey: true });
    press({ altKey: true });
    press({ metaKey: true });
    press({ repeat: true });
    expect(list()).toBeNull();
  });

  it('does not open over the settings', async () => {
    render(<App />);
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    press();
    expect(list()).toBeNull();
    expect(screen.getAllByRole('dialog')).toHaveLength(1);
  });

  it('Alt+S does not open the switcher over the list', async () => {
    render(<App />);
    await ready();
    press();
    fireEvent.keyDown(window, { key: 's', code: 'KeyS', altKey: true });
    expect(document.querySelector('.switcher')).toBeNull();
  });

  it('closes on sign-out, and a ? pressed on the sign-in screen does not open it after signing in', async () => {
    render(<App />);
    await ready();
    press();
    expect(list()).not.toBeNull();
    await act(async () => {
      emit({ type: 'auth.revoked' });
    });
    await screen.findByRole('heading', { name: 'Sign in' });
    expect(list()).toBeNull();
    press();
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'user' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'a-long-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await ready();
    expect(list()).toBeNull();
  });
});
