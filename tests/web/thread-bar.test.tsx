// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { ThreadBar } from '../../src/web/components/ThreadBar.js';
import { UnitProvider } from '../../src/web/unit-context.js';
import { anchorOn, fakeActions, makeThread, makeUnit, renderInUnit } from './fixtures.js';

afterEach(cleanup);

/** An open unit with one answered thread: enough for the bar to show. */
function withThread() {
  const unit = makeUnit();
  unit.threads = [makeThread('t1', anchorOn(unit))];
  return unit;
}

describe('ThreadBar', () => {
  const chips = () => [...document.querySelectorAll('.bar-chip')].map((c) => c.textContent);
  const mixed = () => {
    const unit = makeUnit();
    const a = anchorOn(unit, 2);
    unit.threads = [
      makeThread('err', a, { status: 'error', error: 'x' }),
      makeThread('done', a, { status: 'awaiting' }),
      makeThread('ans', anchorOn(unit, 1)),
      makeThread('busy', { ...a, sourceId: 'msg:m1' }, { parentThreadId: 'ans', status: 'answering' }),
      makeThread('draft', a, { status: 'draft', sessionId: null }),
      makeThread('halted', a, { status: 'stopped' }),
      makeThread('old', a, { status: 'expired' }),
    ];
    return unit;
  };

  it('is a footer labelled for the threads of this turn, with no Integrate button', () => {
    renderInUnit(<ThreadBar />, withThread());
    const bar = screen.getByRole('contentinfo', { name: 'Threads of this turn' });
    expect(bar.classList.contains('thread-bar')).toBe(true);
    expect(screen.queryByRole('button', { name: /Integrat/ })).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('lists one chip per state that has threads, in a fixed order; expired threads have none', () => {
    renderInUnit(<ThreadBar />, mixed());
    expect(chips()).toEqual(['2 answered', '1 answering', '1 draft', '1 error', '1 stopped']);
    expect(document.querySelector('.bar-chip-answering .responding-dot')).not.toBeNull();
  });

  it('shows no chip for a state without threads', () => {
    renderInUnit(<ThreadBar />, withThread());
    expect(chips()).toEqual(['1 answered']);
  });

  it('a chip leads to the first thread of its state in reading order', () => {
    const onShowThread = vi.fn();
    renderInUnit(<ThreadBar onShowThread={onShowThread} />, mixed());
    fireEvent.click(screen.getByRole('button', { name: '2 answered' }));
    expect(onShowThread).toHaveBeenLastCalledWith('ans');
    fireEvent.click(screen.getByRole('button', { name: '1 answering' }));
    expect(onShowThread).toHaveBeenLastCalledWith('busy');
    fireEvent.click(screen.getByRole('button', { name: '1 draft' }));
    expect(onShowThread).toHaveBeenLastCalledWith('draft');
    fireEvent.click(screen.getByRole('button', { name: '1 error' }));
    expect(onShowThread).toHaveBeenLastCalledWith('err');
  });

  it('renders nothing for an open turn without threads', () => {
    const { container } = renderInUnit(<ThreadBar />, makeUnit());
    expect(container.innerHTML).toBe('');
    expect(document.querySelector('.thread-bar')).toBeNull();
  });

  it('renders nothing when the only threads have expired', () => {
    const unit = makeUnit();
    unit.threads = [makeThread('t1', anchorOn(unit), { status: 'expired' })];
    const { container } = renderInUnit(<ThreadBar />, unit);
    expect(container.innerHTML).toBe('');
  });

  it('renders nothing for a turn that is no longer open, even with threads', () => {
    const unit = mixed();
    unit.status = 'stale';
    const { container } = renderInUnit(<ThreadBar />, unit);
    expect(container.innerHTML).toBe('');
    expect(chips()).toEqual([]);
  });
});

describe('ThreadBar height for the notification stack', () => {
  const barH = () => document.documentElement.style.getPropertyValue('--bar-h');
  const height = (px: number) => vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(px);
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.documentElement.style.removeProperty('--bar-h');
  });

  it('writes its height to --bar-h, also where ResizeObserver does not exist, and removes it with the bar', () => {
    height(52);
    const { unmount } = renderInUnit(<ThreadBar />, withThread());
    expect(barH()).toBe('52px');
    unmount();
    expect(barH()).toBe('');
  });

  it('follows the bar when its height changes', () => {
    const spy = height(52);
    const observers: (() => void)[] = [];
    const disconnect = vi.fn();
    const observed: Element[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb: () => void) {
          observers.push(cb);
        }
        observe(el: Element) {
          observed.push(el);
        }
        disconnect = disconnect;
      },
    );
    const { unmount } = renderInUnit(<ThreadBar />, withThread());
    expect(observers).toHaveLength(1);
    expect(observed).toHaveLength(1);
    expect(observed[0]).toBe(document.querySelector('footer.thread-bar'));
    spy.mockReturnValue(118);
    act(() => observers[0]!());
    expect(barH()).toBe('118px');
    unmount();
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(barH()).toBe('');
  });

  it('does not set --bar-h without threads, nor for a turn that is no longer open', () => {
    height(52);
    renderInUnit(<ThreadBar />, makeUnit());
    expect(barH()).toBe('');
    cleanup();
    const stale = withThread();
    stale.status = 'stale';
    renderInUnit(<ThreadBar />, stale);
    expect(barH()).toBe('');
  });

  it('removes --bar-h when the bar goes away while mounted (last thread gone, or the turn expires)', () => {
    height(52);
    const unit = withThread();
    const actions = fakeActions();
    const { rerender } = renderInUnit(<ThreadBar />, unit, actions);
    expect(barH()).toBe('52px');
    rerender(
      <UnitProvider unit={{ ...unit, threads: [] }} actions={actions}>
        <ThreadBar />
      </UnitProvider>,
    );
    expect(document.querySelector('.thread-bar')).toBeNull();
    expect(barH()).toBe('');
    rerender(
      <UnitProvider unit={unit} actions={actions}>
        <ThreadBar />
      </UnitProvider>,
    );
    expect(barH()).toBe('52px');
    rerender(
      <UnitProvider unit={{ ...unit, status: 'stale' }} actions={actions}>
        <ThreadBar />
      </UnitProvider>,
    );
    expect(document.querySelector('.thread-bar')).toBeNull();
    expect(barH()).toBe('');
  });
});

describe('ThreadBar tour target', () => {
  it('is marked for the tour', () => {
    const { container } = renderInUnit(<ThreadBar />, withThread());
    expect(container.querySelector('[data-tour="thread-bar"]')?.classList.contains('thread-bar')).toBe(true);
  });
});
