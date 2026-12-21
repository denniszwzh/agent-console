import type { AgentKind, TurnPrompt } from '../shared/types.js';
import { parseTranscript } from './reconcile/turns.js';

/** A transcript's turns: where every turn started (failed and running ones too) and where the finished ones ended. */
export interface TurnSpans {
  starts: string[];
  ends: string[];
}

/** Reads a transcript's turn spans; null when the file cannot be read. */
export type TurnSpanReader = (agent: AgentKind, file: string, sessionId: string) => Promise<TurnSpans | null>;

export const readTurnSpans: TurnSpanReader = async (agent, file, sessionId) => {
  try {
    const parsed = await parseTranscript(agent, file, sessionId, { skipEdits: true });
    return { starts: parsed.starts, ends: parsed.turns.map((t) => t.end) };
  } catch {
    return null;
  }
};

/** The prompts after `after` (exclusive; none: from the start) up to `upTo` (inclusive). */
export function promptsBetween(all: TurnPrompt[], after: string | undefined, upTo: string): TurnPrompt[] {
  const start = after === undefined ? -Infinity : Date.parse(after);
  const end = Date.parse(upTo);
  return all.filter((p) => {
    const t = Date.parse(p.at);
    return !Number.isNaN(t) && t > start && t <= end;
  });
}

/** Latest of `times` at or below `limitMs` (strictly below when `strict`), as the original string. */
function latestUpTo(times: string[], limitMs: number, strict: boolean): string | undefined {
  let best: string | undefined;
  let bestMs = -Infinity;
  for (const s of times) {
    const t = Date.parse(s);
    if ((strict ? t < limitMs : t <= limitMs) && t > bestMs) {
      best = s;
      bestMs = t;
    }
  }
  return best;
}

/**
 * Where the prompts of a reply saved at `upTo` start: the later of the previous unit (`after`) and the end of the last
 * finished turn before the turn that holds the reply's latest prompt. Prompts up to that end led to an earlier turn,
 * even one that has no unit because its Stop never arrived; startup recovery bounds the turns it recreates the same
 * way. The holding turn is the latest one started at or before that prompt, so prompts typed while the turn ran stay
 * with it even when its last reply text is older than them. Failed and interrupted turns are not finished turns, so
 * their prompts stay with the next reply. Without the spans (null) the previous unit alone bounds the window.
 */
export function windowStart(all: TurnPrompt[], after: string | undefined, upTo: string, spans: TurnSpans | null): string | undefined {
  const inside = promptsBetween(all, after, upTo);
  if (!spans || inside.length < 2) return after;
  const latestMs = Date.parse(inside[inside.length - 1].at);
  const holder = latestUpTo(spans.starts, latestMs, false);
  const end = holder === undefined ? latestUpTo(spans.ends, latestMs, true) : latestUpTo(spans.ends, Date.parse(holder), false);
  if (end === undefined) return after;
  return after !== undefined && Date.parse(after) >= Date.parse(end) ? after : end;
}
