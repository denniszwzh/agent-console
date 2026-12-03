// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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

  it('moves a project by drag and drop', () => {
    const { container, onMoveProject } = renderSidebar();
    const rows = container.querySelectorAll('.project-row');
    const cGrip = rows[2].querySelector('.project-grip')!;
    fireEvent.dragStart(cGrip, { dataTransfer: { setData() {} } });
    const notPrevented = fireEvent.dragOver(rows[0], { clientY: 0 });
    expect(notPrevented).toBe(false);
    expect(rows[0].classList.contains('drop-after')).toBe(true);
    fireEvent.drop(rows[0], { clientY: 0 });
    expect(onMoveProject).toHaveBeenCalledWith({ key: 'c', target: 'a', place: 'after' }, ['a', 'b', 'c']);
    expect(rows[0].classList.contains('drop-after')).toBe(false);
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
