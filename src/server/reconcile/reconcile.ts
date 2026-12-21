import { randomUUID } from 'node:crypto';
import fsp from 'node:fs/promises';
import type { AgentKind, ReviewUnit, Source, TurnPrompt } from '../../shared/types.js';
import { splitBlocks } from '../../shared/blocks.js';
import { acceptableTranscriptPath } from '../activity.js';
import type { ForkRegistry } from '../app.js';
import type { EventBus } from '../events.js';
import type { SessionQueue } from '../session-queue.js';
import { takeSnapshot } from '../snapshot.js';
import type { UnitStore } from '../store.js';
import { announceSuperseded, supersedeOpenUnits } from '../supersede.js';
import { promptsInWindow } from '../turn-prompts.js';
import type { Candidate, CandidateFile } from './candidates.js';
import { MAX_RETRY_ATTEMPTS, type RetryEntry } from './state.js';
import { parseTranscript, type OpenParsedTurn, type ParsedTranscript, type ParsedTurn } from './turns.js';

/** A session whose transcript ends in a turn that is still running (newer than all of its units). */
export interface OpenSession {
  agent: AgentKind;
  sessionId: string;
  transcriptPath: string;
  since: string;
  prompt?: string;
  turnId?: string;
  cwd?: string;
}

export interface ReconcileResult {
  /** Units created. */
  turns: number;
  /** Sessions that got at least one unit. */
  sessions: number;
  /** Files to read again on the next run, with their window start. */
  failed: RetryEntry[];
  /** Codex sessions left out as non-interactive, by their `source` label. */
  excludedSources: Record<string, number>;
  open: OpenSession[];
}

export interface ReconcileDeps {
  store: UnitStore;
  bus: EventBus;
  /** Shared with the live Stop ingestion: deciding and saving runs in the session's queue. */
  queue: SessionQueue;
  forks?: ForkRegistry;
  /** Taken before the server started listening; turns that end later belong to the live Stop hook. */
  startedAtMs: number;
  nowMs?: number;
  parse?: typeof parseTranscript;
}

interface ReadFile {
  file: CandidateFile;
  parsed: ParsedTranscript;
  mtimeMs: number;
}

interface MergedTurn {
  turn: ParsedTurn;
  /** Newest-mtime copy holding the turn. */
  from: ReadFile;
  /** Earliest window start of the copies holding the turn (a retried copy keeps its older window). */
  sinceMs: number;
  endMs: number;
}

interface MergedSession {
  turns: MergedTurn[];
  prompts: TurnPrompt[];
  /** Any copy's own cwd, newest copy first. */
  cwd?: string;
  open?: { turn: OpenParsedTurn; from: ReadFile };
}

/** Units saved before reconcile lets the event loop run. */
const SAVES_PER_TICK = 4;

const iso = (ms: number) => new Date(ms).toISOString();
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

function retryEntry(f: CandidateFile, attempts?: number): RetryEntry {
  return { path: f.path, since: iso(f.sinceMs), ...(attempts !== undefined ? { attempts } : {}) };
}

async function mtimeOf(p: string): Promise<number> {
  try {
    return (await fsp.stat(p)).mtimeMs;
  } catch {
    return 0;
  }
}

function merge(files: ReadFile[]): MergedSession {
  // Oldest first, so a newer copy's version of a turn replaces an older one.
  const byAge = [...files].sort((a, b) => a.mtimeMs - b.mtimeMs);
  const turns = new Map<string, MergedTurn>();
  const prompts = new Map<string, TurnPrompt>();
  let open: MergedSession['open'];
  for (const f of byAge) {
    for (const turn of f.parsed.turns) {
      const prev = turns.get(turn.key);
      turns.set(turn.key, {
        turn,
        from: f,
        sinceMs: Math.min(prev?.sinceMs ?? Infinity, f.file.sinceMs),
        endMs: Date.parse(turn.end),
      });
    }
    for (const p of f.parsed.prompts) prompts.set(`${p.at}\u0000${p.text}`, p);
    const o = f.parsed.open;
    if (o && (!open || Date.parse(o.since) >= Date.parse(open.turn.since))) open = { turn: o, from: f };
  }
  return {
    turns: [...turns.values()].filter((t) => Number.isFinite(t.endMs)).sort((a, b) => a.endMs - b.endMs),
    prompts: [...prompts.values()].sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
    cwd: [...byAge].reverse().find((f) => f.parsed.cwd)?.parsed.cwd,
    open,
  };
}

/**
 * A unit matched by its reply may be saved slightly before the transcript's end of its turn: Codex can date the
 * end by a record written after the Stop hook ran.
 */
const REPLY_MATCH_SLACK_MS = 60_000;

/** Number of sorted values that are < x. */
function countBelow(sorted: number[], x: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Number of sorted values that are <= x. */
function countAtOrBelow(sorted: number[], x: number): number {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] <= x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/**
 * The turns a session's existing units stand for, compared turn by turn: a later unit says nothing about the
 * turns before it (an older version, or a missed hook, may have captured only some of them).
 *
 * By time, a unit stands for the last turn that ended at or before it was created, unless the transcript shows a
 * later turn starting in between: then the unit is that later turn's (its Stop arrived while the parse saw the
 * turn as still running). A unit time cannot place stands for the latest turn not yet matched that ended before
 * it (with some slack) with the same reply.
 */
function coveredTurns(units: ReviewUnit[], s: MergedSession): Map<MergedTurn, ReviewUnit> {
  const ends = s.turns.map((t) => t.endMs); // s.turns is sorted by end
  const starts = [...s.turns.map((t) => t.turn.start), ...s.prompts.map((p) => p.at), ...(s.open ? [s.open.turn.since] : [])]
    .map((v) => Date.parse(v))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const placed = (createdMs: number): MergedTurn | undefined => {
    const n = countAtOrBelow(ends, createdMs);
    if (n === 0) return undefined;
    const last = s.turns[n - 1];
    const startedBetween = countAtOrBelow(starts, createdMs) > countAtOrBelow(starts, last.endMs);
    return startedBetween ? undefined : last;
  };

  const covered = new Map<MergedTurn, ReviewUnit>();
  const unplaced: ReviewUnit[] = [];
  for (const u of units) {
    const t = placed(Date.parse(u.createdAt));
    if (t) {
      if (!covered.has(t)) covered.set(t, u);
    } else unplaced.push(u);
  }
  for (const u of unplaced) {
    const reply = u.reply.content.trim();
    if (!reply) continue;
    const createdMs = Date.parse(u.createdAt);
    for (let i = s.turns.length - 1; i >= 0; i--) {
      const t = s.turns[i];
      if (t.endMs <= createdMs + REPLY_MATCH_SLACK_MS && !covered.has(t) && t.turn.reply.trim() === reply) {
        covered.set(t, u);
        break;
      }
    }
  }
  return covered;
}

/** A candidate session that was read and is to be applied. */
interface ReadySession {
  c: Candidate;
  read: ReadFile[];
  session: MergedSession;
}

/**
 * Turns found in more than one session of the same agent: a resumed or forked session copies its parent's records
 * into its own file, keeping their uuid (Claude) or turn_id (Codex). Returns, per session, the keys of copied turns
 * it must leave out: those another session has a unit for, and those it does not own. A copied turn no session
 * has a unit for belongs to the session whose first turn started earliest (the original), so it is recovered once.
 */
function copiedTurnsToSkip(ready: ReadySession[], store: UnitStore): Map<ReadySession, Set<string>> {
  const holders = new Map<string, { key: string; list: ReadySession[] }>();
  for (const r of ready) {
    for (const t of r.session.turns) {
      const id = `${r.c.agent}\u0000${t.turn.key}`;
      const h = holders.get(id);
      if (!h) holders.set(id, { key: t.turn.key, list: [r] });
      else if (!h.list.includes(r)) h.list.push(r);
    }
  }

  // Read only for sessions that share a turn: the units of every other session are not needed.
  const coveredKeys = new Map<ReadySession, Set<string>>();
  const keysCoveredIn = (r: ReadySession) => {
    let keys = coveredKeys.get(r);
    if (!keys) {
      keys = new Set([...coveredTurns(store.listBySession(r.c.sessionId), r.session).keys()].map((t) => t.turn.key));
      coveredKeys.set(r, keys);
    }
    return keys;
  };
  const firstStart = (r: ReadySession) =>
    r.session.turns.reduce((min, t) => {
      const ms = Date.parse(t.turn.start);
      return Number.isFinite(ms) && ms < min ? ms : min;
    }, Infinity);

  const skip = new Map<ReadySession, Set<string>>();
  for (const { key, list } of holders.values()) {
    if (list.length < 2) continue;
    const coveredIn = list.filter((r) => keysCoveredIn(r).has(key));
    const owner =
      coveredIn.length > 0
        ? undefined
        : [...list].sort((a, b) => firstStart(a) - firstStart(b) || a.c.sessionId.localeCompare(b.c.sessionId))[0];
    for (const r of list) {
      // A session with a unit for the turn leaves it out by itself; the owner recovers it.
      if (coveredIn.includes(r) || r === owner) continue;
      let keys = skip.get(r);
      if (!keys) skip.set(r, (keys = new Set()));
      keys.add(key);
    }
  }
  return skip;
}

/** The latest of `times` before `ms`, if any. */
function latestBefore(times: string[], ms: number): string | undefined {
  let found: string | undefined;
  for (const at of times) {
    if (Date.parse(at) < ms && (found === undefined || Date.parse(at) > Date.parse(found))) found = at;
  }
  return found;
}

const laterOf = (a: string | undefined, b: string | undefined) =>
  a === undefined ? b : b === undefined ? a : Date.parse(b) > Date.parse(a) ? b : a;

function recoveredUnit(
  agent: AgentKind,
  sessionId: string,
  t: MergedTurn,
  cwd: string,
  prompts: { prompts: TurnPrompt[]; omitted: number },
  snapshot: boolean,
): ReviewUnit {
  const reply: Source = { id: randomUUID(), kind: 'reply', content: t.turn.reply, blocks: splitBlocks(t.turn.reply, 'markdown') };
  const files: Source[] = t.turn.editedPaths.map((p) =>
    snapshot ? takeSnapshot(p, cwd) : { id: randomUUID(), kind: 'file', path: p, content: '', blocks: [], notCaptured: true },
  );
  const transcriptPath = acceptableTranscriptPath(t.from.file.path);
  return {
    id: randomUUID(),
    agent,
    sessionId,
    cwd,
    // Normalised like live units: the store orders createdAt as strings.
    createdAt: iso(t.endMs),
    reply,
    files,
    threads: [],
    status: 'stale',
    warnings: [],
    ...(transcriptPath ? { transcriptPath } : {}),
    prompts: prompts.prompts,
    ...(prompts.omitted > 0 ? { promptsOmitted: prompts.omitted } : {}),
    origin: 'recovered',
  };
}

/**
 * Recreates units for turns in the window that no existing unit stands for, one candidate session at a time.
 * Files are parsed outside the session queue; deciding and saving run inside it, after any live Stop
 * that arrived first, so the two never make a unit for the same turn. Existing units are never
 * rewritten, except that an open one becomes stale when a recovered turn is newer, and that prompts of earlier
 * turns are taken off them (see trimBorrowedPrompts).
 */
export async function reconcile(candidates: Candidate[], deps: ReconcileDeps): Promise<ReconcileResult> {
  const { store, bus, queue, forks, startedAtMs } = deps;
  const parse = deps.parse ?? parseTranscript;
  const nowMs = deps.nowMs ?? Date.now();
  const result: ReconcileResult = { turns: 0, sessions: 0, failed: [], excludedSources: {}, open: [] };

  /**
   * Takes the prompts of earlier turns off the session's existing units. A unit saved while the turns before it had
   * no unit (a missed Stop, or a version that bounded the window by the previous unit only) was given their prompts
   * too. Its window really starts at the later of the latest unit before it, recovered now or earlier, and the end of
   * the transcript's turn before its own; prompts at or before that are dropped and the count of left-out ones is
   * taken again. Decided from the units as they are, so a run that stopped before this step, or data saved by an
   * earlier version, is put right on a later run. Nothing is added and nothing else is changed; a unit without
   * prompts yet is left to the prompt backfill, which reads its window from the units as they are now.
   */
  const trimBorrowedPrompts = (
    units: ReviewUnit[],
    created: ReviewUnit[],
    covered: Map<MergedTurn, ReviewUnit>,
    session: MergedSession,
    previousTurnEnd: (t: MergedTurn) => string | undefined,
    sessionId: string,
  ) => {
    const turnOf = new Map([...covered].map(([t, u]) => [u.id, t]));
    const unitMs = [...units, ...created].map((u) => Date.parse(u.createdAt)).sort((a, b) => a - b);
    const promptMs = session.prompts.map((p) => Date.parse(p.at)).sort((a, b) => a - b);
    const boundOf = (u: ReviewUnit) => {
      const n = countBelow(unitMs, Date.parse(u.createdAt));
      const t = turnOf.get(u.id);
      const turnEnd = t ? previousTurnEnd(t) : undefined;
      return Math.max(n > 0 ? unitMs[n - 1] : -Infinity, turnEnd !== undefined ? Date.parse(turnEnd) : -Infinity);
    };
    const trimmed = (u: ReviewUnit, boundMs: number) => {
      const kept = (u.prompts ?? []).filter((p) => !(Date.parse(p.at) <= boundMs));
      // Never more than before: the count only drops by the prompts that turned out to be other turns'.
      const omitted = u.promptsOmitted
        ? Math.min(u.promptsOmitted, Math.max(0, countAtOrBelow(promptMs, Date.parse(u.createdAt)) - countAtOrBelow(promptMs, boundMs) - kept.length))
        : 0;
      const changed = kept.length !== (u.prompts ?? []).length || omitted !== (u.promptsOmitted ?? 0);
      return { kept, omitted, changed };
    };
    for (const u of units) {
      if (!u.prompts) continue;
      const boundMs = boundOf(u);
      if (boundMs === -Infinity || !trimmed(u, boundMs).changed) continue;
      // Synchronous from here: thread runs save the same unit, and their changes must not be lost.
      const fresh = store.get(u.id);
      if (!fresh?.prompts) continue;
      const { kept, omitted, changed } = trimmed(fresh, boundMs);
      if (!changed) continue;
      fresh.prompts = kept;
      if (omitted > 0) fresh.promptsOmitted = omitted;
      else delete fresh.promptsOmitted;
      store.save(fresh);
      bus.emit({ type: 'unit.updated', unitId: fresh.id, sessionId });
    }
  };

  /** Runs in the session's queue: decides which turns are missing and saves them. */
  const apply = async (c: Candidate, session: MergedSession, skip: Set<string> | undefined) => {
    const units = store.listBySession(c.sessionId);
    const covered = coveredTurns(units, session);
    // Every turn of the window up to this start that no unit stands for, older than the session's units or not,
    // except copies of another session's turns.
    const keep = session.turns.filter(
      (t) => t.sinceMs < t.endMs && t.endMs < startedAtMs && !covered.has(t) && !skip?.has(t.turn.key),
    );

    const fallbackCwd = session.cwd ?? units.at(-1)?.cwd;
    const plan: { t: MergedTurn; cwd: string }[] = [];
    for (const t of keep) {
      const cwd = t.turn.cwd ?? t.from.parsed.cwd ?? fallbackCwd;
      if (!cwd) {
        console.warn(`[reconcile] skipping a turn of ${c.sessionId} that ended at ${t.turn.end}: no working directory known`);
        continue;
      }
      plan.push({ t, cwd });
    }

    // Prompt windows run from the previous unit, existing or recovered, and never reach back past the end of the
    // transcript's previous turn: prompts before it led to that turn, even when it has no unit.
    const index = new Map(session.turns.map((t, i) => [t, i]));
    const previousTurnEnd = (t: MergedTurn) => {
      const i = index.get(t) ?? 0;
      return i > 0 ? session.turns[i - 1].turn.end : undefined;
    };

    const created: ReviewUnit[] = [];
    if (plan.length > 0) {
      const lastEndMs = plan[plan.length - 1].t.endMs;
      // An existing unit newer than every recovered turn stays the session's open one: turns that only fill
      // in older history never supersede it.
      const existingIsNewest = units.some((u) => Date.parse(u.createdAt) > lastEndMs);
      const staled = existingIsNewest ? [] : supersedeOpenUnits(store, c.sessionId);

      const times = units.map((u) => u.createdAt);
      try {
        for (const [i, { t, cwd }] of plan.entries()) {
          const newest = i === plan.length - 1 && !existingIsNewest;
          const after = laterOf(latestBefore(times, t.endMs), previousTurnEnd(t));
          const unit = recoveredUnit(c.agent, c.sessionId, t, cwd, promptsInWindow(session.prompts, after, t.turn.end), newest);
          if (newest) unit.status = 'open';
          store.save(unit);
          created.push(unit);
          times.push(unit.createdAt);
          // Each save is a synchronous file write: a session with many turns must not hold the event loop.
          if (i % SAVES_PER_TICK === SAVES_PER_TICK - 1) await new Promise((resolve) => setImmediate(resolve));
        }
      } finally {
        // Announced even when a save failed part-way, so the panel shows what was changed.
        announceSuperseded(staled, bus, forks);
        for (const u of created) bus.emit({ type: 'unit.created', unitId: u.id, sessionId: c.sessionId, recovered: true });
        result.turns += created.length;
        if (created.length > 0) result.sessions += 1;
      }
    }

    trimBorrowedPrompts(units, created, covered, session, previousTurnEnd, c.sessionId);

    // Independent of the recovered turns: a running turn newer than every unit shows as responding.
    const open = session.open;
    if (open) {
      const sinceMs = Date.parse(open.turn.since);
      if ([...units, ...created].every((u) => Date.parse(u.createdAt) < sinceMs)) {
        const cwd = open.turn.cwd ?? open.from.parsed.cwd ?? fallbackCwd;
        result.open.push({
          agent: c.agent,
          sessionId: c.sessionId,
          transcriptPath: open.from.file.path,
          since: open.turn.since,
          ...(open.turn.prompt ? { prompt: open.turn.prompt } : {}),
          ...(open.turn.turnId ? { turnId: open.turn.turnId } : {}),
          ...(cwd ? { cwd } : {}),
        });
      }
    }
  };

  // Every session is read before any is applied, so turns copied between sessions are recovered once.
  const ready: ReadySession[] = [];
  for (const c of candidates) {
    if (forks?.isForkSession(c.sessionId)) continue;

    const read: ReadFile[] = [];
    const failed: { file: CandidateFile; attempts: number }[] = [];
    for (const file of c.files) {
      try {
        const parsed = await parse(c.agent, file.path, c.sessionId, { nowMs });
        read.push({ file, parsed, mtimeMs: await mtimeOf(file.path) });
      } catch (e) {
        // A retried file may be gone by now: nothing left to recover from it.
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue;
        const attempts = (file.attempts ?? 0) + 1;
        if (attempts >= MAX_RETRY_ATTEMPTS) {
          // Given up: the session is recovered from its readable copies.
          console.warn(`[reconcile] giving up on ${file.path} after ${attempts} failed reads: ${messageOf(e)}`);
          continue;
        }
        console.warn(`[reconcile] could not read ${file.path}: ${messageOf(e)}`);
        failed.push({ file, attempts });
      }
    }

    const excluded = read.find((r) => !r.parsed.interactive);
    if (excluded) {
      if (c.agent === 'codex') {
        const label = excluded.parsed.source ?? 'unknown';
        result.excludedSources[label] = (result.excludedSources[label] ?? 0) + 1;
      }
      continue;
    }
    if (failed.length > 0) {
      // Recovering from the readable copies now would move the session's window past the unread copy's
      // turns; the whole session is retried instead, each file with its own window.
      for (const f of failed) result.failed.push(retryEntry(f.file, f.attempts));
      for (const r of read) result.failed.push(retryEntry(r.file));
      continue;
    }
    if (read.length === 0) continue;
    ready.push({ c, read, session: merge(read) });
  }

  const skip = copiedTurnsToSkip(ready, store);
  for (const r of ready) {
    const { c, read, session } = r;
    try {
      await queue.run(c.sessionId, () => apply(c, session, skip.get(r)));
    } catch (e) {
      // One session must not stop the others; it is tried again on the next start.
      console.warn(`[reconcile] could not recover session ${c.sessionId}: ${messageOf(e)}`);
      for (const r of read) {
        const attempts = (r.file.attempts ?? 0) + 1;
        if (attempts >= MAX_RETRY_ATTEMPTS) console.warn(`[reconcile] giving up on ${r.file.path} after ${attempts} failed attempts`);
        else result.failed.push(retryEntry(r.file, attempts));
      }
      continue;
    }

    // A turn that looks ended but is still inside the parse's grace period is not recovered now. Should no
    // Stop arrive for it, the next start reads the file again from that turn's start; a live unit saved for it
    // meanwhile stands for it.
    for (const r of read) {
      const open = r.parsed.open;
      if (!r.parsed.pendingEnd || !open) continue;
      const sinceMs = Date.parse(open.since);
      result.failed.push(retryEntry({ path: r.file.path, sinceMs: Number.isFinite(sinceMs) ? sinceMs : r.file.sinceMs }));
    }
  }

  return result;
}
