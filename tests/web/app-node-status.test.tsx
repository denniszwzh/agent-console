// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { NodeStatus, ReviewUnit, ServerEvent, SessionSummary } from '../../src/shared/types.js';
import { makeUnit } from './fixtures.js';

const OK: NodeStatus = { moved: false, startsAtLogin: false };
const MOVED: NodeStatus = { moved: true, startsAtLogin: false };

const { server, nodeStatus, units, apiMock } = vi.hoisted(() => {
  const server = { sessions: [] as SessionSummary[], authMode: 'token' as 'token' | 'password' };
  const settings = async () => ({ revision: 0, projectOrder: [], recentDays: null, recentDaysOptions: [1, 3, 7, 14, 30], theme: 'system' });
  const nodeStatus = vi.fn<() => Promise<NodeStatus>>();
  const units = vi.fn<(sid: string) => Promise<ReviewUnit[]>>();
  const apiMock: Record<string, unknown> = {
    uiSettings: settings,
    saveUiSettings: settings,
    authMode: async () => (server.authMode === 'token' ? { mode: 'token' } : { mode: 'password', signedIn: false }),
    login: async () => {},
    sessions: async () => server.sessions,
    activity: async () => [],
    units,
  };
  return { server, nodeStatus, units, apiMock };
});
let emit: (e: ServerEvent) => void;
let open: () => void;

vi.mock('../../src/web/api.js', async (orig) => ({
  ...(await orig<typeof import('../../src/web/api.js')>()),
  api: apiMock,
  subscribeEvents: (onEvent: (e: ServerEvent) => void, onOpen?: () => void) => {
    emit = onEvent;
    open = onOpen!;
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
  server.sessions = [{ sessionId: 's1', agent: 'claude', cwd: 'C:/work', lastActivity: '2026-11-16T05:00:00.000Z', title: 'one' }];
  server.authMode = 'token';
  apiMock.nodeStatus = nodeStatus;
  nodeStatus.mockReset().mockResolvedValue(OK);
  units.mockReset().mockImplementation(async (sid) => [makeUnit({ id: `${sid}-u1`, sessionId: sid })]);
});
afterEach(cleanup);

const pause = (ms = 0) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
const region = () => document.querySelector('.main > [role="status"]')!;
const notice = () => screen.queryByText('Node.js was moved or removed. Restart Agent Console.');
const changed = (status: NodeStatus) => act(async () => emit({ type: 'node-status.updated', status }));
const connect = () => act(async () => open());
const start = async () => {
  render(<App />);
  await waitFor(() => expect(document.querySelector('.conversation')).not.toBeNull());
};

describe('App and a moved Node.js', () => {
  it('reads the status on the first connection and shows the notice first in the main column', async () => {
    nodeStatus.mockResolvedValue(MOVED);
    await start();
    expect(nodeStatus).not.toHaveBeenCalled();
    await connect();
    expect(nodeStatus).toHaveBeenCalledTimes(1);
    expect(notice()).not.toBeNull();
    expect(region()).toBe(document.querySelector('.main')!.firstElementChild);
  });

  it('shows and takes back the notice as the events say, without reading any units', async () => {
    await start();
    await connect();
    const before = units.mock.calls.length;
    await changed(MOVED);
    expect(notice()).not.toBeNull();
    await changed(OK);
    expect(notice()).toBeNull();
    await pause(200);
    expect(units.mock.calls.length).toBe(before);
  });

  it('keeps what an event said when an older read answers later', async () => {
    let answer!: (s: NodeStatus) => void;
    nodeStatus.mockReturnValue(new Promise<NodeStatus>((r) => (answer = r)));
    await start();
    await connect();
    await changed(MOVED);
    await act(async () => answer(OK));
    expect(notice()).not.toBeNull();
  });

  it('reads the status again after a reconnect', async () => {
    nodeStatus.mockResolvedValueOnce(MOVED);
    await start();
    await connect();
    expect(notice()).not.toBeNull();
    await connect();
    expect(nodeStatus).toHaveBeenCalledTimes(2);
    expect(notice()).toBeNull();
  });

  it('keeps the status and reports nothing when a read fails', async () => {
    nodeStatus.mockResolvedValueOnce(MOVED).mockRejectedValue(new Error('node status failed'));
    await start();
    await connect();
    await connect();
    await pause(50);
    expect(notice()).not.toBeNull();
    expect(screen.queryByText('node status failed')).toBeNull();
  });

  it('loads the conversation as usual when the status cannot be read at all', async () => {
    delete apiMock.nodeStatus;
    render(<App />);
    await connect();
    await waitFor(() => expect(document.querySelector('.conversation')).not.toBeNull());
    await pause();
    expect(notice()).toBeNull();
    expect(document.querySelector('.callout')).toBeNull();
  });

  it('shows the notice with no conversation selected', async () => {
    server.sessions = [];
    nodeStatus.mockResolvedValue(MOVED);
    render(<App />);
    await screen.findByText('Select a conversation in the sidebar to start reviewing.');
    await connect();
    expect(notice()).not.toBeNull();
    expect(region()).toBe(document.querySelector('.main')!.firstElementChild);
  });

  it('shows nothing on the sign-in screen, and forgets the status for the next sign-in', async () => {
    server.authMode = 'password';
    let answer!: (s: NodeStatus) => void;
    nodeStatus.mockResolvedValueOnce(MOVED).mockReturnValueOnce(new Promise<NodeStatus>((r) => (answer = r)));
    await start();
    await connect();
    await connect();
    expect(notice()).not.toBeNull();
    await act(async () => emit({ type: 'auth.revoked' } as ServerEvent));
    expect(notice()).toBeNull();
    // A read still on its way when signing out is not applied.
    await act(async () => answer(MOVED));
    fireEvent.change(screen.getByLabelText("Username"), { target: { value: 'someone' } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: 'x' } });
    await act(async () => {
      fireEvent.submit(document.querySelector('form')!);
    });
    await waitFor(() => expect(document.querySelector('.conversation')).not.toBeNull());
    expect(notice()).toBeNull();
  });
});
