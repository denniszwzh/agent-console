// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { Sidebar } from '../../src/web/components/Sidebar.js';
import { applyMove } from '../../src/web/project-order.js';
import type { SessionSummary } from '../../src/web/api.js';
import type { ReviewUnit } from '../../src/shared/types.js';
import { formatTime } from '../../src/web/labels.js';

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const session = (name: string): SessionSummary => ({
  sessionId: `s-${name}`,
  agent: 'claude',
  cwd: `C:/${name}`,
  project: { key: name, root: `C:/${name}` },
  lastActivity: '2026-11-16T10:00:00.000Z',
});
const SESSIONS = ['a', 'b', 'c'].map(session);
const UNITS = Object.fromEntries(SESSIONS.map((s) => [s.sessionId, [{ id: 'u', threads: [] } as unknown as ReviewUnit]]));

function renderSidebar(over: Partial<Parameters<typeof Sidebar>[0]> = {}) {
  const onRecentDaysChange = vi.fn();
  const onMoveProject = vi.fn();
  const utils = render(
    <Sidebar
      sessions={SESSIONS}
      unitsBySession={UNITS}
      selectedSession={null}
      onSelect={() => {}}
      onRecentDaysChange={onRecentDaysChange}
      onMoveProject={onMoveProject}
      {...over}
    />,
  );
  return { ...utils, onRecentDaysChange, onMoveProject };
}

const names = (c: HTMLElement) => [...c.querySelectorAll('.project-name')].map((n) => n.textContent);

describe('Sidebar toolbar and project ordering', () => {
  it('orders projects by projectOrder', () => {
    const { container } = renderSidebar({ projectOrder: ['c', 'a', 'b'] });
    expect(names(container)).toEqual(['c', 'a', 'b']);
  });

  it('changes recent days from the toolbar', () => {
    const { onRecentDaysChange } = renderSidebar();
    const select = screen.getByLabelText('Show conversations from');
    fireEvent.change(select, { target: { value: '3' } });
    expect(onRecentDaysChange).toHaveBeenLastCalledWith(3);
    fireEvent.change(select, { target: { value: 'all' } });
    expect(onRecentDaysChange).toHaveBeenLastCalledWith(null);
  });

  it('offers the stored day options', () => {
    renderSidebar({ recentDaysOptions: [2, 10] });
    const labels = screen.getAllByRole('option').map((o) => o.textContent);
    expect(labels).toEqual(['Last 2 days', 'Last 10 days', 'All time']);
  });

  it('keeps a selected day that was removed from the options', () => {
    renderSidebar({ recentDaysOptions: [2, 10], recentDays: 7 });
    const select = screen.getByLabelText('Show conversations from') as HTMLSelectElement;
    expect(select.value).toBe('7');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Last 2 days', 'Last 7 days', 'Last 10 days', 'All time']);
  });

  it('shows a stored value missing from the options', () => {
    renderSidebar({ recentDays: 5 });
    const select = screen.getByLabelText('Show conversations from') as HTMLSelectElement;
    expect(select.value).toBe('5');
    expect(screen.getByRole('option', { name: 'Last 5 days' })).toBeTruthy();
  });

  it('collapse all and expand all', () => {
    const { container } = renderSidebar();
    fireEvent.click(screen.getByRole('button', { name: 'Collapse all' }));
    expect(container.querySelectorAll('.session-list')).toHaveLength(0);
    expect(JSON.parse(localStorage.getItem('agent-console.groups-collapsed')!)).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Expand all' }));
    expect(container.querySelectorAll('.session-list')).toHaveLength(3);
    expect(JSON.parse(localStorage.getItem('agent-console.groups-collapsed')!)).toEqual([]);
  });

  it('has no up or down buttons: projects are reordered by dragging', () => {
    renderSidebar();
    expect(screen.queryByRole('button', { name: /Move .* (up|down)/ })).toBeNull();
    expect(document.querySelectorAll('.project-grip')).toHaveLength(3);
  });

  describe('dragging a group', () => {
    // a 0-40, b 46-86, c 92-132 on screen.
    function layOut(container: HTMLElement) {
      const items = [...container.querySelectorAll<HTMLLIElement>('.project-group')];
      items.forEach((el, i) => {
        el.getBoundingClientRect = () => ({ top: i * 46, bottom: i * 46 + 40, height: 40 }) as DOMRect;
      });
      return items;
    }
    const grip = (li: HTMLElement) => li.querySelector('.project-grip')!;
    const press = (li: HTMLElement, clientY: number, button = 0) =>
      fireEvent.pointerDown(grip(li), { pointerId: 1, button, clientY });

    beforeEach(() =>
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'] }),
    );
    afterEach(() => vi.useRealTimers());

    it('lifts the group, makes room live, then saves the new order', () => {
      const { container, onMoveProject } = renderSidebar();
      const [a, b, c] = layOut(container);
      press(c, 100);
      expect(c.classList.contains('is-lifted')).toBe(true);

      fireEvent.pointerMove(window, { pointerId: 1, clientY: 40 }); // c's top at 32: past b's middle
      expect(c.style.transform).toContain('translateY(-60px)');
      expect(b.style.transform).toBe('translateY(46px)');
      expect(a.style.transform).toBe('');

      fireEvent.pointerMove(window, { pointerId: 1, clientY: 0 }); // c's top at -8: past a's middle
      expect(a.style.transform).toBe('translateY(46px)');

      fireEvent.pointerUp(window, { pointerId: 1, clientY: 0 });
      expect(c.classList.contains('is-settling')).toBe(true);
      expect(c.style.transform).toContain('translateY(-92px)');
      expect(onMoveProject).not.toHaveBeenCalled();

      act(() => vi.advanceTimersByTime(200));
      expect(onMoveProject).toHaveBeenCalledWith({ key: 'c', target: 'a', place: 'before' }, ['a', 'b', 'c']);
      expect(c.classList.contains('is-lifted')).toBe(false);
      expect(a.style.transform).toBe('');
    });

    it('moving down drops after the target', () => {
      const { container, onMoveProject } = renderSidebar();
      const [a] = layOut(container);
      press(a, 10);
      fireEvent.pointerMove(window, { pointerId: 1, clientY: 40 }); // a's bottom at 70: past b's middle
      fireEvent.pointerUp(window, { pointerId: 1, clientY: 40 });
      act(() => vi.advanceTimersByTime(200));
      expect(onMoveProject).toHaveBeenCalledWith({ key: 'a', target: 'b', place: 'after' }, ['a', 'b', 'c']);
    });

    it('a cancelled or unmoved drag saves nothing', () => {
      const { container, onMoveProject } = renderSidebar();
      const [a, , c] = layOut(container);
      press(c, 100);
      fireEvent.pointerMove(window, { pointerId: 1, clientY: 0 });
      fireEvent.pointerCancel(window, { pointerId: 1 });
      act(() => vi.advanceTimersByTime(200));
      press(a, 10);
      fireEvent.pointerUp(window, { pointerId: 1, clientY: 12 });
      act(() => vi.advanceTimersByTime(200));
      expect(onMoveProject).not.toHaveBeenCalled();
      expect(container.querySelector('.is-lifted')).toBeNull();
    });

    it('keeps the lifted group within the list', () => {
      const { container } = renderSidebar();
      const [, , c] = layOut(container);
      press(c, 100);
      fireEvent.pointerMove(window, { pointerId: 1, clientY: 1100 });
      expect(c.style.transform).toContain('translateY(0px)');
      fireEvent.pointerMove(window, { pointerId: 1, clientY: -1000 });
      expect(c.style.transform).toContain('translateY(-92px)');
    });

    describe('auto-scroll', () => {
      // The sidebar shows 140px of 500px of content.
      function scroller(container: HTMLElement) {
        const aside = container.querySelector<HTMLElement>('.sidebar')!;
        let top = 0;
        Object.defineProperty(aside, 'scrollTop', { get: () => top, set: (v: number) => (top = v), configurable: true });
        Object.defineProperty(aside, 'scrollHeight', { value: 500, configurable: true });
        Object.defineProperty(aside, 'clientHeight', { value: 140, configurable: true });
        aside.getBoundingClientRect = () => ({ top: 0, bottom: 140, height: 140 }) as DOMRect;
        return () => top;
      }

      it('a press near the edge neither scrolls nor reorders', () => {
        const { container, onMoveProject } = renderSidebar();
        const scrollTop = scroller(container);
        const [, , c] = layOut(container);
        press(c, 130);
        act(() => vi.advanceTimersByTime(300));
        fireEvent.pointerUp(window, { pointerId: 1, clientY: 130 });
        act(() => vi.advanceTimersByTime(300));
        expect(scrollTop()).toBe(0);
        expect(onMoveProject).not.toHaveBeenCalled();
      });

      it('scrolls once dragged to the edge, but not past the content', () => {
        const { container } = renderSidebar();
        const scrollTop = scroller(container);
        const [a] = layOut(container);
        press(a, 10);
        fireEvent.pointerMove(window, { pointerId: 1, clientY: 139 });
        act(() => vi.advanceTimersByTime(100));
        expect(scrollTop()).toBeGreaterThan(0);
        act(() => vi.advanceTimersByTime(5000));
        expect(scrollTop()).toBe(360);
      });
    });

    it('Escape snaps the group back', () => {
      const { container, onMoveProject } = renderSidebar();
      const [, , c] = layOut(container);
      press(c, 100);
      fireEvent.pointerMove(window, { pointerId: 1, clientY: 0 });
      fireEvent.keyDown(window, { key: 'Escape' });
      expect(c.style.transform).toContain('translateY(0px)');
      act(() => vi.advanceTimersByTime(200));
      expect(onMoveProject).not.toHaveBeenCalled();
    });

    it('snaps back when the groups change under the drag', () => {
      const { container, onMoveProject, rerender } = renderSidebar();
      const [, , c] = layOut(container);
      press(c, 100);
      fireEvent.pointerMove(window, { pointerId: 1, clientY: 0 });
      rerender(
        <Sidebar
          sessions={SESSIONS}
          projectOrder={['b', 'a', 'c']}
          unitsBySession={UNITS}
          selectedSession={null}
          onSelect={() => {}}
          onMoveProject={onMoveProject}
        />,
      );
      expect(c.classList.contains('is-settling')).toBe(true);
      fireEvent.pointerUp(window, { pointerId: 1, clientY: 0 });
      act(() => vi.advanceTimersByTime(200));
      expect(onMoveProject).not.toHaveBeenCalled();
    });

    it('saves nothing when unmounted while settling', () => {
      const { container, onMoveProject, unmount } = renderSidebar();
      const [, , c] = layOut(container);
      press(c, 100);
      fireEvent.pointerMove(window, { pointerId: 1, clientY: 0 });
      fireEvent.pointerUp(window, { pointerId: 1, clientY: 0 });
      unmount();
      act(() => vi.advanceTimersByTime(200));
      expect(onMoveProject).not.toHaveBeenCalled();
    });

    it('ignores a second press while the first group settles', () => {
      const { container, onMoveProject } = renderSidebar();
      const [a, , c] = layOut(container);
      press(c, 100);
      fireEvent.pointerMove(window, { pointerId: 1, clientY: 0 });
      fireEvent.pointerUp(window, { pointerId: 1, clientY: 0 });
      press(a, 10);
      expect(a.classList.contains('is-lifted')).toBe(false);
      act(() => vi.advanceTimersByTime(200));
      expect(onMoveProject).toHaveBeenCalledTimes(1);
    });

    describe('slide animation (FLIP)', () => {
      const animate = vi.fn();
      beforeEach(() => {
        animate.mockClear();
        HTMLElement.prototype.animate = animate as unknown as HTMLElement['animate'];
        // Each group sits 46px below the previous one.
        Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
          configurable: true,
          get(this: HTMLElement) {
            return this.parentElement ? [...this.parentElement.children].indexOf(this) * 46 : 0;
          },
        });
      });
      afterEach(() => {
        delete (HTMLElement.prototype as Partial<HTMLElement>).animate;
        delete (HTMLElement.prototype as { offsetTop?: number }).offsetTop;
      });

      /** Sidebar whose order follows its own moves, the way the panel's settings hook does; `projectOrder` overrides it. */
      function Harness({ projectOrder }: { projectOrder?: string[] }) {
        const [order, setOrder] = useState(['a', 'b', 'c']);
        return (
          <Sidebar
            sessions={SESSIONS}
            projectOrder={projectOrder ?? order}
            unitsBySession={UNITS}
            selectedSession={null}
            onSelect={() => {}}
            onMoveProject={(m, present) => setOrder(applyMove(order, present, m))}
          />
        );
      }

      it('slides the groups when the order changes elsewhere', () => {
        const { container, rerender } = render(<Harness />);
        rerender(<Harness projectOrder={['a', 'c', 'b']} />);
        expect(names(container)).toEqual(['a', 'c', 'b']);
        expect(animate).toHaveBeenCalledTimes(2);
      });

      it('does not slide again after a drag lands', () => {
        const { container, rerender } = render(<Harness />);
        const [, , c] = layOut(container);
        press(c, 100);
        fireEvent.pointerMove(window, { pointerId: 1, clientY: 0 });
        fireEvent.pointerUp(window, { pointerId: 1, clientY: 0 });
        act(() => vi.advanceTimersByTime(200));
        expect(names(container)).toEqual(['c', 'a', 'b']);
        expect(animate).not.toHaveBeenCalled();
        // The skip covers only the render that completed the drag.
        rerender(<Harness projectOrder={['a', 'b', 'c']} />);
        expect(animate).toHaveBeenCalled();
      });
    });

    it('ignores other buttons and other pointers', () => {
      const { container, onMoveProject } = renderSidebar();
      const [a, , c] = layOut(container);
      press(c, 100, 2);
      expect(c.classList.contains('is-lifted')).toBe(false);
      press(a, 10);
      fireEvent.pointerUp(window, { pointerId: 7, clientY: 200 }); // another finger
      expect(a.classList.contains('is-settling')).toBe(false);
      fireEvent.pointerUp(window, { pointerId: 1, clientY: 10 });
      act(() => vi.advanceTimersByTime(200));
      expect(onMoveProject).not.toHaveBeenCalled();
    });
  });

  it('offers a Settings button when it can open the settings', () => {
    const onOpenSettings = vi.fn();
    renderSidebar({ onOpenSettings });
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(onOpenSettings).toHaveBeenCalled();
    cleanup();
    renderSidebar();
    expect(screen.queryByRole('button', { name: 'Settings' })).toBeNull();
  });

  it('hides reorder controls and the day menu without handlers', () => {
    const { container } = renderSidebar({ onMoveProject: undefined, onRecentDaysChange: undefined });
    expect(container.querySelector('.project-grip')).toBeNull();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('shows how many conversations are hidden', () => {
    renderSidebar({ shownSessions: [SESSIONS[0]] });
    expect(screen.getByText('2 older conversations hidden')).toBeTruthy();
  });

  it('offers Show all when everything is filtered out', () => {
    const { onRecentDaysChange } = renderSidebar({ shownSessions: [], recentDays: 3 });
    expect(screen.getByText('No conversations in the last 3 days.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show all' }));
    expect(onRecentDaysChange).toHaveBeenCalledWith(null);
  });
});

describe('Sidebar icons', () => {
  it('draws Settings and Hide sidebar as icon buttons with the shared icon', () => {
    renderSidebar({ onOpenSettings: () => {}, onHide: () => {} });
    for (const name of ['Settings', 'Hide sidebar']) {
      const button = screen.getByRole('button', { name });
      expect(button.classList.contains('icon-btn')).toBe(true);
      expect(button.classList.contains('btn')).toBe(false);
      expect(button.getAttribute('title')).toBe(name);
      expect(button.textContent).toBe('');
      expect(button.querySelector('svg.icon[aria-hidden="true"]')).not.toBeNull();
    }
  });

  it('draws the group arrows and the toolbar with the shared icon; only the drag grips keep their own dots', () => {
    const { container } = renderSidebar();
    expect(container.querySelectorAll('.project-head .project-caret svg.icon')).toHaveLength(3);
    expect(container.querySelector('.sidebar-days-icon svg.icon')).not.toBeNull();
    expect(container.querySelector('.sidebar-days-chevron svg.icon')).not.toBeNull();
    expect(container.querySelectorAll('.fold-btn svg.icon')).toHaveLength(2);
    const own = [...container.querySelectorAll('svg:not(.icon)')];
    expect(own).toHaveLength(3);
    expect(own.every((svg) => svg.closest('.project-grip') !== null)).toBe(true);
  });

  it('pin: the arrow still turns with the group, through aria-expanded on the head', () => {
    const { container } = renderSidebar();
    const head = container.querySelector('.project-head')!;
    expect(head.getAttribute('aria-expanded')).toBe('true');
    expect(head.querySelector('.project-caret')).not.toBeNull();
    fireEvent.click(head);
    expect(head.getAttribute('aria-expanded')).toBe('false');
  });
});

describe('Sidebar session rows', () => {
  const inWorktree = (name: string): SessionSummary => ({ ...session('a'), project: { key: 'a', root: 'C:/a', worktree: name } });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('shows how long ago the session last changed, updates it every 30 seconds, and keeps the exact time in a tooltip', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-16T10:05:40.000Z'));
    const { container } = renderSidebar({ sessions: [session('a')] });
    const time = () => container.querySelector('.session-time')!;
    expect(time().textContent).toBe('5 min ago');
    expect(time().getAttribute('title')).toBe(formatTime('2026-11-16T10:00:00.000Z'));
    act(() => {
      vi.advanceTimersByTime(29_000);
    });
    expect(time().textContent).toBe('5 min ago');
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(time().textContent).toBe('6 min ago');
  });

  it('counts from the last change, as the day filter and the switcher do, not from the last reply', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-16T10:05:40.000Z'));
    // Last reply at 10:00, transcript changed at 10:04:40.
    const { container } = renderSidebar({ sessions: [{ ...session('a'), lastModified: '2026-11-16T10:04:40.000Z' }] });
    const time = container.querySelector('.session-time')!;
    expect(time.textContent).toBe('1 min ago');
    expect(time.getAttribute('title')).toBe(formatTime('2026-11-16T10:04:40.000Z'));
  });

  it('shows the date instead once the last change is more than 30 days old', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-31T10:00:00.000Z'));
    const { container } = renderSidebar({ sessions: [session('a')] });
    expect(container.querySelector('.session-time')!.textContent).toBe(formatTime('2026-11-16T10:00:00.000Z'));
  });

  it('leaves the time out when the session has no readable one', () => {
    const { container } = renderSidebar({ sessions: [{ ...session('a'), lastActivity: 'not a date' }] });
    expect(container.querySelector('.session-time')).toBeNull();
    expect(container.querySelector('.session-meta')!.textContent).toBe('claude');
  });

  it('shows the whole worktree name in the row, however long it is', () => {
    const name = `wt-${'long-name-'.repeat(6)}x`;
    expect(name).toHaveLength(64);
    const { container } = renderSidebar({ sessions: [inWorktree(name)] });
    // As text of the row, not only in a tooltip: a touch screen has no tooltip.
    expect(container.querySelector('.session-btn')!.textContent).toContain(name);
    const chip = container.querySelector('.session-meta .worktree-chip')!;
    expect(chip.querySelector('.worktree-chip-name')!.textContent).toBe(name);
    expect(chip.getAttribute('title')).toBe(name);
    expect(chip.querySelector('svg.icon')).not.toBeNull();
    expect(container.querySelector('.session-btn')!.textContent).not.toContain('worktree:');
    expect(container.querySelector('.session-worktree')).toBeNull();
  });

  it('pin: has no chip for a session outside a worktree', () => {
    const { container } = renderSidebar({ sessions: [session('a')] });
    expect(container.querySelector('.worktree-chip')).toBeNull();
  });

  it('puts the title and the time on the first line, the agent and the chip below', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-16T10:05:40.000Z'));
    const { container } = renderSidebar({ sessions: [inWorktree('feat-x')] });
    const name = container.querySelector('.session-name')!;
    expect([...name.children].map((c) => c.className)).toEqual(['session-top', 'session-meta']);
    expect([...name.querySelector('.session-top')!.children].map((c) => c.className)).toEqual(['session-project', 'session-time']);
    expect([...name.querySelector('.session-meta')!.children].map((c) => c.className)).toEqual(['session-agent', 'worktree-chip']);
  });

  it('pin: marks the selected row, and keeps the title, folder and id in the row tooltip', () => {
    const { container } = renderSidebar({ selectedSession: 's-b' });
    const selected = container.querySelectorAll('.session.selected');
    expect(selected).toHaveLength(1);
    const button = selected[0]!.querySelector('.session-btn')!;
    expect(button.getAttribute('aria-current')).toBe('true');
    expect(button.getAttribute('title')).toBe(`b\nChanged ${formatTime('2026-11-16T10:00:00.000Z')}\nC:/b\ns-b`);
  });

  it('keeps the three old tooltip lines for a row without a readable time', () => {
    const { container } = renderSidebar({ sessions: [{ ...session('a'), lastActivity: 'not a date' }] });
    expect(container.querySelector('.session-btn')!.getAttribute('title')).toBe('a\nC:/a\ns-a');
  });

  it('pin: badges stay under the two lines', () => {
    const { container } = renderSidebar({ sessions: [session('a')], responding: new Set(['s-a']) });
    const name = container.querySelector('.session-name')!;
    expect(name.lastElementChild!.className).toBe('session-badges');
    expect(name.lastElementChild!.textContent).toContain('Responding');
  });
});

describe('Sidebar foot', () => {
  it('shows the theme switch at the bottom and reports a pick', () => {
    const onThemeChange = vi.fn();
    const { container } = renderSidebar({ theme: 'light', onThemeChange });
    const foot = container.querySelector('.sidebar-foot')!;
    expect(foot.querySelector('[role="radiogroup"]')).not.toBeNull();
    expect(screen.getByRole('radio', { name: 'Light' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(screen.getByRole('radio', { name: 'Dark' }));
    expect(onThemeChange).toHaveBeenCalledWith('dark');
    expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
  });

  it('puts Sign out after the theme switch on the password entry', () => {
    const { container } = renderSidebar({ onThemeChange: () => {}, onSignOut: () => {} });
    const foot = container.querySelector('.sidebar-foot')!;
    expect([...foot.children].map((c) => c.className)).toEqual(['theme-switch', 'btn ghost small']);
    expect(screen.getByRole('radio', { name: 'System' }).getAttribute('aria-checked')).toBe('true');
  });

  it('pin: Sign out alone still works, and with neither there is no foot', () => {
    const onSignOut = vi.fn();
    const { container } = renderSidebar({ onSignOut });
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(onSignOut).toHaveBeenCalled();
    expect(container.querySelector('[role="radiogroup"]')).toBeNull();
    cleanup();
    expect(renderSidebar().container.querySelector('.sidebar-foot')).toBeNull();
  });
});

describe('Sidebar while the list loads', () => {
  const NONE = { sessions: [], unitsBySession: {} };

  it('is busy and readable as "Loading" instead of claiming there are no replies', () => {
    const { container } = renderSidebar({ ...NONE, listState: 'loading' });
    const skeleton = container.querySelector('.skeleton-sidebar')!;
    expect(skeleton.getAttribute('aria-busy')).toBe('true');
    expect(skeleton.textContent).toBe('Loading');
    expect(screen.queryByText(/No replies yet/)).toBeNull();
  });

  it('says the load failed instead of claiming there are no replies', () => {
    const { container } = renderSidebar({ ...NONE, listState: 'failed' });
    expect(screen.getByText('The conversations could not be loaded.').className).toBe('sidebar-empty');
    expect(container.querySelector('.skeleton')).toBeNull();
    expect(screen.queryByText(/No replies yet/)).toBeNull();
  });

  it('pin: says there are no replies yet once the load is done, and by default', () => {
    renderSidebar({ ...NONE, listState: 'ready' });
    expect(screen.getByText(/^No replies yet\./)).toBeTruthy();
    cleanup();
    const { container } = renderSidebar(NONE);
    expect(screen.getByText(/^No replies yet\./)).toBeTruthy();
    expect(container.querySelector('.skeleton')).toBeNull();
  });

  it('lists the sessions it has in every state: the list may arrive before the rest', () => {
    for (const listState of ['loading', 'failed', 'ready'] as const) {
      const { container } = renderSidebar({ listState });
      expect(names(container)).toEqual(['a', 'b', 'c']);
      expect(container.querySelector('.skeleton')).toBeNull();
      expect(container.querySelector('.sidebar-empty')).toBeNull();
      cleanup();
    }
  });

  it('keeps the toolbar and the foot while loading', () => {
    renderSidebar({ ...NONE, listState: 'loading', onSignOut: () => {} });
    expect(screen.getByRole('button', { name: 'Collapse all' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
  });
});

describe('tour', () => {
  it('shows the Tour button only with onStartTour, and starts the tour on click', () => {
    const onStartTour = vi.fn();
    renderSidebar({ onStartTour });
    fireEvent.click(screen.getByRole('button', { name: 'Tour' }));
    expect(onStartTour).toHaveBeenCalledTimes(1);
    cleanup();
    renderSidebar();
    expect(screen.queryByRole('button', { name: 'Tour' })).toBeNull();
  });

  it('marks the list, the toolbar, the title actions and the Tour button for the tour', () => {
    const { container } = renderSidebar({ onStartTour: () => {}, onOpenSettings: () => {} });
    for (const id of ['sessions', 'toolbar', 'sidebar-actions', 'tour-button']) expect(container.querySelectorAll(`[data-tour="${id}"]`)).toHaveLength(1);
    expect(container.querySelector('[data-tour="sessions"]')!.classList.contains('project-list')).toBe(true);
  });

  it('marks the empty-list message when there are no conversations yet', () => {
    const { container } = renderSidebar({ sessions: [], unitsBySession: {} });
    const marked = container.querySelectorAll('[data-tour="sessions"]');
    expect(marked).toHaveLength(1);
    expect(marked[0].textContent).toContain('No replies yet');
  });

  it('marks the "nothing recent" message when the filter hides every conversation', () => {
    const { container } = renderSidebar({ shownSessions: [], recentDays: 3 });
    const marked = container.querySelectorAll('[data-tour="sessions"]');
    expect(marked).toHaveLength(1);
    expect(marked[0].textContent).toContain('No conversations in the last 3 days');
  });
});
