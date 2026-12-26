// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { splitBlocks } from '../../src/shared/blocks.js';
import { OpenFileLinkContext } from '../../src/web/file-link-context.js';
import { BlockView } from '../../src/web/components/BlockView.js';
import { ICON_PATHS } from '../../src/web/components/Icon.js';
import { TurnView } from '../../src/web/components/TurnView.js';
import { anchorOn, fakeActions, makeThread, makeUnit, renderInUnit } from './fixtures.js';

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  cleanup();
});

/** Select `length` characters at the start of the element's first text node and release the mouse. */
function selectStartOf(el: HTMLElement, length: number) {
  const text = el.firstChild as Text;
  const range = document.createRange();
  range.setStart(text, 0);
  range.setEnd(text, length);
  const sel = window.getSelection()!;
  sel.removeAllRanges();
  sel.addRange(range);
  fireEvent.pointerUp(el);
}

describe('BlockView selection questions', () => {
  it('asks about the selected text with the composer focused', async () => {
    const unit = makeUnit();
    const actions = fakeActions();
    render(<TurnView unit={unit} actions={actions} latest turnNumber={1} onOpenFile={() => {}} />);
    selectStartOf(screen.getByText('First paragraph.'), 5);
    fireEvent.click(screen.getByTitle('Ask about the selected text'));
    const textarea = screen.getByPlaceholderText('Ask about this passage…');
    expect(document.activeElement).toBe(textarea);
    fireEvent.change(textarea, { target: { value: 'Why first?' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    });
    const block = unit.reply.blocks[1];
    expect(actions.addThread).toHaveBeenCalledWith(
      { sourceId: 'reply-1', blockId: block.id, quote: 'First', headingPath: ['Plan'], startLine: block.startLine, endLine: block.endLine },
      'Why first?',
      undefined,
    );
  });

  it('hides the selection button once the selection collapses', () => {
    render(<TurnView unit={makeUnit()} actions={fakeActions()} latest turnNumber={1} onOpenFile={() => {}} />);
    selectStartOf(screen.getByText('First paragraph.'), 5);
    expect(screen.queryByTitle('Ask about the selected text')).not.toBeNull();
    act(() => {
      window.getSelection()!.removeAllRanges();
      document.dispatchEvent(new Event('selectionchange'));
    });
    expect(screen.queryByTitle('Ask about the selected text')).toBeNull();
  });

  it('requests local images together with the source that references them', () => {
    const content = 'See ![flow](img/flow.png)';
    const unit = makeUnit({ reply: { id: 'reply-1', kind: 'reply', content, blocks: splitBlocks(content, 'markdown') } });
    const { container } = render(<TurnView unit={unit} actions={fakeActions()} latest turnNumber={1} onOpenFile={() => {}} />);
    expect(container.querySelector('img')?.getAttribute('src')).toBe(
      '/api/units/unit-1/image?source=reply-1&path=img%2Fflow.png',
    );
  });

  it('numbers each ordered list item by its position in the list', () => {
    const content = '1. one\n1. two\n1. three';
    const unit = makeUnit({ reply: { id: 'reply-1', kind: 'reply', content, blocks: splitBlocks(content, 'markdown') } });
    const { container } = render(<TurnView unit={unit} actions={fakeActions()} latest turnNumber={1} onOpenFile={() => {}} />);
    const lists = [...container.querySelectorAll('ol')];
    expect(lists.map((ol) => ol.getAttribute('start') ?? '1')).toEqual(['1', '2', '3']);
    expect(lists.map((ol) => ol.textContent?.trim())).toEqual(['one', 'two', 'three']);
  });

  it('BlockView passes unit id and source id', () => {
    const content = 'See [a](src/a.ts:42)';
    const unit = makeUnit({ reply: { id: 'reply-1', kind: 'reply', content, blocks: splitBlocks(content, 'markdown') } });
    const open = vi.fn();
    const { container } = render(
      <OpenFileLinkContext.Provider value={open}>
        <TurnView unit={unit} actions={fakeActions()} latest turnNumber={1} onOpenFile={() => {}} />
      </OpenFileLinkContext.Provider>,
    );
    fireEvent.click(container.querySelector('button.file-link')!);
    expect(open).toHaveBeenCalledWith({
      unitId: unit.id,
      sourceId: 'reply-1',
      href: 'src/a.ts:42',
      ref: { path: 'src/a.ts', line: 42 },
    });
  });
});

describe('BlockView ask entry', () => {
  const show = (threads = 0) => {
    const unit = makeUnit();
    unit.threads = Array.from({ length: threads }, (_, i) => makeThread(`t${i + 1}`, anchorOn(unit)));
    renderInUnit(<BlockView block={unit.reply.blocks[1]} sourceId={unit.reply.id} />, unit);
  };

  it('offers an icon button named for the paragraph', () => {
    show();
    const ask = screen.getByRole('button', { name: 'Ask about this paragraph' });
    expect(ask.classList.contains('ask-btn')).toBe(true);
    expect(ask.classList.contains('has-threads')).toBe(false);
    expect(ask.querySelector('path')!.getAttribute('d')).toBe(ICON_PATHS['message-plus']);
    expect(ask.textContent).toBe('');
  });

  it('shows how many threads the block has and still asks another question', () => {
    show(2);
    const ask = screen.getByRole('button', { name: '2 threads; ask another question' });
    expect(ask.classList.contains('has-threads')).toBe(true);
    expect(ask.querySelector('path')!.getAttribute('d')).toBe(ICON_PATHS.message);
    expect(ask.querySelector('.ask-count')!.textContent).toBe('2');
    fireEvent.click(ask);
    expect(screen.getByPlaceholderText('Ask about this passage…')).toBeTruthy();
  });

  it('says "1 thread" for a single one', () => {
    show(1);
    expect(screen.getByRole('button', { name: '1 thread; ask another question' })).toBeTruthy();
  });

  // Pin: passes before and after this task.
  it('has no ask button on a read-only turn', () => {
    const unit = makeUnit({ status: 'stale' });
    renderInUnit(<BlockView block={unit.reply.blocks[1]} sourceId={unit.reply.id} />, unit);
    expect(document.querySelector('.ask-btn')).toBeNull();
  });

  it('on an expired turn, an answer of a thread with a fork session can still take a child question (issue #48)', () => {
    const unit = makeUnit({ status: 'stale' });
    const block = splitBlocks('Because of latency.', 'markdown')[0];
    unit.threads = [makeThread('t1', anchorOn(unit))];
    const actions = fakeActions();
    renderInUnit(<BlockView block={block} sourceId="msg:m1" parentThreadId="t1" />, unit, actions);
    selectStartOf(screen.getByText('Because of latency.'), 7);
    expect(screen.queryByTitle('Ask about the selected text')).not.toBeNull();
    expect(document.querySelector('.ask-btn')).not.toBeNull();
  });

  it('on an expired turn, an answer of a thread without a fork session takes no question', () => {
    const unit = makeUnit({ status: 'stale' });
    const block = splitBlocks('Because of latency.', 'markdown')[0];
    unit.threads = [makeThread('t1', anchorOn(unit), { status: 'expired', sessionId: null })];
    renderInUnit(<BlockView block={block} sourceId="msg:m1" parentThreadId="t1" />, unit);
    selectStartOf(screen.getByText('Because of latency.'), 7);
    expect(screen.queryByTitle('Ask about the selected text')).toBeNull();
    expect(document.querySelector('.ask-btn')).toBeNull();
  });

  it('on an expired turn, the main reply takes no question from a selection', () => {
    const unit = makeUnit({ status: 'stale' });
    renderInUnit(<BlockView block={unit.reply.blocks[1]} sourceId={unit.reply.id} />, unit);
    selectStartOf(screen.getByText('First paragraph.'), 5);
    expect(screen.queryByTitle('Ask about the selected text')).toBeNull();
  });
});
