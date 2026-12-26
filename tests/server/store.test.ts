import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UnitStore } from '../../src/server/store.js';
import { ensureToken } from '../../src/server/paths.js';
import type { ReviewUnit } from '../../src/shared/types.js';

let home: string;
const prevHome = process.env.AGENT_CONSOLE_HOME;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-console-test-'));
  process.env.AGENT_CONSOLE_HOME = home;
});

afterEach(() => {
  if (prevHome === undefined) delete process.env.AGENT_CONSOLE_HOME;
  else process.env.AGENT_CONSOLE_HOME = prevHome;
  fs.rmSync(home, { recursive: true, force: true });
});

function makeUnit(id: string, sessionId: string, createdAt: string): ReviewUnit {
  return {
    id,
    agent: 'claude',
    sessionId,
    cwd: 'C:/work',
    createdAt,
    reply: { id: 'reply', kind: 'reply', content: 'hello', blocks: [] },
    files: [],
    threads: [],
    status: 'open',
    warnings: [],
  };
}

describe('UnitStore', () => {
  it('needsPrompts answers from the index, for the constructor and after save', () => {
    const seed = new UnitStore();
    seed.save(makeUnit('a', 'with', '2026-01-01T00:00:00.000Z'));
    seed.save({ ...makeUnit('b', 'with', '2026-01-02T00:00:00.000Z'), prompts: [] });
    seed.save({ ...makeUnit('c', 'done', '2026-01-03T00:00:00.000Z'), prompts: [] });
    const store = new UnitStore();
    expect(store.needsPrompts('with')).toBe(true);
    expect(store.needsPrompts('done')).toBe(false);
    expect(store.needsPrompts('unknown')).toBe(false);
    store.save({ ...makeUnit('a', 'with', '2026-01-01T00:00:00.000Z'), prompts: [] });
    expect(store.needsPrompts('with')).toBe(false);
  });

  it('saves and reloads a unit', () => {
    const unit = makeUnit('u1', 's1', '2026-01-01T00:00:00.000Z');
    new UnitStore().save(unit);
    expect(new UnitStore().get('u1')).toEqual(unit);
  });

  it('latestForSession returns the newest by createdAt', () => {
    const store = new UnitStore();
    store.save(makeUnit('old', 's1', '2026-01-01T00:00:00.000Z'));
    store.save(makeUnit('new', 's1', '2026-02-01T00:00:00.000Z'));
    store.save(makeUnit('other', 's2', '2026-03-01T00:00:00.000Z'));
    expect(store.latestForSession('s1')?.id).toBe('new');
  });

  it('createdAtBefore answers from the index, without reading any unit file', () => {
    const seed = new UnitStore();
    seed.save(makeUnit('a', 's1', '2026-01-01T00:00:00.000Z'));
    seed.save(makeUnit('c', 's1', '2026-01-03T00:00:00.000Z'));
    seed.save(makeUnit('b', 's1', '2026-01-02T00:00:00.000Z'));
    seed.save(makeUnit('x', 's2', '2026-01-02T12:00:00.000Z'));
    const store = new UnitStore();
    const read = vi.spyOn(fs, 'readFileSync');
    expect(store.createdAtBefore('s1', '2026-01-03T00:00:00.000Z', 'c')).toBe('2026-01-02T00:00:00.000Z');
    expect(store.createdAtBefore('s1', '2026-01-02T00:00:00.000Z')).toBe('2026-01-01T00:00:00.000Z');
    expect(store.createdAtBefore('s1', '2026-01-04T00:00:00.000Z', 'c')).toBe('2026-01-02T00:00:00.000Z');
    expect(store.createdAtBefore('s1', '2026-01-01T00:00:00.000Z')).toBeUndefined();
    expect(store.createdAtBefore('none', '2026-01-04T00:00:00.000Z')).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
    read.mockRestore();
  });

  it('folders lists every folder of every session once', () => {
    const store = new UnitStore();
    store.save({ ...makeUnit('u1', 's1', '2026-01-01T00:00:00.000Z'), cwd: '/a' });
    store.save({ ...makeUnit('u2', 's1', '2026-01-02T00:00:00.000Z'), cwd: '/b' });
    store.save({ ...makeUnit('u3', 's2', '2026-01-03T00:00:00.000Z'), cwd: '/a' });
    expect(store.folders().sort()).toEqual(['/a', '/b']);
  });

  it('listSessions aggregates per session, newest first', () => {
    const store = new UnitStore();
    store.save(makeUnit('a1', 'sa', '2026-01-01T00:00:00.000Z'));
    store.save(makeUnit('a2', 'sa', '2026-04-01T00:00:00.000Z'));
    store.save(makeUnit('b1', 'sb', '2026-02-01T00:00:00.000Z'));
    expect(store.listSessions().map((s) => [s.sessionId, s.lastActivity])).toEqual([
      ['sa', '2026-04-01T00:00:00.000Z'],
      ['sb', '2026-02-01T00:00:00.000Z'],
    ]);
  });
});

describe('UnitStore edge cases', () => {
  it('saving the same id twice overwrites', () => {
    const store = new UnitStore();
    store.save(makeUnit('u1', 's1', '2026-01-01T00:00:00.000Z'));
    store.save({ ...makeUnit('u1', 's1', '2026-01-01T00:00:00.000Z'), status: 'stale' });
    expect(store.get('u1')?.status).toBe('stale');
    expect(fs.readdirSync(path.join(home, 'units'))).toEqual(['u1.json']);
  });

  it('get returns null for a missing unit and throws on corrupt JSON', () => {
    const store = new UnitStore();
    expect(store.get('nope')).toBeNull();
    fs.writeFileSync(path.join(home, 'units', 'bad.json'), '{not json');
    expect(() => store.get('bad')).toThrow();
  });

  it('retries a unit file that is briefly locked instead of leaving it out of the list', () => {
    const store = new UnitStore();
    store.save(makeUnit('u1', 's1', '2026-11-15T10:00:00.000Z'));
    const real = fs.readFileSync;
    let refusals = 2;
    const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((...args: Parameters<typeof fs.readFileSync>) => {
      if (String(args[0]).endsWith('u1.json') && refusals-- > 0) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
      return real(...args);
    }) as typeof fs.readFileSync);
    try {
      expect(store.listBySession('s1').map((u) => u.id)).toEqual(['u1']);
    } finally {
      spy.mockRestore();
    }
  });

  it('list methods skip corrupt files with a warning (at index build)', () => {
    new UnitStore().save(makeUnit('ok', 's1', '2026-01-01T00:00:00.000Z'));
    fs.writeFileSync(path.join(home, 'units', 'bad.json'), '{not json');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const store = new UnitStore();
    expect(store.listBySession('s1').map((u) => u.id)).toEqual(['ok']);
    expect(store.listSessions()).toHaveLength(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('bad.json'));
    warn.mockRestore();
  });

  it('recreates a missing data dir', () => {
    const store = new UnitStore();
    fs.rmSync(home, { recursive: true, force: true });
    store.save(makeUnit('u1', 's1', '2026-01-01T00:00:00.000Z'));
    expect(store.get('u1')?.id).toBe('u1');
  });
});

describe('ensureToken', () => {
  it('ensureToken is stable', () => {
    const a = ensureToken();
    const b = ensureToken();
    expect(a).toBe(b);
    expect(a).toHaveLength(64);
  });

  it('regenerates an empty token file', () => {
    fs.writeFileSync(path.join(home, 'token'), '');
    expect(ensureToken()).toHaveLength(64);
  });

  it('rethrows non-ENOENT read errors instead of overwriting', () => {
    fs.mkdirSync(path.join(home, 'token'));
    expect(() => ensureToken()).toThrow();
    expect(fs.statSync(path.join(home, 'token')).isDirectory()).toBe(true);
  });
});

describe('UnitStore index (final review item 2 / R-F3)', () => {
  it('rebuilds the session index from disk at construction (survives a restart)', () => {
    const a = new UnitStore();
    a.save(makeUnit('u1', 's1', '2026-01-01T00:00:00.000Z'));
    a.save(makeUnit('u2', 's1', '2026-03-01T00:00:00.000Z'));
    a.save(makeUnit('u3', 's2', '2026-02-01T00:00:00.000Z'));
    const b = new UnitStore();
    expect(b.listBySession('s1').map((u) => u.id)).toEqual(['u1', 'u2']);
    expect(b.latestForSession('s1')?.id).toBe('u2');
    expect(b.listSessions().map((s) => s.sessionId)).toEqual(['s1', 's2']);
  });

  it('save keeps the index current and list calls never scan the directory', () => {
    const store = new UnitStore();
    const readdir = vi.spyOn(fs, 'readdirSync');
    store.save(makeUnit('u1', 's1', '2026-01-01T00:00:00.000Z'));
    store.save(makeUnit('u2', 's2', '2026-02-01T00:00:00.000Z'));
    expect(store.listBySession('s1').map((u) => u.id)).toEqual(['u1']);
    expect(store.latestForSession('s2')?.id).toBe('u2');
    expect(store.listSessions().map((s) => [s.sessionId, s.lastActivity])).toEqual([
      ['s2', '2026-02-01T00:00:00.000Z'],
      ['s1', '2026-01-01T00:00:00.000Z'],
    ]);
    expect(readdir).not.toHaveBeenCalled();
    readdir.mockRestore();
  });
});

describe('UnitStore unit id safety (final review item 5)', () => {
  it('get returns null and save throws for ids that are not safe file names', () => {
    const store = new UnitStore();
    fs.writeFileSync(path.join(home, 'outside.json'), JSON.stringify(makeUnit('outside', 's1', '2026-01-01T00:00:00.000Z')));
    for (const id of ['../outside', '..\\outside', '.hidden', '', 'a/b']) {
      expect(store.get(id)).toBeNull();
      expect(() => store.save(makeUnit(id, 's1', '2026-01-01T00:00:00.000Z'))).toThrow(/unit id/);
    }
  });
});

describe('UnitStore transcript paths', () => {
  it('remembers the transcript path of the latest unit', () => {
    const store = new UnitStore();
    store.save({ ...makeUnit('u1', 's1', '2026-01-01T00:00:00.000Z'), transcriptPath: 'C:\a.jsonl' });
    store.save({ ...makeUnit('u2', 's1', '2026-01-02T00:00:00.000Z'), transcriptPath: 'C:\b.jsonl' });
    store.save(makeUnit('u3', 's2', '2026-01-03T00:00:00.000Z'));
    expect(store.transcriptPathFor('s1')).toBe('C:\b.jsonl');
    expect(store.transcriptPathFor('s2')).toBeUndefined();
    expect(new UnitStore().transcriptPathFor('s1')).toBe('C:\b.jsonl');
  });
});

describe('UnitStore persisted index (fast start)', () => {
  const unitsDir = () => path.join(home, 'units');
  const indexFile = () => path.join(home, 'units-index.json');
  /**
   * Moves every unit file's mtime well into the past, so the persisted index does not treat it as racy, and
   * lets a fresh store record the new stamps (to the store that saved them, the changed mtimes look like an
   * outside edit).
   */
  const age = () => {
    const old = new Date(Date.now() - 60_000);
    for (const n of fs.readdirSync(unitsDir())) fs.utimesSync(path.join(unitsDir(), n), old, old);
    new UnitStore();
  };
  /** Unit file reads made while `fn` runs. */
  const unitReads = <T>(fn: () => T): { value: T; reads: string[] } => {
    const real = fs.readFileSync;
    const reads: string[] = [];
    const spy = vi.spyOn(fs, 'readFileSync').mockImplementation(((...args: Parameters<typeof fs.readFileSync>) => {
      const p = String(args[0]);
      if (path.dirname(p) === unitsDir()) reads.push(path.basename(p));
      return real(...args);
    }) as typeof fs.readFileSync);
    try {
      return { value: fn(), reads };
    } finally {
      spy.mockRestore();
    }
  };
  const snapshot = (s: UnitStore) => ({
    sessions: s.listSessions(),
    units: s.listSessions().map((x) => s.listBySession(x.sessionId).map((u) => u.id)),
    transcripts: s.listSessions().map((x) => s.transcriptPathFor(x.sessionId)),
    needs: s.listSessions().map((x) => s.needsPrompts(x.sessionId)),
  });

  it('a later start reads no unchanged unit file', () => {
    const a = new UnitStore();
    a.save(makeUnit('u1', 's1', '2026-01-01T00:00:00.000Z'));
    a.save({ ...makeUnit('u2', 's2', '2026-01-02T00:00:00.000Z'), transcriptPath: 'C:/t.jsonl', prompts: [] });
    age();
    expect(fs.existsSync(indexFile())).toBe(true);
    const { value: b, reads } = unitReads(() => new UnitStore());
    expect(reads).toEqual([]);
    expect(snapshot(b)).toEqual(snapshot(a));
  });

  it('picks up unit files changed, added or removed while the server was down', () => {
    const a = new UnitStore();
    a.save(makeUnit('u1', 's1', '2026-01-01T00:00:00.000Z'));
    a.save(makeUnit('u2', 's1', '2026-01-02T00:00:00.000Z'));
    a.save(makeUnit('u3', 's2', '2026-01-03T00:00:00.000Z'));
    age();
    // Changed (moved to another session), removed, added.
    fs.writeFileSync(path.join(unitsDir(), 'u2.json'), JSON.stringify({ ...makeUnit('u2', 's9', '2026-01-05T00:00:00.000Z'), prompts: [] }));
    fs.rmSync(path.join(unitsDir(), 'u3.json'));
    fs.writeFileSync(path.join(unitsDir(), 'u4.json'), JSON.stringify(makeUnit('u4', 's1', '2026-01-04T00:00:00.000Z')));
    const { value: b, reads } = unitReads(() => new UnitStore());
    expect(reads.sort()).toEqual(['u2.json', 'u4.json']);
    expect(b.listSessions().map((s) => s.sessionId)).toEqual(['s9', 's1']);
    expect(b.listBySession('s1').map((u) => u.id)).toEqual(['u1', 'u4']);
    expect(b.listBySession('s2')).toEqual([]);
    expect(b.needsPrompts('s9')).toBe(false);
  });

  it('re-reads a file whose mtime is too close to the index write to be trusted', () => {
    const a = new UnitStore();
    a.save(makeUnit('u1', 's1', '2026-01-01T00:00:00.000Z'));
    a.flushIndex();
    const { reads } = unitReads(() => new UnitStore());
    expect(reads).toEqual(['u1.json']);
  });

  it('lists the same units in the same order as a full scan, ties included', () => {
    const a = new UnitStore();
    // Equal createdAt across sessions and within one: the order then depends on the index's insertion order.
    for (let i = 0; i < 30; i++) a.save(makeUnit(`u${(i * 7) % 30}`, `s${i % 6}`, `2026-01-0${1 + (i % 3)}T00:00:00.000Z`));
    age();
    fs.rmSync(indexFile(), { force: true });
    const cold = new UnitStore();
    cold.flushIndex();
    const warm = unitReads(() => new UnitStore());
    expect(warm.reads).toEqual([]);
    expect(snapshot(warm.value)).toEqual(snapshot(cold));
  });

  it('keeps directory order even when the index file lists the units in another order', () => {
    const a = new UnitStore();
    // Saved out of name order, so a store's own insertion order differs from the directory's.
    for (const [id, sid] of [['m', 's1'], ['c', 's2'], ['x', 's1'], ['a', 's3'], ['q', 's2']]) a.save(makeUnit(id, sid, '2026-01-01T00:00:00.000Z'));
    age();
    const data = JSON.parse(fs.readFileSync(indexFile(), 'utf8')) as { entries: Record<string, unknown> };
    data.entries = Object.fromEntries(Object.entries(data.entries).reverse());
    fs.writeFileSync(indexFile(), JSON.stringify(data));
    fs.renameSync(indexFile(), `${indexFile()}.keep`);
    const cold = new UnitStore();
    fs.renameSync(`${indexFile()}.keep`, indexFile());
    const warm = unitReads(() => new UnitStore());
    expect(warm.reads).toEqual([]);
    expect(snapshot(warm.value)).toEqual(snapshot(cold));
  });

  it('does not trust the stamp of a file that holds another unit\'s id', () => {
    const a = new UnitStore();
    a.save(makeUnit('b', 's1', '2026-01-01T00:00:00.000Z'));
    fs.writeFileSync(path.join(unitsDir(), 'a.json'), JSON.stringify(makeUnit('b', 's2', '2026-01-02T00:00:00.000Z')));
    age();
    new UnitStore();
    fs.rmSync(path.join(unitsDir(), 'a.json'));
    const store = new UnitStore();
    expect(store.listSessions().map((s) => s.sessionId)).toEqual(['s1']);
    expect(store.get('b')?.sessionId).toBe('s1');
  });

  it('save indexes a unit whose threads hold malformed entries', () => {
    const store = new UnitStore();
    const threads = [null, { id: 't1', status: 'awaiting' }] as unknown as ReviewUnit['threads'];
    store.save({ ...makeUnit('u1', 's1', '2026-01-01T00:00:00.000Z'), threads });
    expect(store.listSessions().map((s) => s.sessionId)).toEqual(['s1']);
    expect(store.threadIndex()).toEqual([{ unitId: 'u1', threadIds: ['t1'], forkSessionIds: [], interrupted: false }]);
  });

  it('falls back to a full scan when the index file is corrupt or from another version', () => {
    const a = new UnitStore();
    a.save(makeUnit('u1', 's1', '2026-01-01T00:00:00.000Z'));
    age();
    for (const content of ['{not json', JSON.stringify({ version: -1, entries: {} }), JSON.stringify({ version: 1 }), JSON.stringify({ version: 1, entries: { u1: { mtimeMs: 1, size: 1 } } }), 'null']) {
      fs.writeFileSync(indexFile(), content);
      const { value: b, reads } = unitReads(() => new UnitStore());
      expect(reads).toEqual(['u1.json']);
      expect(b.listBySession('s1').map((u) => u.id)).toEqual(['u1']);
    }
  });

  it('writes the index shortly after a save', () => {
    vi.useFakeTimers();
    try {
      const a = new UnitStore();
      fs.rmSync(indexFile(), { force: true });
      a.save(makeUnit('u1', 's1', '2026-01-01T00:00:00.000Z'));
      expect(fs.existsSync(indexFile())).toBe(false);
      vi.advanceTimersByTime(5_000);
      expect(fs.existsSync(indexFile())).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a failed index write does not break the store', () => {
    const a = new UnitStore();
    a.save(makeUnit('u1', 's1', '2026-01-01T00:00:00.000Z'));
    fs.rmSync(indexFile(), { force: true });
    fs.mkdirSync(indexFile()); // a directory in the way: the write fails
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(() => a.flushIndex()).not.toThrow();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('units-index.json'));
      expect(new UnitStore().listBySession('s1').map((u) => u.id)).toEqual(['u1']);
      expect(fs.readdirSync(home).filter((n) => n.endsWith('.tmp'))).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it('creates the units directory once, not on every read or write', () => {
    const store = new UnitStore();
    const mkdir = vi.spyOn(fs, 'mkdirSync');
    try {
      store.save(makeUnit('u1', 's1', '2026-01-01T00:00:00.000Z'));
      store.get('u1');
      store.listBySession('s1');
      expect(mkdir).not.toHaveBeenCalled();
    } finally {
      mkdir.mockRestore();
    }
  });

  it('threadIndex lists each unit with its threads and whether a run was cut off, in listing order', () => {
    const a = new UnitStore();
    const thread = (id: string, status: string, sessionId?: string) => ({ id, status, sessionId }) as unknown as ReviewUnit['threads'][number];
    a.save({ ...makeUnit('u1', 's1', '2026-01-01T00:00:00.000Z'), threads: [thread('t1', 'answering', 'f1'), thread('t2', 'awaiting')] });
    a.save({ ...makeUnit('u2', 's1', '2026-01-02T00:00:00.000Z'), status: 'stale', threads: [thread('t3', 'answering', 'f3')] });
    a.save({ ...makeUnit('u3', 's2', '2026-01-03T00:00:00.000Z'), threads: [] });
    age();
    for (const s of [a, new UnitStore()]) {
      expect(s.threadIndex()).toEqual([
        { unitId: 'u3', threadIds: [], forkSessionIds: [], interrupted: false },
        { unitId: 'u1', threadIds: ['t1', 't2'], forkSessionIds: ['f1'], interrupted: true },
        // A thread of an expired turn can still be running in its own fork session (issue #48).
        { unitId: 'u2', threadIds: ['t3'], forkSessionIds: ['f3'], interrupted: true },
      ]);
    }
  });
});
