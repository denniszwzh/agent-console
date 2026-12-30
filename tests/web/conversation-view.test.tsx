// @vitest-environment jsdom
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, createEvent, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import type { ReadingWidth } from '../../src/web/reading-width.js';
import { ConversationView } from '../../src/web/components/ConversationView.js';
import { splitBlocks } from '../../src/shared/blocks.js';
import type { FilePreview, PreviewPage, ReviewUnit, SessionActivity, SessionSummary } from '../../src/shared/types.js';
import { ApiError } from '../../src/web/api.js';
import { anchorOn, assistant, fakeActions, makeThread, makeUnit } from './fixtures.js';

/*
 * jsdom has no layout. Every turn is 100px tall and starts at 50 + 100 * index (below the "start"
 * line); the stream shows 300px. `extra` grows the content without adding turns.
 */
let extra = 0;
/** Takes height away from the stream, as a notice above the conversation does. */
let shrink = 0;
const saved: [string, PropertyDescriptor | undefined][] = [];
function define(name: string, get: (this: HTMLElement) => number) {
  saved.push([name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)]);
  Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get });
}
beforeAll(() => {
  define('scrollHeight', function () {
    return this.querySelectorAll('section.turn').length * 100 + 50 + extra;
  });
  define('clientHeight', () => 300 - shrink);
  // 1280px wide = 80rem at jsdom's 16px root font size.
  define('clientWidth', () => 1280);
  define('offsetHeight', () => 100);
  define('offsetTop', function () {
    if (this.tagName !== 'SECTION') return 0;
    const all = [...(this.parentElement?.querySelectorAll(':scope > section.turn') ?? [])];
    return 50 + 100 * all.indexOf(this);
  });
});
afterAll(() => {
  for (const [name, d] of saved) {
    if (d) Object.defineProperty(HTMLElement.prototype, name, d);
    else delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
  }
  delete (Element.prototype as unknown as Record<string, unknown>).scrollIntoView;
});
afterEach(() => {
  cleanup();
  extra = 0;
  shrink = 0;
  scrolled.length = 0;
  vi.unstubAllGlobals();
});

const actions = fakeActions();
const actionsFor = () => actions;
const turn = (i: number, over: Partial<ReviewUnit> = {}) =>
  makeUnit({ id: `u${i}`, createdAt: new Date(Date.UTC(2026, 10, 16, 0, i)).toISOString(), status: 'stale', ...over });
const turns = (n: number, latestOpen = true) => Array.from({ length: n }, (_, i) => turn(i, i === n - 1 && latestOpen ? { status: 'open' } : {}));
/** The same units with one answered thread on the latest turn's reply. */
const withThread = (units: ReviewUnit[]) =>
  units.map((u, i) => (i === units.length - 1 ? { ...u, threads: [makeThread('t1', anchorOn(u), { unitId: u.id })] } : u));
const session: SessionSummary = { sessionId: 'sess-1', agent: 'claude', cwd: 'C:/work', lastActivity: '', project: { key: 'c:/work', root: 'C:/work' } };

function view(units: ReviewUnit[], over: Partial<Parameters<typeof ConversationView>[0]> = {}) {
  return render(<ConversationView session={session} units={units} actionsFor={actionsFor} {...over} />);
}
const stream = () => document.querySelector<HTMLElement>('.stream')!;
const sections = () => [...document.querySelectorAll<HTMLElement>('section.turn')];
const scrollTo = (top: number) => {
  stream().scrollTop = top;
  fireEvent.wheel(stream());
  fireEvent.scroll(stream());
};
const frames = async () => {
  await act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => requestAnimationFrame(() => r(undefined)));
  });
};
/** Elements scrolled into view, in order. */
const scrolled: Element[] = [];
beforeEach(() => {
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  };
});

describe('ConversationView', () => {
  it('renders turns oldest first with the stream tab selected', () => {
    view(turns(3));
    expect(sections().map((s) => s.dataset.unitId)).toEqual(['u0', 'u1', 'u2']);
    expect(screen.getByRole('tab', { name: /Conversation/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText(/Conversation started/)).toBeTruthy();
  });

  it('only the latest open turn offers actions', () => {
    const units = turns(2);
    view(units);
    expect(screen.getAllByRole('button', { name: 'Ask about this paragraph' })).toHaveLength(units[1].reply.blocks.length);
    expect(screen.queryByRole('button', { name: /Integrat/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: /Add file/ })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Add file' }).classList.contains('icon-btn')).toBe(true);
  });

  it('shows the thread bar for the latest open turn only while it has threads', () => {
    view(turns(2));
    expect(document.querySelector('.thread-bar')).toBeNull();
    cleanup();
    view(withThread(turns(2)));
    expect(screen.getByRole('contentinfo', { name: 'Threads of this turn' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '1 answered' })).toBeTruthy();
  });

  it('no thread bar when the latest turn is stale, even with threads', () => {
    view(withThread(turns(2, false)));
    expect(document.querySelector('.thread-bar')).toBeNull();
    expect(screen.queryByRole('button', { name: /Add file/ })).toBeNull();
  });

  it('publishes the thread bar height only while there is a bar, also across a new turn', () => {
    const barH = () => document.documentElement.style.getPropertyValue('--bar-h');
    const { rerender, unmount } = view(withThread(turns(1)));
    expect(barH()).toBe('100px');
    // A new turn remounts the bar (it is keyed by the turn): the old bar's cleanup must not win over the new bar.
    rerender(<ConversationView session={session} units={withThread(turns(2))} actionsFor={actionsFor} />);
    expect(barH()).toBe('100px');
    // The new turn has no thread yet: no bar, so no height.
    rerender(<ConversationView session={session} units={turns(3)} actionsFor={actionsFor} />);
    expect(barH()).toBe('');
    unmount();
    expect(barH()).toBe('');
    view(withThread(turns(2, false)));
    expect(barH()).toBe('');
  });

  it('tabs show answered and answering counts per source', () => {
    const unit = turn(0, { status: 'open' });
    unit.files = [{ id: 'f1', kind: 'file', path: 'src/x.ts', content: 'line one', blocks: [], language: 'ts' }];
    unit.threads = [
      makeThread('t1', anchorOn(unit), { status: 'answering' }),
      makeThread('t2', anchorOn(unit), { status: 'awaiting' }),
      makeThread('t3', { ...anchorOn(unit), sourceId: 'f1' }, { status: 'answering' }),
      makeThread('t4', { ...anchorOn(unit), sourceId: 'f1' }, { status: 'answering' }),
      makeThread('t5', { ...anchorOn(unit), sourceId: 'f1' }),
    ];
    view([unit]);
    expect(screen.getByRole('tab', { name: 'Conversation 1 answered, 1 being answered' })).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'x.ts 1 answered, 2 being answered' })).toBeTruthy();
  });

  it('pins the conversation tab before the scrolling list', () => {
    const unit = turn(0, { status: 'open' });
    unit.files = [{ id: 'f1', kind: 'file', path: 'a.ts', content: 'x', blocks: [] }];
    view([unit]);
    const pinned = screen.getByRole('tab', { name: /Conversation/ });
    expect(pinned.classList.contains('tab-pinned')).toBe(true);
    expect(pinned.closest('.tab-list')).toBeNull();
    expect(screen.getByRole('tab', { name: 'a.ts' }).closest('.tab-list')).not.toBeNull();
  });

  it('orders file tabs by the latest question', () => {
    const unit = turn(0, { status: 'open' });
    unit.files = ['a', 'b', 'c'].map((n) => ({ id: n, kind: 'file' as const, path: `${n}.ts`, content: 'x', blocks: [] }));
    const asked = (id: string, sourceId: string, at: string) =>
      makeThread(id, { ...anchorOn(unit), sourceId }, { unitId: unit.id, messages: [{ id: `${id}-q`, role: 'user', content: 'Q?', createdAt: at }] });
    unit.threads = [asked('t1', 'b', '2026-12-01T00:00:00Z'), asked('t2', 'c', '2026-12-02T00:00:00Z')];
    view([unit]);
    const names = screen.getAllByRole('tab').map((t) => t.getAttribute('aria-label') ?? '');
    expect(names.map((n) => n.split(' ')[0])).toEqual(['Conversation', 'c.ts', 'b.ts', 'a.ts']);
  });

  const twoFiles = (u: ReviewUnit, askedOn: string | null) => {
    u.files = ['a', 'b'].map((n) => ({ id: n, kind: 'file' as const, path: `${n}.ts`, content: 'x', blocks: [] }));
    u.threads = askedOn ? [makeThread('t1', { ...anchorOn(u), sourceId: askedOn }, { unitId: u.id })] : [];
    return u;
  };

  it("keeps the previous turn's asked files as turn tabs when a new turn arrives", () => {
    const u0 = twoFiles(turn(0, { status: 'open' }), 'a');
    const { rerender } = view([u0]);
    rerender(<ConversationView session={session} units={[{ ...u0, status: 'stale' }, turn(1, { status: 'open' })]} actionsFor={actionsFor} />);
    expect(screen.getByRole('tab', { name: /^a\.ts \(turn 1\)/ })).toBeTruthy();
    expect(screen.queryByRole('tab', { name: /^b\.ts/ })).toBeNull();
  });

  it('keeps the file being read across a new turn even without questions', () => {
    const u0 = twoFiles(turn(0, { status: 'open' }), 'a');
    const { rerender } = view([u0]);
    fireEvent.click(screen.getByRole('tab', { name: 'b.ts' }));
    rerender(<ConversationView session={session} units={[{ ...u0, status: 'stale' }, turn(1, { status: 'open' })]} actionsFor={actionsFor} />);
    expect(screen.getByRole('tab', { name: /^b\.ts \(turn 1\)/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('drops auto-kept turn tabs that were never opened when the next turn arrives', () => {
    const u0 = twoFiles(turn(0, { status: 'open' }), 'a');
    const { rerender } = view([u0]);
    const u1 = turn(1, { status: 'open' });
    rerender(<ConversationView session={session} units={[{ ...u0, status: 'stale' }, u1]} actionsFor={actionsFor} />);
    expect(screen.getByRole('tab', { name: /^a\.ts \(turn 1\)/ })).toBeTruthy();
    rerender(<ConversationView session={session} units={[{ ...u0, status: 'stale' }, { ...u1, status: 'stale' }, turn(2, { status: 'open' })]} actionsFor={actionsFor} />);
    expect(screen.queryByRole('tab', { name: /^a\.ts/ })).toBeNull();
  });

  it('keeps an auto-kept turn tab once it was opened', () => {
    const u0 = twoFiles(turn(0, { status: 'open' }), 'a');
    const { rerender } = view([u0]);
    const u1 = turn(1, { status: 'open' });
    rerender(<ConversationView session={session} units={[{ ...u0, status: 'stale' }, u1]} actionsFor={actionsFor} />);
    fireEvent.click(screen.getByRole('tab', { name: /^a\.ts \(turn 1\)/ }));
    fireEvent.click(screen.getByRole('tab', { name: /Conversation/ }));
    rerender(<ConversationView session={session} units={[{ ...u0, status: 'stale' }, { ...u1, status: 'stale' }, turn(2, { status: 'open' })]} actionsFor={actionsFor} />);
    expect(screen.getByRole('tab', { name: /^a\.ts \(turn 1\)/ })).toBeTruthy();
  });

  it('marks guessed files on their tab and explains how they were found', () => {
    const unit = turn(0, { status: 'open' });
    unit.files = [
      { id: 'f2', kind: 'file', path: 'shell.ts', content: 'b', blocks: [], detectedBy: 'git' },
      { id: 'f3', kind: 'file', path: 'guess.ts', content: 'c', blocks: [], detectedBy: 'mtime' },
    ];
    view([unit]);
    fireEvent.click(screen.getByRole('tab', { name: 'shell.ts' }));
    expect(screen.getByText(/found by comparing this turn's git status/)).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: /^guess\.ts\s*maybe$/ }));
    expect(screen.getByText(/Possibly from this turn/)).toBeTruthy();
  });

  it("opening an older turn's file adds a closable tab", () => {
    const units = turns(2);
    units[0].files = [{ id: 'old-f', kind: 'file', path: 'docs/old.md', content: '# Old', blocks: [] }];
    view(units);
    fireEvent.click(screen.getByRole('button', { name: 'old.md' }));
    const tab = screen.getByRole('tab', { name: /old\.md \(turn 1\)/ });
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(stream().hidden).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Close old.md' }));
    expect(screen.queryByRole('tab', { name: /old\.md/ })).toBeNull();
    expect(screen.getByRole('tab', { name: /Conversation/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('opening a latest-turn file selects its existing tab', () => {
    const units = turns(2);
    units[1].files = [{ id: 'new-f', kind: 'file', path: 'src/new.ts', content: 'x', blocks: [] }];
    view(units);
    fireEvent.click(screen.getByRole('button', { name: 'new.ts' }));
    expect(screen.getAllByRole('tab', { name: /new\.ts/ })).toHaveLength(1);
    expect(screen.getByRole('tab', { name: /new\.ts/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('keeps the stream position across tab switches', () => {
    const units = turns(10);
    units[9].files = [{ id: 'f', kind: 'file', path: 'a.ts', content: 'x', blocks: [] }];
    const onAnchorChange = vi.fn();
    view(units, { onAnchorChange });
    scrollTo(420);
    fireEvent.click(screen.getByRole('tab', { name: 'a.ts' }));
    onAnchorChange.mockClear();
    fireEvent.scroll(stream());
    expect(onAnchorChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('tab', { name: /Conversation/ }));
    expect(stream().scrollTop).toBe(420);
  });

  it('keeps the stream position after adding a file', async () => {
    const units = turns(10);
    const { rerender } = view(units);
    scrollTo(420);
    fireEvent.click(screen.getByRole('button', { name: /Add file/ }));
    fireEvent.change(screen.getByPlaceholderText(/File path/), { target: { value: 'src/added.ts' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    });
    const latest = { ...units[9], files: [{ id: 'added', kind: 'file' as const, path: 'src/added.ts', content: 'x', blocks: [] }] };
    rerender(<ConversationView session={session} units={[...units.slice(0, 9), latest]} actionsFor={actionsFor} />);
    expect(screen.getByRole('tab', { name: 'added.ts' }).getAttribute('aria-selected')).toBe('true');
    fireEvent.click(screen.getByRole('tab', { name: /Conversation/ }));
    expect(stream().scrollTop).toBe(420);
  });

  it('follows content added below while the reader sits at the bottom', () => {
    const observers: (() => void)[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          observers.push(cb);
        }
        observe() {}
        disconnect() {}
      },
    );
    view(turns(10));
    scrollTo(1050);
    extra = 200;
    act(() => observers.forEach((cb) => cb()));
    expect(stream().scrollTop).toBe(1250);
    scrollTo(500);
    extra = 400;
    act(() => observers.forEach((cb) => cb()));
    expect(stream().scrollTop).toBe(500);
  });

  it('stays at the bottom when the stream gets shorter, and leaves a reader in the middle alone', () => {
    const observed: { run: () => void; targets: Element[] }[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private entry: (typeof observed)[number];
        constructor(run: () => void) {
          observed.push((this.entry = { run, targets: [] }));
        }
        observe(el: Element) {
          this.entry.targets.push(el);
        }
        disconnect() {}
      },
    );
    view(turns(10));
    const resize = () => {
      const watching = observed.filter((o) => o.targets.includes(stream()));
      expect(watching.length).toBeGreaterThan(0);
      act(() => watching.forEach((o) => o.run()));
    };
    // 750 + 300 visible = the whole 1050.
    scrollTo(750);
    shrink = 100;
    resize();
    expect(stream().scrollTop + stream().clientHeight).toBeGreaterThanOrEqual(stream().scrollHeight);
    scrollTo(300);
    shrink = 150;
    resize();
    expect(stream().scrollTop).toBe(300);
  });

  it('renders the newest 30 turns and loads 30 more near the top', () => {
    view(turns(35));
    expect(sections()).toHaveLength(30);
    expect(sections()[0].dataset.unitId).toBe('u5');
    scrollTo(0);
    expect(sections()).toHaveLength(35);
    expect(stream().scrollTop).toBe(500);
  });

  it('loads earlier turns from the start button', () => {
    view(turns(35));
    fireEvent.click(screen.getByRole('button', { name: 'Load earlier turns' }));
    expect(sections()).toHaveLength(35);
  });

  it('scrolls to bottom on mount', () => {
    view(turns(10));
    expect(stream().scrollTop).toBe(10 * 100 + 50);
  });

  it('follows a new turn when at the bottom', () => {
    const units = turns(10);
    const { rerender } = view(units);
    rerender(<ConversationView session={session} units={[...units, turn(10)]} actionsFor={actionsFor} />);
    expect(stream().scrollTop).toBe(11 * 100 + 50);
    expect(screen.queryByRole('button', { name: /New reply/ })).toBeNull();
  });

  it("keeps the reader's text in place when a new turn arrives while scrolled up", () => {
    const units = turns(35);
    const { rerender } = view(units);
    scrollTo(800);
    const first = sections()[0].dataset.unitId;
    rerender(<ConversationView session={session} units={[...units, turn(35)]} actionsFor={actionsFor} />);
    expect(sections()[0].dataset.unitId).toBe(first);
    expect(stream().scrollTop).toBe(800);
    expect(screen.getByRole('button', { name: /New reply/ }).textContent).toBe('New reply');
    fireEvent.click(screen.getByRole('button', { name: /New reply/ }));
    expect(stream().scrollTop).toBe(31 * 100 + 50);
    expect(screen.queryByRole('button', { name: /New reply/ })).toBeNull();
  });

  it('lifts the notification stack over the New reply button while it is shown', () => {
    const lift = () => document.documentElement.style.getPropertyValue('--stack-lift');
    const arrive = () => {
      const units = turns(35);
      const utils = view(units);
      scrollTo(800);
      utils.rerender(<ConversationView session={session} units={[...units, turn(35)]} actionsFor={actionsFor} />);
      return utils;
    };
    expect(lift()).toBe('');
    arrive();
    expect(screen.getByRole('button', { name: /New reply/ })).toBeTruthy();
    // Every element is 100px tall in this file.
    expect(lift()).toBe('calc(100px + 0.5rem)');
    fireEvent.click(screen.getByRole('button', { name: /New reply/ }));
    expect(lift()).toBe('');

    cleanup();
    const { unmount } = arrive();
    expect(lift()).toBe('calc(100px + 0.5rem)');
    unmount();
    expect(lift()).toBe('');
  });

  it('stays pinned to the bottom while content grows', () => {
    const observers: (() => void)[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          observers.push(cb);
        }
        observe() {}
        disconnect() {}
      },
    );
    view(turns(10));
    extra = 400;
    act(() => observers.forEach((cb) => cb()));
    expect(stream().scrollTop).toBe(1050 + 400);
    scrollTo(300);
    extra = 800;
    act(() => observers.forEach((cb) => cb()));
    expect(stream().scrollTop).toBe(300);
  });

  it('restores the initial anchor', () => {
    view(turns(40), { initialAnchor: { unitId: 'u3', offset: 20 } });
    const u3 = sections().find((s) => s.dataset.unitId === 'u3')!;
    expect(stream().scrollTop).toBe(u3.offsetTop + 20);
  });

  it('scrolls to bottom when the initial anchor is gone', () => {
    view(turns(5), { initialAnchor: { unitId: 'gone', offset: 0 } });
    expect(stream().scrollTop).toBe(550);
  });

  it('reports the anchor while scrolling the stream', () => {
    vi.useFakeTimers();
    try {
      const onAnchorChange = vi.fn();
      view(turns(10), { onAnchorChange });
      scrollTo(270);
      act(() => {
        vi.advanceTimersByTime(400);
      });
      expect(onAnchorChange).toHaveBeenLastCalledWith({ unitId: 'u2', offset: 20 });
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the responding banner after the last turn', () => {
    const responding: SessionActivity = { sessionId: 'sess-1', agent: 'claude', cwd: 'C:/work', since: new Date().toISOString(), lastChange: new Date().toISOString(), prompt: '下一步' };
    view(turns(2), { responding });
    const banner = document.querySelector('.banner-responding')!;
    expect(banner).toBeTruthy();
    expect(sections()[1].compareDocumentPosition(banner) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('shows the pending prompt for a session without replies', () => {
    const responding: SessionActivity = { sessionId: 'sess-1', agent: 'codex', cwd: 'C:/work', since: new Date().toISOString(), lastChange: new Date().toISOString(), prompt: '第一個問題' };
    view([], { responding });
    expect(screen.getByText('第一個問題')).toBeTruthy();
    expect(document.querySelector('.banner-responding')).toBeTruthy();
  });

  it('heads the conversation with the session title, the agent and the worktree', () => {
    view(turns(1), { session: { ...session, title: 'Fix the preview tab', project: { key: 'c:/work', root: 'C:/work', worktree: 'feat-x' } } });
    const head = document.querySelector('.conversation-head')!;
    expect([...head.children].map((c) => c.className)).toEqual(['conversation-title', 'agent-badge agent-claude', 'worktree-chip']);
    expect(head.querySelector('.conversation-title')!.textContent).toBe('Fix the preview tab');
    expect(head.querySelector('.worktree-chip')!.getAttribute('title')).toBe('feat-x');
    expect(head.querySelector('.worktree-chip svg[aria-hidden="true"]')).not.toBeNull();
    expect(head.getAttribute('title')).toBe('Fix the preview tab\nwork\nC:/work');
  });

  it('falls back to the folder name without a session title or without session data', () => {
    view(turns(1));
    expect(document.querySelector('.conversation-title')!.textContent).toBe('work');
    expect(document.querySelector('.conversation-head')!.getAttribute('title')).toBe('work\nC:/work');
    cleanup();
    render(<ConversationView session={undefined} units={turns(1)} actionsFor={actionsFor} />);
    expect(document.querySelector('.conversation-title')!.textContent).toBe('work');
    expect(document.querySelector('.worktree-chip')).toBeNull();
  });

  it('keeps a very long title and worktree name whole in the tooltips', () => {
    const title = 'T'.repeat(300);
    const worktree = 'w'.repeat(120);
    view(turns(1), { session: { ...session, title, project: { key: 'c:/work', root: 'C:/work', worktree } } });
    expect(document.querySelector('.conversation-head')!.getAttribute('title')!.split('\n')[0]).toBe(title);
    expect(document.querySelector('.conversation-title')!.textContent).toBe(title);
    expect(document.querySelector('.worktree-chip')!.getAttribute('title')).toBe(worktree);
    expect(document.querySelector('.worktree-chip-name')!.textContent).toBe(worktree);
  });

  it('offers the shortcut list from a keyboard button at the right end of the header', () => {
    const onShowShortcuts = vi.fn();
    view(turns(1), { onShowShortcuts, session: { ...session, project: { key: 'c:/work', root: 'C:/work', worktree: 'feat-x' } } });
    const head = document.querySelector('.conversation-head')!;
    expect([...head.children].map((c) => c.className)).toEqual(['conversation-title', 'agent-badge agent-claude', 'worktree-chip', 'icon-btn shortcuts-btn']);
    const button = screen.getByRole('button', { name: 'Keyboard shortcuts' });
    expect(button.getAttribute('title')).toBe('Keyboard shortcuts (?)');
    fireEvent.click(button);
    expect(onShowShortcuts).toHaveBeenCalledTimes(1);
  });

  it('says which key cancels adding a file', () => {
    view(turns(1));
    fireEvent.click(screen.getByRole('button', { name: 'Add file' }));
    expect(screen.getByRole('button', { name: 'Cancel' }).getAttribute('title')).toBe('Cancel (Esc)');
  });
});

describe('reading width', () => {
  const frame = () => document.querySelector<HTMLElement>('.stream-frame')!;
  const alt = (code: string, over: Record<string, unknown> = {}) => fireEvent.keyDown(window, { code, altKey: true, ...over });
  /**
   * Gives the innermost first element of turn `index` a 20px box with its top at `top()` px from the
   * view's top (every other box is empty in jsdom); its ancestors span the edge.
   */
  const firstHeld = (el: Element) => [...el.children].find((c) => !c.classList.contains('turn-head')) as HTMLElement | undefined;
  const crossing = (index: number, top: () => number) => {
    let leaf = sections()[index];
    const chain = [leaf];
    for (let next = firstHeld(leaf); next; next = firstHeld(leaf)) chain.push((leaf = next));
    const rect = (t: number, h: number) => ({ top: t, bottom: t + h, left: 0, right: 0, width: 0, height: h, x: 0, y: t, toJSON: () => ({}) });
    for (const el of chain) el.getBoundingClientRect = el === leaf ? () => rect(top(), 20) : () => rect(-500, 2000);
    return leaf;
  };

  it('puts the reading width on the stream frame', () => {
    const { rerender } = view(turns(3), { readingWidth: 52 });
    expect(frame().style.getPropertyValue('--reading-max')).toBe('52rem');
    rerender(<ConversationView session={session} units={turns(3)} actionsFor={actionsFor} readingWidth={null} />);
    expect(frame().style.getPropertyValue('--reading-max')).toBe('');
  });

  it('Alt+[ narrows from the visible width', () => {
    const onReadingWidthChange = vi.fn();
    view(turns(3), { readingWidth: null, onReadingWidthChange });
    alt('BracketLeft');
    expect(onReadingWidthChange).toHaveBeenCalledWith(76);
  });

  it('Alt+] widens and Alt+0 returns to full width', () => {
    const onReadingWidthChange = vi.fn();
    view(turns(3), { readingWidth: 60, onReadingWidthChange });
    alt('BracketRight');
    expect(onReadingWidthChange).toHaveBeenLastCalledWith(64);
    alt('Digit0');
    expect(onReadingWidthChange).toHaveBeenLastCalledWith(null);
  });

  it('ignores the shortcut with AltGr, in a text field, or on a file tab', () => {
    const onReadingWidthChange = vi.fn();
    const units = turns(3);
    units[2].files = [{ id: 'f', kind: 'file', path: 'a.ts', content: 'x', blocks: [] }];
    view(units, { readingWidth: 60, onReadingWidthChange });
    alt('BracketLeft', { ctrlKey: true });
    const box = document.body.appendChild(document.createElement('textarea'));
    fireEvent.keyDown(box, { code: 'BracketLeft', altKey: true });
    box.remove();
    fireEvent.click(screen.getByRole('tab', { name: 'a.ts' }));
    alt('BracketLeft');
    expect(onReadingWidthChange).not.toHaveBeenCalled();
  });

  it('keeps the text at the top of the view in place while the width changes', () => {
    const observers: (() => void)[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          observers.push(cb);
        }
        observe() {}
        disconnect() {}
      },
    );
    view(turns(10), { readingWidth: null, onReadingWidthChange: vi.fn() });
    scrollTo(420);
    alt('BracketLeft');
    // The text reflows: the view would be left at another place.
    stream().scrollTop = 300;
    act(() => observers.forEach((cb) => cb()));
    expect(stream().scrollTop).toBe(420);
  });

  it('keeps the paragraph at the top of the view in place inside a long reply', () => {
    const observers: (() => void)[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          observers.push(cb);
        }
        observe() {}
        disconnect() {}
      },
    );
    view(turns(10), { readingWidth: null, onReadingWidthChange: vi.fn() });
    scrollTo(420);
    let top = -10;
    crossing(3, () => top);
    alt('BracketLeft');
    // Narrower lines make the text above it in the same reply taller: it moves 100px down.
    top = 90;
    act(() => observers.forEach((cb) => cb()));
    expect(stream().scrollTop).toBe(520);
  });

  it('holds the next block when the top edge falls in the gap above it', () => {
    const observers: (() => void)[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          observers.push(cb);
        }
        observe() {}
        disconnect() {}
      },
    );
    view(turns(10), { readingWidth: null, onReadingWidthChange: vi.fn() });
    scrollTo(420);
    const turn = sections()[3];
    turn.getBoundingClientRect = () => ({ top: -500, bottom: 1500, left: 0, right: 0, width: 0, height: 2000, x: 0, y: -500, toJSON: () => ({}) });
    const block = firstHeld(turn)!;
    expect(getComputedStyle(block).display).toBe('block');
    let top = 30;
    block.getBoundingClientRect = () => ({ top, bottom: top + 20, left: 0, right: 0, width: 0, height: 20, x: 0, y: top, toJSON: () => ({}) });
    alt('BracketLeft');
    top = 130;
    act(() => observers.forEach((cb) => cb()));
    expect(stream().scrollTop).toBe(520);
  });

  it('never holds the sticky turn head, which stays at the top whatever the text does', () => {
    const observers: (() => void)[] = [];
    vi.stubGlobal('ResizeObserver', class { constructor(cb: () => void) { observers.push(cb); } observe() {} disconnect() {} });
    view(turns(10), { readingWidth: null, onReadingWidthChange: vi.fn() });
    scrollTo(420);
    const rect = (t: number, h: number) => ({ top: t, bottom: t + h, left: 0, right: 0, width: 0, height: h, x: 0, y: t, toJSON: () => ({}) });
    const turn = sections()[3];
    turn.getBoundingClientRect = () => rect(-500, 2000);
    // Stuck at the view's top edge, as a sticky head is.
    turn.querySelector<HTMLElement>('.turn-head')!.getBoundingClientRect = () => rect(0, 36);
    let top = 60;
    firstHeld(turn)!.getBoundingClientRect = () => rect(top, 20);
    alt('BracketLeft');
    // The text moved 100px down as it rewrapped; the head did not move.
    top = 160;
    act(() => observers.forEach((cb) => cb()));
    expect(stream().scrollTop).toBe(520);
  });

  it('holds the paragraph crossing the top edge, not inline code further down in it', () => {
    const observers: (() => void)[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          observers.push(cb);
        }
        observe() {}
        disconnect() {}
      },
    );
    view(turns(10), { readingWidth: null, onReadingWidthChange: vi.fn() });
    scrollTo(420);
    let shift = 0;
    const paragraph = crossing(3, () => -10 + shift);
    const code = paragraph.appendChild(document.createElement('code'));
    code.getBoundingClientRect = () => ({ top: 60 + 3 * shift, bottom: 80 + 3 * shift, left: 0, right: 0, width: 0, height: 20, x: 0, y: 60 + 3 * shift, toJSON: () => ({}) });
    alt('BracketLeft');
    // The paragraph moves 100px down; the code three lines further into it moves 300px as its lines rewrap.
    shift = 100;
    act(() => observers.forEach((cb) => cb()));
    expect(stream().scrollTop).toBe(520);
  });

  it('re-applies the place as soon as the new width is rendered, before the next key press', () => {
    function Host() {
      const [width, setWidth] = useState<ReadingWidth>(null);
      return <ConversationView session={session} units={turns(10)} actionsFor={actionsFor} readingWidth={width} onReadingWidthChange={setWidth} />;
    }
    render(<Host />);
    scrollTo(420);
    let calls = 0;
    // Measured once when the key is pressed, then after the text rewrapped 100px further down.
    crossing(3, () => (calls++ === 0 ? -10 : 90));
    alt('BracketLeft');
    expect(stream().scrollTop).toBe(520);
  });
});

describe('ConversationView notification focus', () => {
  const threaded = (messages: Parameters<typeof makeThread>[2]['messages']) => {
    const base = turn(0, { status: 'open' });
    return [{ ...base, threads: [makeThread('t1', anchorOn(base), { unitId: base.id, messages })] }];
  };

  it('shows the thread from its top while it has only its first question', async () => {
    const units = threaded([
      { id: 'q1', role: 'user', content: 'First?', createdAt: '' },
      assistant('a1', 'First answer.'),
    ]);
    view(units, { focus: { unitId: 'u0', threadId: 't1', seq: 1 } });
    await frames();
    expect((scrolled.at(-1) as HTMLElement | undefined)?.dataset.threadId).toBe('t1');
    expect(document.querySelector('[data-thread-id="t1"]')!.classList.contains('flash-target')).toBe(true);
    expect(document.activeElement).toBe(document.querySelector('[data-thread-id="t1"] > .thread-head .thread-toggle'));
  });

  it('goes to the newest follow-up and flashes its answer', async () => {
    const units = threaded([
      { id: 'q1', role: 'user', content: 'First?', createdAt: '' },
      assistant('a1', 'First answer.'),
      { id: 'q2', role: 'user', content: 'Second?', createdAt: '' },
      assistant('a2', 'Second answer.'),
      { id: 'q3', role: 'user', content: 'Third?', createdAt: '' },
      assistant('a3', 'Third answer.'),
    ]);
    view(units, { focus: { unitId: 'u0', threadId: 't1', seq: 1 } });
    await frames();
    expect((scrolled.at(-1) as HTMLElement | undefined)?.dataset.messageId).toBe('q3');
    const flashed = [...document.querySelectorAll<HTMLElement>('.flash-target')].map((e) => e.dataset.messageId);
    expect(flashed).toEqual(['a3']);
    expect(document.activeElement).toBe(document.querySelector('[data-thread-id="t1"] > .thread-head .thread-toggle'));
  });

  it('goes to the newest follow-up when its run failed', async () => {
    const units = threaded([
      { id: 'q1', role: 'user', content: 'First?', createdAt: '' },
      assistant('a1', 'First answer.'),
      { id: 'q2', role: 'user', content: 'Second?', createdAt: '' },
    ]);
    units[0].threads[0].status = 'error';
    view(units, { focus: { unitId: 'u0', threadId: 't1', seq: 1 } });
    await frames();
    expect((scrolled.at(-1) as HTMLElement | undefined)?.dataset.messageId).toBe('q2');
  });
  it('moves focus to the turn a reply notification leads to, without leaving it focusable afterwards', async () => {
    view(turns(3), { focus: { unitId: 'u1', seq: 1 } });
    await frames();
    const target = sections()[1]!;
    expect(document.activeElement).toBe(target);
    expect(target.getAttribute('tabindex')).toBe('-1');
    fireEvent.blur(target);
    expect(target.hasAttribute('tabindex')).toBe(false);
  });

  it('focuses the nested thread a notification leads to, not its parent', async () => {
    const base = turn(0, { status: 'open' });
    const answer = assistant('a1', 'First answer.');
    const b = answer.blocks![0]!;
    const parent = makeThread('t1', anchorOn(base), { unitId: base.id, messages: [{ id: 'q1', role: 'user', content: 'First?', createdAt: '' }, answer] });
    const nested = makeThread('t2', { sourceId: 'msg:a1', blockId: b.id, quote: b.text, headingPath: b.headingPath, startLine: b.startLine, endLine: b.endLine }, { unitId: base.id, parentThreadId: 't1' });
    view([{ ...base, threads: [parent, nested] }], { focus: { unitId: 'u0', threadId: 't2', seq: 1 } });
    await frames();
    const toggle = document.querySelector('[data-thread-id="t2"] > .thread-head .thread-toggle');
    expect(toggle).not.toBeNull();
    expect(document.activeElement).toBe(toggle);
  });

  it('does not scroll again when it moves focus', async () => {
    const focus = vi.spyOn(HTMLElement.prototype, 'focus');
    view(turns(3), { focus: { unitId: 'u1', seq: 1 } });
    await frames();
    expect(focus).toHaveBeenCalledWith({ preventScroll: true });
    focus.mockRestore();
  });
});

describe('ConversationView file previews', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });

  const CONTENT = ['one', 'two', 'three', 'four', 'five', 'six'].join('\n');
  const previewOf = (absolutePath: string, over: Partial<FilePreview> = {}): FilePreview => ({
    path: absolutePath,
    absolutePath,
    key: absolutePath.toLowerCase(),
    content: CONTENT,
    startLine: 1,
    lineCount: 6,
    ...over,
  });
  const linked = (content: string, over: Partial<ReviewUnit> = {}) =>
    turn(0, { status: 'open', reply: { id: 'reply-1', kind: 'reply', content, blocks: splitBlocks(content, 'markdown') }, ...over });
  const clickLink = async (index = 0) => {
    await act(async () => {
      fireEvent.click(document.querySelectorAll<HTMLElement>('.stream button.file-link')[index]);
    });
  };
  const conversationTab = () => screen.getByRole('tab', { name: /Conversation/ });

  it('clicking a file link opens a preview tab', async () => {
    const loadPreview = vi.fn(async () => previewOf('C:/work/src/a.ts'));
    view([linked('See [a](src/a.ts:2)')], { loadPreview });
    await clickLink();
    expect(loadPreview).toHaveBeenCalledWith('u0', 'reply-1', 'src/a.ts:2');
    const tab = screen.getByRole('tab', { name: 'a.ts:2' });
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(tab.title).toBe('C:/work/src/a.ts');
    expect(stream().hidden).toBe(true);
    expect(document.querySelector('.file-preview')).not.toBeNull();
    expect(document.querySelector('.line.hl .ln')!.textContent).toBe('2');
  });

  it('pages a partial preview through its tab', async () => {
    const pages: Array<(p: FilePreview) => void> = [];
    const loadPreview = vi.fn((_u: string, _s: string, _h: string, page?: PreviewPage) =>
      page ? new Promise<FilePreview>((resolve) => pages.push(resolve)) : Promise.resolve(previewOf('C:/work/big.log', { truncated: true })),
    );
    view([linked('See [log](big.log)')], { loadPreview });
    await clickLink();
    const later = () => screen.getAllByRole('button', { name: 'Later lines' })[0]!;
    fireEvent.click(later());
    expect(loadPreview).toHaveBeenLastCalledWith('u0', 'reply-1', 'big.log', { from: 7 });
    expect((later() as HTMLButtonElement).disabled).toBe(true);
    await act(async () => {
      pages[0]!(previewOf('C:/work/big.log', { content: 'seven', startLine: 7, lineCount: 1, truncated: true }));
    });
    expect(document.querySelector('.line .ln')!.textContent).toBe('7');
    fireEvent.click(later());
    await act(async () => {
      pages[1]!(previewOf('C:/work/big.log', { content: 'eight\nnine', startLine: 8, lineCount: 2, totalLines: 9 }));
    });
    expect(Array.from(document.querySelectorAll('.line .ln')).map((l) => l.textContent)).toEqual(['8', '9']);
    expect(screen.queryByRole('button', { name: 'Later lines' })).toBeNull();
    expect(screen.getAllByText('Lines 8–9 of 9')).toHaveLength(2);
  });

  it('keeps the window when the next lines are past the search limit', async () => {
    const loadPreview = vi.fn((_u: string, _s: string, _h: string, page?: PreviewPage) =>
      Promise.resolve(
        page
          ? previewOf('C:/work/big.log', { truncated: true, missedLine: { line: 7, reason: 'too-far' } })
          : previewOf('C:/work/big.log', { truncated: true }),
      ),
    );
    view([linked('See [log](big.log)')], { loadPreview });
    await clickLink();
    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: 'Later lines' })[0]!);
    });
    expect(screen.getByRole('alert').textContent).toBe('Could not load those lines: they are too far into the file; only its first 256 MB are searched');
    expect(document.querySelector('.line .ln')!.textContent).toBe('1');
  });

  it('drops a page that lands after another link to the same file', async () => {
    let resolvePage: (p: FilePreview) => void = () => {};
    const loadPreview = vi.fn((_u: string, _s: string, href: string, page?: PreviewPage) =>
      page
        ? new Promise<FilePreview>((resolve) => (resolvePage = resolve))
        : Promise.resolve(previewOf('C:/work/big.log', { truncated: true, ...(href.endsWith(':3') ? { content: 'linked', lineCount: 1, startLine: 3 } : {}) })),
    );
    view([linked('See [log](big.log) and [line](big.log:3)')], { loadPreview });
    await clickLink(0);
    fireEvent.click(screen.getAllByRole('button', { name: 'Later lines' })[0]!);
    fireEvent.click(conversationTab());
    await clickLink(1);
    await act(async () => {
      resolvePage(previewOf('C:/work/big.log', { content: 'stale', startLine: 7, lineCount: 1, truncated: true }));
    });
    expect(document.querySelector('.line .ln')!.textContent).toBe('3');
    expect(document.querySelector('.line.hl')!.textContent).toContain('linked');
  });

  it('the same file reuses its tab', async () => {
    // The server folds case (a Windows server): both links have the same key.
    const loadPreview = vi.fn(async (_unitId: string, _sourceId: string, href: string) =>
      href.startsWith('src/') ? previewOf('C:/work/SRC/A.ts', { key: 'c:/work/src/a.ts' }) : previewOf('C:/work/src/a.ts', { key: 'c:/work/src/a.ts' }),
    );
    view([linked('See [a](src/a.ts:2) and [b](./SRC/A.ts:5)')], { loadPreview });
    await clickLink(0);
    fireEvent.click(conversationTab());
    await clickLink(1);
    const previewTabs = screen.getAllByRole('tab').filter((t) => /\.ts/i.test(t.textContent ?? ''));
    expect(previewTabs.map((t) => t.textContent)).toEqual(['a.ts:5']);
    expect(previewTabs[0].getAttribute('aria-selected')).toBe('true');
    expect(document.querySelectorAll('.file-preview')).toHaveLength(1);
    expect(document.querySelector('.line.hl .ln')!.textContent).toBe('5');
  });

  it('preview tabs survive a new turn', async () => {
    const loadPreview = vi.fn(async () => previewOf('C:/work/src/a.ts'));
    const units = [linked('See [a](src/a.ts:2)')];
    const { rerender } = view(units, { loadPreview });
    await clickLink();
    rerender(<ConversationView session={session} units={[{ ...units[0], status: 'stale' }, turn(1, { status: 'open' })]} actionsFor={actionsFor} loadPreview={loadPreview} />);
    expect(screen.getByRole('tab', { name: 'a.ts:2' }).getAttribute('aria-selected')).toBe('true');
    expect(document.querySelector('.file-preview')).not.toBeNull();
    expect(stream().hidden).toBe(true);
  });

  it('closing a preview returns to the conversation', async () => {
    const loadPreview = vi.fn(async () => previewOf('C:/work/src/a.ts'));
    view([linked('See [a](src/a.ts:2)')], { loadPreview });
    await clickLink();
    fireEvent.click(screen.getByRole('button', { name: 'Close a.ts:2' }));
    expect(screen.queryByRole('tab', { name: 'a.ts:2' })).toBeNull();
    expect(conversationTab().getAttribute('aria-selected')).toBe('true');
    expect(stream().hidden).toBe(false);
    expect(document.querySelector('.file-preview')).toBeNull();
  });

  it('Add to review switches to the review tab', async () => {
    const local = fakeActions();
    const loadPreview = vi.fn(async () => previewOf('C:/work/src/a.ts'));
    const units = [linked('See [a](src/a.ts:2)')];
    const { rerender } = view(units, { loadPreview, actionsFor: () => local });
    await clickLink();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add to review' }));
    });
    expect(local.openInReview).toHaveBeenCalledWith('C:/work/src/a.ts');
    const latest = { ...units[0], files: [{ id: 'file-1', kind: 'file' as const, path: 'src/a.ts', content: CONTENT, blocks: [] }] };
    rerender(<ConversationView session={session} units={[latest]} actionsFor={() => local} loadPreview={loadPreview} />);
    expect(screen.getByRole('tab', { name: 'a.ts' }).getAttribute('aria-selected')).toBe('true');
    expect(document.querySelector('.file-preview')).toBeNull();
    // Back on the preview, the file is already part of the review.
    fireEvent.click(screen.getByRole('tab', { name: 'a.ts:2' }));
    expect(screen.getByRole('button', { name: 'Open in review' })).toBeTruthy();
  });

  it('a file added just before a new turn opens as that earlier turn\'s tab', async () => {
    const local = fakeActions();
    const loadPreview = vi.fn(async () => previewOf('C:/work/src/a.ts'));
    const units = [linked('See [a](src/a.ts:2)')];
    const { rerender } = view(units, { loadPreview, actionsFor: () => local });
    await clickLink();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add to review' }));
    });
    const earlier = { ...units[0], status: 'stale' as const, files: [{ id: 'file-1', kind: 'file' as const, path: 'src/a.ts', content: CONTENT, blocks: [] }] };
    rerender(<ConversationView session={session} units={[earlier, turn(1, { status: 'open' })]} actionsFor={() => local} loadPreview={loadPreview} />);
    expect(screen.getByRole('tab', { name: 'a.ts (turn 1)' }).getAttribute('aria-selected')).toBe('true');
  });

  it('gives up switching to the review tab after an update that does not list the file', async () => {
    // "Add to review" succeeded but refreshing the turns failed: the turns did not change.
    const local = fakeActions();
    const loadPreview = vi.fn(async () => previewOf('C:/work/src/a.ts'));
    const units = [linked('See [a](src/a.ts:2)')];
    const { rerender } = view(units, { loadPreview, actionsFor: () => local });
    await clickLink();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add to review' }));
    });
    // An unrelated update without the file, then a new turn whose earlier turn lists it.
    rerender(<ConversationView session={session} units={[{ ...units[0] }]} actionsFor={() => local} loadPreview={loadPreview} />);
    const earlier = { ...units[0], status: 'stale' as const, files: [{ id: 'file-1', kind: 'file' as const, path: 'src/a.ts', content: CONTENT, blocks: [] }] };
    rerender(<ConversationView session={session} units={[earlier, turn(1, { status: 'open' })]} actionsFor={() => local} loadPreview={loadPreview} />);
    expect(screen.queryByRole('tab', { name: 'a.ts (turn 1)' })).toBeNull();
    expect(screen.getByRole('tab', { name: 'a.ts:2' }).getAttribute('aria-selected')).toBe('true');
  });

  it('clicking a link again reuses its loading tab', async () => {
    let finish: (p: FilePreview) => void = () => {};
    const loadPreview = vi.fn(() => new Promise<FilePreview>((resolve) => (finish = resolve)));
    view([linked('See [a](src/a.ts:2)')], { loadPreview });
    await clickLink();
    fireEvent.click(conversationTab());
    await clickLink();
    expect(loadPreview).toHaveBeenCalledTimes(1);
    expect(screen.getAllByRole('tab', { name: 'a.ts:2' })).toHaveLength(1);
    expect(screen.getByRole('tab', { name: 'a.ts:2' }).getAttribute('aria-selected')).toBe('true');
    await act(async () => finish(previewOf('C:/work/src/a.ts')));
    expect(document.querySelector('.line.hl .ln')!.textContent).toBe('2');
  });

  it('clicking a failed link again retries in the same tab', async () => {
    const loadPreview = vi
      .fn<(unitId: string, sourceId: string, href: string) => Promise<FilePreview>>()
      .mockRejectedValueOnce(new ApiError('File not found or not readable', 404))
      .mockResolvedValueOnce(previewOf('C:/work/src/a.ts'));
    view([linked('See [a](src/a.ts:2)')], { loadPreview });
    await clickLink();
    expect(screen.getByText('File not found or not readable')).toBeTruthy();
    fireEvent.click(conversationTab());
    await clickLink();
    expect(loadPreview).toHaveBeenCalledTimes(2);
    expect(screen.getAllByRole('tab', { name: 'a.ts:2' })).toHaveLength(1);
    expect(screen.getByRole('tab', { name: 'a.ts:2' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.queryByText('File not found or not readable')).toBeNull();
    expect(document.querySelector('.line.hl .ln')!.textContent).toBe('2');
  });

  it('no review button when the latest turn is not open', async () => {
    const loadPreview = vi.fn(async () => previewOf('C:/work/src/a.ts'));
    view([linked('See [a](src/a.ts:2)', { status: 'stale' })], { loadPreview });
    await clickLink();
    expect(document.querySelector('.file-preview')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Add to review' })).toBeNull();
  });

  it('load errors show in the tab', async () => {
    const loadPreview = vi.fn(async (): Promise<FilePreview> => {
      throw new ApiError("This file may hold secrets and is not shown", 403);
    });
    view([linked('See [a](src/a.ts:2)')], { loadPreview });
    await clickLink();
    expect(screen.getByRole('tab', { name: 'a.ts:2' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText("This file may hold secrets and is not shown")).toBeTruthy();
    expect(stream().hidden).toBe(true);
  });
});

describe('ConversationView thread-bar chips', () => {
  const followedUp = [
    { id: 'q1', role: 'user' as const, content: 'First?', createdAt: '' },
    assistant('a1', 'First answer.'),
    { id: 'q2', role: 'user' as const, content: 'Second?', createdAt: '' },
    assistant('a2', 'Second answer.'),
  ];
  const toggleOf = (id: string) => document.querySelector<HTMLButtonElement>(`[data-thread-id="${id}"] .thread-toggle`)!;

  it('a chip shows the first thread of that state from its top, unfolded and flashed', async () => {
    const base = turn(0, { status: 'open' });
    const threads = [
      makeThread('low', anchorOn(base, 2), { unitId: base.id }),
      makeThread('high', anchorOn(base, 1), { unitId: base.id, messages: followedUp }),
    ];
    view([{ ...base, threads }]);
    fireEvent.click(toggleOf('high'));
    expect(toggleOf('high').getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(screen.getByRole('button', { name: '2 answered' }));
    await frames();
    const target = scrolled.at(-1) as HTMLElement;
    expect(target.dataset.threadId).toBe('high');
    expect(target.dataset.messageId).toBeUndefined();
    expect(toggleOf('high').getAttribute('aria-expanded')).toBe('true');
    expect(target.classList.contains('flash-target')).toBe(true);
    expect(document.activeElement).toBe(toggleOf('high'));
  });

  it('a chip for a thread on a file opens that file tab', async () => {
    const base = turn(0, { status: 'open' });
    const content = 'const a = 1;';
    base.files = [{ id: 'f1', kind: 'file', path: 'src/x.ts', content, language: 'ts', blocks: splitBlocks(content, 'text') }];
    const onFile = { ...anchorOn(base), sourceId: 'f1', blockId: base.files[0].blocks[0].id };
    view([{ ...base, threads: [makeThread('t1', onFile, { unitId: base.id, status: 'draft', sessionId: null })] }]);
    fireEvent.click(screen.getByRole('button', { name: '1 draft' }));
    await frames();
    expect(screen.getByRole('tab', { name: /x\.ts/ }).getAttribute('aria-selected')).toBe('true');
    expect((scrolled.at(-1) as HTMLElement).dataset.threadId).toBe('t1');
  });

  it('pressing the same chip again goes there again', async () => {
    const base = turn(0, { status: 'open' });
    view([{ ...base, threads: [makeThread('t1', anchorOn(base), { unitId: base.id })] }]);
    fireEvent.click(screen.getByRole('button', { name: '1 answered' }));
    await frames();
    const before = scrolled.length;
    fireEvent.click(screen.getByRole('button', { name: '1 answered' }));
    await frames();
    expect(scrolled.length).toBe(before + 1);
  });
});

describe('ConversationView navigation history', () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView = vi.fn();
  });
  const back = () => fireEvent.mouseUp(window, { button: 3 });
  const forward = () => fireEvent.mouseUp(window, { button: 4 });
  const selected = () => screen.getAllByRole('tab').find((t) => t.getAttribute('aria-selected') === 'true')?.getAttribute('aria-label');
  const withFiles = (units: ReviewUnit[], ...names: string[]) => {
    units[units.length - 1].files = names.map((n) => ({ id: n, kind: 'file' as const, path: `${n}.ts`, content: 'x', blocks: [] }));
    return units;
  };

  it('side buttons move back and forward between tabs', () => {
    view(withFiles(turns(1), 'a', 'b'));
    fireEvent.click(screen.getByRole('tab', { name: 'a.ts' }));
    fireEvent.click(screen.getByRole('tab', { name: 'b.ts' }));
    back();
    expect(selected()).toBe('a.ts');
    back();
    expect(selected()).toBe('Conversation');
    forward();
    expect(selected()).toBe('a.ts');
  });

  it('Alt+Left at the start is swallowed and changes nothing', () => {
    view(withFiles(turns(1), 'a'));
    const e = createEvent.keyDown(window, { key: 'ArrowLeft', code: 'ArrowLeft', altKey: true });
    fireEvent(window, e);
    expect(e.defaultPrevented).toBe(true);
    expect(selected()).toBe('Conversation');
    fireEvent.click(screen.getByRole('tab', { name: 'a.ts' }));
    fireEvent.keyDown(window, { key: 'ArrowLeft', code: 'ArrowLeft', altKey: true });
    expect(selected()).toBe('Conversation');
  });

  it('back returns the conversation to where it was', () => {
    view(withFiles(turns(10), 'a'));
    scrollTo(420);
    fireEvent.click(screen.getByRole('tab', { name: 'a.ts' }));
    back();
    expect(selected()).toBe('Conversation');
    expect(stream().scrollTop).toBe(420);
  });

  it('a thread-bar jump is a step back', async () => {
    view(withThread(turns(10)));
    scrollTo(120);
    fireEvent.click(screen.getByRole('button', { name: '1 answered' }));
    await frames();
    scrollTo(250);
    back();
    expect(stream().scrollTop).toBe(120);
    forward();
    expect(stream().scrollTop).toBe(250);
  });

  it('back after a new turn keeps the reading place', () => {
    const units = withFiles(turns(10), 'a');
    const { rerender } = view(units);
    scrollTo(420);
    fireEvent.click(screen.getByRole('tab', { name: 'a.ts' }));
    const next = [...units.slice(0, 9), { ...units[9], status: 'stale' as const }, turn(10, { status: 'open' })];
    rerender(<ConversationView session={session} units={next} actionsFor={actionsFor} />);
    expect(selected()).toBe('a.ts (turn 10)');
    back();
    expect(selected()).toBe('Conversation');
    expect(stream().scrollTop).toBe(420);
  });

  it('closed tabs are skipped', () => {
    const units = withFiles(turns(2), 'a');
    units[0].files = [{ id: 'old-f', kind: 'file', path: 'docs/old.md', content: '# Old', blocks: [] }];
    view(units);
    fireEvent.click(screen.getByRole('button', { name: 'old.md' }));
    fireEvent.click(screen.getByRole('tab', { name: 'a.ts' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close old.md' }));
    back();
    expect(selected()).toBe('Conversation');
  });

  it('closing the tab you are on returns to the conversation as a step', () => {
    const units = turns(2);
    units[0].files = [{ id: 'old-f', kind: 'file', path: 'docs/old.md', content: '# Old', blocks: [] }];
    view(units);
    fireEvent.click(screen.getByRole('button', { name: 'old.md' }));
    fireEvent.click(screen.getByRole('button', { name: 'Close old.md' }));
    expect(selected()).toBe('Conversation');
    forward();
    expect(selected()).toBe('Conversation');
    back();
    expect(selected()).toBe('Conversation');
  });

  it('a preview merged into an open tab is one step', async () => {
    const preview = (absolutePath: string): FilePreview => ({ path: absolutePath, absolutePath, key: 'c:/work/src/a.ts', content: 'one\ntwo\nthree\nfour\nfive', startLine: 1, lineCount: 5 });
    const loadPreview = vi.fn(async (_u: string, _s: string, href: string) => preview(href.startsWith('src/') ? 'C:/work/src/a.ts' : 'C:/work/SRC/A.ts'));
    const content = 'See [a](src/a.ts:2) and [b](./SRC/A.ts:5)';
    view([turn(0, { status: 'open', reply: { id: 'reply-1', kind: 'reply', content, blocks: splitBlocks(content, 'markdown') } })], { loadPreview });
    const clickLink = async (i: number) => {
      await act(async () => {
        fireEvent.click(document.querySelectorAll<HTMLElement>('.stream button.file-link')[i]);
      });
    };
    await clickLink(0);
    fireEvent.click(screen.getByRole('tab', { name: /Conversation/ }));
    await clickLink(1);
    expect(screen.getAllByRole('tab')).toHaveLength(2);
    back();
    expect(selected()).toBe('Conversation');
    back();
    expect(selected()).toMatch(/^A?a?\.ts:\d$/i);
    back();
    expect(selected()).toBe('Conversation');
  });

  it('does not leave a file tab with an unsent question', () => {
    view(withFiles(turns(1), 'a'));
    fireEvent.click(screen.getByRole('tab', { name: 'a.ts' }));
    const box = document.createElement('textarea');
    document.querySelector('.file-pane')!.append(box);
    box.value = 'half a question';
    box.focus();
    back();
    expect(selected()).toBe('a.ts');
    box.value = ' ';
    back();
    expect(selected()).toBe('Conversation');
  });

  it('keeps an unsent question on a file tab even after its box lost the focus', () => {
    view(withFiles(turns(1), 'a'));
    fireEvent.click(screen.getByRole('tab', { name: 'a.ts' }));
    const box = document.createElement('textarea');
    document.querySelector('.file-pane')!.append(box);
    box.value = 'half a question';
    box.focus();
    box.blur();
    back();
    expect(selected()).toBe('a.ts');
  });

  it('remembers the reading place for a reload after going back to the conversation', () => {
    vi.useFakeTimers();
    try {
      const onAnchorChange = vi.fn();
      view(withFiles(turns(10), 'a'), { onAnchorChange });
      scrollTo(420);
      act(() => vi.advanceTimersByTime(1000));
      fireEvent.click(screen.getByRole('tab', { name: 'a.ts' }));
      fireEvent.click(screen.getByRole('tab', { name: /Conversation/ }));
      scrollTo(120);
      act(() => vi.advanceTimersByTime(1000));
      fireEvent.click(screen.getByRole('tab', { name: 'a.ts' }));
      onAnchorChange.mockClear();
      back();
      back();
      back();
      expect(stream().scrollTop).toBe(420);
      act(() => vi.advanceTimersByTime(1000));
      expect(onAnchorChange).toHaveBeenLastCalledWith({ unitId: 'u3', offset: 70 });
    } finally {
      vi.useRealTimers();
    }
  });

  describe('the reading position of file tabs', () => {
    const pane = () => document.querySelector<HTMLElement>('.file-pane')!;
    const scrollPane = (top: number) => {
      fireEvent.wheel(pane());
      pane().scrollTop = top;
      fireEvent.scroll(pane());
    };
    const open = (name: string | RegExp) => fireEvent.click(screen.getByRole('tab', { name }));
    const altKey = (key: string) => fireEvent.keyDown(window, { key, code: key, altKey: true });
    /** Stubs ResizeObserver; the returned function reports a resize to every observer still connected. */
    const resizes = () => {
      const live = new Set<() => void>();
      vi.stubGlobal(
        'ResizeObserver',
        class {
          constructor(private cb: () => void) {}
          observe() {
            live.add(this.cb);
          }
          disconnect() {
            live.delete(this.cb);
          }
        },
      );
      return () => act(() => [...live].forEach((cb) => cb()));
    };
    const linkTurn = (content: string) => [turn(0, { status: 'open', reply: { id: 'reply-1', kind: 'reply', content, blocks: splitBlocks(content, 'markdown') } })];
    const clickLink = async (i: number) => {
      await act(async () => {
        fireEvent.click(document.querySelectorAll<HTMLElement>('.stream button.file-link')[i]);
      });
    };
    const loaded = (over: Partial<FilePreview> = {}): FilePreview => ({ path: 'C:/work/a.ts', absolutePath: 'C:/work/a.ts', key: 'c:/work/a.ts', content: 'one\ntwo\nthree', startLine: 1, lineCount: 3, ...over });
    /** What the preview does with a linked line, made visible in the pane's position. */
    const lineAt = (top: number) => {
      Element.prototype.scrollIntoView = function (this: Element) {
        const p = this.closest('.file-pane');
        if (p) p.scrollTop = top;
      };
    };

    it.each([
      ['the side buttons', back, forward],
      ['Alt+Left and Alt+Right', () => altKey('ArrowLeft'), () => altKey('ArrowRight')],
    ])('forward returns to it with %s', (_name, goBack, goForward) => {
      view(withFiles(turns(10), 'a'));
      scrollTo(420);
      open('a.ts');
      scrollPane(960);
      goBack();
      expect(stream().scrollTop).toBe(420);
      goForward();
      expect(selected()).toBe('a.ts');
      expect(pane().scrollTop).toBe(960);
    });

    it('back returns to it', () => {
      view(withFiles(turns(10), 'a'));
      open('a.ts');
      scrollPane(960);
      open(/Conversation/);
      scrollTo(420);
      back();
      expect(pane().scrollTop).toBe(960);
      forward();
      expect(stream().scrollTop).toBe(420);
    });

    it('a click on the tab returns to it', () => {
      view(withFiles(turns(1), 'a'));
      open('a.ts');
      scrollPane(960);
      open(/Conversation/);
      open('a.ts');
      expect(pane().scrollTop).toBe(960);
    });

    it('a file opened from another file starts at its top, and each keeps its own', () => {
      view(withFiles(turns(1), 'a', 'b'));
      open('a.ts');
      scrollPane(960);
      open('b.ts');
      expect(pane().scrollTop).toBe(0);
      scrollPane(500);
      back();
      expect(pane().scrollTop).toBe(960);
      forward();
      expect(pane().scrollTop).toBe(500);
      open('a.ts');
      expect(pane().scrollTop).toBe(960);
    });

    it('each step has its own', () => {
      view(withFiles(turns(1), 'a'));
      open('a.ts');
      scrollPane(100);
      open(/Conversation/);
      open('a.ts');
      scrollPane(500);
      back();
      back();
      expect(pane().scrollTop).toBe(100);
      forward();
      forward();
      expect(pane().scrollTop).toBe(500);
    });

    it('a new turn arriving leaves the file being read where it is', () => {
      const units = withFiles(turns(1), 'a');
      const { rerender } = view(units);
      open('a.ts');
      scrollPane(500);
      rerender(<ConversationView session={session} units={[{ ...units[0], status: 'stale' }, turn(1, { status: 'open' })]} actionsFor={actionsFor} />);
      expect(selected()).toBe('a.ts (turn 1)');
      expect(pane().scrollTop).toBe(500);
    });

    it('a step between two places in one file moves within it', () => {
      const units = withFiles(turns(1), 'a', 'b');
      const { rerender } = view(units);
      open('a.ts');
      scrollPane(100);
      open('b.ts');
      open('a.ts');
      scrollPane(500);
      // The new turn keeps the file being read; b.ts, between the two places, is gone.
      rerender(<ConversationView session={session} units={[{ ...units[0], status: 'stale' }, turn(1, { status: 'open' })]} actionsFor={actionsFor} />);
      back();
      expect(selected()).toBe('a.ts (turn 1)');
      expect(pane().scrollTop).toBe(100);
      forward();
      expect(pane().scrollTop).toBe(500);
    });

    it('a tab closed and opened again starts at its top', () => {
      const units = turns(2);
      units[0].files = [{ id: 'old-f', kind: 'file', path: 'docs/old.md', content: '# Old', blocks: [] }];
      view(units);
      fireEvent.click(screen.getByRole('button', { name: 'old.md' }));
      scrollPane(960);
      fireEvent.click(screen.getByRole('button', { name: 'Close old.md' }));
      fireEvent.click(screen.getByRole('button', { name: 'old.md' }));
      expect(pane().scrollTop).toBe(0);
    });

    it('is held while late content grows back to the height it had', () => {
      const resize = resizes();
      extra = 2000;
      view(withFiles(turns(1), 'a'));
      open('a.ts');
      scrollPane(960);
      back();
      extra = 1000;
      forward();
      // A diagram above rendered: the browser kept the text below it in view.
      extra = 2000;
      pane().scrollTop = 1960;
      resize();
      expect(pane().scrollTop).toBe(960);
      // As tall as before: later growth is not the return's business.
      extra = 2500;
      pane().scrollTop = 1460;
      resize();
      expect(pane().scrollTop).toBe(1460);
    });

    it.each([
      // A real press reaches the pane before the release navigates.
      ['the side button', () => (fireEvent.mouseDown(pane(), { button: 3 }), fireEvent.mouseUp(pane(), { button: 3 }))],
      ['Alt+Left typed in the file', () => (fireEvent.keyDown(pane(), { key: 'Alt', code: 'AltLeft', altKey: true }), fireEvent.keyDown(pane(), { key: 'ArrowLeft', code: 'ArrowLeft', altKey: true }))],
    ])('leaving before the content grew back does not lose it (%s)', (_name, leave) => {
      resizes();
      extra = 2000;
      view(withFiles(turns(1), 'a'));
      open('a.ts');
      scrollPane(960);
      back();
      extra = 100;
      forward();
      // The browser cannot scroll that far yet.
      pane().scrollTop = 50;
      leave();
      expect(selected()).toBe('Conversation');
      extra = 2000;
      forward();
      expect(pane().scrollTop).toBe(960);
    });

    it.each([
      ['wheel', () => fireEvent.wheel(pane())],
      ['touch', () => fireEvent.touchStart(pane())],
      ['key', () => fireEvent.keyDown(pane(), { key: 'PageDown' })],
      ['mouse button', () => fireEvent.mouseDown(pane())],
    ])('is let go once the reader scrolls (%s)', (_name, take) => {
      const resize = resizes();
      extra = 2000;
      view(withFiles(turns(1), 'a'));
      open('a.ts');
      scrollPane(960);
      back();
      extra = 1000;
      forward();
      take();
      pane().scrollTop = 1100;
      extra = 1500;
      resize();
      expect(pane().scrollTop).toBe(1100);
    });

    it('is let go after a while when the content never gets as tall again', () => {
      vi.useFakeTimers();
      try {
        const resize = resizes();
        extra = 2000;
        view(withFiles(turns(1), 'a'));
        open('a.ts');
        scrollPane(960);
        back();
        extra = 1000;
        forward();
        act(() => vi.advanceTimersByTime(10_000));
        pane().scrollTop = 1100;
        resize();
        expect(pane().scrollTop).toBe(1100);
      } finally {
        vi.useRealTimers();
      }
    });

    it('is held as long as content keeps coming in', () => {
      vi.useFakeTimers();
      try {
        const resize = resizes();
        extra = 5000;
        view(withFiles(turns(1), 'a'));
        open('a.ts');
        scrollPane(960);
        back();
        extra = 1000;
        forward();
        for (extra = 2000; extra <= 4000; extra += 1000) {
          act(() => vi.advanceTimersByTime(4000));
          pane().scrollTop = 1500;
          resize();
          expect(pane().scrollTop).toBe(960);
        }
      } finally {
        vi.useRealTimers();
      }
    });

    it('is not used once a Markdown file shows as numbered lines instead of a document', async () => {
      lineAt(300);
      const doc = () => loaded({ language: 'md', content: '# One\n\ntwo\n\nthree' });
      view(linkTurn('See [a](a.md) and [b](a.md:3)'), { loadPreview: async () => doc() });
      await clickLink(0);
      scrollPane(960);
      open(/Conversation/);
      await clickLink(1);
      expect(pane().scrollTop).toBe(300);
      back();
      back();
      expect(pane().scrollTop).toBe(300);
    });

    it('a link without a line to a file already open returns to it', async () => {
      view(linkTurn('See [a](a.ts) and [b](./a.ts)'), { loadPreview: async () => loaded() });
      await clickLink(0);
      scrollPane(960);
      open(/Conversation/);
      await clickLink(1);
      expect(screen.getAllByRole('tab')).toHaveLength(2);
      expect(pane().scrollTop).toBe(960);
    });

    it('wins over the linked line when a preview is revisited', async () => {
      lineAt(300);
      view(linkTurn('See [a](a.ts:2)'), { loadPreview: async () => loaded() });
      await clickLink(0);
      expect(pane().scrollTop).toBe(300);
      scrollPane(960);
      back();
      forward();
      expect(pane().scrollTop).toBe(960);
      open(/Conversation/);
      open('a.ts:2');
      expect(pane().scrollTop).toBe(960);
    });

    it('a link clicked again goes to its line, not to the last position', async () => {
      lineAt(300);
      view(linkTurn('See [a](a.ts:2) and [b](a.ts:3)'), { loadPreview: async () => loaded() });
      await clickLink(0);
      scrollPane(960);
      open(/Conversation/);
      await clickLink(1);
      expect(selected()).toBe('a.ts:3');
      expect(pane().scrollTop).toBe(300);
      open(/Conversation/);
      open('a.ts:3');
      expect(pane().scrollTop).toBe(300);
    });

    it('a link that loads while its file is shown again goes to its line and stays there', async () => {
      lineAt(300);
      const resize = resizes();
      let finish: (p: FilePreview) => void = () => {};
      const loadPreview = vi.fn(async () => loaded()).mockImplementationOnce(async () => loaded());
      extra = 2000;
      view(linkTurn('See [a](a.ts:2) and [b](a.ts:3)'), { loadPreview });
      await clickLink(0);
      scrollPane(960);
      open(/Conversation/);
      loadPreview.mockImplementationOnce(() => new Promise<FilePreview>((r) => (finish = r)));
      await clickLink(1);
      extra = 1000;
      open('a.ts:2');
      expect(pane().scrollTop).toBe(960);
      await act(async () => finish(loaded()));
      expect(selected()).toBe('a.ts:3');
      expect(pane().scrollTop).toBe(300);
      resize();
      expect(pane().scrollTop).toBe(300);
    });

    it('a link that loads after the reader left goes to its line at the next click on the tab', async () => {
      lineAt(300);
      let finish: (p: FilePreview) => void = () => {};
      const loadPreview = vi.fn(async () => loaded());
      view(linkTurn('See [a](a.ts:2) and [b](a.ts:3)'), { loadPreview });
      await clickLink(0);
      scrollPane(960);
      open(/Conversation/);
      loadPreview.mockImplementationOnce(() => new Promise<FilePreview>((r) => (finish = r)));
      await clickLink(1);
      open(/Conversation/);
      await act(async () => finish(loaded()));
      open('a.ts:3');
      expect(pane().scrollTop).toBe(300);
    });

    it('a preview left while it was loading shows its line on return', async () => {
      lineAt(300);
      let finish: (p: FilePreview) => void = () => {};
      view(linkTurn('See [a](a.ts:2)'), { loadPreview: () => new Promise<FilePreview>((r) => (finish = r)) });
      await clickLink(0);
      back();
      await act(async () => finish(loaded()));
      forward();
      expect(pane().scrollTop).toBe(300);
    });

    it('is not used for another part of a large file', async () => {
      const loadPreview = vi.fn(async (_u: string, _s: string, _h: string, page?: PreviewPage) => (page ? loaded({ startLine: 4, lineCount: 3 }) : loaded({ truncated: true })));
      view(linkTurn('See [a](a.ts)'), { loadPreview });
      await clickLink(0);
      scrollPane(100);
      open(/Conversation/);
      open('a.ts');
      await act(async () => {
        fireEvent.click(screen.getAllByRole('button', { name: 'Later lines' })[0]);
      });
      scrollPane(700);
      back();
      back();
      // The first visit was to the first part; the later one is shown now.
      expect(pane().scrollTop).toBe(0);
      forward();
      forward();
      expect(pane().scrollTop).toBe(700);
    });

    it('a jump to a thread on a file goes to the thread, not to the last position', async () => {
      const units = withFiles(turns(1), 'a');
      units[0].files[0].blocks = splitBlocks('x', 'text');
      const block = units[0].files[0].blocks[0];
      units[0].threads = [makeThread('t1', { sourceId: 'a', blockId: block.id, quote: 'x', headingPath: [], startLine: 1, endLine: 1 }, { unitId: 'u0' })];
      const resize = resizes();
      extra = 2000;
      view(units);
      open(/^a\.ts/);
      scrollPane(960);
      open(/Conversation/);
      extra = 1000;
      lineAt(250);
      fireEvent.click(screen.getByRole('button', { name: '1 answered' }));
      await frames();
      expect(selected()).toMatch(/^a\.ts/);
      expect(pane().scrollTop).toBe(250);
      resize();
      expect(pane().scrollTop).toBe(250);
    });
  });
});
