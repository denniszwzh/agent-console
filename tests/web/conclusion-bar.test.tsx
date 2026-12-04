// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { ConclusionBar } from '../../src/web/components/ConclusionBar.js';
import { UnitProvider } from '../../src/web/unit-context.js';
import { anchorOn, fakeActions, makeThread, makeUnit, renderInUnit } from './fixtures.js';

afterEach(cleanup);

describe('ConclusionBar', () => {
  const integrate = () => screen.getByRole('button', { name: /Integrat/ });

  it('integrates once every thread has its answer; failed and unsent threads do not block', () => {
    const unit = makeUnit();
    const a = anchorOn(unit);
    unit.threads = [makeThread('t1', a), makeThread('t2', a, { status: 'error', error: 'x' }), makeThread('t3', a, { status: 'draft', sessionId: null })];
    const actions = fakeActions();
    renderInUnit(<ConclusionBar />, unit, actions);
    expect(screen.getByRole('button', { name: '1 answered' })).toBeTruthy();
    fireEvent.click(integrate());
    expect(actions.integrate).toHaveBeenCalledTimes(1);
  });

  it('shows the progress and stays disabled while integrating', () => {
    const unit = makeUnit({ integrating: true });
    const a = anchorOn(unit);
    unit.threads = [makeThread('t1', a, { status: 'resolved', conclusion: 'ok' }), makeThread('t2', a, { status: 'answering' })];
    renderInUnit(<ConclusionBar />, unit);
    expect(screen.getByRole('status').textContent).toBe('Integrating conclusions… (1/2)');
    expect(integrate()).toHaveProperty('disabled', true);
    expect(integrate().textContent).toBe('Integrating…');
    expect(document.querySelectorAll('.bar-chip')).toHaveLength(0);
  });

  it('shows why the last integration stopped, and allows another try', () => {
    const unit = makeUnit({ integrationError: 'conclusion failed' });
    unit.threads = [makeThread('t1', anchorOn(unit))];
    renderInUnit(<ConclusionBar />, unit);
    expect(screen.getByRole('alert').textContent).toContain('conclusion failed');
    expect(screen.getByRole('alert').classList.contains('callout-danger')).toBe(true);
    expect(integrate()).toHaveProperty('disabled', false);
  });

  it('after submitting, a thread under a failed thread is folded into its concluded ancestor', () => {
    const unit = makeUnit({ status: 'submitted' });
    const a = anchorOn(unit);
    unit.threads = [
      makeThread('t1', a, { status: 'resolved', conclusion: 'Top.' }),
      makeThread('t2', a, { parentThreadId: 't1', status: 'error' }),
      makeThread('t3', a, { parentThreadId: 't2', status: 'resolved', conclusion: 'Folded.' }),
    ];
    renderInUnit(<ConclusionBar />, unit);
    fireEvent.click(screen.getByRole('button', { name: /View conclusions/ }));
    expect(screen.getByText('Top.')).toBeTruthy();
    expect(screen.queryByText('Folded.')).toBeNull();
  });

  it('after submitting, lists the conclusions read-only with the delivery hint', () => {
    const unit = makeUnit({ status: 'submitted' });
    const a = anchorOn(unit);
    unit.threads = [makeThread('t1', a, { status: 'resolved', conclusion: 'Keep it.' }), makeThread('t2', a, { status: 'error' })];
    renderInUnit(<ConclusionBar />, unit);
    expect(screen.getByText(/added to the main session with your next message/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Integrat/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /View conclusions/ }));
    expect(screen.getByText('Keep it.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Edit' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mark as no conclusion' })).toBeNull();
  });

  it('offers the Claude bundle path with a copy button as a fallback', async () => {
    const path = 'C:/Users/me/.agent-console/conclusions/unit-1.md';
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    const unit = makeUnit({ status: 'submitted', conclusionsPath: path });
    unit.threads = [makeThread('t1', anchorOn(unit), { status: 'resolved', conclusion: 'Keep it.' })];
    renderInUnit(<ConclusionBar />, unit);
    expect(screen.getByText(path)).toBeTruthy();
    expect(screen.getByText(/\/clear/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(path));
  });

  describe('state chips', () => {
    const chips = () => [...document.querySelectorAll('.bar-chip')].map((c) => c.textContent);
    const mixed = () => {
      const unit = makeUnit();
      const a = anchorOn(unit, 2);
      unit.threads = [
        makeThread('err', a, { status: 'error', error: 'x' }),
        makeThread('done', a, { status: 'resolved', conclusion: 'ok' }),
        makeThread('ans', anchorOn(unit, 1)),
        makeThread('busy', { ...a, sourceId: 'msg:m1' }, { parentThreadId: 'ans', status: 'answering' }),
        makeThread('draft', a, { status: 'draft', sessionId: null }),
      ];
      return unit;
    };

    it('lists one chip per state that has threads, in a fixed order', () => {
      renderInUnit(<ConclusionBar />, mixed());
      expect(chips()).toEqual(['2 answered', '1 answering', '1 draft', '1 error']);
      expect(document.querySelector('.bar-chip-answering .responding-dot')).not.toBeNull();
    });

    it('shows no chip for a state without threads, and none at all without threads', () => {
      const unit = makeUnit();
      unit.threads = [makeThread('t1', anchorOn(unit))];
      renderInUnit(<ConclusionBar />, unit);
      expect(chips()).toEqual(['1 answered']);
      cleanup();
      renderInUnit(<ConclusionBar />, makeUnit());
      expect(chips()).toEqual([]);
    });

    it('a chip leads to the first thread of its state in reading order', () => {
      const onShowThread = vi.fn();
      renderInUnit(<ConclusionBar onShowThread={onShowThread} />, mixed());
      fireEvent.click(screen.getByRole('button', { name: '2 answered' }));
      expect(onShowThread).toHaveBeenLastCalledWith('ans');
      fireEvent.click(screen.getByRole('button', { name: '1 answering' }));
      expect(onShowThread).toHaveBeenLastCalledWith('busy');
      fireEvent.click(screen.getByRole('button', { name: '1 error' }));
      expect(onShowThread).toHaveBeenLastCalledWith('err');
    });
  });

  describe('integrating too early', () => {
    it('explains instead of integrating while a thread is still being answered', () => {
      const unit = makeUnit();
      const a = anchorOn(unit);
      unit.threads = [makeThread('t1', a), makeThread('t2', { ...a, sourceId: 'msg:m1' }, { parentThreadId: 't1', status: 'answering' })];
      const actions = fakeActions();
      renderInUnit(<ConclusionBar />, unit, actions);
      expect(integrate()).toHaveProperty('disabled', false);
      expect(screen.getByRole('status').textContent).toBe('');
      fireEvent.click(integrate());
      expect(actions.integrate).not.toHaveBeenCalled();
      expect(screen.getByRole('status').textContent).toBe('Wait for 1 thread still being answered.');
    });

    it('keeps the live region mounted, and empty, so the reason is announced when it is filled in', () => {
      const unit = makeUnit();
      unit.threads = [makeThread('t1', anchorOn(unit), { status: 'answering' })];
      renderInUnit(<ConclusionBar />, unit);
      const region = screen.getByRole('status');
      expect(region.classList.contains('bar-reason')).toBe(true);
      expect(region.textContent).toBe('');
      fireEvent.click(integrate());
      expect(screen.getByRole('status')).toBe(region);
      expect(region.textContent).toBe('Wait for 1 thread still being answered.');
    });

    it('says "threads" for more than one', () => {
      const unit = makeUnit();
      const a = anchorOn(unit);
      unit.threads = [makeThread('t1', a, { status: 'answering' }), makeThread('t2', a, { status: 'answering' })];
      renderInUnit(<ConclusionBar />, unit);
      fireEvent.click(integrate());
      expect(screen.getByRole('status').textContent).toBe('Wait for 2 threads still being answered.');
    });

    it.each([['no threads', []], ['only a draft and a failed thread', ['draft', 'error']]] as const)('explains when nothing has been answered yet (%s)', (_, statuses) => {
      const unit = makeUnit();
      unit.threads = statuses.map((status, i) => makeThread(`t${i}`, anchorOn(unit), { status }));
      const actions = fakeActions();
      renderInUnit(<ConclusionBar />, unit, actions);
      fireEvent.click(integrate());
      expect(actions.integrate).not.toHaveBeenCalled();
      expect(screen.getByRole('status').textContent).toBe('Ask at least one question and wait for its answer first.');
    });

    it('drops the explanation once integrating is possible, and then integrates', () => {
      const unit = makeUnit();
      const busy = makeThread('t1', anchorOn(unit), { status: 'answering' });
      unit.threads = [busy];
      const actions = fakeActions();
      const { rerender } = renderInUnit(<ConclusionBar />, unit, actions);
      fireEvent.click(integrate());
      expect(screen.getByRole('status')).toBeTruthy();
      rerender(
        <UnitProvider unit={{ ...unit, threads: [{ ...busy, status: 'awaiting' }] }} actions={actions}>
          <ConclusionBar />
        </UnitProvider>,
      );
      expect(screen.getByRole('status').textContent).toBe('');
      fireEvent.click(integrate());
      expect(actions.integrate).toHaveBeenCalledTimes(1);
    });
  });

  describe('Codex delivery', () => {
    const instruction = 'Read the review conclusions in C:/h/conclusions/u1.md and apply them.';
    const codexUnit = (queued: boolean) => {
      const unit = makeUnit({ agent: 'codex', status: 'submitted', delivery: { queued, instruction } });
      unit.threads = [makeThread('t1', anchorOn(unit), { status: 'resolved', conclusion: 'Keep it.' })];
      return unit;
    };

    it('always shows the copy button with the English instruction, and copies it', async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
      renderInUnit(<ConclusionBar />, codexUnit(false));
      expect(screen.queryByText('Queued.')).toBeNull();
      expect(screen.getByText(instruction)).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
      await waitFor(() => expect(writeText).toHaveBeenCalledWith(instruction));
      await screen.findByRole('button', { name: 'Copied' });
    });

    it('also shows the queued notice when the queue accepted the message', () => {
      renderInUnit(<ConclusionBar />, codexUnit(true));
      expect(screen.getByText('Queued. If the next turn does not pick it up, paste the instruction below into Codex.')).toBeTruthy();
      expect(screen.queryByText('Paste this into Codex to apply the conclusions:')).toBeNull();
      expect(screen.getByRole('button', { name: 'Copy' })).toBeTruthy();
    });

    it('shows a pending notice while the queue result is not known yet', () => {
      const unit = codexUnit(false);
      delete unit.delivery;
      renderInUnit(<ConclusionBar />, unit);
      expect(screen.getByText('Queueing in Codex…')).toBeTruthy();
    });
  });
});

describe('ConclusionBar height for the notification stack', () => {
  const barH = () => document.documentElement.style.getPropertyValue('--bar-h');
  const height = (px: number) => vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(px);
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('writes its height to --bar-h, also where ResizeObserver does not exist, and removes it with the bar', () => {
    height(52);
    const { unmount } = renderInUnit(<ConclusionBar />, makeUnit());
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
    const { unmount } = renderInUnit(<ConclusionBar />, makeUnit());
    expect(observers).toHaveLength(1);
    expect(observed).toEqual([document.querySelector('footer.conclusion-bar')]);
    expect(observed[0]).not.toBeNull();
    spy.mockReturnValue(118);
    act(() => observers[0]!());
    expect(barH()).toBe('118px');
    unmount();
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(barH()).toBe('');
  });
});
