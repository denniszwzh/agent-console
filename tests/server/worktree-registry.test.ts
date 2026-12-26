import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { WorktreeRegistry } from '../../src/server/worktree-registry.js';

let root: string;
let file: string;
let now: number;
beforeEach(() => {
  root = resolve(mkdtempSync(join(tmpdir(), 'ac-registry-')));
  file = join(root, 'worktrees.json');
  now = 1_000_000;
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});

const open = () => new WorktreeRegistry(file, () => now);
const wt = (name: string) => join(root, 'ws', name);
const repo = (name = 'repo') => join(root, name);
const onDisk = () => JSON.parse(readFileSync(file, 'utf8')) as { version: number; worktrees: unknown[] };

function saved(folder: string, main: string): void {
  const r = open();
  r.remember(folder, main);
  r.save();
}

describe('WorktreeRegistry', () => {
  it('gives a saved record to the next process, for a non-ASCII name too', () => {
    saved(wt('功能 é'), repo());
    expect(open().repoOf(wt('功能 é'))).toBe(repo());
    expect(open().repoOf(wt('other'))).toBeUndefined();
    expect(onDisk()).toEqual({ version: 1, worktrees: [{ folder: wt('功能 é'), repo: repo() }] });
  });

  it.runIf(process.platform === 'win32')('finds a Windows folder whatever its case', () => {
    saved(wt('Feat'), repo());
    expect(open().repoOf(wt('Feat').toUpperCase())).toBe(repo());
    const r = open();
    expect(r.remember(wt('feat'), repo().toUpperCase())).toBe(false);
  });

  it('creates no file while there is nothing to remember', () => {
    const r = open();
    r.save();
    expect(existsSync(file)).toBe(false);
  });

  it('does not write again when nothing changed', () => {
    saved(wt('a'), repo());
    utimesSync(file, 1000, 1000);
    const r = open();
    expect(r.remember(wt('a'), repo())).toBe(false);
    r.save();
    expect(statSync(file).mtimeMs).toBe(1_000_000);
  });

  it('replaces the record of a folder that now belongs to another repository', () => {
    saved(wt('a'), repo());
    const r = open();
    expect(r.remember(wt('a'), repo('other'))).toBe(true);
    r.save();
    expect(open().repoOf(wt('a'))).toBe(repo('other'));
    expect(onDisk().worktrees).toHaveLength(1);
  });

  it('keeps the records another process saved in the meantime', () => {
    const a = open();
    const b = open();
    a.remember(wt('a'), repo());
    b.remember(wt('b'), repo());
    a.save();
    b.save();
    const next = open();
    expect([next.repoOf(wt('a')), next.repoOf(wt('b'))]).toEqual([repo(), repo()]);
    expect(b.repoOf(wt('a'))).toBe(repo());
  });

  it('waits for a later save while another process holds the lock', () => {
    const r = open();
    r.remember(wt('a'), repo());
    writeFileSync(`${file}.lock`, '');
    expect(() => r.save()).not.toThrow();
    expect(existsSync(file)).toBe(false);
    expect(r.repoOf(wt('a'))).toBe(repo());
    rmSync(`${file}.lock`);
    r.save();
    expect(existsSync(file)).toBe(false); // Not tried again at once: every listing would wait for the lock.
    now += 61_000;
    r.save();
    expect(open().repoOf(wt('a'))).toBe(repo());
  });

  it('forgets a record, also on disk', () => {
    saved(wt('a'), repo());
    saved(wt('b'), repo());
    const r = open();
    r.forget(wt('a'));
    r.forget(wt('unknown'));
    r.save();
    expect([r.repoOf(wt('a')), open().repoOf(wt('a'))]).toEqual([undefined, undefined]);
    expect(open().repoOf(wt('b'))).toBe(repo());
  });

  it('does not bring back a record another process forgot', () => {
    saved(wt('a'), repo());
    const other = open();
    const r = open();
    other.forget(wt('a'));
    other.save();
    r.remember(wt('b'), repo());
    r.save();
    expect([open().repoOf(wt('a')), r.repoOf(wt('a')), open().repoOf(wt('b'))]).toEqual([undefined, undefined, repo()]);
  });

  it('writes all its records when the file was deleted meanwhile', () => {
    saved(wt('a'), repo());
    const r = open();
    rmSync(file);
    r.remember(wt('b'), repo());
    r.save();
    expect([open().repoOf(wt('a')), open().repoOf(wt('b'))]).toEqual([repo(), repo()]);
  });

  it('keeps its records for a later save when another process took its lock over', () => {
    const r = open();
    r.remember(wt('a'), repo());
    // Another process takes the lock just as this one starts reading the file.
    const read = fs.readFileSync;
    let taken = false;
    vi.spyOn(fs, 'readFileSync').mockImplementation(((...args: Parameters<typeof fs.readFileSync>) => {
      if (args[0] === file && !taken) {
        taken = true;
        writeFileSync(`${file}.lock`, 'other');
      }
      return read(...args);
    }) as typeof fs.readFileSync);
    r.save();
    expect(existsSync(file)).toBe(false);
    expect(readFileSync(`${file}.lock`, 'utf8')).toBe('other');
    rmSync(`${file}.lock`);
    now += 61_000;
    r.save();
    expect(open().repoOf(wt('a'))).toBe(repo());
  });

  it('takes over the lock of a process that died', () => {
    writeFileSync(`${file}.lock`, '');
    utimesSync(`${file}.lock`, 1000, 1000);
    saved(wt('a'), repo());
    expect(open().repoOf(wt('a'))).toBe(repo());
    expect(readdirSync(root)).toEqual(['worktrees.json']);
  });

  it('starts empty from a damaged file and sets it aside instead of overwriting it', () => {
    writeFileSync(file, '{"version":1,"worktrees":[{"fol');
    const r = open();
    expect(r.repoOf(wt('a'))).toBeUndefined();
    r.remember(wt('b'), repo());
    r.save();
    expect(open().repoOf(wt('b'))).toBe(repo());
    const aside = readdirSync(root).filter((n) => n.startsWith('worktrees.json.damaged-'));
    expect(aside).toHaveLength(1);
    expect(readFileSync(join(root, aside[0]), 'utf8')).toBe('{"version":1,"worktrees":[{"fol');
  });

  it('neither uses nor changes a file written by another version', () => {
    const text = JSON.stringify({ version: 2, worktrees: [{ folder: wt('a'), repo: repo() }] });
    writeFileSync(file, text);
    const r = open();
    expect(r.repoOf(wt('a'))).toBeUndefined();
    r.remember(wt('b'), repo());
    r.save();
    expect(r.repoOf(wt('b'))).toBe(repo());
    expect(readFileSync(file, 'utf8')).toBe(text);
  });

  it('skips entries that are not two absolute local folders', () => {
    const bad = [null, 1, {}, { folder: wt('x') }, { folder: 'rel', repo: repo() }, { folder: wt('y'), repo: '\\\\server\\share' }, { folder: 5, repo: repo() }];
    writeFileSync(file, JSON.stringify({ version: 1, worktrees: [...bad, { folder: wt('a'), repo: repo() }] }));
    const r = open();
    expect(r.repoOf(wt('a'))).toBe(repo());
    expect([r.repoOf(wt('x')), r.repoOf(wt('y'))]).toEqual([undefined, undefined]);
  });

  it('stays usable when the file cannot be read or written', () => {
    mkdirSync(file); // A folder in its place: neither readable nor replaceable.
    const r = open();
    r.remember(wt('a'), repo());
    expect(() => r.save()).not.toThrow();
    expect(r.repoOf(wt('a'))).toBe(repo());
    expect(readdirSync(root)).toEqual(['worktrees.json']);
  });
});
