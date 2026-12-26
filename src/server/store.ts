import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { isSafeId } from '../shared/ids.js';
import type { AgentKind, ReviewUnit, SessionSummary } from '../shared/types.js';
import { normalizeLegacyUnit } from './legacy.js';
import { dataDir } from './paths.js';

/** What the index keeps per unit: enough to list and order without reading the file. */
interface IndexEntry {
  sessionId: string;
  createdAt: string;
  agent: AgentKind;
  cwd: string;
  transcriptPath?: string;
  /** True while the unit has no `prompts` yet (see PromptBackfill). */
  needsPrompts: boolean;
  /** Ids of the unit's threads, for ThreadEngine's thread -> unit map. */
  threadIds: string[];
  /** Fork session ids of the unit's threads (ThreadEngine.isForkSession). */
  forkSessionIds: string[];
  /** An open unit with a thread still 'answering': its run was cut off by a restart. */
  interrupted: boolean;
}

/** What ThreadEngine needs about one unit at startup, without reading its file. */
export interface UnitThreads {
  unitId: string;
  threadIds: string[];
  forkSessionIds: string[];
  interrupted: boolean;
}

/** File stamp an index entry was derived from; a different stamp means the file must be read again. */
interface Stamp {
  mtimeMs: number;
  size: number;
  /** When the stamp was taken; see RACY_MS. */
  atMs: number;
}

/**
 * The persisted index (`<dataDir>/units-index.json`): a cache of the entries, so a start reads only the unit
 * files that changed since it was written. Deleting it is always safe; the next start reads every file.
 */
interface PersistedIndex {
  version: number;
  entries: Record<string, Stamp & { entry: IndexEntry }>;
}

/** Bump whenever IndexEntry, or how it is derived from a unit file (normalizeLegacyUnit included), changes. */
const INDEX_VERSION = 1;
const INDEX_FILE = 'units-index.json';
/**
 * A file whose mtime is this close to the moment it was stamped could have changed again within the same
 * timestamp tick (coarse on FAT or some network shares) without changing its stamp; such a file is read again
 * at the next start rather than trusted. Units saved during a run are therefore read once more at the next
 * start, and trusted from then on.
 */
const RACY_MS = 2_000;
/** The index is written at most this often while saves keep coming (a thread run saves often). */
const FLUSH_DELAY_MS = 2_000;

function entryOf(u: ReviewUnit): IndexEntry {
  // Malformed threads are left out rather than making the whole unit unreadable.
  const threads = (Array.isArray(u.threads) ? u.threads : []).filter((t) => typeof t === 'object' && t !== null);
  return {
    sessionId: u.sessionId,
    createdAt: u.createdAt,
    agent: u.agent,
    cwd: u.cwd,
    transcriptPath: u.transcriptPath,
    needsPrompts: u.prompts === undefined,
    threadIds: threads.map((t) => t.id),
    forkSessionIds: threads.flatMap((t) => (t.sessionId ? [t.sessionId] : [])),
    interrupted: u.status === 'open' && threads.some((t) => t.status === 'answering'),
  };
}

const isStrings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** A string, or missing: an entry keeps whatever an odd unit file held, as the in-memory index always did. */
const isOptString = (v: unknown): boolean => v === undefined || typeof v === 'string';

function isEntry(e: unknown): e is IndexEntry {
  const x = e as IndexEntry | null;
  return (
    typeof x === 'object' && x !== null &&
    isOptString(x.sessionId) && isOptString(x.createdAt) && isOptString(x.agent) &&
    isOptString(x.cwd) && isOptString(x.transcriptPath) &&
    typeof x.needsPrompts === 'boolean' && isStrings(x.threadIds) && isStrings(x.forkSessionIds) &&
    typeof x.interrupted === 'boolean'
  );
}

/** Reads the persisted index; null when it is missing, unreadable, or from another version. */
function readPersisted(file: string): Map<string, { stamp: Stamp; entry: IndexEntry }> | null {
  let data: PersistedIndex;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8')) as PersistedIndex;
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null || data.version !== INDEX_VERSION) return null;
  if (typeof data.entries !== 'object' || data.entries === null) return null;
  const entries = new Map<string, { stamp: Stamp; entry: IndexEntry }>();
  for (const [id, v] of Object.entries(data.entries)) {
    if (typeof v?.mtimeMs !== 'number' || typeof v.size !== 'number' || typeof v.atMs !== 'number' || !isEntry(v.entry)) continue;
    entries.set(id, { stamp: { mtimeMs: v.mtimeMs, size: v.size, atMs: v.atMs }, entry: v.entry });
  }
  return entries;
}

function stampOf(file: string): Stamp | undefined {
  try {
    const atMs = Date.now();
    const st = fs.statSync(file);
    return { mtimeMs: st.mtimeMs, size: st.size, atMs };
  } catch {
    return undefined;
  }
}

export class UnitStore {
  /** unitId -> entry; built at construction (from the persisted index and changed files), then kept by save(). */
  private index = new Map<string, IndexEntry>();
  /** sessionId -> unitIds */
  private bySession = new Map<string, Set<string>>();
  /** unitId -> stamp of the file its entry came from; entries without one are not persisted. */
  private stamps = new Map<string, Stamp>();
  /** The units directory, created once here: every read and write would otherwise pay for a mkdir. */
  private readonly dir: string;
  private readonly indexFile: string;
  private flushTimer: NodeJS.Timeout | undefined;

  constructor() {
    const home = dataDir();
    this.dir = path.join(home, 'units');
    this.indexFile = path.join(home, INDEX_FILE);
    fs.mkdirSync(this.dir, { recursive: true });
    const cached = readPersisted(this.indexFile);
    let reused = 0;
    // Directory order, as a full scan would insert them: listSessions breaks createdAt ties by this order.
    for (const name of fs.readdirSync(this.dir)) {
      if (!name.endsWith('.json')) continue;
      const id = name.slice(0, -'.json'.length);
      if (!isSafeId(id)) continue;
      const file = path.join(this.dir, name);
      // Stamp before reading: a change made after this point leaves a stale stamp, never a stale entry.
      const stamp = stampOf(file);
      const hit = cached?.get(id);
      if (
        hit && stamp &&
        hit.stamp.mtimeMs === stamp.mtimeMs && hit.stamp.size === stamp.size &&
        hit.stamp.mtimeMs < hit.stamp.atMs - RACY_MS
      ) {
        this.setEntry(id, hit.entry);
        this.stamps.set(id, hit.stamp);
        reused++;
        continue;
      }
      try {
        const u = this.get(id);
        if (u) {
          this.indexUnit(u);
          // A file holding another unit's id: its stamp says nothing about that unit's own file.
          if (stamp && u.id === id) this.stamps.set(id, stamp);
          else this.stamps.delete(u.id);
        }
      } catch (e) {
        console.warn(`[store] skipping unreadable unit file ${name}: ${(e as Error).message}`);
      }
    }
    // Rewrite it unless it already describes exactly what was found.
    if (!cached || reused !== this.index.size || reused !== cached.size) this.flushIndex();
  }

  private setEntry(id: string, entry: IndexEntry): void {
    const prev = this.index.get(id);
    if (prev && prev.sessionId !== entry.sessionId) this.bySession.get(prev.sessionId)?.delete(id);
    this.index.set(id, entry);
    let ids = this.bySession.get(entry.sessionId);
    if (!ids) this.bySession.set(entry.sessionId, (ids = new Set()));
    ids.add(id);
  }

  private indexUnit(u: ReviewUnit): void {
    this.setEntry(u.id, entryOf(u));
  }

  /** Writes the persisted index now. A failure only costs the next start some reading. */
  flushIndex(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
    const entries: PersistedIndex['entries'] = {};
    for (const [id, entry] of this.index) {
      const stamp = this.stamps.get(id);
      if (stamp) entries[id] = { ...stamp, entry };
    }
    const data: PersistedIndex = { version: INDEX_VERSION, entries };
    const tmp = `${this.indexFile}.${crypto.randomUUID()}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(data));
      fs.renameSync(tmp, this.indexFile);
    } catch (e) {
      try { fs.unlinkSync(tmp); } catch { /* ignore */ }
      // ENOENT: the data directory is gone (a test's throwaway home); nothing to keep the index for.
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`[store] could not write ${INDEX_FILE}: ${(e as Error).message}`);
    }
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => this.flushIndex(), FLUSH_DELAY_MS);
    this.flushTimer.unref();
  }

  /** Atomic write: temp file in the same directory, then rename. */
  save(u: ReviewUnit): void {
    // The id becomes a file name: never let it climb out of the units directory.
    if (!isSafeId(u.id)) throw new Error(`invalid unit id: ${JSON.stringify(u.id)}`);
    const final = path.join(this.dir, `${u.id}.json`);
    const tmp = path.join(this.dir, `.${u.id}.${crypto.randomUUID()}.tmp`);
    const json = JSON.stringify(u);
    try {
      fs.writeFileSync(tmp, json);
    } catch (e) {
      // The directory was removed while running: create it again.
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      fs.mkdirSync(this.dir, { recursive: true });
      fs.writeFileSync(tmp, json);
    }
    for (let attempt = 0; ; attempt++) {
      try {
        fs.renameSync(tmp, final);
        this.indexUnit(u);
        const stamp = stampOf(final);
        if (stamp) this.stamps.set(u.id, stamp);
        else this.stamps.delete(u.id);
        this.scheduleFlush();
        return;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if ((code === 'EPERM' || code === 'EBUSY') && attempt < 5) {
          // Windows may briefly lock the target (AV, OneDrive); back off and retry.
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1));
          continue;
        }
        try { fs.unlinkSync(tmp); } catch { /* ignore */ }
        throw e;
      }
    }
  }

  get(id: string): ReviewUnit | null {
    if (!isSafeId(id)) return null;
    const file = path.join(this.dir, `${id}.json`);
    let raw: string;
    for (let attempt = 0; ; attempt++) {
      try {
        raw = fs.readFileSync(file, 'utf8');
        break;
      } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === 'ENOENT') return null;
        // Windows may briefly refuse a file that save() is replacing (or AV / OneDrive holds); a list that
        // skipped it would make the unit vanish and come back, which the panel takes for a new reply.
        if ((code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') && attempt < 5) {
          Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20 * (attempt + 1));
          continue;
        }
        throw e;
      }
    }
    // Corrupt JSON is surfaced to the caller rather than hidden as "not found".
    return normalizeLegacyUnit(JSON.parse(raw) as ReviewUnit);
  }

  /** Reads one indexed unit for a list; an unreadable file is skipped with a warning. */
  readForList(id: string): ReviewUnit | null {
    try {
      return this.get(id);
    } catch (e) {
      console.warn(`[store] skipping unreadable unit file ${id}.json: ${(e as Error).message}`);
      return null;
    }
  }

  private sessionIdsByAge(sessionId: string): string[] {
    const ids = [...(this.bySession.get(sessionId) ?? [])];
    return ids.sort((a, b) => (this.index.get(a)?.createdAt ?? '').localeCompare(this.index.get(b)?.createdAt ?? ''));
  }

  listBySession(sessionId: string): ReviewUnit[] {
    const units: ReviewUnit[] = [];
    for (const id of this.sessionIdsByAge(sessionId)) {
      const u = this.readForList(id);
      if (u) units.push(u);
    }
    return units;
  }

  /** True when any unit of the session has no prompts yet; answered from the index, no file reads. */
  needsPrompts(sessionId: string): boolean {
    for (const id of this.bySession.get(sessionId) ?? []) if (this.index.get(id)?.needsPrompts) return true;
    return false;
  }

  /** createdAt of the session's newest unit, other than `exceptId`, created before `createdAt`; from the index. */
  createdAtBefore(sessionId: string, createdAt: string, exceptId?: string): string | undefined {
    const ms = Date.parse(createdAt);
    let found: string | undefined;
    let foundMs = -Infinity;
    for (const id of this.bySession.get(sessionId) ?? []) {
      const at = id === exceptId ? undefined : this.index.get(id)?.createdAt;
      const t = at === undefined ? NaN : Date.parse(at);
      if (t < ms && t > foundMs) {
        found = at;
        foundMs = t;
      }
    }
    return found;
  }

  latestForSession(sessionId: string): ReviewUnit | null {
    const ids = this.sessionIdsByAge(sessionId);
    for (let i = ids.length - 1; i >= 0; i--) {
      const u = this.readForList(ids[i]);
      if (u) return u;
    }
    return null;
  }

  /** Transcript path of the session's newest unit that has one. */
  transcriptPathFor(sessionId: string): string | undefined {
    const ids = this.sessionIdsByAge(sessionId);
    for (let i = ids.length - 1; i >= 0; i--) {
      const p = this.index.get(ids[i])?.transcriptPath;
      if (p) return p;
    }
    return undefined;
  }

  /** Every unit's threads from the index, sessions newest first and units oldest first (the listing order). */
  threadIndex(): UnitThreads[] {
    const out: UnitThreads[] = [];
    for (const s of this.listSessions()) {
      for (const id of this.sessionIdsByAge(s.sessionId)) {
        const e = this.index.get(id);
        if (e) out.push({ unitId: id, threadIds: [...e.threadIds], forkSessionIds: [...e.forkSessionIds], interrupted: e.interrupted });
      }
    }
    return out;
  }

  /** Every folder a turn of any session ended in, once each. */
  folders(): string[] {
    return [...new Set([...this.index.values()].map((e) => e.cwd))];
  }

  listSessions(): SessionSummary[] {
    const bySession = new Map<string, SessionSummary>();
    for (const e of this.index.values()) {
      const cur = bySession.get(e.sessionId);
      if (!cur || e.createdAt > cur.lastActivity) {
        bySession.set(e.sessionId, { sessionId: e.sessionId, agent: e.agent, cwd: e.cwd, lastActivity: e.createdAt });
      }
    }
    return [...bySession.values()].sort((a, b) => b.lastActivity.localeCompare(a.lastActivity));
  }
}
