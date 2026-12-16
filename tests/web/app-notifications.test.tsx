// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { ReviewUnit, ServerEvent, SessionSummary } from '../../src/shared/types.js';
import { anchorOn, makeThread, makeUnit } from './fixtures.js';

let sessions: SessionSummary[] = [];
let unitsBy: Record<string, ReviewUnit[]> = {};
let emit: (e: ServerEvent) => void = () => {};
let failUnits: string | null = null;

vi.mock('../../src/web/api.js', async (orig) => ({
  ...(await orig<typeof import('../../src/web/api.js')>()),
  api: {
    uiSettings: async () => ({ revision: 0, projectOrder: [], recentDays: null, recentDaysOptions: [1, 3, 7, 14, 30], theme: 'system' }),
    saveUiSettings: async () => ({ revision: 0, projectOrder: [], recentDays: null, recentDaysOptions: [1, 3, 7, 14, 30], theme: 'system' }),
    sessions: async () => sessions,
    activity: async () => [],
    units: async (sid: string) => {
      if (failUnits) throw new Error(failUnits);
      return unitsBy[sid] ?? [];
    },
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

const session = (id: string, title: string): SessionSummary => ({ sessionId: id, agent: 'claude', cwd: `C:/${id}`, lastActivity: '2026-11-16T05:00:00.000Z', title });

beforeAll(() => {
  window.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});
beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  sessions = [session('s1', 'one'), session('s2', 'two')];
  unitsBy = { s1: [makeUnit({ id: 's1-u1', sessionId: 's1' })], s2: [makeUnit({ id: 's2-u1', sessionId: 's2' })] };
  failUnits = null;
  // jsdom has none; opening a card starts a jump that scrolls to its target.
  Element.prototype.scrollIntoView = vi.fn();
});
afterEach(() => {
  cleanup();
  delete (Element.prototype as unknown as Record<string, unknown>).scrollIntoView;
});

const cards = () => [...document.querySelectorAll('.notification')];
const selectedTitle = () => document.querySelector('.session.selected .session-project')?.textContent;

async function event(e: ServerEvent) {
  await act(async () => {
    emit(e);
    // Events are coalesced for 150 ms before the refetch.
    await new Promise((r) => setTimeout(r, 200));
  });
}

describe('App completion notifications', () => {
  it('shows nothing for what was already there at load', async () => {
    render(<App />);
    await waitFor(() => expect(selectedTitle()).toBe('one'));
    expect(cards()).toHaveLength(0);
  });

  it('stacks a finished reply and a finished thread, and opens the session on click', async () => {
    const base = makeUnit();
    unitsBy.s1 = [makeUnit({ id: 's1-u1', sessionId: 's1', threads: [makeThread('t1', anchorOn(base), { status: 'answering' })] })];
    render(<App />);
    await waitFor(() => expect(selectedTitle()).toBe('one'));

    unitsBy.s2 = [...unitsBy.s2, makeUnit({ id: 's2-u2', sessionId: 's2', prompts: [{ text: 'Second prompt', at: '' }] })];
    await event({ type: 'unit.created', unitId: 's2-u2', sessionId: 's2' });
    unitsBy.s1 = [makeUnit({ id: 's1-u1', sessionId: 's1', threads: [makeThread('t1', anchorOn(base), { status: 'awaiting' })] })];
    await event({ type: 'unit.updated', unitId: 's1-u1', sessionId: 's1' });

    expect(cards().map((c) => c.querySelector('.notification-label')?.textContent)).toEqual(['Thread answered', 'Reply finished']);
    expect(cards()[1].textContent).toContain('Second prompt');

    fireEvent.click(cards()[1].querySelector('.notification-open')!);
    await waitFor(() => expect(selectedTitle()).toBe('two'));
    expect(cards()).toHaveLength(1);

    const dismiss = within(cards()[0]).getByRole('button', { name: 'Dismiss' });
    expect(dismiss.classList.contains('icon-btn')).toBe(true);
    fireEvent.click(dismiss);
    expect(cards()).toHaveLength(0);
  });

  describe('a unit created while nothing is open', () => {
    // The newest session in the list is the fallback; the event's own session only wins when it is announced.
    const open = async (recovered: boolean) => {
      sessions = [];
      unitsBy = {};
      render(<App />);
      await act(async () => {
        await new Promise((r) => setTimeout(r, 50));
      });
      sessions = [session('s1', 'one'), session('s3', 'three')];
      unitsBy.s1 = [makeUnit({ id: 's1-u1', sessionId: 's1' })];
      unitsBy.s3 = [makeUnit({ id: 's3-u1', sessionId: 's3', ...(recovered ? { origin: 'recovered' as const } : {}) })];
      await event({ type: 'unit.created', unitId: 's3-u1', sessionId: 's3', ...(recovered ? { recovered: true } : {}) });
      await waitFor(() => expect(selectedTitle()).toBeDefined());
    };
    it('opens the session of a normal unit', async () => {
      await open(false);
      expect(selectedTitle()).toBe('three');
    });
    it('does not jump to the session of a recovered unit, and does not announce it', async () => {
      await open(true);
      expect(selectedTitle()).toBe('one');
      expect(cards()).toHaveLength(0);
    });
  });

  it('notifies the first reply of a session that appears after load', async () => {
    render(<App />);
    await waitFor(() => expect(selectedTitle()).toBe('one'));
    sessions = [...sessions, session('s3', 'three')];
    unitsBy.s3 = [makeUnit({ id: 's3-u1', sessionId: 's3' })];
    await event({ type: 'unit.created', unitId: 's3-u1', sessionId: 's3' });
    expect(cards()).toHaveLength(1);
    expect(cards()[0].textContent).toContain('three');
  });

  it('drops notifications when signed out, and does not replay them after signing in again', async () => {
    render(<App />);
    await waitFor(() => expect(selectedTitle()).toBe('one'));
    unitsBy.s2 = [...unitsBy.s2, makeUnit({ id: 's2-u2', sessionId: 's2' })];
    await event({ type: 'unit.created', unitId: 's2-u2', sessionId: 's2' });
    expect(cards()).toHaveLength(1);

    await event({ type: 'auth.revoked' });
    await screen.findByRole('heading', { name: 'Sign in' });
    expect(cards()).toHaveLength(0);

    // A reply that finished while signed out is part of the fresh load, not news.
    unitsBy.s1 = [...unitsBy.s1, makeUnit({ id: 's1-u2', sessionId: 's1' })];
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'user' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'a-long-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(selectedTitle()).toBe('one'));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });
    expect(cards()).toHaveLength(0);
  });
  it('reports a refresh that keeps failing once, with a count, and does not bring it back after signing in again', async () => {
    render(<App />);
    await waitFor(() => expect(selectedTitle()).toBe('one'));
    const errors = () => [...document.querySelectorAll('.notification-error')];
    failUnits = 'server unreachable';
    await event({ type: 'unit.updated', unitId: 's1-u1', sessionId: 's1' });
    expect(errors()).toHaveLength(1);
    expect(screen.getByRole('alert').textContent).toContain('server unreachable');
    await event({ type: 'unit.updated', unitId: 's1-u1', sessionId: 's1' });
    expect(errors()).toHaveLength(1);
    expect(errors()[0]!.textContent).toContain('Action failed (2 times)');
    expect(document.querySelector('.toast')).toBeNull();

    // Signed out, then in again: the sign-in screen draws no stack at all, so the check that counts is after it.
    failUnits = null;
    await event({ type: 'auth.revoked' });
    await screen.findByRole('heading', { name: 'Sign in' });
    fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'user' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'a-long-password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(selectedTitle()).toBe('one'));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });
    expect(errors()).toHaveLength(0);
  });
  it('keeps cleared notifications gone when later updates arrive', async () => {
    const base = makeUnit();
    unitsBy.s1 = [makeUnit({ id: 's1-u1', sessionId: 's1', threads: [makeThread('t1', anchorOn(base), { status: 'answering' })] })];
    render(<App />);
    await waitFor(() => expect(selectedTitle()).toBe('one'));

    unitsBy.s2 = [...unitsBy.s2, makeUnit({ id: 's2-u2', sessionId: 's2' })];
    await event({ type: 'unit.created', unitId: 's2-u2', sessionId: 's2' });
    unitsBy.s1 = [makeUnit({ id: 's1-u1', sessionId: 's1', threads: [makeThread('t1', anchorOn(base), { status: 'awaiting' })] })];
    await event({ type: 'unit.updated', unitId: 's1-u1', sessionId: 's1' });
    expect(cards()).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(cards()).toHaveLength(0);

    // Unrelated updates to both sessions, then a new reply.
    await event({ type: 'unit.updated', unitId: 's1-u1', sessionId: 's1' });
    await event({ type: 'unit.updated', unitId: 's2-u2', sessionId: 's2' });
    unitsBy.s2 = [...unitsBy.s2, makeUnit({ id: 's2-u3', sessionId: 's2', prompts: [{ text: 'Third prompt', at: '' }] })];
    await event({ type: 'unit.created', unitId: 's2-u3', sessionId: 's2' });
    expect(cards()).toHaveLength(1);
    expect(cards()[0].textContent).toContain('Third prompt');
  });

  it('does not report an old reply again when it was missing from one load', async () => {
    render(<App />);
    await waitFor(() => expect(selectedTitle()).toBe('one'));
    unitsBy.s2 = [...unitsBy.s2, makeUnit({ id: 's2-u2', sessionId: 's2' })];
    await event({ type: 'unit.created', unitId: 's2-u2', sessionId: 's2' });
    fireEvent.click(cards()[0].querySelector('.notification-close')!);
    expect(cards()).toHaveLength(0);

    // The server skips a unit file it cannot read at that moment (being rewritten), then lists it again.
    const all = unitsBy.s2;
    unitsBy.s2 = all.filter((u) => u.id !== 's2-u1');
    await event({ type: 'unit.updated', unitId: 's2-u2', sessionId: 's2' });
    unitsBy.s2 = all;
    await event({ type: 'unit.updated', unitId: 's2-u2', sessionId: 's2' });
    expect(cards()).toHaveLength(0);
  });

  it('does not report the same thread answer twice', async () => {
    const base = makeUnit();
    const t = (status: 'answering' | 'awaiting') => makeThread('t1', anchorOn(base), { status, messages: [{ id: 'q', role: 'user', content: 'Q?', createdAt: '' }, { id: 'a', role: 'assistant', content: 'A', createdAt: '' }] });
    unitsBy.s1 = [makeUnit({ id: 's1-u1', sessionId: 's1', threads: [t('answering')] })];
    render(<App />);
    await waitFor(() => expect(selectedTitle()).toBe('one'));
    unitsBy.s1 = [makeUnit({ id: 's1-u1', sessionId: 's1', threads: [t('awaiting')] })];
    await event({ type: 'unit.updated', unitId: 's1-u1', sessionId: 's1' });
    fireEvent.click(cards()[0].querySelector('.notification-close')!);

    // The thread is briefly seen running again without a new question (a retried load).
    unitsBy.s1 = [makeUnit({ id: 's1-u1', sessionId: 's1', threads: [t('answering')] })];
    await event({ type: 'unit.updated', unitId: 's1-u1', sessionId: 's1' });
    unitsBy.s1 = [makeUnit({ id: 's1-u1', sessionId: 's1', threads: [t('awaiting')] })];
    await event({ type: 'unit.updated', unitId: 's1-u1', sessionId: 's1' });
    expect(cards()).toHaveLength(0);
  });
});
