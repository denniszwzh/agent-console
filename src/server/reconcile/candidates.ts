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
}

export interface Candidate {
  agent: AgentKind;
  sessionId: string;
  files: CandidateFile[];
}

const TAIL_BYTES = 64 * 1024;

async function entries(dir: string): Promise<{ name: string; dir: boolean; file: boolean }[]> {
  try {
    const list = await fsp.readdir(dir, { withFileTypes: true });
    return list.map((d) => ({ name: d.name, dir: d.isDirectory(), file: d.isFile() }));
  } catch {
    return [];
  }
}

/** Timestamp of the last record that has one, within the last 64 KB of the file. */
async function lastRecordTime(file: string): Promise<number | undefined> {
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
        if (Number.isFinite(ms)) return ms;
      } catch {
        // Partial or damaged line: try the previous one.
      }
    }
  } catch {
    // Unreadable now: the caller treats it as no timestamp.
  } finally {
    await handle?.close().catch(() => undefined);
  }
  return undefined;
}

export async function findCandidates(opts: {
  claudeHome: string;
  codexHome: string;
  sinceMs: number;
  retry: RetryEntry[];
}): Promise<Candidate[]> {
  const groups = new Map<string, Candidate>();
  const add = (agent: AgentKind, sessionId: string, file: string, sinceMs: number) => {
    if (!isSafeId(sessionId)) return;
    const key = `${agent}:${sessionId}`;
    let c = groups.get(key);
    if (!c) groups.set(key, (c = { agent, sessionId, files: [] }));
    const known = c.files.find((f) => f.path === file);
    if (known) known.sinceMs = Math.min(known.sinceMs, sinceMs);
    else c.files.push({ path: file, sinceMs });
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
      } catch {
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
          if (last !== undefined && last >= opts.sinceMs) add('codex', id, file, opts.sinceMs);
        }
      }
    }
  }

  // Retry files are always listed, with their own window start.
  for (const r of opts.retry) {
    const since = Date.parse(r.since);
    const base = path.basename(r.path);
    const codexId = ROLLOUT_NAME.exec(base)?.[1];
    if (codexId) add('codex', codexId, r.path, Number.isFinite(since) ? since : opts.sinceMs);
    else if (base.endsWith('.jsonl')) {
      add('claude', base.slice(0, -'.jsonl'.length), r.path, Number.isFinite(since) ? since : opts.sinceMs);
    }
  }

  return [...groups.values()];
}
