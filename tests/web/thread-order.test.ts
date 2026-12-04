import { describe, expect, it } from 'vitest';
import { threadsInReadingOrder } from '../../src/web/thread-order.js';
import { anchorOn, assistant, makeThread, makeUnit } from './fixtures.js';

const ids = (unit: Parameters<typeof threadsInReadingOrder>[0]) => threadsInReadingOrder(unit).map((t) => t.id);

describe('threadsInReadingOrder', () => {
  it('orders by block position, not by when the threads were made', () => {
    const unit = makeUnit();
    unit.threads = [makeThread('low', anchorOn(unit, 2)), makeThread('high', anchorOn(unit, 1)), makeThread('low2', anchorOn(unit, 2))];
    expect(ids(unit)).toEqual(['high', 'low', 'low2']);
  });

  it('puts the reply before the files, and the files in tab order', () => {
    const unit = makeUnit({
      files: [
        { id: 'f1', kind: 'file', path: 'a.ts', content: 'a', blocks: [{ id: 'b1', kind: 'text', text: 'a', startLine: 1, endLine: 1, headingPath: [] }] },
        { id: 'f2', kind: 'file', path: 'b.ts', content: 'b', blocks: [{ id: 'b1', kind: 'text', text: 'b', startLine: 1, endLine: 1, headingPath: [] }] },
      ],
    });
    const on = (sourceId: string) => ({ ...anchorOn(unit), sourceId, blockId: 'b1' });
    unit.threads = [makeThread('second-file', on('f2')), makeThread('first-file', on('f1')), makeThread('reply', anchorOn(unit))];
    expect(ids(unit)).toEqual(['reply', 'first-file', 'second-file']);
  });

  it('puts a thread on an answer right after the thread it hangs under', () => {
    const unit = makeUnit();
    const answer = assistant('m1', 'One.\n\nTwo.');
    const parent = makeThread('parent', anchorOn(unit, 1), { messages: [{ id: 'q', role: 'user', content: 'Q?', createdAt: '' }, answer] });
    const child = makeThread('child', { ...anchorOn(unit), sourceId: 'msg:m1', blockId: answer.blocks![1].id }, { parentThreadId: 'parent' });
    unit.threads = [child, makeThread('later', anchorOn(unit, 2)), parent];
    expect(ids(unit)).toEqual(['parent', 'child', 'later']);
  });

  it('puts threads whose block or parent is gone last, and loses none', () => {
    const unit = makeUnit();
    const lostBlock = makeThread('lost-block', { ...anchorOn(unit), blockId: 'gone' });
    const lostParent = makeThread('lost-parent', { ...anchorOn(unit), sourceId: 'msg:gone' }, { parentThreadId: 'nobody' });
    unit.threads = [lostParent, lostBlock, makeThread('kept', anchorOn(unit))];
    expect(ids(unit)).toEqual(['kept', 'lost-parent', 'lost-block']);
  });

  it('returns each thread once when two threads name each other as parent', () => {
    const unit = makeUnit();
    const a = makeThread('a', { ...anchorOn(unit), sourceId: 'msg:x' }, { parentThreadId: 'b' });
    const b = makeThread('b', { ...anchorOn(unit), sourceId: 'msg:y' }, { parentThreadId: 'a' });
    unit.threads = [a, makeThread('kept', anchorOn(unit)), b];
    const order = ids(unit);
    expect(order[0]).toBe('kept');
    expect([...order].sort()).toEqual(['a', 'b', 'kept']);
  });
});
