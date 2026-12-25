import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isSafeId } from '../shared/ids.js';
import type { AgentKind } from '../shared/types.js';
import { acceptableTranscriptPath } from './activity.js';
import { cleanPromptText, isSkippedClaudeRecord, userTextParts } from './turn-prompts.js';

/** Bytes read from the start of a transcript on first sight (creation time, start folder, first prompt). */
const HEAD_BYTES = 256 * 1024;
/** Bytes read from the end of a transcript (titles are appended there); also the cap per later read. */
const TAIL_BYTES = 4 * 1024 * 1024;
/**
 * The transcript folders are indexed by one directory walk, shared by every lookup. A session missing
 * from the index (often an old one whose transcript the agent has deleted) triggers a new walk only
 * once the index is this old, so missing sessions cannot keep the server busy.
 */
const MISS_TTL_MS = 5 * 60_000;
/** Codex rollout file name: rollout-YYYY-MM-DDTHH-MM-SS-<thread id>.jsonl */
export const ROLLOUT_NAME = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-(.+)\.jsonl$/;
const PROMPT_MAX = 80;
/** The Codex session index is small; anything past this is read from its end only. */
const INDEX_MAX_BYTES = 8 * 1024 * 1024;

export interface SessionMeta {
  title?: string;
  /** 'agent': the agent's own session name; 'prompt': the first prompt, used when there is none. */
  titleSource?: 'agent' | 'prompt';
  createdAt?: string;
  lastModified?: string;
  /** Folder the conversation started in: the transcript's first cwd (Codex: the cwd of its session_meta). */
  startCwd?: string;
}

export interface SessionMetaOptions {
  claudeHome: string;
  codexHome: string;
  now?: () => number;
}

export function defaultSessionMetaOptions(): SessionMetaOptions {
  return {
    claudeHome: process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'),
    codexHome: process.env.CODEX_HOME || path.join(os.homedir(), '.codex'),
  };
}

/** What has been learned from one transcript so far, plus where reading stopped. */
export interface FileState {
  size: number;
  mtimeMs: number;
  offset: number;
  /** Bytes of an unfinished last line, completed by the next read. */
  partial: Buffer;
  createdAt?: string;
  /** First cwd. Null: part of the file was skipped before one was found, so a later cwd need not be the first. */
  startCwd?: string | null;
  /**
   * Latest `timestamp` of any record. The file's mtime is not used for this: Claude Code appends
   * untimed bookkeeping records (cost-state, bridge-session, ...) to old transcripts, which moves the
   * mtime without any activity in the session.
   */
  lastRecordAt?: string;
  lastRecordMs?: number;
  customTitle?: string;
  aiTitle?: string;
  /** Claude: first `last-prompt` record. */
  lastPrompt?: string;
  /** First user text that is not injected context. */
  userText?: string;
}

export type Rec = Record<string, unknown>;

/** First line of a user prompt, or undefined for empty text and injected context (see cleanPromptText). */
export function promptLine(text: unknown): string | undefined {
  const t = cleanPromptText(text);
  if (!t) return undefined;
  const first = (t.split(/\r?\n/).find((l) => l.trim()) ?? '').trim();
  return first.length > PROMPT_MAX ? `${first.slice(0, PROMPT_MAX)}…` : first;
}

function nonEmpty(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

/** A folder as written (not trimmed: it is a path), or undefined when it is missing or empty. */
function folder(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined;
}

function firstPrompt(parts: string[] | undefined): string | undefined {
  for (const p of parts ?? []) {
    const line = promptLine(p);
    if (line) return line;
  }
  return undefined;
}

/** Remembers the latest record time; records may be out of order, so the largest one wins. */
function noteRecordTime(s: FileState, rec: Rec): void {
  if (typeof rec.timestamp !== 'string') return;
  const ms = Date.parse(rec.timestamp);
  if (Number.isNaN(ms) || (s.lastRecordMs !== undefined && ms <= s.lastRecordMs)) return;
  s.lastRecordMs = ms;
  s.lastRecordAt = new Date(ms).toISOString();
}

// applyClaude and applyCodex: a field they change must have a marker in META_RULES (see MetaRules).
function applyClaude(s: FileState, rec: Rec): void {
  noteRecordTime(s, rec);
  if (!s.createdAt && typeof rec.timestamp === 'string') s.createdAt = rec.timestamp;
  if (s.startCwd === undefined) s.startCwd = folder(rec.cwd);
  switch (rec.type) {
    case 'custom-title':
      s.customTitle = nonEmpty(rec.customTitle) ?? s.customTitle;
      break;
    case 'ai-title':
      s.aiTitle = nonEmpty(rec.aiTitle) ?? s.aiTitle;
      break;
    case 'last-prompt':
      s.lastPrompt ??= promptLine(rec.lastPrompt);
      break;
    case 'user':
      if (!s.userText && !isSkippedClaudeRecord(rec)) s.userText = firstPrompt(userTextParts((rec.message as Rec | undefined)?.content, 'text'));
      break;
  }
}

function applyCodex(s: FileState, rec: Rec): void {
  noteRecordTime(s, rec);
  const payload = rec.payload as Rec | undefined;
  if (rec.type === 'session_meta' && typeof payload?.timestamp === 'string') s.createdAt ??= payload.timestamp;
  if (rec.type === 'session_meta' && s.startCwd === undefined) s.startCwd = folder(payload?.cwd);
  if (!s.createdAt && typeof rec.timestamp === 'string') s.createdAt = rec.timestamp;
  if (!s.userText && rec.type === 'response_item' && payload?.type === 'message' && payload.role === 'user') {
    s.userText = firstPrompt(userTextParts(payload.content, 'input_text'));
  }
}

function readRange(file: string, start: number, end: number): Buffer {
  const buf = Buffer.alloc(Math.max(0, end - start));
  const fd = fs.openSync(file, 'r');
  try {
    let done = 0;
    while (done < buf.length) {
      const n = fs.readSync(fd, buf, done, buf.length - done, start + done);
      if (n <= 0) break;
      done += n;
    }
    return done === buf.length ? buf : buf.subarray(0, done);
  } finally {
    fs.closeSync(fd);
  }
}

/** Bytes after the first newline: drops a line cut off by starting mid-file. */
function afterFirstNewline(buf: Buffer): Buffer {
  const i = buf.indexOf(0x0a);
  return i < 0 ? Buffer.alloc(0) : buf.subarray(i + 1);
}

/** The record on bytes [start, end) of `buf`, or undefined when that line is not a JSON object. */
function parseLine(buf: Buffer, start: number, end: number): Rec | undefined {
  const text = buf.toString('utf8', start, end).trim();
  if (!text.startsWith('{')) return undefined;
  try {
    const rec = JSON.parse(text) as unknown;
    return rec && typeof rec === 'object' ? (rec as Rec) : undefined;
  } catch {
    return undefined; // Not a JSON record (or a corrupt one): skip it.
  }
}

/**
 * Feeds every complete line to `apply`; returns the unfinished tail (no trailing newline). This is the
 * reference behaviour that `scanLines` reproduces while parsing far fewer lines.
 */
export function feedLines(buf: Buffer, apply: (rec: Rec) => void): Buffer {
  let start = 0;
  for (;;) {
    const nl = buf.indexOf(0x0a, start);
    if (nl < 0) return buf.subarray(start);
    const rec = parseLine(buf, start, nl);
    start = nl + 1;
    if (rec) apply(rec);
  }
}

/**
 * How one agent's records are read. A line that holds one of `markers` while that marker's `wanted`
 * holds is parsed and applied in file order. Every other line can change at most the latest record
 * time (see scanLines). The contract with `apply`:
 * - every field `apply` can change, other than the record time, has a marker found in any record
 *   that changes it;
 * - when a marker's `wanted` is false, `apply` cannot change that marker's field any more;
 * - `wanted` never reads the record time (lines that can only change it are applied last).
 */
export interface MetaRules {
  apply: (s: FileState, rec: Rec) => void;
  markers: { bytes: Buffer; wanted: (s: FileState) => boolean }[];
}

/**
 * Byte markers rely on one property of the writers (JSON.stringify in Claude Code, serde_json in
 * Codex): neither escapes printable ASCII other than '"' and '\', so a key or value such as
 * "custom-title" or "timestamp" always appears literally in the line. A record written with such an
 * escape (say "\u0074imestamp") could be missed. A marker found inside some other string only costs
 * an extra parse.
 */
const marker = (text: string, wanted: (s: FileState) => boolean = () => true) => ({ bytes: Buffer.from(text), wanted });
const TIMESTAMP_KEY = Buffer.from('"timestamp"');

export const META_RULES: Record<AgentKind, MetaRules> = {
  claude: {
    apply: applyClaude,
    markers: [
      // Later titles win, so every title record is applied. One search finds both "custom-title" and
      // "ai-title", and is quicker than either: '-' is rare in JSON, '"' is everywhere.
      marker('-title"'),
      marker('"last-prompt"', (s) => !s.lastPrompt),
      marker('"user"', (s) => !s.userText),
      // createdAt is the first record time.
      marker('"timestamp"', (s) => !s.createdAt),
      marker('"cwd"', (s) => s.startCwd === undefined),
    ],
  },
  codex: {
    apply: applyCodex,
    // session_meta's createdAt comes from payload.timestamp, which holds the "timestamp" key too.
    markers: [
      marker('"user"', (s) => !s.userText),
      marker('"timestamp"', (s) => !s.createdAt),
      // Only session_meta gives the start folder; other records hold a "cwd" too.
      marker('"session_meta"', (s) => s.startCwd === undefined),
    ],
  },
};

/** Finds the occurrences of one byte string in a buffer, in order, searching only as far as asked. */
class Occurrences {
  /** Position of the next occurrence at or after the last query; Infinity when there is none. */
  private at = -1;
  private from = 0;

  constructor(
    private readonly buf: Buffer,
    private readonly needle: Buffer,
  ) {}

  /** First occurrence at or after `start` (Infinity when none); calls must not go backwards. */
  next(start: number): number {
    if (this.at < start && this.at !== Infinity) {
      const i = this.buf.indexOf(this.needle, Math.max(start, this.from));
      this.at = i < 0 ? Infinity : i;
    }
    return this.at;
  }

  /** Moves past the occurrence `next` returned. */
  skip(): void {
    this.from = this.at + 1;
    this.at = -1;
  }
}

/**
 * Upper bound of the top-level `timestamp` of the line [start, end): the latest time among every string
 * value that follows a "timestamp" key anywhere in it. Undefined when no such value is a date. Null
 * when a value cannot be read without JSON.parse (it holds an escape, or the line ends inside it).
 */
function timestampBound(buf: Buffer, stamps: Occurrences, start: number, end: number): number | undefined | null {
  let bound: number | undefined;
  for (let at = stamps.next(start); at < end; stamps.skip(), at = stamps.next(start)) {
    let i = at + TIMESTAMP_KEY.length;
    while (i < end && isJsonSpace(buf[i])) i++;
    if (buf[i] !== 0x3a) continue; // Not a key (no colon): a string value such as "timestamp".
    i++;
    while (i < end && isJsonSpace(buf[i])) i++;
    if (buf[i] !== 0x22) continue; // Not a string value: noteRecordTime ignores it.
    const open = i + 1;
    for (i = open; i < end && buf[i] !== 0x22; i++) if (buf[i] === 0x5c) return null;
    if (i >= end) return null;
    const ms = Date.parse(buf.toString('utf8', open, i));
    if (!Number.isNaN(ms) && (bound === undefined || ms > bound)) bound = ms;
  }
  return bound;
}

function isJsonSpace(b: number | undefined): boolean {
  return b === 0x20 || b === 0x09 || b === 0x0d || b === 0x0a;
}

/**
 * Same result as `feedLines(buf, (rec) => rules.apply(s, rec))`, without parsing most lines, for
 * transcripts written as the byte markers above assume.
 *
 * Lines holding a wanted marker (titles, first prompt, first record time, start folder) are parsed in
 * file order, as before. Any other line can change only the latest record time, through its top-level `timestamp`,
 * and that value is one of the line's "timestamp" string values. So a line whose latest such value is
 * not later than the time already known is skipped, and the rest are parsed afterwards, highest bound
 * first, until no remaining bound can beat the latest time found. Records out of order, nested
 * "timestamp" keys and corrupt lines therefore give the same result as parsing every line.
 */
export function scanLines(buf: Buffer, s: FileState, rules: MetaRules): Buffer {
  const found = rules.markers.map((m) => ({ ...m, at: new Occurrences(buf, m.bytes) }));
  const stamps = new Occurrences(buf, TIMESTAMP_KEY);
  /** Lines that may raise the latest record time. */
  const later: { start: number; end: number; bound: number }[] = [];
  let start = 0;
  for (;;) {
    const nl = buf.indexOf(0x0a, start);
    if (nl < 0) break;
    let parse = found.some((m) => m.wanted(s) && m.at.next(start) < nl);
    if (!parse) {
      const bound = timestampBound(buf, stamps, start, nl);
      if (bound === null) parse = true;
      else if (bound !== undefined && (s.lastRecordMs === undefined || bound > s.lastRecordMs)) later.push({ start, end: nl, bound });
    }
    if (parse) {
      const rec = parseLine(buf, start, nl);
      if (rec) rules.apply(s, rec);
    }
    start = nl + 1;
  }
  later.sort((a, b) => b.bound - a.bound);
  for (const line of later) {
    if (s.lastRecordMs !== undefined && line.bound <= s.lastRecordMs) break;
    // No marker is wanted on these lines, so the record time is all they can change.
    const rec = parseLine(buf, line.start, line.end);
    if (rec) noteRecordTime(s, rec);
  }
  return buf.subarray(start);
}

export class SessionMetaService {
  private readonly now: () => number;
  private readonly files = new Map<string, FileState>();
  /** Session id -> transcript path, per agent, from the last walk of its transcript folders. */
  private readonly indexes = new Map<AgentKind, { builtAt: number; paths: Map<string, string> }>();
  private codexIndex: { size: number; mtimeMs: number; names: Map<string, string> } | null = null;
  private readonly warned = new Set<string>();

  constructor(private readonly opts: SessionMetaOptions) {
    this.now = opts.now ?? Date.now;
  }

  /** Name and times of one session, from its transcript; empty when it cannot be found. Never throws. */
  describe(agent: AgentKind, sessionId: string, knownPath?: string): SessionMeta {
    if (!isSafeId(sessionId)) return {};
    let file: string | undefined;
    try {
      file = this.locate(agent, sessionId, knownPath);
      if (!file) return {};
      const st = fs.statSync(file);
      const s = this.read(file, st, META_RULES[agent]);
      // The mtime is only a fallback, for a transcript without any timestamped record.
      const meta: SessionMeta = { lastModified: s.lastRecordAt ?? st.mtime.toISOString() };
      const title = agent === 'claude' ? (s.customTitle ?? s.aiTitle) : this.codexName(sessionId);
      const prompt = s.lastPrompt ?? s.userText;
      if (title) Object.assign(meta, { title, titleSource: 'agent' });
      else if (prompt) Object.assign(meta, { title: prompt, titleSource: 'prompt' });
      if (s.createdAt) meta.createdAt = s.createdAt;
      if (s.startCwd) meta.startCwd = s.startCwd;
      return meta;
    } catch (e) {
      const key = file ?? `${agent}:${sessionId}`;
      if (!this.warned.has(key)) {
        this.warned.add(key);
        console.warn(`[session-meta] cannot read ${key}: ${(e as Error).message}`);
      }
      return {};
    }
  }

  /** The session's transcript (Claude) or rollout (Codex), if it can be found. Never throws. */
  transcriptFor(agent: AgentKind, sessionId: string, knownPath?: string): string | undefined {
    if (!isSafeId(sessionId)) return undefined;
    try {
      return this.locate(agent, sessionId, knownPath);
    } catch {
      return undefined;
    }
  }

  private locate(agent: AgentKind, sessionId: string, knownPath?: string): string | undefined {
    const known = acceptableTranscriptPath(knownPath);
    if (known && isFile(known)) return known;
    let index = this.indexes.get(agent);
    const hit = index?.paths.get(sessionId);
    if (hit && isFile(hit)) return hit;
    if (index && this.now() - index.builtAt < MISS_TTL_MS) return undefined;
    index = { builtAt: this.now(), paths: agent === 'claude' ? this.indexClaude() : this.indexCodex() };
    this.indexes.set(agent, index);
    return index.paths.get(sessionId);
  }

  /** Every <claudeHome>/projects/<project>/<session>.jsonl, in one pass. */
  private indexClaude(): Map<string, string> {
    const paths = new Map<string, string>();
    const projects = path.join(this.opts.claudeHome, 'projects');
    for (const d of readDirs(projects)) {
      const dir = path.join(projects, d);
      for (const name of readFiles(dir)) {
        if (name.endsWith('.jsonl')) paths.set(name.slice(0, -'.jsonl'.length), path.join(dir, name));
      }
    }
    return paths;
  }

  /** Every Codex rollout in sessions/YYYY/MM/DD; for a thread found twice, the newest day wins. */
  private indexCodex(): Map<string, string> {
    const paths = new Map<string, string>();
    const root = path.join(this.opts.codexHome, 'sessions');
    for (const y of readDirs(root).sort()) {
      for (const m of readDirs(path.join(root, y)).sort()) {
        for (const d of readDirs(path.join(root, y, m)).sort()) {
          const dir = path.join(root, y, m, d);
          for (const name of readFiles(dir).sort()) {
            const id = ROLLOUT_NAME.exec(name)?.[1];
            if (id) paths.set(id, path.join(dir, name));
          }
        }
      }
    }
    return paths;
  }

  private read(file: string, st: fs.Stats, rules: MetaRules): FileState {
    let s = this.files.get(file);
    if (s && st.size < s.size) s = undefined; // Rewritten or truncated: start over.
    if (s && st.size === s.size) {
      s.mtimeMs = st.mtimeMs;
      return s;
    }
    if (!s) {
      const fresh: FileState = { size: st.size, mtimeMs: st.mtimeMs, offset: st.size, partial: Buffer.alloc(0) };
      const feed = (buf: Buffer) => scanLines(buf, fresh, rules);
      if (st.size <= HEAD_BYTES + TAIL_BYTES) {
        fresh.partial = Buffer.from(feed(readRange(file, 0, st.size)));
      } else {
        feed(readRange(file, 0, HEAD_BYTES));
        fresh.startCwd ??= null; // The tail's first cwd need not be the file's first.
        fresh.partial = Buffer.from(feed(afterFirstNewline(readRange(file, st.size - TAIL_BYTES, st.size))));
      }
      this.files.set(file, fresh);
      return fresh;
    }
    // Grown: read only what was appended (at most the last TAIL_BYTES of it).
    const state = s;
    const feed = (buf: Buffer) => scanLines(buf, state, rules);
    if (st.size - state.offset > TAIL_BYTES) {
      state.startCwd ??= null; // As above: what lies between is not read.
      state.partial = Buffer.from(feed(afterFirstNewline(readRange(file, st.size - TAIL_BYTES, st.size))));
    } else {
      state.partial = Buffer.from(feed(Buffer.concat([state.partial, readRange(file, state.offset, st.size)])));
    }
    state.offset = st.size;
    state.size = st.size;
    state.mtimeMs = st.mtimeMs;
    return state;
  }

  /** Latest `thread_name` of a Codex session in ~/.codex/session_index.jsonl (later lines win). */
  private codexName(sessionId: string): string | undefined {
    const file = path.join(this.opts.codexHome, 'session_index.jsonl');
    let st: fs.Stats;
    try {
      st = fs.statSync(file);
    } catch {
      return undefined;
    }
    if (!this.codexIndex || this.codexIndex.size !== st.size || this.codexIndex.mtimeMs !== st.mtimeMs) {
      const names = new Map<string, string>();
      const start = Math.max(0, st.size - INDEX_MAX_BYTES);
      let buf = readRange(file, start, st.size);
      if (start > 0) buf = afterFirstNewline(buf);
      // The index may end without a newline: add one so its last line is read too.
      feedLines(Buffer.concat([buf, Buffer.from('\n')]), (rec) => {
        const name = nonEmpty(rec.thread_name);
        if (typeof rec.id === 'string' && name) names.set(rec.id, name);
      });
      this.codexIndex = { size: st.size, mtimeMs: st.mtimeMs, names };
    }
    return this.codexIndex.names.get(sessionId);
  }
}

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function readFiles(dir: string): string[] {
  try {
    return fs.readdirSync(dir);
  } catch {
    return [];
  }
}

function readDirs(dir: string): string[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch {
    return [];
  }
}
