import fsp from 'node:fs/promises';
import path from 'node:path';
import { isSafeId } from '../../shared/ids.js';
import type { AgentKind } from '../../shared/types.js';
import { ROLLOUT_NAME } from '../session-meta.js';
import type { RetryEntry } from './state.js';

export interface CandidateFile {
  path: string;
  /** Window start for this file (retry entries keep their own). */
  sinceMs: number;
  /** Cutoff of an earlier run that did not finish this file (retry entry or unfinished run). */
  untilMs?: number;
  /** Failed reads so far (retry entries only). */
  attempts?: number;
}

export interface Candidate {
  agent: AgentKind;
  sessionId: string;
  files: CandidateFile[];
}

const TAIL_BYTES = 64 * 1024;

const codeOf = (e: unknown) => (e as NodeJS.ErrnoException).code ?? (e as Error).message;

async function entries(dir: string): Promise<{ name: string; dir: boolean; file: boolean }[]> {
  try {
    const list = await fsp.readdir(dir, { withFileTypes: true });
    return list.map((d) => ({ name: d.name, dir: d.isDirectory(), file: d.isFile() }));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`[reconcile] could not list ${dir}: ${codeOf(e)}`);
    return [];
  }
}

type TailTime = { ms: number } | { none: 'small' | 'large' } | { error: unknown };

/**
 * Timestamp of the last record that has one, within the last 64 KB of the file. `large` means no timestamp
 * was found but the file is longer than the tail (its last record may be larger than 64 KB).
 */
async function lastRecordTime(file: string): Promise<TailTime> {
  let handle: fsp.FileHandle | undefined;
  try {
    handle = await fsp.open(file, 'r');
    const { size } = await handle.stat();
    const start = Math.max(0, size - TAIL_BYTES);
    const buf = Buffer.alloc(size - start);
    const { bytesRead } = await handle.read(buf, 0, buf.length, start);
    let lines = buf.subarray(0, bytesRead).toString('utf8').split('\n');
    if (start > 0) lines = lines.slice(1); // The first line may be cut in half.
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].trim()) continue;
      try {
        const ts = (JSON.parse(lines[i]) as { timestamp?: unknown }).timestamp;
        const ms = typeof ts === 'string' ? Date.parse(ts) : NaN;
        if (Number.isFinite(ms)) return { ms };
      } catch {
        // Partial or damaged line: try the previous one.
      }
    }
    return { none: start > 0 ? 'large' : 'small' };
  } catch (e) {
    return { error: e };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export async function findCandidates(opts: {
  claudeHome: string;
  codexHome: string;
  sinceMs: number;
  /** Start of an earlier run that never finished: the cutoff for every file. */
  untilMs?: number;
  retry: RetryEntry[];
}): Promise<Candidate[]> {
  const groups = new Map<string, Candidate>();
  const add = (agent: AgentKind, sessionId: string, file: string, sinceMs: number, extra: { untilMs?: number; attempts?: number } = {}) => {
    if (!isSafeId(sessionId)) return;
    const key = `${agent}:${sessionId}`;
    let c = groups.get(key);
    if (!c) groups.set(key, (c = { agent, sessionId, files: [] }));
    const untils = [opts.untilMs, extra.untilMs].filter((v): v is number => v !== undefined);
    let f = c.files.find((x) => x.path === file);
    if (f) f.sinceMs = Math.min(f.sinceMs, sinceMs);
    else c.files.push((f = { path: file, sinceMs }));
    if (f.untilMs !== undefined) untils.push(f.untilMs);
    if (untils.length > 0) f.untilMs = Math.min(...untils);
    if (extra.attempts !== undefined) f.attempts = Math.max(f.attempts ?? 0, extra.attempts);
  };

  // Claude: <claudeHome>/projects/<project>/<session>.jsonl, top level only.
  const projects = path.join(opts.claudeHome, 'projects');
  for (const p of await entries(projects)) {
    if (!p.dir) continue;
    const dir = path.join(projects, p.name);
    for (const f of await entries(dir)) {
      if (!f.file || !f.name.endsWith('.jsonl')) continue;
      const file = path.join(dir, f.name);
      try {
        if ((await fsp.stat(file)).mtimeMs < opts.sinceMs) continue;
      } catch (e) {
        // Gone since the listing: nothing to recover.
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`[reconcile] could not stat ${file}: ${codeOf(e)}`);
        continue;
      }
      add('claude', f.name.slice(0, -'.jsonl'.length), file, opts.sinceMs);
    }
  }

  // Codex: <codexHome>/sessions/YYYY/MM/DD/rollout-...-<id>.jsonl; the last record time decides, never mtime.
  const root = path.join(opts.codexHome, 'sessions');
  for (const y of await entries(root)) {
    if (!y.dir) continue;
    for (const m of await entries(path.join(root, y.name))) {
      if (!m.dir) continue;
      for (const d of await entries(path.join(root, y.name, m.name))) {
        if (!d.dir) continue;
        const dir = path.join(root, y.name, m.name, d.name);
        for (const f of await entries(dir)) {
          const id = f.file ? ROLLOUT_NAME.exec(f.name)?.[1] : undefined;
          if (!id) continue;
          const file = path.join(dir, f.name);
          const last = await lastRecordTime(file);
          if ('ms' in last) {
            if (last.ms >= opts.sinceMs) add('codex', id, file, opts.sinceMs);
          } else if ('none' in last) {
            // A last record larger than the tail: the parse and the time rules decide.
            if (last.none === 'large') add('codex', id, file, opts.sinceMs);
          } else if ((last.error as NodeJS.ErrnoException).code !== 'ENOENT') {
            // Listed anyway: reconcile reads it again and puts it on the retry list if that fails too.
            console.warn(`[reconcile] could not read the end of ${file}: ${codeOf(last.error)}`);
            add('codex', id, file, opts.sinceMs);
          }
        }
      }
    }
  }

  // Retry files are always listed, with their own window start.
  for (const r of opts.retry) {
    const since = Date.parse(r.since);
    const until = r.until !== undefined ? Date.parse(r.until) : NaN;
    const extra = { ...(Number.isFinite(until) ? { untilMs: until } : {}), ...(r.attempts !== undefined ? { attempts: r.attempts } : {}) };
    const base = path.basename(r.path);
    const codexId = ROLLOUT_NAME.exec(base)?.[1];
    if (codexId) add('codex', codexId, r.path, Number.isFinite(since) ? since : opts.sinceMs, extra);
    else if (base.endsWith('.jsonl')) {
      add('claude', base.slice(0, -'.jsonl'.length), r.path, Number.isFinite(since) ? since : opts.sinceMs, extra);
    }
  }

  return [...groups.values()];
}
