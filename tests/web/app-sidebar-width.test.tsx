// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { SessionSummary } from '../../src/shared/types.js';
import { COMPACT_QUERY, PINNABLE_QUERY, SIDEBAR_PINNED_KEY } from '../../src/web/layout.js';
import { SIDEBAR_WIDTH_KEY } from '../../src/web/sidebar-width.js';
import { makeUnit } from './fixtures.js';

const sessions: SessionSummary[] = [{ sessionId: 's1', agent: 'claude', cwd: 'C:/work', lastActivity: '2026-11-16T05:00:00.000Z', title: 'one' }];
const settings = { revision: 0, projectOrder: [], recentDays: null, recentDaysOptions: [1, 3, 7, 14, 30], theme: 'system' };

vi.mock('../../src/web/api.js', async (orig) => ({
  ...(await orig<typeof import('../../src/web/api.js')>()),
  api: {
    uiSettings: async () => settings,
    saveUiSettings: async () => settings,
    authMode: async () => ({ mode: 'token' }),
    sessions: async () => sessions,
    activity: async () => [],
    units: async (sid: string) => [makeUnit({ id: `${sid}-u1`, sessionId: sid })],
  },
  subscribeEvents: () => () => {},
}));

const { App } = await import('../../src/web/App.js');

/** `roomy`: the window is wide enough to pin the sidebar in the compact layout. */
function layout(compact: boolean, roomy = true) {
  window.matchMedia = ((q: string) => ({
    matches: q === COMPACT_QUERY ? compact : q === PINNABLE_QUERY ? roomy : false,
    media: q,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
}
const app = () => document.querySelector<HTMLElement>('.app')!;

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 });
});
afterEach(cleanup);

describe('App: the docked sidebar width', () => {
  it('gives the grid the default width and a resizer after the sidebar', async () => {
    layout(false);
    render(<App />);
    await waitFor(() => expect(document.querySelector('.sidebar')).not.toBeNull());
    expect(app().style.getPropertyValue('--sidebar-width')).toBe('16.25rem');
    const resizer = screen.getByRole('separator', { name: 'Sidebar width' });
    expect(resizer.parentElement).toBe(app());
    expect(document.querySelector('.sidebar')!.compareDocumentPosition(resizer) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('starts from the width stored in this browser, and stores a change made with the keyboard', async () => {
    layout(false);
    localStorage.setItem(SIDEBAR_WIDTH_KEY, '20');
    render(<App />);
    expect(app().style.getPropertyValue('--sidebar-width')).toBe('20rem');
    fireEvent.keyDown(screen.getByRole('separator', { name: 'Sidebar width' }), { key: 'ArrowRight' });
    expect(app().style.getPropertyValue('--sidebar-width')).toBe('21rem');
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe('21');
    fireEvent.doubleClick(screen.getByRole('separator', { name: 'Sidebar width' }));
    expect(app().style.getPropertyValue('--sidebar-width')).toBe('16.25rem');
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBeNull();
  });

  it('has no resizer while the docked sidebar is hidden', async () => {
    layout(false);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Hide sidebar' }));
    expect(screen.queryByRole('separator', { name: 'Sidebar width' })).toBeNull();
    expect(app().style.getPropertyValue('--sidebar-width')).toBe('');
  });

  it('gives the drawer of the compact layout its own default width, and the same edge to drag', async () => {
    layout(true);
    render(<App />);
    expect(screen.queryByRole('separator', { name: 'Sidebar width' })).toBeNull();
    expect(app().style.getPropertyValue('--sidebar-width')).toBe('');
    fireEvent.click(await screen.findByRole('button', { name: 'Show sidebar' }));
    expect(document.querySelector('.sidebar-drawer')).not.toBeNull();
    expect(app().className).toContain('sidebar-overlay');
    expect(app().className).not.toContain('sidebar-docked');
    expect(app().style.getPropertyValue('--sidebar-width')).toBe('20rem');
    const resizer = screen.getByRole('separator', { name: 'Sidebar width' });
    // 85% of the 1280px window is more than the 40rem maximum.
    expect(resizer.getAttribute('aria-valuemax')).toBe('40');
    fireEvent.keyDown(resizer, { key: 'ArrowRight' });
    expect(app().style.getPropertyValue('--sidebar-width')).toBe('21rem');
    expect(localStorage.getItem(SIDEBAR_WIDTH_KEY)).toBe('21');
  });

  it('uses a chosen width for the drawer and for the sidebar beside the content alike', async () => {
    layout(true);
    localStorage.setItem(SIDEBAR_WIDTH_KEY, '30');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show sidebar' }));
    expect(app().style.getPropertyValue('--sidebar-width')).toBe('30rem');
    fireEvent.click(screen.getByRole('button', { name: 'Pin sidebar' }));
    expect(app().style.getPropertyValue('--sidebar-width')).toBe('30rem');
  });
});

describe('App: pinning the sidebar in the compact layout', () => {
  it('offers Pin only in the compact layout, in a window wide enough', async () => {
    layout(false);
    const wide = render(<App />);
    await waitFor(() => expect(document.querySelector('.sidebar')).not.toBeNull());
    expect(screen.queryByRole('button', { name: 'Pin sidebar' })).toBeNull();
    wide.unmount();
    layout(true, false);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show sidebar' }));
    expect(document.querySelector('.sidebar-drawer')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Pin sidebar' })).toBeNull();
  });

  it('pins the drawer beside the content: no backdrop, the docked default width, and picking a session keeps it open', async () => {
    layout(true);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Show sidebar' }));
    expect(document.querySelector('.drawer-backdrop')).not.toBeNull();
    const pin = screen.getByRole('button', { name: 'Pin sidebar' });
    expect(pin.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(pin);
    expect(localStorage.getItem(SIDEBAR_PINNED_KEY)).toBe('1');
    expect(screen.getByRole('button', { name: 'Pin sidebar' }).getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('.sidebar-drawer')).toBeNull();
    expect(document.querySelector('.drawer-backdrop')).toBeNull();
    // Still the compact layout for the content, with the sidebar beside it.
    expect(app().className).toContain('layout-compact');
    expect(app().className).toContain('sidebar-docked');
    expect(app().style.getPropertyValue('--sidebar-width')).toBe('16.25rem');
    // 1280px: half the window is 40rem, the content keeps 30rem of the 80rem.
    expect(screen.getByRole('separator', { name: 'Sidebar width' }).getAttribute('aria-valuemax')).toBe('40');
    fireEvent.click(await screen.findByRole('button', { name: /one/ }));
    expect(document.querySelector('.sidebar')).not.toBeNull();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(document.querySelector('.sidebar')).not.toBeNull();
  });

  it('starts with the pinned sidebar open after a reload, and unpinning makes it the drawer again', async () => {
    layout(true);
    localStorage.setItem(SIDEBAR_PINNED_KEY, '1');
    render(<App />);
    await waitFor(() => expect(document.querySelector('.sidebar')).not.toBeNull());
    expect(app().className).toContain('sidebar-docked');
    expect(document.querySelector('.drawer-backdrop')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Pin sidebar' }));
    expect(localStorage.getItem(SIDEBAR_PINNED_KEY)).toBe('0');
    expect(document.querySelector('.sidebar-drawer')).not.toBeNull();
    expect(document.querySelector('.drawer-backdrop')).not.toBeNull();
    expect(app().className).toContain('sidebar-overlay');
    // As a drawer again, picking a session closes it.
    fireEvent.click(await screen.findByRole('button', { name: /one/ }));
    expect(document.querySelector('.sidebar')).toBeNull();
  });

  it('hides a pinned sidebar with Hide and shows it again, still pinned', async () => {
    layout(true);
    localStorage.setItem(SIDEBAR_PINNED_KEY, '1');
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Hide sidebar' }));
    expect(document.querySelector('.sidebar')).toBeNull();
    expect(app().className).not.toContain('sidebar-docked');
    fireEvent.click(screen.getByRole('button', { name: 'Show sidebar' }));
    expect(app().className).toContain('sidebar-docked');
    expect(document.querySelector('.drawer-backdrop')).toBeNull();
  });
});
