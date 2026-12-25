import { describe, expect, it } from 'vitest';
import type { Message, ReviewUnit, Source } from '../../src/shared/types.js';
import { askedFileIds, orderTabs, sourceStats, type OrderItem } from '../../src/web/tab-order.js';
import { anchorOn, makeThread, makeUnit } from './fixtures.js';

const file = (id: string): Source => ({ id, kind: 'file', path: `${id}.ts`, content: 'x', blocks: [] });
const question = (id: string, createdAt: string): Message => ({ id, role: 'user', content: 'Why?', createdAt });
const answer = (id: string, createdAt: string): Message => ({ id, role: 'assistant', content: 'Because.', createdAt });

function unitWith(): ReviewUnit {
  const unit = makeUnit({ files: [file('f1'), file('f2'), file('f3')] });
  return unit;
}
const on = (unit: ReviewUnit, sourceId: string) => ({ ...anchorOn(unit), sourceId });

describe('sourceStats', () => {
  it('counts awaiting as answered and answering separately, including threads nested on answers', () => {
    const unit = unitWith();
    unit.threads = [
      makeThread('a', on(unit, 'f1'), { status: 'awaiting', messages: [question('a-q', '2026-12-01T00:00:00Z'), answer('a-a', '2026-12-01T00:01:00Z')] }),
      makeThread('b', on(unit, 'f1'), { status: 'answering', messages: [question('b-q', '2026-12-02T00:00:00Z')] }),
      makeThread('c', { ...on(unit, 'msg:a-a') }, { status: 'awaiting', parentThreadId: 'a', messages: [question('c-q', '2026-12-03T00:00:00Z')] }),
      makeThread('d', on(unit, 'f2'), { status: 'awaiting' }),
    ];
    expect(sourceStats(unit, 'f1')).toEqual({ answered: 2, answering: 1, lastAsked: Date.parse('2026-12-03T00:00:00Z') });
  });

  it('ignores drafts for lastAsked and for askedFileIds', () => {
    const unit = unitWith();
    unit.threads = [makeThread('a', on(unit, 'f2'), { status: 'draft', messages: [question('a-q', '2026-12-01T00:00:00Z')] })];
    expect(sourceStats(unit, 'f2').lastAsked).toBeNull();
    expect(askedFileIds(unit)).toEqual([]);
  });

  it('takes the newest user message, not answers', () => {
    const unit = unitWith();
    unit.threads = [makeThread('a', on(unit, 'f1'), { messages: [question('a-q', '2026-12-01T00:00:00Z'), answer('a-a', '2026-12-02T00:00:00Z')] })];
    expect(sourceStats(unit, 'f1').lastAsked).toBe(Date.parse('2026-12-01T00:00:00Z'));
  });

  it('invalid or empty createdAt gives no key but still counts as asked', () => {
    const unit = unitWith();
    unit.threads = [makeThread('a', on(unit, 'f3'), { messages: [question('a-q', '')] })];
    expect(sourceStats(unit, 'f3').lastAsked).toBeNull();
    expect(askedFileIds(unit)).toEqual(['f3']);
  });

  it('lists asked files in file order, not the reply', () => {
    const unit = unitWith();
    unit.threads = [makeThread('a', on(unit, 'f3')), makeThread('b', anchorOn(unit)), makeThread('c', on(unit, 'f1'), { status: 'error' })];
    expect(askedFileIds(unit)).toEqual(['f1', 'f3']);
  });

  it('answers do not reorder', () => {
    const unit = unitWith();
    const asked = question('a-q', '2026-12-01T00:00:00Z');
    unit.threads = [makeThread('a', on(unit, 'f1'), { status: 'answering', messages: [asked] })];
    const before = sourceStats(unit, 'f1').lastAsked;
    unit.threads = [makeThread('a', on(unit, 'f1'), { status: 'awaiting', messages: [asked, answer('a-a', '2026-12-05T00:00:00Z')] })];
    expect(sourceStats(unit, 'f1').lastAsked).toBe(before);
  });
});

describe('orderTabs', () => {
  it('orders keyed tabs newest first, then latest, temp and previews in input order', () => {
    const items: (OrderItem & { id: string })[] = [
      { id: 'a', group: 'latest', lastAsked: null },
      { id: 'b', group: 'latest', lastAsked: 100 },
      { id: 'c', group: 'temp', lastAsked: null },
      { id: 'd', group: 'temp', lastAsked: 200 },
      { id: 'e', group: 'preview', lastAsked: null },
      { id: 'f', group: 'latest', lastAsked: null },
    ];
    expect(orderTabs(items).map((t) => t.id)).toEqual(['d', 'b', 'a', 'f', 'c', 'e']);
  });

  it('keeps input order between tabs asked at the same time', () => {
    const items = [
      { id: 'x', group: 'temp' as const, lastAsked: 5 },
      { id: 'y', group: 'latest' as const, lastAsked: 5 },
    ];
    expect(orderTabs(items).map((t) => t.id)).toEqual(['x', 'y']);
  });
});
