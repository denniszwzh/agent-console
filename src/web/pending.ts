import type { Anchor, Message, ReviewUnit, Thread } from '../shared/types.js';

/**
 * Optimistic changes: what the panel shows the moment the user acts, before the server has answered.
 * Each one lives only while its request is in flight; the server's reply (or the next load) replaces it.
 */
export type PendingOp =
  | {
      kind: 'ask';
      key: string;
      sessionId: string;
      unitId: string;
      /** The thread as shown until the server names the real one. */
      thread: Thread;
      /** Thread ids the unit had when asked; a new thread matching this one means the server already has it. */
      knownIds: ReadonlySet<string>;
    }
  | {
      kind: 'followUp';
      key: string;
      sessionId: string;
      threadId: string;
      message: Message;
      /** Message count when sent; once the server's thread has more, it already holds this one. */
      baseCount: number;
    }
  | {
      /** Send or retry: the thread starts answering. */
      kind: 'answering';
      key: string;
      sessionId: string;
      threadId: string;
    };

let counter = 0;

/** A key no server id can collide with. */
export function pendingKey(): string {
  counter += 1;
  return `pending-${Date.now().toString(36)}-${counter}`;
}

export function isPendingId(id: string): boolean {
  return id.startsWith('pending-');
}

/** The thread to show for a question that was just asked. */
export function optimisticThread(unit: ReviewUnit, anchor: Anchor, question: string, parentThreadId?: string): Thread {
  const id = pendingKey();
  const parent = parentThreadId ? unit.threads.find((t) => t.id === parentThreadId) : undefined;
  return {
    id,
    unitId: unit.id,
    parentThreadId: parentThreadId ?? null,
    anchor,
    forkFromSessionId: parent?.sessionId ?? unit.sessionId,
    sessionId: null,
    status: 'answering',
    messages: [userMessage(question)],
    conclusion: null,
    noConclusion: false,
  };
}

export function userMessage(content: string): Message {
  return { id: pendingKey(), role: 'user', content, createdAt: new Date().toISOString() };
}

function sameAsk(t: Thread, op: Extract<PendingOp, { kind: 'ask' }>): boolean {
  const a = t.anchor;
  const b = op.thread.anchor;
  return (
    !op.knownIds.has(t.id) &&
    a.sourceId === b.sourceId &&
    a.blockId === b.blockId &&
    (t.parentThreadId ?? null) === op.thread.parentThreadId &&
    t.messages[0]?.content === op.thread.messages[0].content
  );
}

/** The thread answering again: as the server sets it when a question is sent, followed up or retried. */
function answering(t: Thread): Thread {
  const { error: _error, ...rest } = t;
  return { ...rest, status: 'answering' };
}

function applyToThread(t: Thread, ops: PendingOp[]): Thread {
  let out = t;
  for (const op of ops) {
    if (op.kind === 'ask' || op.threadId !== t.id) continue;
    if (op.kind === 'followUp' && out.messages.length <= op.baseCount) {
      out = { ...answering(out), messages: [...out.messages, op.message], conclusion: null, noConclusion: false };
    } else if (op.kind === 'answering' && out.status !== 'answering') {
      out = answering(out);
    }
  }
  return out;
}

/**
 * Threads that are concluded go back to awaiting from `threadId` up through its ancestors, as the server
 * does when a thread under them starts answering (its conclusion has to be written again).
 */
function reopenChain(threads: Thread[], threadId: string | null): Thread[] {
  const byId = new Map(threads.map((t) => [t.id, t]));
  const visited = new Set<string>();
  const reopen = new Set<string>();
  for (let id = threadId; id && !visited.has(id); ) {
    visited.add(id);
    const t = byId.get(id);
    if (!t) break;
    if (t.status === 'resolved') reopen.add(id);
    id = t.parentThreadId;
  }
  if (reopen.size === 0) return threads;
  return threads.map((t) => (reopen.has(t.id) ? { ...t, status: 'awaiting', conclusion: null, noConclusion: false } : t));
}

/**
 * The units with every pending change of their session applied. Units (and the list) that no change
 * touches keep their identity, so their views are not re-rendered.
 */
export function applyPending(units: ReviewUnit[], ops: PendingOp[]): ReviewUnit[] {
  if (ops.length === 0) return units;
  let changed = false;
  const next = units.map((unit) => {
    let threads = unit.threads;
    let touched = false;
    const mapped = threads.map((t) => {
      const n = applyToThread(t, ops);
      if (n !== t) touched = true;
      return n;
    });
    if (touched) threads = mapped;
    for (const op of ops) {
      if (op.kind !== 'ask' || op.unitId !== unit.id) continue;
      if (threads.some((t) => sameAsk(t, op))) continue;
      threads = [...threads, op.thread];
      touched = true;
    }
    // Whatever starts answering here reopens the concluded threads above it.
    for (const op of ops) {
      const start =
        op.kind === 'ask'
          ? op.unitId === unit.id
            ? op.thread.parentThreadId
            : null
          : (threads.find((t) => t.id === op.threadId)?.parentThreadId ?? null);
      const reopened = reopenChain(threads, start);
      if (reopened !== threads) {
        threads = reopened;
        touched = true;
      }
    }
    if (!touched) return unit;
    changed = true;
    return { ...unit, threads };
  });
  return changed ? next : units;
}

/** The units with one thread as the server returned it (added, or replacing the old copy). */
export function upsertThread(units: ReviewUnit[], thread: Thread): ReviewUnit[] {
  let changed = false;
  const next = units.map((unit) => {
    if (unit.id !== thread.unitId) return unit;
    changed = true;
    const at = unit.threads.findIndex((t) => t.id === thread.id);
    const threads = at === -1 ? [...unit.threads, thread] : unit.threads.map((t, i) => (i === at ? thread : t));
    return { ...unit, threads: thread.status === 'answering' ? reopenChain(threads, thread.parentThreadId) : threads };
  });
  return changed ? next : units;
}
