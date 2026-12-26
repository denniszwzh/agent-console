import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { dataDir, pathKey } from './paths.js';
import { writeFileAtomic } from './remote/fs-atomic.js';

const VERSION = 1;
/** A lock this old was left by a process that died: saving takes milliseconds. */
const LOCK_STALE_MS = 10_000;
const LOCK_TRIES = 10;
const LOCK_WAIT_MS = 10;
/** Pause after a failed save, so a file that cannot be written does not slow down every listing. */
const RETRY_MS = 60_000;

interface WorktreeRecord {
  /** Folder of a git worktree that lies outside its repository. */
  folder: string;
  /** Root of its main repository. */
  repo: string;
}

/** What the file holds. 'foreign' was written by another version, 'damaged' is not readable as records. */
type Content = { kind: 'records'; records: WorktreeRecord[] } | { kind: 'missing' } | { kind: 'foreign' } | { kind: 'damaged'; reason: string };

function sleep(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function isCode(e: unknown, ...codes: string[]): boolean {
  return codes.includes((e as NodeJS.ErrnoException)?.code ?? '');
}

/** An absolute folder that is not on the network: looking at a network folder could block the server. */
export function isLocalFolder(p: unknown): p is string {
  return typeof p === 'string' && path.isAbsolute(p) && !/^[\\/]{2}/.test(p);
}

function parse(text: string): Content {
  let data: { version?: unknown; worktrees?: unknown } | null;
  try {
    data = JSON.parse(text) as typeof data;
  } catch (e) {
    return { kind: 'damaged', reason: (e as Error).message };
  }
  if (typeof data !== 'object' || data === null) return { kind: 'damaged', reason: 'not an object' };
  if (data.version !== undefined && data.version !== VERSION) return { kind: 'foreign' };
  if (data.version === undefined || !Array.isArray(data.worktrees)) return { kind: 'damaged', reason: 'no records' };
  const records = (data.worktrees as (Partial<WorktreeRecord> | null)[]).flatMap((r) =>
    isLocalFolder(r?.folder) && isLocalFolder(r.repo) ? [{ folder: r.folder, repo: r.repo }] : [],
  );
  return { kind: 'records', records };
}

/**
 * Remembers which repository a git worktree outside it belongs to, in <dataDir>/worktrees.json. Once such a
 * folder is deleted nothing on disk tells that any more. Records are only what was read from a worktree's own
 * `.git` file. No method throws: without the file, sessions of deleted worktrees are listed on their own.
 */
export class WorktreeRegistry {
  private readonly file: string;
  private readonly records = new Map<string, WorktreeRecord>();
  /** Keys of the records added, changed or forgotten since the last save. */
  private readonly unsaved = new Set<string>();
  private retryAt = 0;

  constructor(
    file?: string,
    private readonly now: () => number = Date.now,
  ) {
    this.file = file ?? path.join(dataDir(), 'worktrees.json');
    try {
      const content = this.read();
      if (content.kind === 'records') for (const r of content.records) this.records.set(pathKey(r.folder), r);
      else if (content.kind === 'missing') return;
      else if (content.kind === 'foreign') this.warn('it was written by another version; it is left as it is');
      else this.warn(content.reason);
    } catch (e) {
      this.warn((e as Error).message);
    }
  }

  /** Main repository recorded for this worktree folder. */
  repoOf(folder: string): string | undefined {
    return this.records.get(pathKey(folder))?.repo;
  }

  /** Records a worktree's repository, in memory until save(). False when that was already known. */
  remember(folder: string, repo: string): boolean {
    const key = pathKey(folder);
    const known = this.records.get(key);
    if (known && pathKey(known.repo) === pathKey(repo)) return false;
    this.records.set(key, { folder, repo });
    this.unsaved.add(key);
    return true;
  }

  /** Drops a record, in memory until save(). */
  forget(folder: string): void {
    const key = pathKey(folder);
    if (this.records.delete(key)) this.unsaved.add(key);
  }

  /** Writes changed records, if any, on top of what the file holds now. After a failure they are kept for a later save. */
  save(): void {
    if (this.unsaved.size === 0 || this.now() < this.retryAt) return;
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const token = this.lock();
      try {
        this.merge(token);
      } finally {
        this.unlock(token);
      }
      this.unsaved.clear();
    } catch (e) {
      this.retryAt = this.now() + RETRY_MS;
      this.warn(`not saved: ${(e as Error).message}`);
    }
  }

  private merge(token: string): void {
    const content = this.read();
    if (content.kind === 'foreign') return;
    if (content.kind === 'damaged') fs.renameSync(this.file, `${this.file}.damaged-${this.now()}`);
    if (content.kind === 'records') {
      // Another process may have added or forgotten records since this one read the file: start from what is there
      // now. What this one changed was just seen on disk, so that wins.
      const changed = [...this.unsaved].map((key) => [key, this.records.get(key)] as const);
      this.records.clear();
      for (const r of content.records) this.records.set(pathKey(r.folder), r);
      for (const [key, r] of changed) {
        if (r) this.records.set(key, r);
        else this.records.delete(key);
      }
    }
    // Two processes that find the same dead lock can both take it. The one that lost it must not write, or must
    // write again later: the other may have read the file before this write.
    this.checkLock(token);
    writeFileAtomic(this.file, `${JSON.stringify({ version: VERSION, worktrees: [...this.records.values()] }, null, 2)}\n`);
    this.checkLock(token);
  }

  /** Throws when the file exists but cannot be read. */
  private read(): Content {
    for (let attempt = 1; ; attempt++) {
      try {
        return parse(fs.readFileSync(this.file, 'utf8'));
      } catch (e) {
        if (isCode(e, 'ENOENT')) return { kind: 'missing' };
        // Windows may briefly lock the file (antivirus, backup).
        if (attempt >= 5 || !isCode(e, 'EPERM', 'EBUSY', 'EACCES')) throw e;
        sleep(LOCK_WAIT_MS * attempt);
      }
    }
  }

  /** Keeps two processes from saving at once, so neither drops the other's records. Throws when it stays taken. */
  private lock(): string {
    const lock = this.lockFile();
    const token = crypto.randomUUID();
    for (let attempt = 1; ; attempt++) {
      try {
        fs.writeFileSync(lock, token, { flag: 'wx' });
        return token;
      } catch (e) {
        // EPERM: on Windows, a lock file that is just being deleted.
        if (attempt >= LOCK_TRIES || !isCode(e, 'EEXIST', 'EPERM')) throw e;
      }
      const age = Date.now() - (fs.statSync(lock, { throwIfNoEntry: false })?.mtimeMs ?? Date.now());
      if (age > LOCK_STALE_MS) fs.rmSync(lock, { force: true });
      else sleep(LOCK_WAIT_MS);
    }
  }

  private lockFile(): string {
    return `${this.file}.lock`;
  }

  private checkLock(token: string): void {
    if (fs.readFileSync(this.lockFile(), 'utf8') !== token) throw new Error('another process took the lock over');
  }

  private unlock(token: string): void {
    try {
      this.checkLock(token);
      fs.rmSync(this.lockFile(), { force: true });
    } catch {
      // Not this process's lock any more, or not removable now: it then counts as dead after a while.
    }
  }

  private warn(reason: string): void {
    console.warn(`[worktrees] ${this.file}: ${reason}`);
  }
}
