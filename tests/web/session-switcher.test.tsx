// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { SessionSwitcher, useHoldSwitcher } from '../../src/web/components/SessionSwitcher.js';
import { formatTime } from '../../src/web/labels.js';
import type { SessionActivity, SessionSummary } from '../../src/shared/types.js';
import { anchorOn, makeThread, makeUnit } from './fixtures.js';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const T0 = Date.parse('2026-11-16T10:00:00.000Z');
const ago = (ms: number) => new Date(T0 - ms).toISOString();

describe('useHoldSwitcher', () => {
  it('opens on Alt+S and closes when Alt is released', () => {
    const { result } = renderHook(() => useHoldSwitcher());
    const ev = new KeyboardEvent('keydown', { key: 's', code: 'KeyS', altKey: true, bubbles: true, cancelable: true });
    act(() => {
      window.dispatchEvent(ev);
    });
    expect(result.current.open).toBe(true);
    expect(ev.defaultPrevented).toBe(true);
    act(() => {
      fireEvent.keyUp(window, { key: 'Alt', code: 'AltLeft' });
    });
    expect(result.current.open).toBe(false);
  });

  it('ignores S without Alt and other Alt combos', () => {
    const { result } = renderHook(() => useHoldSwitcher());
    act(() => {
      fireEvent.keyDown(window, { key: 's', code: 'KeyS' });
      fireEvent.keyDown(window, { key: 'd', code: 'KeyD', altKey: true });
    });
    expect(result.current.open).toBe(false);
  });

  it('closes on Escape', () => {
    const { result } = renderHook(() => useHoldSwitcher());
    act(() => {
      fireEvent.keyDown(window, { key: 's', code: 'KeyS', altKey: true });
    });
    act(() => {
      fireEvent.keyDown(window, { key: 'Escape', code: 'Escape', altKey: true });
    });
    expect(result.current.open).toBe(false);
  });

  it('closes on window blur', () => {
    const { result } = renderHook(() => useHoldSwitcher());
    act(() => {
      fireEvent.keyDown(window, { key: 's', code: 'KeyS', altKey: true });
    });
    act(() => {
      fireEvent.blur(window);
    });
    expect(result.current.open).toBe(false);
  });

  it('closes when a later event shows Alt is no longer held', () => {
    const { result } = renderHook(() => useHoldSwitcher());
    const open = () =>
      act(() => {
        fireEvent.keyDown(window, { key: 's', code: 'KeyS', altKey: true });
      });
    open();
    act(() => {
      fireEvent.mouseMove(window, { altKey: true });
      fireEvent.keyUp(window, { key: 's', code: 'KeyS', altKey: true });
    });
    expect(result.current.open).toBe(true);
    act(() => {
      fireEvent.mouseMove(window, { altKey: false });
    });
    expect(result.current.open).toBe(false);
    open();
    act(() => {
      fireEvent.keyDown(window, { key: 'x', code: 'KeyX' });
    });
    expect(result.current.open).toBe(false);
  });

  it('closes through close()', () => {
    const { result } = renderHook(() => useHoldSwitcher());
    act(() => {
      fireEvent.keyDown(window, { key: 's', code: 'KeyS', altKey: true });
    });
    act(() => result.current.close());
    expect(result.current.open).toBe(false);
  });
});

describe('SessionSwitcher', () => {
  const s1: SessionSummary = {
    sessionId: 's1',
    agent: 'claude',
    cwd: 'C:\\Projects\\stock',
    lastActivity: ago(3 * 3600_000),
    title: 'K棒反向交易功能',
    titleSource: 'agent',
    createdAt: '2026-11-15T01:12:00.000Z',
    lastModified: ago(5 * 60_000),
  };
  const s2: SessionSummary = { sessionId: 's2', agent: 'codex', cwd: 'C:\\Projects\\agent-console', lastActivity: ago(2 * 3600_000) };
  const responding = (since: string): SessionActivity => ({ sessionId: 's1', agent: 'claude', cwd: s1.cwd, since, lastChange: since });

  const rows = () => screen.getAllByRole('button').filter((b) => b.classList.contains('switcher-item'));

  it('lists sessions newest change first with details', () => {
    vi.useFakeTimers({ now: T0 });
    render(<SessionSwitcher sessions={[s2, s1]} unitsBySession={{}} activity={[]} selectedSession={null} onSelect={() => {}} />);
    const [first, second] = rows();
    expect(first.textContent).toContain('K棒反向交易功能');
    expect(first.textContent).toContain('C:\\Projects\\stock');
    expect(first.textContent).toContain(`Started ${formatTime(s1.createdAt!)}`);
    expect(first.textContent).toContain('5 min ago');
    expect(second.textContent).toContain('agent-console');
    expect(second.textContent).toContain('2 h ago');
  });

  it('shows live status', () => {
    vi.useFakeTimers({ now: T0 });
    const u1 = makeUnit({ id: 'u1', sessionId: 's1' });
    u1.threads = [makeThread('t1', anchorOn(u1)), makeThread('t2', anchorOn(u1))];
    const u2 = makeUnit({ id: 'u2', sessionId: 's2', status: 'stale' });
    u2.threads = [makeThread('t3', anchorOn(u2), { status: 'answering' })];
    const units = { s1: [u1], s2: [u2] };
    const { rerender } = render(
      <SessionSwitcher sessions={[s1, s2]} unitsBySession={units} activity={[responding(ago(83_000))]} selectedSession={null} onSelect={() => {}} />,
    );
    const [r1, r2] = rows();
    expect(r1.textContent).toContain('Responding');
    expect(r1.textContent).toContain('1:23');
    expect(r1.textContent).not.toContain('未結');
    expect(r2.textContent).toContain('thread answering');
    rerender(<SessionSwitcher sessions={[s1, s2]} unitsBySession={units} activity={[]} selectedSession={null} onSelect={() => {}} />);
    expect(rows()[0].textContent).not.toContain('Responding');
  });

  it("shows no per-session status tag for the latest turn, while the live badges stay", () => {
    vi.useFakeTimers({ now: T0 });
    const u1 = makeUnit({ id: 'u1', sessionId: 's1', status: 'open' });
    u1.threads = [makeThread('t1', anchorOn(u1), { status: 'answering' }), makeThread('t2', anchorOn(u1), { status: 'answering' })];
    const u2 = makeUnit({ id: 'u2', sessionId: 's2', status: 'stale' });
    render(
      <SessionSwitcher sessions={[s1, s2]} unitsBySession={{ s1: [u1], s2: [u2] }} activity={[responding(ago(5_000))]} selectedSession={null} onSelect={() => {}} />,
    );
    const [r1, r2] = rows();
    expect(document.querySelector('.switcher-status')).toBeNull();
    for (const label of ['Active', 'Expired', 'In review', 'Sent']) {
      expect(r1.textContent).not.toContain(label);
      expect(r2.textContent).not.toContain(label);
    }
    expect(r1.textContent).toContain('Responding');
    expect(r1.textContent).toContain('2 threads answering');
    expect(r2.textContent).not.toContain('Responding');
  });

  it('marks the current session and selects on click', () => {
    const onSelect = vi.fn();
    const older = makeUnit({ id: 'u-old', sessionId: 's1', createdAt: '2026-11-15T09:00:00.000Z' });
    const newer = makeUnit({ id: 'u-new', sessionId: 's1', createdAt: '2026-11-15T10:00:00.000Z' });
    render(
      <SessionSwitcher sessions={[s1, s2]} unitsBySession={{ s1: [older, newer] }} activity={[]} selectedSession="s2" onSelect={onSelect} />,
    );
    const [r1, r2] = rows();
    expect(r2.getAttribute('aria-current')).toBe('true');
    expect(r1.getAttribute('aria-current')).toBeNull();
    fireEvent.click(r1);
    expect(onSelect).toHaveBeenLastCalledWith('s1');
    fireEvent.click(r2);
    expect(onSelect).toHaveBeenLastCalledWith('s2');
  });

  it('refreshes relative times every minute', () => {
    vi.useFakeTimers({ now: T0 });
    render(<SessionSwitcher sessions={[s1]} unitsBySession={{}} activity={[]} selectedSession={null} onSelect={() => {}} />);
    expect(rows()[0].textContent).toContain('5 min ago');
    act(() => {
      vi.advanceTimersByTime(60_000);
    });
    expect(rows()[0].textContent).toContain('6 min ago');
  });

  it('shows a first prompt as a softer title', () => {
    render(
      <SessionSwitcher
        sessions={[{ ...s2, title: '寫一份 docs/design.md', titleSource: 'prompt' }]}
        unitsBySession={{}}
        activity={[]}
        selectedSession={null}
        onSelect={() => {}}
      />,
    );
    const title = rows()[0].querySelector('.switcher-title')!;
    expect(title.textContent).toBe('寫一份 docs/design.md');
    expect(title.classList.contains('untitled')).toBe(true);
  });
});
