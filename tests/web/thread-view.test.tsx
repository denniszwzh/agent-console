// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ThreadView } from '../../src/web/components/ThreadView.js';
import { RevealContext, UnitProvider } from '../../src/web/unit-context.js';
import { anchorOn, assistant, fakeActions, makeThread, makeUnit, renderInUnit } from './fixtures.js';

afterEach(cleanup);

describe('ThreadView', () => {
  it('ThreadView renders nested child threads', () => {
    const unit = makeUnit();
    const answer = assistant('m1', 'Because of latency.\n\nAnd cost.');
    const parent = makeThread('t1', anchorOn(unit), {
      messages: [{ id: 'q1', role: 'user', content: 'Why not SSO?', createdAt: '' }, answer],
    });
    const childAnchor = {
      sourceId: 'msg:m1', blockId: answer.blocks![1].id, quote: 'And cost.', headingPath: [], startLine: 3, endLine: 3,
    };
    const answer2 = assistant('m2', 'Roughly ten dollars.');
    const child = makeThread('t2', childAnchor, {
      parentThreadId: 't1',
      messages: [{ id: 'q2', role: 'user', content: 'How much cost?', createdAt: '' }, answer2],
    });
    const grandchild = makeThread(
      't3',
      { sourceId: 'msg:m2', blockId: answer2.blocks![0].id, quote: 'Roughly ten dollars.', headingPath: [], startLine: 1, endLine: 1 },
      {
        parentThreadId: 't2',
        status: 'draft',
        sessionId: null,
        messages: [{ id: 'q3', role: 'user', content: 'Per month?', createdAt: '' }],
      },
    );
    unit.threads = [parent, child, grandchild];
    renderInUnit(<ThreadView thread={parent} />, unit);
    expect(screen.getByText('Why not SSO?', { selector: '.msg-user-text' })).toBeTruthy();
    expect(screen.getByText('Because of latency.')).toBeTruthy();
    expect(screen.getByText('How much cost?', { selector: '.msg-user-text' })).toBeTruthy();
    expect(screen.getByText('Roughly ten dollars.')).toBeTruthy();
    expect(screen.getByText('Per month?', { selector: '.msg-user-text' })).toBeTruthy();
    expect(screen.getByText('Draft')).toBeTruthy();
    expect(screen.getAllByText('Answered')).toHaveLength(2);
  });

  it('an answered thread offers only a follow-up', () => {
    const unit = makeUnit();
    const t = makeThread('t1', anchorOn(unit));
    unit.threads = [t];
    renderInUnit(<ThreadView thread={t} />, unit);
    expect(screen.getByRole('button', { name: 'Follow up' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '結束此串' })).toBeNull();
  });

  it('a leftover draft can be sent or deleted', () => {
    const unit = makeUnit();
    const t = makeThread('t1', anchorOn(unit), { status: 'draft', sessionId: null });
    unit.threads = [t];
    const actions = fakeActions();
    renderInUnit(<ThreadView thread={t} />, unit, actions);
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    expect(actions.sendThread).toHaveBeenCalledWith('t1');
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(actions.deleteThread).toHaveBeenCalledWith('t1');
  });

  it('nothing can be changed once the turn is no longer open, and its threads start folded', () => {
    const unit = makeUnit();
    const t = makeThread('t1', anchorOn(unit));
    unit.threads = [t];
    const actions = fakeActions();
    const { rerender } = renderInUnit(<ThreadView thread={t} />, unit, actions);
    expect(screen.getByRole('button', { name: 'Follow up' })).toBeTruthy();
    rerender(
      <UnitProvider unit={{ ...unit, status: 'stale' }} actions={actions}>
        <ThreadView thread={t} />
      </UnitProvider>,
    );
    expect(screen.getByText('Question t1?', { selector: '.msg-user-text' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Follow up' })).toBeNull();
    cleanup();
    renderInUnit(<ThreadView thread={t} />, { ...unit, status: 'stale' }, actions);
    expect(document.querySelector('.thread-toggle')!.getAttribute('aria-expanded')).toBe('false');
  });

  it('an answered thread starts open, offers a follow-up and has no conclusion', () => {
    const unit = makeUnit();
    const t = makeThread('t1', anchorOn(unit), { messages: [{ id: 'q', role: 'user', content: 'Question t1?', createdAt: '' }, assistant('a1', 'Because.')] });
    unit.threads = [t];
    renderInUnit(<ThreadView thread={t} />, unit);
    expect(screen.getByText('Answered')).toBeTruthy();
    expect(document.querySelector('.thread-toggle')!.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: 'Follow up' })).toBeTruthy();
    expect(document.querySelector('.thread-conclusion')).toBeNull();
    expect(screen.queryByText('Concluded')).toBeNull();
    expect(screen.queryByText(/Conclusion/)).toBeNull();
  });

  it('an expired thread starts folded', () => {
    const unit = makeUnit();
    const t = makeThread('t1', anchorOn(unit), { status: 'expired' });
    unit.threads = [t];
    renderInUnit(<ThreadView thread={t} />, unit);
    const toggle = document.querySelector<HTMLButtonElement>('.thread-toggle')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    fireEvent.click(toggle);
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
  });

  it('shows the error with a retry button', () => {
    const unit = makeUnit();
    const t = makeThread('t1', anchorOn(unit), { status: 'error', error: 'boom' });
    unit.threads = [t];
    renderInUnit(<ThreadView thread={t} />, unit);
    expect(screen.getByText('Error')).toBeTruthy();
    expect(screen.getByText(/boom/)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
  });

  describe('thread head', () => {
    const toggle = () => document.querySelector<HTMLButtonElement>('.thread-toggle')!;
    const parts = () => [...toggle().children].map((c) => (c.tagName.toLowerCase() === 'svg' ? 'icon' : c.className));

    it('is one button with the state, the question and the message count, open or folded', () => {
      const unit = makeUnit();
      const t = makeThread('t1', anchorOn(unit), {
        messages: [{ id: 'q1', role: 'user', content: '## Why not SSO?\nsecond line', createdAt: '' }, assistant('m1', 'Latency.')],
      });
      unit.threads = [t];
      renderInUnit(<ThreadView thread={t} />, unit);
      expect(document.querySelectorAll('.thread-head button')).toHaveLength(1);
      expect(toggle().getAttribute('aria-expanded')).toBe('true');
      expect(parts()).toEqual(['icon', 'status-pill status-awaiting', 'thread-summary', 'thread-count']);
      expect(toggle().querySelector('.thread-summary')!.textContent).toBe('Why not SSO?');
      expect(toggle().querySelector('.thread-count')!.textContent).toBe('2 messages');
      fireEvent.click(toggle());
      expect(toggle().getAttribute('aria-expanded')).toBe('false');
      expect(toggle().querySelector('.thread-summary')!.textContent).toBe('Why not SSO?');
      expect(document.querySelector('.thread-body')).toBeNull();
    });

    it('cuts a long question at 80 characters', () => {
      const unit = makeUnit();
      const t = makeThread('t1', anchorOn(unit), { messages: [{ id: 'q1', role: 'user', content: 'x'.repeat(200), createdAt: '' }] });
      unit.threads = [t];
      renderInUnit(<ThreadView thread={t} />, unit);
      expect(toggle().querySelector('.thread-summary')!.textContent).toBe(`${'x'.repeat(80)}…`);
    });

    it('still shows the state and the count when the question is blank', () => {
      const unit = makeUnit();
      const t = makeThread('t1', anchorOn(unit), { status: 'draft', sessionId: null, messages: [{ id: 'q1', role: 'user', content: '  \n ', createdAt: '' }] });
      unit.threads = [t];
      renderInUnit(<ThreadView thread={t} />, unit);
      expect(parts()).toEqual(['icon', 'status-pill status-draft', 'thread-count']);
      expect(toggle().querySelector('.thread-count')!.textContent).toBe('1 message');
    });
  });

  describe('reveal animation', () => {
    const expandButton = () => document.querySelector<HTMLButtonElement>('.thread-toggle')!;
    const collapseButton = () => document.querySelector<HTMLButtonElement>('.thread-toggle')!;
    const body = () => document.querySelector('.thread-body');

    it('does not animate a thread that is open on first render', () => {
      const unit = makeUnit();
      const t = makeThread('t1', anchorOn(unit), { status: 'awaiting' });
      unit.threads = [t];
      renderInUnit(<ThreadView thread={t} />, unit);
      expect(body()).not.toBeNull();
      expect(body()!.classList.contains('thread-reveal')).toBe(false);
    });

    it('animates the body when the reader expands it', () => {
      const unit = makeUnit();
      const t = makeThread('t1', anchorOn(unit), { status: 'awaiting' });
      unit.threads = [t];
      renderInUnit(<ThreadView thread={t} />, unit);
      fireEvent.click(collapseButton());
      expect(body()).toBeNull();
      fireEvent.click(expandButton());
      expect(body()!.classList.contains('thread-reveal')).toBe(true);
    });

    const withReveal = (unit: ReturnType<typeof makeUnit>, t: ReturnType<typeof makeThread>, seq: number | null) => (
      <UnitProvider unit={unit} actions={actions}>
        <RevealContext.Provider value={seq === null ? null : { threadIds: new Set([t.id]), seq }}>
          <ThreadView thread={t} />
        </RevealContext.Provider>
      </UnitProvider>
    );
    const actions = fakeActions();

    it('does not animate a thread opened by a notification', () => {
      const unit = makeUnit();
      const t = makeThread('t1', anchorOn(unit), { status: 'expired' });
      unit.threads = [t];
      const view = render(withReveal(unit, t, null));
      expect(body()).toBeNull();
      view.rerender(withReveal(unit, t, 1));
      expect(body()).not.toBeNull();
      expect(body()!.classList.contains('thread-reveal')).toBe(false);
    });

    it('does not animate when a notification reopens a thread the reader had expanded and collapsed', () => {
      const unit = makeUnit();
      const t = makeThread('t1', anchorOn(unit), { status: 'expired' });
      unit.threads = [t];
      const view = render(withReveal(unit, t, null));
      fireEvent.click(expandButton());
      expect(body()!.classList.contains('thread-reveal')).toBe(true);
      fireEvent.click(collapseButton());
      expect(body()).toBeNull();
      view.rerender(withReveal(unit, t, 1));
      expect(body()).not.toBeNull();
      expect(body()!.classList.contains('thread-reveal')).toBe(false);
    });
  });
});

describe('ThreadView tour target', () => {
  it('marks a thread of the open turn', () => {
    const unit = makeUnit();
    const t = makeThread('t1', anchorOn(unit));
    unit.threads = [t];
    const { container } = renderInUnit(<ThreadView thread={t} />, unit);
    expect(container.querySelector('[data-tour="thread"]')).not.toBeNull();
  });

  it('does not mark a thread of an older, read-only turn', () => {
    const unit = makeUnit({ status: 'stale' });
    const t = makeThread('t1', anchorOn(unit));
    unit.threads = [t];
    const { container } = renderInUnit(<ThreadView thread={t} />, unit);
    expect(container.querySelector('[data-tour="thread"]')).toBeNull();
  });
});
