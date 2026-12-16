import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findCandidates } from '../../src/server/reconcile/candidates.js';

let root: string;
let claudeHome: string;
let codexHome: string;
const SINCE = Date.parse('2026-12-10T00:00:00Z');

function put(file: string, text = '{}\n', mtimeMs?: number): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  if (mtimeMs !== undefined) fs.utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
  return file;
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'reconcile-cand-'));
  claudeHome = path.join(root, 'claude');
  codexHome = path.join(root, 'codex');
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

const recent = SINCE + 86_400_000;
const old = SINCE - 86_400_000;

describe('findCandidates', () => {
  it('groups every copy of a Claude session and applies the mtime filter', async () => {
    const a = put(path.join(claudeHome, 'projects/p1/s1.jsonl'), '{}\n', recent);
    const b = put(path.join(claudeHome, 'projects/p2/s1.jsonl'), '{}\n', recent);
    put(path.join(claudeHome, 'projects/p1/old.jsonl'), '{}\n', old);
    put(path.join(claudeHome, 'projects/p1/s1/subagents/x.jsonl'), '{}\n', recent);
    put(path.join(claudeHome, 'projects/p1/bad name.jsonl'), '{}\n', recent);
    const out = await findCandidates({ claudeHome, codexHome, sinceMs: SINCE, retry: [] });
    expect(out.map((c) => c.sessionId)).toEqual(['s1']);
    expect(out[0].agent).toBe('claude');
    expect(out[0].files.map((f) => f.path).sort()).toEqual([a, b].sort());
    expect(out[0].files.every((f) => f.sinceMs === SINCE)).toBe(true);
  });

  it('lists retry files with their own since, keeping the earlier when both match', async () => {
    const oldFile = put(path.join(claudeHome, 'projects/p1/old.jsonl'), '{}\n', old);
    const newFile = put(path.join(claudeHome, 'projects/p1/new.jsonl'), '{}\n', recent);
    const earlier = Date.parse('2026-12-01T00:00:00Z');
    const out = await findCandidates({
      claudeHome,
      codexHome,
      sinceMs: SINCE,
      retry: [
        { path: oldFile, since: new Date(earlier).toISOString() },
        { path: newFile, since: new Date(earlier).toISOString() },
      ],
    });
    const byId = new Map(out.map((c) => [c.sessionId, c]));
    expect(byId.get('old')?.files).toEqual([{ path: oldFile, sinceMs: earlier }]);
    expect(byId.get('new')?.files).toEqual([{ path: newFile, sinceMs: earlier }]);
  });

  it('uses the last record timestamp for Codex, not mtime', async () => {
    const line = (ts: string) => JSON.stringify({ timestamp: ts, type: 'event_msg' }) + '\n';
    const f = put(
      path.join(codexHome, 'sessions/2026/12/05/rollout-2026-12-05T01-02-03-t1.jsonl'),
      line('2026-12-05T01:02:03Z') + line('2026-12-12T00:00:00Z') + '{"no":"timestamp"}\n',
      Date.parse('2026-01-01T00:00:00Z'),
    );
    put(
      path.join(codexHome, 'sessions/2026/12/01/rollout-2026-12-01T01-02-03-t2.jsonl'),
      line('2026-12-01T01:02:03Z'),
      recent,
    );
    const out = await findCandidates({ claudeHome, codexHome, sinceMs: SINCE, retry: [] });
    expect(out).toEqual([{ agent: 'codex', sessionId: 't1', files: [{ path: f, sinceMs: SINCE }] }]);
  });

  it('reads only the tail of a large Codex rollout and skips the partial first line', async () => {
    const filler = JSON.stringify({ timestamp: '2026-12-11T00:00:00Z', pad: 'x'.repeat(100_000) }) + '\n';
    const tail = JSON.stringify({ timestamp: '2026-12-01T00:00:00Z' }) + '\n';
    const f = put(path.join(codexHome, 'sessions/2026/12/01/rollout-2026-12-01T01-02-03-big.jsonl'), filler + tail);
    const out = await findCandidates({ claudeHome, codexHome, sinceMs: SINCE, retry: [] });
    // The tail window holds a partial filler line (skipped) and the old record, so it is not a candidate.
    expect(out).toEqual([]);
    expect(fs.existsSync(f)).toBe(true);
  });

  it('a Codex rollout whose last record is larger than the tail is still a candidate', async () => {
    const huge = JSON.stringify({ timestamp: '2026-12-01T00:00:00Z', pad: 'x'.repeat(100_000) }) + '\n';
    const f = put(path.join(codexHome, 'sessions/2026/12/01/rollout-2026-12-01T01-02-03-huge.jsonl'), huge);
    const out = await findCandidates({ claudeHome, codexHome, sinceMs: SINCE, retry: [] });
    // No timestamp fits in the tail: the parse and the time rules decide instead.
    expect(out).toEqual([{ agent: 'codex', sessionId: 'huge', files: [{ path: f, sinceMs: SINCE }] }]);
  });

  it('a small Codex rollout without any timestamp is not a candidate', async () => {
    put(path.join(codexHome, 'sessions/2026/12/01/rollout-2026-12-01T01-02-03-none.jsonl'), '{"no":"timestamp"}\n');
    expect(await findCandidates({ claudeHome, codexHome, sinceMs: SINCE, retry: [] })).toEqual([]);
  });

  it('a Codex rollout that cannot be opened is a candidate, with a warning', async () => {
    const f = put(path.join(codexHome, 'sessions/2026/12/01/rollout-2026-12-01T01-02-03-busy.jsonl'), '{}\n');
    const open = fsp.open.bind(fsp);
    vi.spyOn(fsp, 'open').mockImplementation(async (p, ...rest) => {
      if (String(p) === f) throw Object.assign(new Error('EBUSY: resource busy'), { code: 'EBUSY' });
      return open(p, ...(rest as []));
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const out = await findCandidates({ claudeHome, codexHome, sinceMs: SINCE, retry: [] });
    // Reconcile reads it again: a lasting failure puts it on the retry list with this window.
    expect(out).toEqual([{ agent: 'codex', sessionId: 'busy', files: [{ path: f, sinceMs: SINCE }] }]);
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/busy\.jsonl.*EBUSY/));
  });

  it('carries the cutoff and attempts of retry entries and the pending run', async () => {
    const a = put(path.join(claudeHome, 'projects/p1/a.jsonl'), '{}\n', recent);
    const b = put(path.join(claudeHome, 'projects/p1/b.jsonl'), '{}\n', recent);
    const pending = Date.parse('2026-12-12T00:00:00Z');
    const until = Date.parse('2026-12-11T00:00:00Z');
    const out = await findCandidates({
      claudeHome,
      codexHome,
      sinceMs: SINCE,
      untilMs: pending,
      retry: [{ path: a, since: new Date(SINCE).toISOString(), until: new Date(until).toISOString(), attempts: 2 }],
    });
    const byId = new Map(out.map((c) => [c.sessionId, c]));
    expect(byId.get('a')?.files).toEqual([{ path: a, sinceMs: SINCE, untilMs: until, attempts: 2 }]);
    expect(byId.get('b')?.files).toEqual([{ path: b, sinceMs: SINCE, untilMs: pending }]);
  });

  it('warns about folders and Claude files it cannot read', async () => {
    put(path.join(claudeHome, 'projects/p1/s1.jsonl'), '{}\n', recent);
    const denied = put(path.join(claudeHome, 'projects/p2/s2.jsonl'), '{}\n', recent);
    const codexDay = path.join(codexHome, 'sessions/2026/12/01');
    fs.mkdirSync(codexDay, { recursive: true });
    const readdir = fsp.readdir.bind(fsp);
    vi.spyOn(fsp, 'readdir').mockImplementation((async (p: string, o: never) => {
      if (String(p) === codexDay) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' });
      return readdir(p, o);
    }) as never);
    const stat = fsp.stat.bind(fsp);
    vi.spyOn(fsp, 'stat').mockImplementation((async (p: string) => {
      if (String(p) === denied) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
      return stat(p);
    }) as never);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const out = await findCandidates({ claudeHome, codexHome, sinceMs: SINCE, retry: [] });
    expect(out.map((c) => c.sessionId)).toEqual(['s1']);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(codexDay));
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/EACCES/));
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/s2\.jsonl.*EPERM/));
  });

  it('a missing folder is not a warning', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await findCandidates({ claudeHome, codexHome, sinceMs: SINCE, retry: [] });
    expect(warn).not.toHaveBeenCalled();
  });

  it('returns nothing when the homes do not exist', async () => {
    expect(await findCandidates({ claudeHome, codexHome, sinceMs: SINCE, retry: [] })).toEqual([]);
  });
});
