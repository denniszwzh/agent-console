// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { SessionSummary } from '../../src/shared/types.js';
import { COMPACT_QUERY } from '../../src/web/layout.js';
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

function layout(compact: boolean) {
  window.matchMedia = ((q: string) => ({ matches: compact && q === COMPACT_QUERY, media: q, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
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

  it('leaves the drawer of the compact layout alone: no resizer and no width, closed or open', async () => {
    layout(true);
    localStorage.setItem(SIDEBAR_WIDTH_KEY, '30');
    render(<App />);
    expect(screen.queryByRole('separator', { name: 'Sidebar width' })).toBeNull();
    fireEvent.click(await screen.findByRole('button', { name: 'Show sidebar' }));
    expect(document.querySelector('.sidebar-drawer')).not.toBeNull();
    expect(screen.queryByRole('separator', { name: 'Sidebar width' })).toBeNull();
    expect(app().style.getPropertyValue('--sidebar-width')).toBe('');
  });
});
