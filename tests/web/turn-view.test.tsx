// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { TurnView } from '../../src/web/components/TurnView.js';
import type { ReviewUnit, Source, TurnPrompt } from '../../src/shared/types.js';
import { anchorOn, fakeActions, makeThread, makeUnit } from './fixtures.js';

afterEach(cleanup);

const prompt = (text: string, over: Partial<TurnPrompt> = {}): TurnPrompt => ({ text, at: '2026-11-15T09:59:00.000Z', ...over });
const view = (unit: ReviewUnit, over: { latest?: boolean; onOpenFile?: (u: string, s: string) => void } = {}) =>
  render(<TurnView unit={unit} actions={fakeActions()} latest={over.latest ?? true} turnNumber={3} onOpenFile={over.onOpenFile ?? (() => {})} />);

describe('TurnView recovered', () => {
  const file = (id: string, over: Partial<Source> = {}): Source => ({ id, kind: 'file', path: `src/${id}.ts`, content: 'x\n', language: 'ts', blocks: [], ...over });
  const NOTE = 'File contents are as of the import, not as of this turn.';

  it('marks a recovered turn in the head', () => {
    const { container } = view(makeUnit({ origin: 'recovered' }));
    const mark = container.querySelector('.turn-head .recovered-badge')!;
    expect(mark.textContent).toBe('Recovered');
    expect(mark.getAttribute('title')).toBe('Finished while Agent Console was not running; added from the transcript at startup.');
  });
  it('has no mark on a normal turn', () => {
    const { container } = view(makeUnit());
    expect(container.querySelector('.recovered-badge')).toBeNull();
  });
  it('warns when a recovered turn has files that were read at import', () => {
    view(makeUnit({ origin: 'recovered', files: [file('a', { notCaptured: true, content: '' }), file('b')] }));
    expect(screen.getByText(NOTE)).toBeTruthy();
  });
  it('does not warn when no file was read, or the turn is not recovered', () => {
    const { unmount } = view(makeUnit({ origin: 'recovered', files: [file('a', { notCaptured: true, content: '' })] }));
    expect(screen.queryByText(NOTE)).toBeNull();
    unmount();
    view(makeUnit({ files: [file('b')] }));
    expect(screen.queryByText(NOTE)).toBeNull();
  });
});

describe('TurnView', () => {
  it('keeps the whole time in a tooltip, for when a narrow head cuts it', () => {
    const { container } = view(makeUnit());
    const time = container.querySelector('.turn-time')!;
    expect(time.textContent).not.toBe('');
    expect(time.getAttribute('title')).toBe(time.textContent);
  });
  it('shows the prompts before the reply', () => {
    const { container } = view(makeUnit({ prompts: [prompt('幫我寫計畫')] }));
    const section = container.querySelector('section.turn')!;
    expect(section.getAttribute('data-unit-id')).toBe('unit-1');
    const text = section.textContent!;
    expect(text).toContain('You');
    expect(text.indexOf('幫我寫計畫')).toBeLessThan(text.indexOf('First paragraph.'));
  });

  it('shows no prompt area without prompts', () => {
    const { container } = view(makeUnit({ prompts: [] }));
    expect(container.querySelector('.turn-prompts')).toBeNull();
  });

  it('shows the count of omitted earlier prompts', () => {
    view(makeUnit({ prompts: [prompt('a'), prompt('b')], promptsOmitted: 2 }));
    expect(screen.getByText('2 earlier prompts not shown')).toBeTruthy();
  });

  it('folds a long prompt', () => {
    const long = Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\n');
    const { container } = view(makeUnit({ prompts: [prompt(long)] }));
    expect(container.textContent).toContain('line 12');
    expect(container.textContent).not.toContain('line 20');
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    expect(container.textContent).toContain('line 20');
  });

  it('shows an old conclusion hand-back like any other prompt', () => {
    const text = 'Read the review conclusions in C:/x.md and apply them.';
    const { container } = view(makeUnit({ prompts: [prompt(text)] }));
    expect(container.textContent).toContain(text);
    expect(container.querySelector('.turn-prompt-delivery')).toBeNull();
    expect(screen.queryByRole('button', { name: /Review conclusions applied/ })).toBeNull();
  });

  it('old turn has no ask buttons and no stale banner', () => {
    const unit = makeUnit({ status: 'stale' });
    unit.threads = [makeThread('t1', anchorOn(unit), { status: 'expired' })];
    view(unit, { latest: false });
    expect(screen.queryAllByRole('button', { name: 'Ask about this paragraph' })).toHaveLength(0);
    expect(screen.queryByText('已過期：主對話已進入下一輪')).toBeNull();
    expect(screen.getAllByText('Expired').length).toBeGreaterThan(0);
  });

  it('open latest turn offers ask buttons', () => {
    const unit = makeUnit();
    view(unit);
    expect(screen.getAllByRole('button', { name: 'Ask about this paragraph' })).toHaveLength(unit.reply.blocks.length);
  });

  it('lists changed files and opens one', () => {
    const onOpenFile = vi.fn();
    const unit = makeUnit({ files: [{ id: 'f1', kind: 'file', path: 'src/x.ts', content: 'x', blocks: [] }] });
    view(unit, { onOpenFile });
    fireEvent.click(screen.getByRole('button', { name: 'x.ts' }));
    expect(onOpenFile).toHaveBeenCalledWith('unit-1', 'f1');
  });

  it('shows warnings inside the turn', () => {
    view(makeUnit({ warnings: [{ at: '2026-11-15T10:01:00.000Z', threadId: 't1', paths: ['src/a.ts'] }] }));
    expect(screen.getByText(/Files changed while a thread was running/)).toBeTruthy();
    expect(screen.getByText('src/a.ts')).toBeTruthy();
    const box = screen.getByText('Files changed while a thread was running').closest('.callout')!;
    expect(box.classList.contains('callout-warn')).toBe(true);
    expect(box.getAttribute('role')).toBe('status');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the add-file hint only on the latest open turn', () => {
    const scanNotice = { omitted: 3, incomplete: false };
    view(makeUnit({ scanNotice }));
    expect(screen.queryByText(/with Add file \(the \+ button above the conversation\)\./)).toBeTruthy();
    expect(screen.getByText(/3 more changed files/).closest('.callout')!.classList.contains('callout-info')).toBe(true);
    cleanup();
    view(makeUnit({ scanNotice, status: 'stale' }), { latest: false });
    expect(screen.queryByText(/3 more changed files/)).toBeTruthy();
    expect(screen.queryByText(/with Add file \(the \+ button above the conversation\)\./)).toBeNull();
  });

  it('heads the turn with its number, time, agent and state', () => {
    const { container } = view(makeUnit({ agent: 'codex' }));
    const head = container.querySelector('.turn-head')!;
    expect([...head.children].map((c) => c.className)).toEqual(['turn-number', 'turn-time', 'agent-badge agent-codex', 'status-pill turn-status turn-status-open']);
    expect(head.querySelector('.turn-number')!.textContent).toBe('Turn 3');
    expect(head.querySelector('.turn-time')!.textContent).not.toBe('');
    expect(head.querySelector('.status-pill')!.textContent).toBe('Active');
    expect(container.querySelectorAll('.agent-badge')).toHaveLength(1);
    expect(container.querySelector('.turn-divider')).toBeNull();
  });

  it.each([['open', 'Active', true], ['stale', 'Expired', false]] as const)('labels a %s turn %s', (status, label, latest) => {
    const { container } = view(makeUnit({ status }), { latest });
    const pill = container.querySelector('.turn-head .status-pill')!;
    expect(pill.textContent).toBe(label);
    expect(pill.classList.contains(`turn-status-${status}`)).toBe(true);
  });

  it('never says In review or Sent', () => {
    for (const status of ['open', 'stale'] as const) {
      const { container } = view(makeUnit({ status }), { latest: status === 'open' });
      const pill = container.querySelector('.turn-head .status-pill')!.textContent;
      expect(pill).not.toBe('In review');
      expect(pill).not.toBe('Sent');
      cleanup();
    }
  });
});

describe('TurnView tour target', () => {
  it('marks the reply of the latest open turn, pointing at its first block', async () => {
    const { findTarget } = await import('../../src/web/tour.js');
    const { container } = view(makeUnit(), { latest: true });
    expect(container.querySelectorAll('[data-tour="reply"]')).toHaveLength(1);
    expect(findTarget('reply')?.classList.contains('block')).toBe(true);
  });

  it('does not mark an older turn', () => {
    const { container } = view(makeUnit(), { latest: false });
    expect(container.querySelector('[data-tour="reply"]')).toBeNull();
  });

  it('does not mark a turn that can no longer be asked about', () => {
    const { container } = view(makeUnit({ status: 'stale' }), { latest: true });
    expect(container.querySelector('[data-tour="reply"]')).toBeNull();
  });
});
