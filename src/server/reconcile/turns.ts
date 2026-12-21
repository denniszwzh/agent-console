import fs from 'node:fs';
import readline from 'node:readline';
import type { AgentKind, TurnPrompt } from '../../shared/types.js';
import { claudeStep } from '../activity-recovery.js';
import { isInterruptRecord, previewOf } from '../activity.js';
import type { JsonlEntry } from '../jsonl.js';
import { editedPathsCodex } from '../rollout.js';
import { editedPathsClaude } from '../transcript.js';
import { claudePrompt, codexPrompt, userTextParts } from '../turn-prompts.js';

/** One finished turn of a transcript. */
export interface ParsedTurn {
  /** Claude: uuid of the turn's final text assistant record; Codex: turn_id (fallback: end timestamp). */
  key: string;
  /** ISO time the turn started. */
  start: string;
  /** ISO time of the turn's final text assistant record. */
  end: string;
  reply: string;
  cwd?: string;
  editedPaths: string[];
}

export interface OpenParsedTurn {
  since: string;
  prompt?: string;
  turnId?: string;
  cwd?: string;
}

export interface ParsedTranscript {
  interactive: boolean;
  /** Codex `session_meta` source as a label ('object' for non-string values, 'unknown' when missing or null). */
  source?: string;
  /** A cwd seen in this session's own records; the fallback for turns without one. */
  cwd?: string;
  /** Ended turns only, in file order. */
  turns: ParsedTurn[];
  /** Every user prompt of this session, in file order. */
  prompts: TurnPrompt[];
  /** Start of every turn the file shows, also failed, interrupted and running ones, in file order. */
  starts: string[];
  /** The turn still running at the end of the file, if any. */
  open?: OpenParsedTurn;
  /**
   * The open turn already has an end_turn reply but no "ended" record, and its last record is still inside the
   * grace period: it may have ended while the server was down, so reconcile reads the file again next start.
   */
  pendingEnd?: true;
}

/** Lines read between yields to the event loop. */
const YIELD_EVERY = 2000;
/** Without any "ended" record in the file, an end_turn turn counts as ended once its last record is this old. */
const NO_MARKERS_END_MS = 60_000;
/**
 * In a file that has "ended" records, an end_turn turn at the end of the file without one counts as
 * ended once its last record is this old. The marker only guards against a Stop still in flight at startup; later
 * duplicates are blocked because reconcile matches the turn to the unit that Stop created.
 */
const UNMARKED_END_MS = 10 * 60_000;
/** Codex sources that are interactive sessions (allowlist). */
const CODEX_INTERACTIVE = new Set(['cli', 'vscode']);

type Rec = JsonlEntry;

interface Parser {
  feed(rec: Rec, line: string): void;
  finish(nowMs: number): ParsedTranscript;
}

/**
 * Reads one Claude transcript or Codex rollout in a single streamed pass and splits it into turns.
 * Only the session's own records are used. Malformed lines are skipped; I/O errors (ENOENT included)
 * reject. Only the running turn's records are buffered.
 */
export async function parseTranscript(
  agent: AgentKind,
  file: string,
  sessionId: string,
  opts: { nowMs?: number; /** Leave every turn's editedPaths empty (cheaper, for callers that only need times). */ skipEdits?: boolean } = {},
): Promise<ParsedTranscript> {
  const edits = !opts.skipEdits;
  const parser = agent === 'claude' ? claudeParser(sessionId, edits) : codexParser(sessionId, edits);
  // Opening first makes a missing or unreadable file reject here rather than inside the stream.
  const fh = await fs.promises.open(file, 'r');
  const stream = fh.createReadStream({ encoding: 'utf8' });
  try {
    const lines = readline.createInterface({ input: stream, crlfDelay: Infinity });
    let count = 0;
    for await (const line of lines) {
      if (++count % YIELD_EVERY === 0) await new Promise((r) => setImmediate(r));
      if (!line) continue;
      let rec: unknown;
      try {
        rec = JSON.parse(line);
      } catch {
        continue;
      }
      if (!rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
      parser.feed(rec as Rec, line);
    }
  } finally {
    stream.destroy();
    await fh.close().catch(() => {});
  }
  return parser.finish(opts.nowMs ?? Date.now());
}

interface Reply {
  at: string;
  text: string;
  key: string;
}

interface ClaudeTurn {
  start: string;
  prompt?: string;
  cwd?: string;
  /** Assistant records of the turn (the only ones edited paths are read from). */
  records: Rec[];
  last?: Reply;
  sawEndTurn: boolean;
  /** An API-error reply with no end_turn after it: the turn ended without a Stop. */
  apiError: boolean;
  /** Time of the turn's latest record of this session (the grace at the end of the file runs from it). */
  lastMs?: number;
}

function claudeText(rec: Rec): string | undefined {
  const content = rec.message?.content;
  if (typeof content === 'string') return content.trim() ? content : undefined;
  if (!Array.isArray(content)) return undefined;
  const texts = content.filter((c: Rec) => c?.type === 'text' && typeof c.text === 'string').map((c: Rec) => c.text as string);
  const text = texts.join('\n\n');
  return text.trim() ? text : undefined;
}

function claudeParser(sessionId: string, edits: boolean): Parser {
  const turns: ParsedTurn[] = [];
  const prompts: TurnPrompt[] = [];
  let entrypoint: string | undefined;
  let cwd: string | undefined;
  let marked = false;
  let cur: ClaudeTurn | undefined;

  const close = (t: ClaudeTurn) => {
    if (!t.last || t.apiError) return;
    turns.push({
      key: t.last.key,
      start: t.start,
      end: t.last.at,
      reply: t.last.text,
      ...(t.cwd ? { cwd: t.cwd } : {}),
      editedPaths: edits ? editedPathsClaude(t.records, sessionId) : [],
    });
  };
  const starts: string[] = [];
  const begin = (start: string): ClaudeTurn => {
    starts.push(start);
    return { start, records: [], sawEndTurn: false, apiError: false };
  };

  const consume = (rec: Rec, line: string) => {
    if (entrypoint === undefined && typeof rec.entrypoint === 'string') entrypoint = rec.entrypoint;
    if (typeof rec.cwd === 'string' && rec.cwd) cwd = rec.cwd;
    const prompt = claudePrompt(rec);
    if (prompt) prompts.push(prompt);
    if (rec.isSidechain === true) return;

    if (rec.type === 'system') {
      if (rec.subtype !== 'stop_hook_summary' && rec.subtype !== 'turn_duration') return; // api_error retries included
      marked = true;
      // The Stop hook has run: the turn is over (dropped when it has no reply or failed).
      if (cur) close(cur);
      cur = undefined;
      return;
    }

    if (rec.type === 'user') {
      if (isInterruptRecord(line)) {
        cur = undefined;
        return;
      }
      const step = claudeStep(rec);
      if (step && step !== 'end' && typeof step.start === 'string') {
        if (cur && (cur.sawEndTurn || cur.apiError)) {
          // The previous turn ended without a marker (or failed); this record starts a new one.
          close(cur);
          cur = undefined;
        }
        if (!cur) cur = begin(step.start);
        if (!cur.prompt && step.prompt) cur.prompt = step.prompt;
      }
      if (cur && typeof rec.cwd === 'string' && rec.cwd) cur.cwd = rec.cwd;
      return;
    }

    if (rec.type !== 'assistant') return;
    if (!cur) {
      // A turn can start without a user record.
      if (typeof rec.timestamp !== 'string') return;
      cur = begin(rec.timestamp);
    }
    if (edits) cur.records.push(rec);
    if (typeof rec.cwd === 'string' && rec.cwd) cur.cwd = rec.cwd;
    if (rec.isApiErrorMessage === true) {
      cur.apiError = true;
      return;
    }
    const text = claudeText(rec);
    if (text !== undefined && typeof rec.timestamp === 'string') {
      cur.last = { at: rec.timestamp, text, key: typeof rec.uuid === 'string' && rec.uuid ? rec.uuid : rec.timestamp };
    }
    if (rec.message?.stop_reason === 'end_turn') {
      cur.sawEndTurn = true;
      cur.apiError = false;
    }
  };

  return {
    feed(rec, line) {
      if (rec.sessionId !== sessionId) return;
      consume(rec, line);
      // Every record from the turn's start on is the turn's, sidechain ones included.
      const at = typeof rec.timestamp === 'string' ? Date.parse(rec.timestamp) : NaN;
      if (cur && Number.isFinite(at)) cur.lastMs = Math.max(cur.lastMs ?? -Infinity, at);
    },

    finish(nowMs) {
      let open: OpenParsedTurn | undefined;
      let pendingEnd = false;
      if (cur && !cur.apiError) {
        const last = cur.last;
        const grace = marked ? UNMARKED_END_MS : NO_MARKERS_END_MS;
        // `end` stays the last text record; the grace runs from the turn's last record of any kind.
        const lastMs = Math.max(last ? Date.parse(last.at) : -Infinity, cur.lastMs ?? -Infinity);
        if (cur.sawEndTurn && last && lastMs < nowMs - grace) close(cur);
        else {
          open = { since: cur.start, ...(cur.prompt ? { prompt: cur.prompt } : {}), ...(cur.cwd ? { cwd: cur.cwd } : {}) };
          pendingEnd = cur.sawEndTurn && last !== undefined;
        }
      }
      return {
        interactive: !(entrypoint ?? '').startsWith('sdk-'),
        ...(cwd ? { cwd } : {}),
        turns,
        prompts,
        starts,
        ...(open ? { open } : {}),
        ...(pendingEnd ? { pendingEnd: true as const } : {}),
      };
    },
  };
}

interface CodexTurn {
  start: string;
  turnId?: string;
  prompt?: string;
  cwd?: string;
  records: Rec[];
  last?: { at: string; text: string };
  /** The latest assistant text marked `phase: 'final_answer'`. */
  final?: { at: string; text: string };
  /** An assistant message of the turn has a `phase`: its commentary can be told from its answer. */
  phased?: true;
  /** Time of the turn's latest record before task_complete. */
  lastAt?: string;
}

/**
 * The reply of a Codex turn that completed. A turn that ended with an error is a reply only through a final answer
 * it wrote (in a transcript without phases: through task_complete's message); its progress commentary is not one.
 *
 * Codex takes `last_agent_message` from the turn's last model response (its trailing commentary when there is no final
 * answer). It is missing when the turn stopped on an error, also on errors that leave `error` unset (an unexpected
 * task error, an error without a `codex_error_info`), and when the last response wrote no text; the live Stop then
 * has no reply text either. So in a transcript with phases, a turn without that message is a reply only through its
 * final answer.
 */
function codexReplyOf(cur: CodexTurn, p: Rec): { at?: string; text: string } | undefined {
  const message = typeof p.last_agent_message === 'string' && p.last_agent_message ? p.last_agent_message : undefined;
  const failed = p.error !== undefined && p.error !== null;
  if (failed) {
    if (cur.final) return cur.final;
    return !cur.phased && message !== undefined ? { at: cur.last?.at, text: message } : undefined;
  }
  if (message !== undefined) return { at: cur.last?.at, text: message };
  return cur.phased ? cur.final : cur.last;
}

function codexParser(sessionId: string, edits: boolean): Parser {
  const turns: ParsedTurn[] = [];
  const prompts: TurnPrompt[] = [];
  let source: string | undefined;
  let interactive = false;
  let cwd: string | undefined;
  let cur: CodexTurn | undefined;
  const starts: string[] = [];

  return {
    feed(rec) {
      const p = rec.payload as Rec | undefined;
      if (!p || typeof p !== 'object') return;
      const at = typeof rec.timestamp === 'string' ? rec.timestamp : undefined;

      if (rec.type === 'session_meta') {
        if (p.id !== sessionId) return;
        source = typeof p.source === 'string' ? p.source : p.source === undefined || p.source === null ? 'unknown' : 'object';
        interactive = typeof p.source === 'string' && CODEX_INTERACTIVE.has(p.source);
        if (typeof p.cwd === 'string' && p.cwd) cwd = p.cwd;
        return;
      }
      if (rec.type === 'turn_context') {
        if (typeof p.cwd === 'string' && p.cwd) {
          cwd = p.cwd;
          if (cur) cur.cwd = p.cwd;
        }
        if (cur && at) cur.lastAt = at;
        return;
      }

      const prompt = codexPrompt(rec);
      if (prompt) prompts.push(prompt);

      if (rec.type === 'event_msg' && p.type === 'task_started') {
        // An earlier turn that never completed is dropped.
        if (at) starts.push(at);
        cur = at ? { start: at, records: [], ...(typeof p.turn_id === 'string' ? { turnId: p.turn_id } : {}), ...(cwd ? { cwd } : {}) } : undefined;
        return;
      }
      if (!cur) return;
      if (rec.type === 'event_msg' && p.type === 'turn_aborted') {
        cur = undefined;
        return;
      }
      if (rec.type === 'event_msg' && p.type === 'task_complete') {
        const picked = codexReplyOf(cur, p);
        const finalText = picked?.text;
        // Never task_complete's own time: it is written after the Stop hook, so a live unit for this turn
        // is older than it, and a restart would recover the turn again.
        const end = picked?.at ?? cur.lastAt ?? cur.start;
        if (finalText !== undefined && end) {
          const turnId = cur.turnId ?? (typeof p.turn_id === 'string' && p.turn_id ? p.turn_id : undefined);
          turns.push({
            key: turnId ?? end,
            start: cur.start,
            end,
            reply: finalText,
            ...(cur.cwd ? { cwd: cur.cwd } : {}),
            editedPaths: edits ? editedPathsCodex(cur.records) : [],
          });
        }
        cur = undefined;
        return;
      }

      if (edits) cur.records.push(rec);
      if (at) cur.lastAt = at;
      if (rec.type !== 'response_item' || p.type !== 'message') return;
      if (p.role === 'user') {
        if (!cur.prompt) {
          const preview = previewOf((userTextParts(p.content, 'input_text') ?? []).join('\n\n'));
          if (preview) cur.prompt = preview;
        }
        return;
      }
      if (p.role !== 'assistant' || !at || !Array.isArray(p.content)) return;
      const text = p.content
        .filter((c: Rec) => c?.type === 'output_text' && typeof c.text === 'string')
        .map((c: Rec) => c.text as string)
        .join('\n\n');
      if (typeof p.phase === 'string') cur.phased = true;
      if (!text.trim()) return;
      cur.last = { at, text };
      if (p.phase === 'final_answer') cur.final = { at, text };
    },

    finish() {
      const open: OpenParsedTurn | undefined = cur
        ? {
            since: cur.start,
            ...(cur.prompt ? { prompt: cur.prompt } : {}),
            ...(cur.turnId ? { turnId: cur.turnId } : {}),
            ...(cur.cwd ? { cwd: cur.cwd } : {}),
          }
        : undefined;
      return {
        interactive,
        ...(source !== undefined ? { source } : {}),
        ...(cwd ? { cwd } : {}),
        turns,
        prompts,
        starts,
        ...(open ? { open } : {}),
      };
    },
  };
}
