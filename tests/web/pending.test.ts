import { describe, expect, it } from 'vitest';
import { applyPending, isPendingId, optimisticThread, upsertThread, userMessage, type PendingOp } from '../../src/web/pending.js';
import { anchorOn, assistant, makeThread, makeUnit } from './fixtures.js';

function askOp(unit = makeUnit(), question = 'Why?'): Extract<PendingOp, { kind: 'ask' }> {
  const thread = optimisticThread(unit, anchorOn(unit), question);
  return { kind: 'ask', key: thread.id, sessionId: unit.sessionId, unitId: unit.id, thread, knownIds: new Set(unit.threads.map((t) => t.id)) };
}

describe('optimisticThread', () => {
  it('is answering with the question as its only message', () => {
    const unit = makeUnit();
    const t = optimisticThread(unit, anchorOn(unit), 'Why?');
    expect(isPendingId(t.id)).toBe(true);
    expect(t.status).toBe('answering');
    expect(t.messages.map((m) => [m.role, m.content])).toEqual([['user', 'Why?']]);
    expect(t.unitId).toBe(unit.id);
    expect(t.parentThreadId).toBeNull();
  });

  it('forks from the parent thread when asked inside an answer', () => {
    const unit = makeUnit();
    unit.threads = [makeThread('t1', anchorOn(unit), { sessionId: 'fork-t1' })];
    const t = optimisticThread(unit, anchorOn(unit), 'Why?', 't1');
    expect(t.parentThreadId).toBe('t1');
    expect(t.forkFromSessionId).toBe('fork-t1');
  });
});

describe('applyPending', () => {
  it('returns the same list when nothing is pending', () => {
    const units = [makeUnit()];
    expect(applyPending(units, [])).toBe(units);
  });

  it('adds an asked question to its unit and leaves other units alone', () => {
    const unit = makeUnit();
    const other = makeUnit({ id: 'unit-2' });
    const op = askOp(unit);
    const out = applyPending([unit, other], [op]);
    expect(out[0].threads).toEqual([op.thread]);
    expect(out[1]).toBe(other);
  });

  it('drops the stand-in once the server already lists the new thread', () => {
    const unit = makeUnit();
    const op = askOp(unit);
    const real = makeThread('real', anchorOn(unit), { status: 'answering', messages: [userMessage('Why?')] });
    const loaded = { ...unit, threads: [real] };
    const out = applyPending([loaded], [op]);
    expect(out[0].threads.map((t) => t.id)).toEqual(['real']);
  });

  it('keeps the stand-in when an older thread asks the same thing', () => {
    const unit = makeUnit();
    unit.threads = [makeThread('old', anchorOn(unit), { messages: [userMessage('Why?')] })];
    const op = askOp(unit);
    const out = applyPending([unit], [op]);
    expect(out[0].threads.map((t) => t.id)).toEqual(['old', op.thread.id]);
  });

  it('appends a follow-up and marks the thread answering', () => {
    const unit = makeUnit();
    const t = makeThread('t1', anchorOn(unit), {
      status: 'awaiting',
      messages: [userMessage('Why?'), assistant('a1', 'Because.')],
    });
    unit.threads = [t];
    const message = userMessage('And then?');
    const op: PendingOp = { kind: 'followUp', key: 'k', sessionId: unit.sessionId, threadId: 't1', message, baseCount: 2 };
    const shown = applyPending([unit], [op])[0].threads[0];
    expect(shown.status).toBe('answering');
    expect(shown.messages.at(-1)).toBe(message);
  });

  it('does not repeat a follow-up the server already holds', () => {
    const unit = makeUnit();
    const t = makeThread('t1', anchorOn(unit), {
      status: 'answering',
      messages: [userMessage('Why?'), assistant('a1', 'Because.'), userMessage('And then?')],
    });
    unit.threads = [t];
    const op: PendingOp = { kind: 'followUp', key: 'k', sessionId: unit.sessionId, threadId: 't1', message: userMessage('And then?'), baseCount: 2 };
    const out = applyPending([unit], [op]);
    expect(out[0]).toBe(unit);
  });

  it('marks a retried thread answering and clears its error', () => {
    const unit = makeUnit();
    unit.threads = [makeThread('t1', anchorOn(unit), { status: 'error', error: 'boom' })];
    const op: PendingOp = { kind: 'answering', key: 'k', sessionId: unit.sessionId, threadId: 't1' };
    const shown = applyPending([unit], [op])[0].threads[0];
    expect(shown.status).toBe('answering');
    expect(shown.error).toBeUndefined();
  });
});

describe('upsertThread', () => {
  it('adds a new thread to its unit', () => {
    const unit = makeUnit();
    const t = makeThread('t1', anchorOn(unit));
    expect(upsertThread([unit], t)[0].threads).toEqual([t]);
  });

  it('replaces the old copy in place', () => {
    const unit = makeUnit();
    const a = makeThread('a', anchorOn(unit));
    const b = makeThread('b', anchorOn(unit));
    unit.threads = [a, b];
    const a2 = { ...a, status: 'answering' as const };
    expect(upsertThread([unit], a2)[0].threads).toEqual([a2, b]);
  });

  it('leaves the list alone when the thread belongs to no listed unit', () => {
    const units = [makeUnit()];
    expect(upsertThread(units, makeThread('t', anchorOn(units[0]), { unitId: 'elsewhere' }))).toBe(units);
  });
});

describe('ancestors of a new answer', () => {
  it('a question inside an answer leaves that thread and its ancestors as they are', () => {
    const unit = makeUnit();
    const root = makeThread('root', anchorOn(unit));
    const mid = makeThread('mid', anchorOn(unit), { parentThreadId: 'root' });
    const other = makeThread('other', anchorOn(unit));
    unit.threads = [root, mid, other];
    const thread = optimisticThread(unit, anchorOn(unit), 'Deeper?', 'mid');
    const op: PendingOp = { kind: 'ask', key: thread.id, sessionId: unit.sessionId, unitId: unit.id, thread, knownIds: new Set(['root', 'mid', 'other']) };
    const out = applyPending([unit], [op])[0].threads;
    expect(out.slice(0, 3)).toEqual([root, mid, other]);
    for (const [i, t] of [root, mid, other].entries()) expect(out[i]).toBe(t);
    expect(out[3]).toBe(thread);
  });

  it('a follow-up on a child leaves its parent as it is', () => {
    const unit = makeUnit();
    const parent = makeThread('p', anchorOn(unit));
    unit.threads = [parent, makeThread('c', anchorOn(unit), { parentThreadId: 'p', messages: [userMessage('Why?'), assistant('a1', 'Because.')] })];
    const op: PendingOp = { kind: 'followUp', key: 'k', sessionId: unit.sessionId, threadId: 'c', message: userMessage('More?'), baseCount: 2 };
    const out = applyPending([unit], [op])[0].threads;
    expect(out[0]).toBe(parent);
    expect(out[1].status).toBe('answering');
  });

  it('the server copy of an answering child leaves its parent as it is', () => {
    const unit = makeUnit();
    const parent = makeThread('p', anchorOn(unit));
    unit.threads = [parent];
    const child = makeThread('c', anchorOn(unit), { parentThreadId: 'p', status: 'answering' });
    const threads = upsertThread([unit], child)[0].threads;
    expect(threads[0]).toBe(parent);
    expect(threads[1]).toBe(child);
  });
});
