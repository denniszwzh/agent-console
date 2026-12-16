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
  /**
   * Taken before the server started listening; later turns belong to the live Stop hook. Units created at or
   * after a session's cutoff (this, or an earlier unfinished run's start carried by its files) are live units.
   */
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

function retryEntry(f: CandidateFile, untilMs: number, attempts?: number): RetryEntry {
  return { path: f.path, since: iso(f.sinceMs), until: iso(untilMs), ...(attempts !== undefined ? { attempts } : {}) };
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
 * The ended turn a live unit (saved after startup) stands for: the last turn that ended at or before the
 * unit was created, unless the transcript shows a later turn starting in between. In that case the unit
 * is that later turn's (its Stop arrived while the parse saw the turn as still running), not this one.
 */
function coveredBy(createdMs: number, s: MergedSession): MergedTurn | undefined {
  let last: MergedTurn | undefined;
  for (const t of s.turns) if (t.endMs <= createdMs) last = t;
  if (!last) return undefined;
  const starts = [
    ...s.turns.map((t) => t.turn.start),
    ...s.prompts.map((p) => p.at),
    ...(s.open ? [s.open.turn.since] : []),
  ].map((v) => Date.parse(v));
  const lastEnd = last.endMs;
  return starts.some((ms) => ms > lastEnd && ms <= createdMs) ? undefined : last;
}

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
 * Recreates units for turns that ended while the server was down, one candidate session at a time.
 * Files are parsed outside the session queue; deciding and saving run inside it, after any live Stop
 * that arrived first, so the two never make a unit for the same turn. Existing units are never
 * rewritten, except that an open one becomes stale when a recovered turn is newer.
 */
export async function reconcile(candidates: Candidate[], deps: ReconcileDeps): Promise<ReconcileResult> {
  const { store, bus, queue, forks, startedAtMs } = deps;
  const parse = deps.parse ?? parseTranscript;
  const nowMs = deps.nowMs ?? Date.now();
  const result: ReconcileResult = { turns: 0, sessions: 0, failed: [], excludedSources: {}, open: [] };

  /** Runs in the session's queue: decides which turns are missing and saves them. */
  const apply = async (c: Candidate, session: MergedSession, cutoffMs: number) => {
    const units = store.listBySession(c.sessionId);
    const before = units.filter((u) => Date.parse(u.createdAt) < cutoffMs);
    const live = units.filter((u) => Date.parse(u.createdAt) >= cutoffMs);
    const lastBeforeMs = before.reduce((max, u) => Math.max(max, Date.parse(u.createdAt)), -Infinity);

    const covered = new Set<MergedTurn>();
    for (const u of live) {
      const t = coveredBy(Date.parse(u.createdAt), session);
      if (t) covered.add(t);
    }
    // Turns up to this start, not just up to the cutoff: those that ended while the server was down again
    // after an unfinished run are missing too; the ones its live units stand for are covered.
    const keep = session.turns.filter((t) => {
      const after = Math.max(t.sinceMs, lastBeforeMs);
      return after < t.endMs && t.endMs < startedAtMs && !covered.has(t);
    });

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

    const created: ReviewUnit[] = [];
    if (plan.length > 0) {
      const lastEndMs = plan[plan.length - 1].t.endMs;
      // A live unit newer than every recovered turn stays the session's open one.
      const liveIsNewest = live.some((u) => Date.parse(u.createdAt) > lastEndMs);
      const staled = liveIsNewest ? [] : supersedeOpenUnits(store, c.sessionId);

      // Prompt windows run from the previous unit, existing or recovered.
      const times = units.map((u) => u.createdAt);
      try {
        for (const [i, { t, cwd }] of plan.entries()) {
          const newest = i === plan.length - 1 && !liveIsNewest;
          let previous: string | undefined;
          for (const at of times) {
            if (Date.parse(at) < t.endMs && (previous === undefined || Date.parse(at) > Date.parse(previous))) previous = at;
          }
          const unit = recoveredUnit(c.agent, c.sessionId, t, cwd, promptsInWindow(session.prompts, previous, t.turn.end), newest);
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

  for (const c of candidates) {
    if (forks?.isForkSession(c.sessionId)) continue;

    // Units created at or after the cutoff are live; before it, the latest unit marks how far the session
    // was handled. An earlier run that did not finish this session left its own start as the cutoff, so
    // live units created while it ran are not mistaken for that point.
    const cutoffMs = Math.min(startedAtMs, ...c.files.map((f) => f.untilMs ?? Infinity));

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
      for (const f of failed) result.failed.push(retryEntry(f.file, cutoffMs, f.attempts));
      for (const r of read) result.failed.push(retryEntry(r.file, cutoffMs));
      continue;
    }
    if (read.length === 0) continue;

    const session = merge(read);
    try {
      await queue.run(c.sessionId, () => apply(c, session, cutoffMs));
    } catch (e) {
      // One session must not stop the others; it is tried again on the next start.
      console.warn(`[reconcile] could not recover session ${c.sessionId}: ${messageOf(e)}`);
      for (const r of read) {
        const attempts = (r.file.attempts ?? 0) + 1;
        if (attempts >= MAX_RETRY_ATTEMPTS) console.warn(`[reconcile] giving up on ${r.file.path} after ${attempts} failed attempts`);
        else result.failed.push(retryEntry(r.file, cutoffMs, attempts));
      }
      continue;
    }

    // A turn that looks ended but is still inside the parse's grace period is not recovered now. Should no
    // Stop arrive for it, the next start reads the file again from that turn's start (with this cutoff, so
    // a live unit for it still counts as live).
    for (const r of read) {
      const open = r.parsed.open;
      if (!r.parsed.pendingEnd || !open) continue;
      const sinceMs = Date.parse(open.since);
      result.failed.push(retryEntry({ path: r.file.path, sinceMs: Number.isFinite(sinceMs) ? sinceMs : r.file.sinceMs }, cutoffMs));
    }
  }

  return result;
}
