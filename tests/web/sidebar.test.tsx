// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { Sidebar } from '../../src/web/components/Sidebar.js';
import type { SessionSummary } from '../../src/web/api.js';
import type { ReviewUnit } from '../../src/shared/types.js';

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

  it('moves a project with the arrow buttons', () => {
    const { onMoveProject } = renderSidebar();
    fireEvent.click(screen.getByRole('button', { name: 'Move b up' }));
    expect(onMoveProject).toHaveBeenCalledWith({ key: 'b', target: 'a', place: 'swap' }, ['a', 'b', 'c']);
    expect((screen.getByRole('button', { name: 'Move a up' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Move c down' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('arrow moves skip hidden projects', () => {
    const { onMoveProject } = renderSidebar({ shownSessions: [SESSIONS[0], SESSIONS[2]] });
    fireEvent.click(screen.getByRole('button', { name: 'Move c up' }));
    expect(onMoveProject).toHaveBeenCalledWith({ key: 'c', target: 'a', place: 'swap' }, ['a', 'c', 'b']);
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

    beforeEach(() => vi.useFakeTimers());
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

  it('hides reorder controls and the day menu without handlers', () => {
    renderSidebar({ onMoveProject: undefined, onRecentDaysChange: undefined });
    expect(screen.queryByRole('button', { name: /Move .* up/ })).toBeNull();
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
