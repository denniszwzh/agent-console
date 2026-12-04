import type { ReviewUnit, Thread } from '../shared/types.js';
import { firstLine } from './labels.js';

/** Something that finished while the panel was open: a main-session reply, or a thread's answer. */
export interface Completion {
  /** Stable per finished item: a later completion with the same key replaces the earlier card. */
  key: string;
  kind: 'reply' | 'thread';
  sessionId: string;
  unitId: string;
  threadId?: string;
  /** The thread run ended in an error instead of an answer. */
  failed?: boolean;
  /**
   * What finished, for showing it at most once: the reply's unit, or the thread's newest answer. Absent for a
   * failed run, so a retry that fails again is still reported.
   */
  once?: string;
  /** One line saying what finished (the prompt or the question). */
  text: string;
  /** When it was noticed (ms since epoch). */
  at: number;
}

/** Where a notification leads when clicked. */
export interface FocusTarget {
  unitId: string;
  threadId?: string;
  /** Increases on every request, so asking for the same place twice still moves there. */
  seq: number;
}

/** The newest user message of a thread (a follow-up, else the original question). */
function latestQuestion(thread: Thread): string {
  for (let i = thread.messages.length - 1; i >= 0; i--) {
    if (thread.messages[i].role === 'user') return thread.messages[i].content;
  }
  return '';
}

function latestAnswerId(thread: Thread): string | undefined {
  for (let i = thread.messages.length - 1; i >= 0; i--) {
    if (thread.messages[i].role === 'assistant') return thread.messages[i].id;
  }
  return undefined;
}

function replyText(unit: ReviewUnit): string {
  const prompts = unit.prompts?.filter((p) => !p.delivery) ?? [];
  const last = prompts[prompts.length - 1];
  if (last) return firstLine(last.text, 80);
  return firstLine(unit.reply.content, 80);
}

/**
 * What finished between two loads of one session's units. Nothing is reported for the first load
 * (`prev` undefined), nor for thread runs that are part of integrating conclusions.
 */
export function detectCompletions(prev: ReviewUnit[] | undefined, next: ReviewUnit[], now = Date.now()): Completion[] {
  if (!prev) return [];
  const before = new Map(prev.map((u) => [u.id, u]));
  const out: Completion[] = [];
  for (const unit of next) {
    const old = before.get(unit.id);
    if (!old) {
      out.push({ key: `reply:${unit.id}`, kind: 'reply', sessionId: unit.sessionId, unitId: unit.id, text: replyText(unit), at: now, once: `reply:${unit.id}` });
      continue;
    }
    // Conclusion runs reuse the 'answering' status; their results are not answers to read.
    if (old.integrating || unit.integrating) continue;
    const oldThreads = new Map(old.threads.map((t) => [t.id, t]));
    for (const t of unit.threads) {
      // Usually seen while answering; a run that ended within one refresh may have been seen only as a draft or not at all.
      const was = oldThreads.get(t.id)?.status;
      if (was !== undefined && was !== 'answering' && was !== 'draft') continue;
      if (t.status !== 'awaiting' && t.status !== 'error') continue;
      const answer = t.status === 'awaiting' ? latestAnswerId(t) : undefined;
      out.push({
        key: `thread:${t.id}`,
        kind: 'thread',
        sessionId: unit.sessionId,
        unitId: unit.id,
        threadId: t.id,
        failed: t.status === 'error' || undefined,
        text: firstLine(latestQuestion(t), 80),
        at: now,
        ...(answer ? { once: `answer:${t.id}:${answer}` } : {}),
      });
    }
  }
  return out;
}

/**
 * What to compare the next load against: that load's units, plus any earlier unit it lacks. The server skips
 * a unit file it cannot read at that moment; forgetting the unit would report it as a new reply once it is
 * listed again.
 */
export function mergeSeen(prev: ReviewUnit[] | undefined, next: ReviewUnit[]): ReviewUnit[] {
  if (!prev?.length) return next;
  const ids = new Set(next.map((u) => u.id));
  const missing = prev.filter((u) => !ids.has(u.id));
  return missing.length ? [...missing, ...next] : next;
}

/** Drops completions already shown once (their `once` is in `shown`), and records the rest there. */
export function unshown(found: Completion[], shown: Set<string>): Completion[] {
  return found.filter((c) => {
    if (!c.once) return true;
    if (shown.has(c.once)) return false;
    shown.add(c.once);
    return true;
  });
}

/** Adds new completions on top of the stack; one card per key, the newest version kept. */
export function stackCompletions(stack: Completion[], added: Completion[]): Completion[] {
  if (added.length === 0) return stack;
  const keys = new Set(added.map((c) => c.key));
  return [...stack.filter((c) => !keys.has(c.key)), ...added];
}

/**
 * The thread's newest follow-up and the answer to it (if one came), as message ids; null while the thread
 * has only its original question, whose place is the thread itself.
 */
export function latestFollowUp(thread: Thread): { questionId: string; answerId?: string } | null {
  let last = -1;
  let users = 0;
  thread.messages.forEach((m, i) => {
    if (m.role !== 'user') return;
    users += 1;
    last = i;
  });
  if (users < 2) return null;
  const answer = thread.messages.slice(last + 1).find((m) => m.role === 'assistant');
  return { questionId: thread.messages[last].id, ...(answer ? { answerId: answer.id } : {}) };
}

/** The thread and every thread it hangs under, innermost first. */
export function threadChain(unit: ReviewUnit, threadId: string): string[] {
  const byId = new Map(unit.threads.map((t) => [t.id, t]));
  const chain: string[] = [];
  let id: string | null = threadId;
  while (id && !chain.includes(id)) {
    const t = byId.get(id);
    if (!t) break;
    chain.push(id);
    id = t.parentThreadId;
  }
  return chain;
}

/** An action that failed, shown as a card on top of the stack until it is dismissed. */
export interface ErrorNote {
  /** What went wrong; also what identifies the card (one card per message). */
  message: string;
  /** How many times this message was reported while its card was shown. */
  count: number;
  /** When it was last reported (ms since epoch). */
  at: number;
}

/** A memory bound, not a display limit: failures stay until dismissed, and only beyond this many different ones is the oldest dropped. */
export const MAX_ERRORS = 20;

/** Adds a failure as the newest. The same message again raises the count of its card and makes it the newest. */
export function stackErrors(stack: ErrorNote[], message: string, now = Date.now()): ErrorNote[] {
  const same = stack.find((e) => e.message === message);
  const rest = stack.filter((e) => e !== same);
  return [...rest, { message, count: (same?.count ?? 0) + 1, at: now }].slice(-MAX_ERRORS);
}
