// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { COMPACT_QUERY, PINNABLE_QUERY, SIDEBAR_COLLAPSED_KEY, SIDEBAR_PINNED_KEY, useSidebarLayout } from '../../src/web/layout.js';
import { Sidebar } from '../../src/web/components/Sidebar.js';

type Listener = (e: { matches: boolean }) => void;

// Minimal controllable matchMedia: `compact` decides whether COMPACT_QUERY matches.
function installMatchMedia(compact: boolean) {
  const listeners = new Set<Listener>();
  let matches = compact;
  window.matchMedia = ((query: string) => ({
    get matches() {
      return query === COMPACT_QUERY ? matches : false;
    },
    media: query,
    addEventListener: (_: string, l: Listener) => listeners.add(l),
    removeEventListener: (_: string, l: Listener) => listeners.delete(l),
  })) as unknown as typeof window.matchMedia;
  return {
    set(next: boolean) {
      matches = next;
      listeners.forEach((l) => l({ matches: next }));
    },
  };
}

/** Like installMatchMedia, with the window's width as well: `roomy` decides whether PINNABLE_QUERY matches. */
function installScreen(compact: boolean, roomy: boolean) {
  const listeners = new Map<string, Set<Listener>>();
  const state: Record<string, boolean> = { [COMPACT_QUERY]: compact, [PINNABLE_QUERY]: roomy };
  window.matchMedia = ((query: string) => ({
    get matches() {
      return state[query] ?? false;
    },
    media: query,
    addEventListener: (_: string, l: Listener) => {
      if (!listeners.has(query)) listeners.set(query, new Set());
      listeners.get(query)!.add(l);
    },
    removeEventListener: (_: string, l: Listener) => listeners.get(query)?.delete(l),
  })) as unknown as typeof window.matchMedia;
  const set = (query: string, next: boolean) => {
    state[query] = next;
    listeners.get(query)?.forEach((l) => l({ matches: next }));
  };
  return { setCompact: (v: boolean) => set(COMPACT_QUERY, v), setRoomy: (v: boolean) => set(PINNABLE_QUERY, v) };
}

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe('useSidebarLayout: pinning the sidebar in the compact layout', () => {
  it('offers pinning only in the compact layout, and only in a window wide enough for sidebar and content', () => {
    installScreen(true, true);
    expect(renderHook(() => useSidebarLayout()).result.current.canPin).toBe(true);
    installScreen(true, false);
    expect(renderHook(() => useSidebarLayout()).result.current.canPin).toBe(false);
    installScreen(false, true);
    expect(renderHook(() => useSidebarLayout()).result.current.canPin).toBe(false);
  });

  it('says whether the open sidebar lies over the content or beside it', () => {
    installScreen(false, true);
    const wide = renderHook(() => useSidebarLayout()).result.current;
    expect([wide.overlay, wide.docked, wide.pinned]).toEqual([false, true, false]);
    installScreen(true, true);
    const drawer = renderHook(() => useSidebarLayout());
    expect([drawer.result.current.overlay, drawer.result.current.docked]).toEqual([true, false]);
    act(() => drawer.result.current.show());
    expect([drawer.result.current.overlay, drawer.result.current.docked]).toEqual([true, false]);
  });

  it('pinning docks the open drawer: it stays open, is remembered, and Escape no longer closes it', () => {
    installScreen(true, true);
    const { result } = renderHook(() => useSidebarLayout());
    act(() => result.current.show());
    act(() => result.current.setPinned(true));
    expect(result.current).toMatchObject({ compact: true, open: true, pinned: true, docked: true, overlay: false });
    expect(localStorage.getItem(SIDEBAR_PINNED_KEY)).toBe('1');
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(result.current.open).toBe(true);
  });

  it('shows a pinned sidebar again after a reload; it can be hidden and shown without unpinning', () => {
    installScreen(true, true);
    localStorage.setItem(SIDEBAR_PINNED_KEY, '1');
    const { result } = renderHook(() => useSidebarLayout());
    expect(result.current).toMatchObject({ open: true, pinned: true, docked: true });
    act(() => result.current.hide());
    expect(result.current).toMatchObject({ open: false, pinned: true, docked: false, overlay: false });
    act(() => result.current.show());
    expect(result.current).toMatchObject({ open: true, pinned: true, docked: true });
  });

  it('unpinning turns it back into the drawer, still open until it is closed', () => {
    installScreen(true, true);
    localStorage.setItem(SIDEBAR_PINNED_KEY, '1');
    const { result } = renderHook(() => useSidebarLayout());
    act(() => result.current.setPinned(false));
    expect(result.current).toMatchObject({ open: true, pinned: false, docked: false, overlay: true });
    expect(localStorage.getItem(SIDEBAR_PINNED_KEY)).toBe('0');
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(result.current.open).toBe(false);
  });

  it('falls back to the closed drawer in a window too narrow to pin, and docks again when it is widened', () => {
    const screen = installScreen(true, false);
    localStorage.setItem(SIDEBAR_PINNED_KEY, '1');
    const { result } = renderHook(() => useSidebarLayout());
    expect(result.current).toMatchObject({ open: false, pinned: false, canPin: false, overlay: true });
    act(() => screen.setRoomy(true));
    expect(result.current).toMatchObject({ open: true, pinned: true, docked: true });
    act(() => screen.setRoomy(false));
    expect(result.current).toMatchObject({ open: false, pinned: false, overlay: true });
    // The choice itself is kept for the next wide enough window.
    expect(localStorage.getItem(SIDEBAR_PINNED_KEY)).toBe('1');
  });

  it('offers pinning from a width in rem, so a bigger font asks for a wider window', () => {
    // 45rem is 720px at the usual 16px font: the narrowest sidebar (14rem) and 30rem of content fit.
    expect(PINNABLE_QUERY).toBe('(min-width: 45rem)');
  });

  it('crossing that width starts afresh: a hidden pinned sidebar is shown again, an open drawer is closed', () => {
    const screen = installScreen(true, true);
    localStorage.setItem(SIDEBAR_PINNED_KEY, '1');
    const pinned = renderHook(() => useSidebarLayout());
    act(() => pinned.result.current.hide());
    act(() => screen.setRoomy(false));
    act(() => screen.setRoomy(true));
    expect(pinned.result.current).toMatchObject({ open: true, pinned: true });
    pinned.unmount();

    localStorage.clear();
    const narrow = installScreen(true, false);
    const drawer = renderHook(() => useSidebarLayout());
    act(() => drawer.result.current.show());
    act(() => narrow.setRoomy(true));
    expect(drawer.result.current).toMatchObject({ open: false, overlay: true });
  });

  it('keeps a pin for this page when the browser cannot store it', () => {
    const screen = installScreen(true, true);
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = () => {
      throw new Error('storage is full');
    };
    try {
      const { result } = renderHook(() => useSidebarLayout());
      act(() => result.current.show());
      act(() => result.current.setPinned(true));
      act(() => screen.setRoomy(false));
      expect(result.current).toMatchObject({ open: false, pinned: false });
      act(() => screen.setRoomy(true));
      expect(result.current).toMatchObject({ open: true, pinned: true, docked: true });
    } finally {
      Storage.prototype.setItem = setItem;
    }
  });

  it('rotating to portrait with the sidebar pinned shows it docked; the wide layout ignores the pin', () => {
    const screen = installScreen(false, true);
    localStorage.setItem(SIDEBAR_PINNED_KEY, '1');
    const { result } = renderHook(() => useSidebarLayout());
    expect(result.current).toMatchObject({ compact: false, open: true, pinned: false, docked: true });
    act(() => result.current.hide());
    expect(result.current.open).toBe(false);
    act(() => screen.setCompact(true));
    expect(result.current).toMatchObject({ compact: true, open: true, pinned: true, docked: true });
    act(() => screen.setCompact(false));
    // Back in the wide layout the sidebar is hidden as it was left there.
    expect(result.current).toMatchObject({ compact: false, open: false, pinned: false });
  });
});

describe('useSidebarLayout', () => {
  it('wide screens dock the sidebar open by default', () => {
    installMatchMedia(false);
    const { result } = renderHook(() => useSidebarLayout());
    expect(result.current.compact).toBe(false);
    expect(result.current.open).toBe(true);
  });

  it('collapsing the docked sidebar is remembered across reloads', () => {
    installMatchMedia(false);
    const first = renderHook(() => useSidebarLayout());
    act(() => first.result.current.hide());
    expect(first.result.current.open).toBe(false);
    expect(localStorage.getItem(SIDEBAR_COLLAPSED_KEY)).toBe('1');
    first.unmount();
    const second = renderHook(() => useSidebarLayout());
    expect(second.result.current.open).toBe(false);
    act(() => second.result.current.show());
    expect(localStorage.getItem(SIDEBAR_COLLAPSED_KEY)).toBe('0');
  });

  it('peek shows and hides the docked sidebar without changing the remembered choice', () => {
    installMatchMedia(false);
    localStorage.setItem(SIDEBAR_COLLAPSED_KEY, '1');
    const { result } = renderHook(() => useSidebarLayout());
    act(() => result.current.peek(true));
    expect(result.current.open).toBe(true);
    act(() => result.current.peek(false));
    expect(result.current.open).toBe(false);
    expect(localStorage.getItem(SIDEBAR_COLLAPSED_KEY)).toBe('1');
  });

  it('peek opens and closes the drawer in the compact layout', () => {
    installMatchMedia(true);
    const { result } = renderHook(() => useSidebarLayout());
    act(() => result.current.peek(true));
    expect(result.current.open).toBe(true);
    act(() => result.current.peek(false));
    expect(result.current.open).toBe(false);
  });

  it('portrait or narrow screens start with the drawer closed', () => {
    installMatchMedia(true);
    const { result } = renderHook(() => useSidebarLayout());
    expect(result.current.compact).toBe(true);
    expect(result.current.open).toBe(false);
    act(() => result.current.show());
    expect(result.current.open).toBe(true);
    // The drawer state is never persisted.
    expect(localStorage.getItem(SIDEBAR_COLLAPSED_KEY)).toBeNull();
  });

  it('rotating to portrait closes the drawer; rotating back restores the docked state', () => {
    const mm = installMatchMedia(false);
    const { result } = renderHook(() => useSidebarLayout());
    expect(result.current.open).toBe(true);
    act(() => mm.set(true));
    expect(result.current.compact).toBe(true);
    expect(result.current.open).toBe(false);
    act(() => mm.set(false));
    expect(result.current.compact).toBe(false);
    expect(result.current.open).toBe(true);
  });

  it('Escape closes the open drawer', () => {
    installMatchMedia(true);
    const { result } = renderHook(() => useSidebarLayout());
    act(() => result.current.show());
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape' });
    });
    expect(result.current.open).toBe(false);
  });
});

describe('Sidebar', () => {
  it('offers a hide button when onHide is given', () => {
    let hidden = false;
    render(
      <Sidebar
        sessions={[]}
        unitsBySession={{}}
        selectedSession={null}
       
        onSelect={() => {}}
        onHide={() => {
          hidden = true;
        }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Hide sidebar' }));
    expect(hidden).toBe(true);
  });

  it('offers a Pin toggle when onPinChange is given, pressed while pinned', () => {
    const changes: boolean[] = [];
    const view = (pinned: boolean) => <Sidebar sessions={[]} unitsBySession={{}} selectedSession={null} onSelect={() => {}} onHide={() => {}} pinned={pinned} onPinChange={(p) => changes.push(p)} />;
    const { rerender, container } = render(view(false));
    const pin = () => screen.getByRole('button', { name: 'Pin sidebar' });
    expect(pin().getAttribute('aria-pressed')).toBe('false');
    expect(pin().getAttribute('title')).toMatch(/^Pin: /);
    expect(pin().querySelector('svg.icon')).not.toBeNull();
    // Before Hide, after Settings would be: the three stay in one group.
    expect([...container.querySelectorAll('.sidebar-title-actions button')].map((b) => b.getAttribute('aria-label'))).toEqual(['Pin sidebar', 'Hide sidebar']);
    fireEvent.click(pin());
    rerender(view(true));
    expect(pin().getAttribute('aria-pressed')).toBe('true');
    expect(pin().className).toContain('is-on');
    expect(pin().getAttribute('title')).toMatch(/^Unpin: /);
    fireEvent.click(pin());
    expect(changes).toEqual([true, false]);
  });

  it('has no Pin toggle without onPinChange', () => {
    render(<Sidebar sessions={[]} unitsBySession={{}} selectedSession={null} onSelect={() => {}} onHide={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Pin sidebar' })).toBeNull();
  });

  it('shows the session title with the folder below', () => {
    const base = { sessionId: 's1', agent: 'claude' as const, cwd: 'C:\\p\\stock', lastActivity: '2026-11-16T10:00:00.000Z' };
    const { container, rerender } = render(
      <Sidebar sessions={[{ ...base, title: 'K棒反向交易功能', titleSource: 'agent' }]} unitsBySession={{}} selectedSession={null} onSelect={() => {}} />,
    );
    const title = container.querySelector('.session-project')!;
    expect(title.textContent).toBe('K棒反向交易功能');
    expect(title.classList.contains('untitled')).toBe(false);
    expect(container.querySelector('.project-head')!.textContent).toContain('stock');
    rerender(
      <Sidebar sessions={[{ ...base, title: '幫我看 README', titleSource: 'prompt' }]} unitsBySession={{}} selectedSession={null} onSelect={() => {}} />,
    );
    expect(container.querySelector('.session-project')!.classList.contains('untitled')).toBe(true);
  });
});

describe('Sidebar groups', () => {
  const repo = { key: 'c:/p/repo', root: 'C:/p/repo' };
  const sessions = [
    { sessionId: 'a', agent: 'claude' as const, cwd: 'C:/p/repo/.claude/worktrees/feat-x', lastActivity: '2026-11-16T10:00:00.000Z', title: '甲', project: { ...repo, worktree: 'feat-x' } },
    { sessionId: 'b', agent: 'codex' as const, cwd: 'C:/p/other', lastActivity: '2026-11-16T09:00:00.000Z', title: '乙', project: { key: 'c:/p/other', root: 'C:/p/other' } },
    { sessionId: 'c', agent: 'claude' as const, cwd: 'C:/p/repo', lastActivity: '2026-11-16T08:00:00.000Z', title: '丙', project: repo },
  ];
  const titles = (c: HTMLElement) => [...c.querySelectorAll('.session-project')].map((e) => e.textContent);

  it('groups sessions by project and collapses a group', () => {
    const view = render(<Sidebar sessions={sessions} unitsBySession={{}} selectedSession={null} onSelect={() => {}} />);
    const heads = [...view.container.querySelectorAll('.project-head')];
    expect(heads.map((h) => h.textContent)).toEqual([expect.stringContaining('repo'), expect.stringContaining('other')]);
    expect(titles(view.container)).toEqual(['甲', '丙', '乙']);
    fireEvent.click(heads[0]);
    expect(heads[0].getAttribute('aria-expanded')).toBe('false');
    expect(titles(view.container)).toEqual(['乙']);
    view.unmount();
    const again = render(<Sidebar sessions={sessions} unitsBySession={{}} selectedSession={null} onSelect={() => {}} />);
    expect(titles(again.container)).toEqual(['乙']);
  });

  it('selects a session by id', () => {
    const picked: string[] = [];
    render(<Sidebar sessions={sessions} unitsBySession={{}} selectedSession={null} onSelect={(id) => picked.push(id)} />);
    fireEvent.click(screen.getByText('乙'));
    expect(picked).toEqual(['b']);
  });

  it('no longer lists earlier replies', () => {
    const u = { id: 'u1', sessionId: 'a', createdAt: '2026-11-16T10:00:00.000Z', status: 'open', reply: { content: 'x' }, threads: [] };
    const { container } = render(
      <Sidebar sessions={sessions} unitsBySession={{ a: [u as never] }} selectedSession="a" onSelect={() => {}} />,
    );
    expect(container.querySelector('.unit-history')).toBeNull();
  });

  it('shows the worktree name', () => {
    const { container } = render(<Sidebar sessions={sessions} unitsBySession={{}} selectedSession={null} onSelect={() => {}} />);
    const chip = container.querySelector('.session-meta .worktree-chip')!;
    expect(chip.getAttribute('title')).toBe('feat-x');
    expect(chip.textContent).toBe('feat-x');
  });
});
