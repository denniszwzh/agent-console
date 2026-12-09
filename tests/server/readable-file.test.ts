import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  PREVIEW_MAX_BYTES,
  readFilePreview,
  resolveFilePreviewMode,
  resolveLinkedFile,
  resolveReadableFile,
  type ReadableOptions,
} from '../../src/server/readable-file.js';

const win = process.platform === 'win32';

/** Creates a file (and its folders) with placeholder content. */
const write = (abs: string) => {
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, 'x');
};

let dir: string;
let repo: string;
let agenthome: string;
let links: string[];

const FILES = [
  'repo/src/a.ts',
  'repo/.env',
  'repo/.git/config',
  'repo/.GIT2/x',
  'repo/.claude/settings.json',
  'repo/.claude/rules/r.md',
  'repo/.claude/projects/p/t.jsonl',
  'repo/.claude/worktrees/w/src/b.ts',
  'repo/.codex/sessions/s.jsonl',
  'repo/.claude.json',
  'repo/secrets.json',
  'repo/data/x.txt',
  'outside.txt',
  'agenthome/rules/x.md',
  'agenthome/projects/a.jsonl',
  'agenthome/history.jsonl',
];

const real = (p: string) => fs.realpathSync.native(p);
const opts = (extra: Partial<ReadableOptions> = {}): ReadableOptions => ({
  home: dir,
  excludedDirs: [path.join(repo, 'data')],
  agentDirs: [agenthome],
  // The test folder itself lies in the real temp folder; point the exemption elsewhere.
  tempDir: path.join(dir, 'tmp'),
  // The real APPDATA / LOCALAPPDATA may hold the test folder; tests pass their own.
  appDataDirs: [],
  workTree: null,
  ...extra,
});
const read = (baseDir: string, requested: string, extra: Partial<ReadableOptions> = {}) =>
  resolveReadableFile(baseDir, requested, opts(extra));
const ok = (abs: string) => ({ ok: true, file: real(abs) });
const denied = (reason: string) => ({ ok: false, reason });

/** Creates a link or returns false when this machine does not allow it. */
function tryLink(target: string, link: string, type: 'junction' | 'dir' | 'file'): boolean {
  try {
    fs.symlinkSync(target, link, type);
    links.push(link);
    return true;
  } catch {
    return false;
  }
}

/** Whether a link of this kind can be created here (file symlinks need a privilege on Windows). */
function canLink(type: 'junction' | 'dir' | 'file'): boolean {
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-probe-'));
  try {
    const target = path.join(probe, 't');
    if (type === 'file') fs.writeFileSync(target, 'x');
    else fs.mkdirSync(target);
    fs.symlinkSync(target, path.join(probe, 'l'), type);
    return true;
  } catch {
    return false;
  } finally {
    fs.rmSync(probe, { recursive: true, force: true });
  }
}
const dirLinkType = win ? 'junction' : 'dir';
const canDirLink = canLink(dirLinkType);
const canFileLink = canLink('file');

/** Whether the temp folder's file system ignores letter case (Windows, macOS APFS by default). */
function ignoresCase(): boolean {
  const probe = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-case-'));
  try {
    fs.writeFileSync(path.join(probe, 'a'), 'x');
    return fs.existsSync(path.join(probe, 'A'));
  } finally {
    fs.rmSync(probe, { recursive: true, force: true });
  }
}
const caseInsensitiveFs = ignoresCase();

/** 8.3 short form of an existing path (win32 only); equals the input when 8.3 names are off. */
function shortPath(p: string): string {
  const r = spawnSync('cmd', ['/d', '/c', `for %I in ("${p}") do @echo %~sI`], {
    encoding: 'utf8',
    windowsVerbatimArguments: true,
  });
  return r.stdout.trim();
}

beforeEach(() => {
  dir = real(fs.mkdtempSync(path.join(os.tmpdir(), 'ac-readable-file-')));
  repo = path.join(dir, 'repo');
  agenthome = path.join(dir, 'agenthome');
  links = [];
  for (const rel of FILES) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, rel);
  }
});
afterEach(() => {
  // Remove links first so the recursive delete never follows one.
  for (const l of links) {
    try {
      fs.unlinkSync(l);
    } catch {
      fs.rmdirSync(l);
    }
  }
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('resolveReadableFile: allowed', () => {
  it('allows a file inside cwd', () => {
    expect(read(repo, 'src/a.ts')).toEqual(ok(path.join(repo, 'src', 'a.ts')));
  });

  it('resolves relative paths against baseDir', () => {
    expect(read(path.join(repo, 'src'), 'a.ts')).toEqual(ok(path.join(repo, 'src', 'a.ts')));
  });

  it("allows a worktree's own files although its path contains .claude", () => {
    const wt = path.join(repo, '.claude', 'worktrees', 'w');
    expect(read(wt, 'src/b.ts')).toEqual(ok(path.join(wt, 'src', 'b.ts')));
    expect(read(wt, '../../rules/r.md')).toEqual(ok(path.join(repo, '.claude', 'rules', 'r.md')));
  });

  it("reads files outside the session's folder", () => {
    expect(read(repo, '../outside.txt')).toEqual(ok(path.join(dir, 'outside.txt')));
    expect(read(path.join(repo, 'src'), path.join(dir, 'outside.txt'))).toEqual(ok(path.join(dir, 'outside.txt')));
  });

  it('reads from a session started in the home folder or a drive root', () => {
    expect(read(dir, 'outside.txt')).toEqual(ok(path.join(dir, 'outside.txt')));
    expect(read(dir, 'repo/src/a.ts')).toEqual(ok(path.join(repo, 'src', 'a.ts')));
    expect(read(path.parse(dir).root, path.join(dir, 'outside.txt'))).toEqual(ok(path.join(dir, 'outside.txt')));
    expect(read(dir, 'repo/.env')).toEqual(denied('sensitive'));
  });

  it('takes an absolute path whatever the base folder', () => {
    expect(read('\\\\server\\share\\repo', path.join(repo, 'src', 'a.ts'))).toEqual(ok(path.join(repo, 'src', 'a.ts')));
  });

  it.skipIf(!canDirLink)('accepts the real path of a file under a junctioned cwd', () => {
    const alias = path.join(dir, 'alias');
    expect(tryLink(repo, alias, dirLinkType)).toBe(true);
    const file = real(path.join(repo, 'src', 'a.ts'));
    expect(read(alias, file)).toEqual({ ok: true, file });
  });
});

describe('resolveReadableFile: sensitive paths', () => {
  it('blocks sensitive folders', () => {
    const wt = path.join(repo, '.claude', 'worktrees', 'w');
    expect(read(wt, '../../settings.json')).toEqual(denied('sensitive'));
    expect(read(repo, '.git/config')).toEqual(denied('sensitive'));
    expect(read(repo, '.GIT/config')).toEqual(denied('sensitive'));
    expect(read(repo, '.git./config')).toEqual(denied('sensitive'));
    expect(read(repo, '.GIT2/x')).toEqual(ok(path.join(repo, '.GIT2', 'x')));
  });

  it('blocks sensitive names', () => {
    for (const p of ['.env', 'secrets.json', 'secrets.json.', '.env ']) expect(read(repo, p)).toEqual(denied('sensitive'));
  });

  it('blocks excluded dirs', () => {
    expect(read(repo, 'data/x.txt')).toEqual(denied('sensitive'));
    // Windows compares paths case-insensitively, so the text check catches it. Elsewhere the text check
    // misses it: a case-sensitive file system has no such file, and on a case-insensitive one (macOS)
    // the real path comes back in the on-disk case and is caught by the second check. Neither says why.
    expect(read(repo, path.join(repo, 'DATA', 'x.txt'))).toEqual(win ? denied('sensitive') : denied('unavailable'));
  });

  it('allows non-private parts of .claude', () => {
    expect(read(repo, '.claude/rules/r.md')).toEqual(ok(path.join(repo, '.claude', 'rules', 'r.md')));
  });

  it('blocks the private parts of .claude and .codex', () => {
    for (const p of [
      '.claude/projects/p/t.jsonl',
      '.CLAUDE/Projects/p/t.jsonl',
      '.codex/sessions/s.jsonl',
      '.claude/settings.json',
      '.claude.json',
    ]) {
      expect(read(repo, p), p).toEqual(denied('sensitive'));
    }
  });

  it('blocks the private parts when cwd is a .claude folder itself', () => {
    expect(read(path.join(repo, '.claude'), 'settings.json')).toEqual(denied('sensitive'));
    expect(read(path.join(repo, '.claude'), 'rules/r.md')).toEqual(ok(path.join(repo, '.claude', 'rules', 'r.md')));
  });

  it('treats the global agent folders by location, not name', () => {
    expect(read(agenthome, 'rules/x.md')).toEqual(ok(path.join(agenthome, 'rules', 'x.md')));
    expect(read(agenthome, 'projects/a.jsonl')).toEqual(denied('sensitive'));
    expect(read(agenthome, 'history.jsonl')).toEqual(denied('sensitive'));
    const projects = path.join(agenthome, 'projects');
    expect(read(projects, 'a.jsonl')).toEqual(denied('sensitive'));
    expect(read(projects, '../rules/x.md')).toEqual(ok(path.join(agenthome, 'rules', 'x.md')));
  });

  it('blocks secret copies, state and databases in a repo-local .claude and .codex', () => {
    const blocked = [
      '.claude/backups/.claude.json.backup.1',
      '.claude/settings.json.bak',
      '.claude/settings.json.agent-console-backup-x',
      '.claude/Settings.Local.json',
      '.claude/secrets/k',
      '.claude/.sandbox-secrets/k',
      '.codex/session_index.jsonl',
      '.claude/x.sqlite',
      '.codex/state_5.sqlite-wal',
      '.claude/telemetry/x',
      '.codex/state/x',
      '.codex/jobs/x',
      '.claude.json.backup.2',
      'src/.claude.json.backup.3',
    ];
    for (const rel of blocked) {
      write(path.join(repo, rel));
      expect(read(repo, rel), rel).toEqual(denied('sensitive'));
    }
    write(path.join(repo, '.claude', 'skills', 's', 'SKILL.md'));
    expect(read(repo, '.claude/skills/s/SKILL.md')).toEqual(ok(path.join(repo, '.claude', 'skills', 's', 'SKILL.md')));
  });

  it('allows only the public entries of a global agent home', () => {
    const blocked = [
      'backups/.claude.json.backup.1',
      'settings.json.bak',
      'secrets/k',
      '.sandbox-secrets/k',
      'session_index.jsonl',
      'x.sqlite',
      'telemetry/x',
      '.codex-global-state.json',
      'state/x',
      'jobs/x',
      'unknown-future-entry/x',
      'notes.md',
    ];
    for (const rel of blocked) {
      write(path.join(agenthome, rel));
      expect(read(agenthome, rel), rel).toEqual(denied('sensitive'));
    }
    for (const rel of ['rules/x.md', 'skills/s/SKILL.md', 'CLAUDE.md', 'claude.md', 'AGENTS.md', 'plugins/cache/p/x.json']) {
      write(path.join(agenthome, rel));
      expect(read(agenthome, rel), rel).toEqual(ok(path.join(agenthome, rel)));
    }
  });

  it('allows only the cache and marketplaces parts of plugins in a global agent home', () => {
    for (const rel of ['plugins/cache/p/SKILL.md', 'plugins/marketplaces/m/x.md']) {
      write(path.join(agenthome, rel));
      expect(read(agenthome, rel), rel).toEqual(ok(path.join(agenthome, rel)));
    }
    // Names are compared case-insensitively, with trailing dots and spaces dropped.
    // Allowed; whether the file is found under another case depends on the file system, not the platform.
    expect(read(agenthome, 'PLUGINS/Cache/p/SKILL.md')).toEqual(
      caseInsensitiveFs ? ok(path.join(agenthome, 'PLUGINS', 'Cache', 'p', 'SKILL.md')) : denied('unavailable'),
    );
    expect(read(agenthome, 'Plugins/Data. /x')).toEqual(denied('sensitive'));
    for (const rel of ['plugins/data/p/token.txt', 'plugins/store/x', 'plugins/synced/x', 'plugins/installed.json']) {
      write(path.join(agenthome, rel));
      expect(read(agenthome, rel), rel).toEqual(denied('sensitive'));
    }
    // A repository's own .claude/plugins is not a global agent home.
    write(path.join(repo, '.claude', 'plugins', 'data', 'x.md'));
    expect(read(repo, '.claude/plugins/data/x.md')).toEqual(ok(path.join(repo, '.claude', 'plugins', 'data', 'x.md')));
  });

  it('judges the plugins parts by location, wherever the session started', () => {
    write(path.join(agenthome, 'plugins', 'cache', 'p', 'SKILL.md'));
    write(path.join(agenthome, 'plugins', 'data', 'p', 'token.txt'));
    expect(read(path.join(agenthome, 'plugins', 'cache', 'p'), 'SKILL.md')).toEqual(
      ok(path.join(agenthome, 'plugins', 'cache', 'p', 'SKILL.md')),
    );
    expect(read(path.join(agenthome, 'plugins', 'data', 'p'), 'token.txt')).toEqual(denied('sensitive'));
    expect(read(path.join(agenthome, 'plugins', 'data'), 'p/token.txt')).toEqual(denied('sensitive'));
    expect(read(path.join(agenthome, 'plugins'), 'data/p/token.txt')).toEqual(denied('sensitive'));
  });

  it.skipIf(!canDirLink)('a public plugins part linked to a private one is unavailable', () => {
    write(path.join(agenthome, 'plugins', 'data', 'p', 'token.txt'));
    expect(tryLink(path.join(agenthome, 'plugins', 'data'), path.join(agenthome, 'plugins', 'cache'), dirLinkType)).toBe(true);
    expect(read(agenthome, 'plugins/cache/p/token.txt')).toEqual(denied('unavailable'));
  });

  it('judges agent-home entries by location, wherever the session started', () => {
    write(path.join(agenthome, 'worktrees', 'w', 'src', 'b.ts'));
    write(path.join(agenthome, 'state', 'x'));
    expect(read(path.join(agenthome, 'worktrees', 'w'), 'src/b.ts')).toEqual(ok(path.join(agenthome, 'worktrees', 'w', 'src', 'b.ts')));
    expect(read(path.join(agenthome, 'state'), 'x')).toEqual(denied('sensitive'));
  });

  it.skipIf(!canDirLink)('a public agent-home entry linked to a private one is unavailable', () => {
    expect(tryLink(path.join(agenthome, 'projects'), path.join(agenthome, 'skills'), dirLinkType)).toBe(true);
    expect(read(agenthome, 'skills/a.jsonl')).toEqual(denied('unavailable'));
  });

  it('applies the folder rules to the whole path', () => {
    write(path.join(repo, '.git', 'hooks', 'pre-commit'));
    expect(read(path.join(repo, '.git', 'hooks'), 'pre-commit')).toEqual(denied('sensitive'));
    expect(read(path.join(repo, '.claude', 'projects'), 'p/t.jsonl')).toEqual(denied('sensitive'));
    const wt = path.join(repo, '.claude', 'worktrees', 'w');
    expect(read(wt, 'src/b.ts')).toEqual(ok(path.join(wt, 'src', 'b.ts')));
  });
});

describe('resolveReadableFile: malformed paths', () => {
  it('rejects ADS, drive-relative, device, reserved and UNC paths', () => {
    const bad = [
      '.env::$DATA',
      'src/a.ts:stream',
      '\\\\?\\C:\\x',
      '\\\\.\\C:\\x',
      '\\\\server\\share\\a',
      '//server/share/a',
      'NUL',
      'con.txt',
      'src/COM1.log',
      'CONIN$',
      'src/lpt9',
      'nul .txt',
      '',
      'src/a.ts\0',
    ];
    if (win) bad.push('C:foo');
    for (const p of bad) expect(read(repo, p), JSON.stringify(p)).toEqual(denied('invalid'));
  });

  it('keeps names that only look like reserved ones', () => {
    for (const rel of ['src/console.ts', 'src/com10.ts', 'src/null.ts']) {
      fs.writeFileSync(path.join(repo, rel), 'x');
      expect(read(repo, rel)).toEqual(ok(path.join(repo, rel)));
    }
  });
});

describe("resolveReadableFile: the home folder's settings", () => {
  it('blocks dot entries and app data folders of the home folder', () => {
    for (const rel of [
      '.config/gh/hosts.yml',
      '.docker/config.json',
      '.kube/config',
      '.git-credentials',
      '.gitconfig',
      '.Config./x',
      'AppData/Roaming/app/settings.json',
      'appdata/Local/x.txt',
      'Library/Application Support/x.txt',
    ]) {
      write(path.join(dir, rel));
      expect(read(repo, path.join(dir, rel)), rel).toEqual(denied('sensitive'));
    }
    expect(read(dir, '.config/gh/hosts.yml')).toEqual(denied('sensitive'));
  });

  it('allows dot entries and app data folders elsewhere', () => {
    for (const rel of ['repo/.github/workflows/ci.yml', 'repo/AppData/x.txt', 'Documents/.notes/x.md']) {
      write(path.join(dir, rel));
      expect(read(repo, path.join(dir, rel)), rel).toEqual(ok(path.join(dir, rel)));
    }
  });

  it('exempts the temp folder, even under AppData', () => {
    const temp = path.join(dir, 'AppData', 'Local', 'Temp');
    write(path.join(temp, 'scratch', 'notes.md'));
    write(path.join(temp, 'scratch', '.env'));
    write(path.join(dir, 'AppData', 'Local', 'x.txt'));
    expect(read(repo, path.join(temp, 'scratch', 'notes.md'), { tempDir: temp })).toEqual(ok(path.join(temp, 'scratch', 'notes.md')));
    expect(read(repo, path.join(temp, 'scratch', '.env'), { tempDir: temp })).toEqual(denied('sensitive'));
    expect(read(repo, path.join(dir, 'AppData', 'Local', 'x.txt'), { tempDir: temp })).toEqual(denied('sensitive'));
  });

  it('ignores a temp folder that would cover the home folder rule', () => {
    write(path.join(dir, '.config', 'x'));
    write(path.join(dir, 'AppData', 'Local', 'x.txt'));
    const cfg = path.join(dir, '.config', 'x');
    const local = path.join(dir, 'AppData', 'Local', 'x.txt');
    for (const tempDir of [dir, path.dirname(dir), path.parse(dir).root, path.join(dir, '.config')]) {
      expect(read(repo, cfg, { tempDir }), tempDir).toEqual(denied('sensitive'));
    }
    for (const tempDir of [path.join(dir, 'AppData'), path.join(dir, 'AppData', 'Local')]) {
      expect(read(repo, local, { tempDir }), tempDir).toEqual(denied('sensitive'));
    }
  });

  it('blocks app data folders moved out of the home folder', () => {
    const moved = path.join(dir, 'profiles', 'Roaming');
    write(path.join(moved, 'tool', 'settings.json'));
    write(path.join(moved, 'Temp', 'x.md'));
    expect(read(repo, path.join(moved, 'tool', 'settings.json'), { appDataDirs: [moved] })).toEqual(denied('sensitive'));
    expect(read(repo, path.join(moved, 'Temp', 'x.md'), { appDataDirs: [moved], tempDir: path.join(moved, 'Temp') })).toEqual(
      ok(path.join(moved, 'Temp', 'x.md')),
    );
  });

  it('blocks _netrc', () => {
    write(path.join(repo, '_netrc'));
    expect(read(repo, '_netrc')).toEqual(denied('sensitive'));
  });

  it('keeps a global agent home under the home folder to its public entries', () => {
    const claude = path.join(dir, '.claude');
    write(path.join(claude, 'rules', 'x.md'));
    write(path.join(claude, 'projects', 'p.jsonl'));
    expect(read(repo, path.join(claude, 'rules', 'x.md'), { agentDirs: [claude] })).toEqual(ok(path.join(claude, 'rules', 'x.md')));
    expect(read(repo, path.join(claude, 'projects', 'p.jsonl'), { agentDirs: [claude] })).toEqual(denied('sensitive'));
    // Not the configured agent home: the home folder rule blocks it whole.
    expect(read(repo, path.join(claude, 'rules', 'x.md'))).toEqual(denied('sensitive'));
  });

  it('blocks everything in an excluded dir, wherever the session started', () => {
    const data = path.join(repo, 'data');
    expect(read(data, 'x.txt')).toEqual(denied('sensitive'));
  });

  it('refuses a relative path against a network or relative base folder', () => {
    expect(read('\\\\server\\share\\repo', 'a.ts')).toEqual(denied('invalid'));
    expect(read('repo', 'src/a.ts')).toEqual(denied('invalid'));
  });
});

describe('resolveReadableFile: failures that need the disk', () => {
  it.skipIf(!canDirLink)('a junction is followed to its real file', () => {
    expect(tryLink(dir, path.join(repo, 'link'), dirLinkType)).toBe(true);
    expect(read(repo, 'link/outside.txt')).toEqual(ok(path.join(dir, 'outside.txt')));
    expect(read(repo, 'link/missing.txt')).toEqual(denied('unavailable'));
  });

  it.skipIf(!canDirLink)("a junction into the home folder's settings is unavailable", () => {
    // A name no text rule matches, so only the real path check can refuse it.
    write(path.join(dir, '.config', 'tool', 'settings.yml'));
    expect(tryLink(path.join(dir, '.config'), path.join(repo, 'cfg'), dirLinkType)).toBe(true);
    expect(read(repo, 'cfg/tool/settings.yml')).toEqual(denied('unavailable'));
  });

  it.skipIf(!canDirLink)('a junction into a sensitive folder is unavailable', () => {
    expect(tryLink(path.join(repo, '.git'), path.join(repo, 'gitlink'), dirLinkType)).toBe(true);
    expect(read(repo, 'gitlink/config')).toEqual(denied('unavailable'));
    expect(tryLink(path.join(repo, 'data'), path.join(repo, 'datalink'), dirLinkType)).toBe(true);
    expect(read(repo, 'datalink/x.txt')).toEqual(denied('unavailable'));
  });

  it.skipIf(!canDirLink)('a cwd junctioned into an excluded dir is refused', () => {
    expect(tryLink(path.join(repo, 'data'), path.join(dir, 'dalias'), dirLinkType)).toBe(true);
    expect(read(path.join(dir, 'dalias'), 'x.txt')).toEqual(denied('unavailable'));
  });

  it.skipIf(!canFileLink)('a link to a sensitive file is unavailable, not sensitive', () => {
    expect(tryLink(path.join(repo, '.env'), path.join(repo, 'innocent.txt'), 'file')).toBe(true);
    expect(read(repo, 'innocent.txt')).toEqual(denied('unavailable'));
  });

  it('a missing file is unavailable', () => {
    expect(read(repo, 'src/missing.ts')).toEqual(denied('unavailable'));
  });

  it('a folder is unavailable', () => {
    expect(read(repo, 'src')).toEqual(denied('unavailable'));
  });

  it.skipIf(!win)('8.3 short names resolve to the real file', (ctx) => {
    const longName = path.join(repo, 'src', 'a-rather-long-file-name.ts');
    fs.writeFileSync(longName, 'x');
    const shortRepo = shortPath(repo);
    const shortFile = shortPath(longName);
    if (shortFile === longName || shortRepo === repo) ctx.skip();
    expect(read(shortRepo, shortFile)).toEqual(ok(longName));
    expect(read(repo, path.join('src', path.basename(shortFile)))).toEqual(ok(longName));
  });

  it.skipIf(!win)('8.3 short names of private files are unavailable', (ctx) => {
    const settings = path.join(repo, '.claude', 'settings.json');
    const short = shortPath(settings);
    if (short === settings) ctx.skip();
    // Short forms of `.claude`, `settings.json`, `.git` and `.env` slip past the text checks.
    const rel = path.relative(shortPath(repo), short);
    expect(read(repo, `.claude/${path.basename(short)}`)).toEqual(denied('unavailable'));
    expect(read(repo, rel)).toEqual(denied('unavailable'));
    expect(read(repo, `${path.basename(shortPath(path.join(repo, '.git')))}/config`)).toEqual(denied('unavailable'));
    expect(read(repo, path.basename(shortPath(path.join(repo, '.env'))))).toEqual(denied('unavailable'));
  });

  it.skipIf(!win)('trailing dots in a folder name do not slip past excluded dirs', () => {
    expect(read(repo, 'data./x.txt')).toEqual(denied('unavailable'));
    expect(read(repo, 'data /x.txt')).toEqual(denied('unavailable'));
  });
});

describe('resolveLinkedFile: paths written from the work tree root', () => {
  // The session ran `cd src`, so the hook reported repo/src as cwd while links stay relative to repo.
  const link = (cwd: string, requested: string, extra: Partial<ReadableOptions> = {}, baseDir = cwd) =>
    resolveLinkedFile(cwd, baseDir, requested, opts(extra));

  it('falls back to the work tree root when the path is missing under cwd', () => {
    const cwd = path.join(repo, 'src');
    expect(read(cwd, 'src/a.ts', { workTree: repo })).toEqual(denied('unavailable'));
    expect(link(cwd, 'src/a.ts', { workTree: repo })).toEqual(ok(path.join(repo, 'src', 'a.ts')));
  });

  it('finds the work tree on its own when none is given', () => {
    expect(link(path.join(repo, 'src'), 'src/a.ts', { workTree: undefined })).toEqual(ok(path.join(repo, 'src', 'a.ts')));
  });

  it('prefers the file under cwd when both exist', () => {
    const cwd = path.join(repo, 'src');
    write(path.join(cwd, 'src', 'a.ts'));
    expect(link(cwd, 'src/a.ts', { workTree: repo })).toEqual(ok(path.join(cwd, 'src', 'a.ts')));
  });

  it('keeps the first answer when the fallback fails too', () => {
    const cwd = path.join(repo, 'src');
    expect(link(cwd, 'src/missing.ts', { workTree: repo })).toEqual(denied('unavailable'));
    // The fallback would hit repo/.env, but the answer stays the one for repo/src/.env.
    expect(link(cwd, 'x/../.env', { workTree: repo })).toEqual(denied('sensitive'));
  });

  it('never falls back for an absolute path', () => {
    const cwd = path.join(repo, 'src');
    expect(link(cwd, path.join(cwd, 'src', 'a.ts'), { workTree: repo })).toEqual(denied('unavailable'));
  });

  it("serves a worktree's own copy, not the main repository's", () => {
    // main/.claude/worktrees/w is a linked worktree of main; both hold scripts/x.css.
    const main = path.join(dir, 'main');
    const wt = path.join(main, '.claude', 'worktrees', 'w');
    fs.mkdirSync(path.join(main, '.git', 'worktrees', 'w'), { recursive: true });
    write(path.join(main, 'scripts', 'x.css'));
    write(path.join(wt, 'scripts', 'x.css'));
    fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'w')}\n`);
    const cwd = path.join(wt, 'scripts', 'deep');
    fs.mkdirSync(cwd);
    const result = link(cwd, 'scripts/x.css', { workTree: undefined });
    expect(result).toEqual(ok(path.join(wt, 'scripts', 'x.css')));
  });

  it('falls back to a linked worktree outside its main repository', () => {
    const main = path.join(dir, 'main2');
    const wt = path.join(dir, 'outer-wt');
    fs.mkdirSync(path.join(main, '.git', 'worktrees', 'o'), { recursive: true });
    write(path.join(wt, 'a.ts'));
    fs.writeFileSync(path.join(wt, '.git'), `gitdir: ${path.join(main, '.git', 'worktrees', 'o')}\n`);
    const cwd = path.join(wt, 'sub');
    fs.mkdirSync(cwd);
    const auto = { workTree: undefined };
    expect(link(cwd, 'a.ts', auto)).toEqual(ok(path.join(wt, 'a.ts')));
    // "Add to review" sends the real path back; it must pass the guard on its own.
    expect(read(cwd, path.join(wt, 'a.ts'))).toEqual(ok(path.join(wt, 'a.ts')));
  });

  it('never takes a folder above the home folder as a work tree', () => {
    const cwd = path.join(repo, 'src');
    expect(link(cwd, 'outside.txt', { workTree: path.dirname(dir) })).toEqual(denied('unavailable'));
    expect(link(cwd, 'outside.txt', { workTree: path.parse(dir).root })).toEqual(denied('unavailable'));
  });

  it('never takes the home folder as a work tree', () => {
    // A dotfiles repository in the home folder must not turn every relative link into a home folder path.
    fs.mkdirSync(path.join(dir, '.git'));
    const cwd = path.join(dir, 'proj');
    fs.mkdirSync(cwd);
    expect(link(cwd, 'outside.txt', { workTree: undefined })).toEqual(denied('unavailable'));
  });
});

describe('readFilePreview', () => {
  const write = (name: string, data: string | Buffer) => {
    const abs = path.join(dir, name);
    fs.writeFileSync(abs, data);
    return abs;
  };

  it('reads content and counts lines', async () => {
    expect(await readFilePreview(write('a.txt', 'a\nb\n'))).toEqual({ content: 'a\nb\n', truncated: false, binary: false, lineCount: 2 });
    expect((await readFilePreview(write('b.txt', 'a\r\nb')))?.lineCount).toBe(2);
    expect((await readFilePreview(write('c.txt', 'a\rb\r')))?.lineCount).toBe(2);
    expect(await readFilePreview(write('d.txt', ''))).toEqual({ content: '', truncated: false, binary: false, lineCount: 0 });
    expect((await readFilePreview(write('e.txt', '\n')))?.lineCount).toBe(1);
  });

  it('truncates without splitting a UTF-8 character', async () => {
    const r = await readFilePreview(write('big.txt', 'a'.repeat(PREVIEW_MAX_BYTES - 1) + '中'));
    expect(r?.truncated).toBe(true);
    expect(r?.binary).toBe(false);
    expect(r?.content.endsWith('\uFFFD')).toBe(false);
    expect(r?.content.length).toBe(PREVIEW_MAX_BYTES - 1);
    const exact = await readFilePreview(write('exact.txt', 'a'.repeat(PREVIEW_MAX_BYTES)));
    expect(exact?.truncated).toBe(false);
    expect(exact?.content.length).toBe(PREVIEW_MAX_BYTES);
  });

  it('flags binary content and raster images', async () => {
    expect(await readFilePreview(write('bin.dat', Buffer.from([0x61, 0x00, 0x62])))).toEqual({
      content: '',
      truncated: false,
      binary: true,
      lineCount: 0,
    });
    expect((await readFilePreview(write('pic.png', 'not really a png')))?.binary).toBe(true);
    expect((await readFilePreview(write('PIC.JPG', 'x')))?.binary).toBe(true);
    const svg = await readFilePreview(write('pic.svg', '<svg/>'));
    expect(svg).toEqual({ content: '<svg/>', truncated: false, binary: false, lineCount: 1 });
  });

  it('returns null for a folder or a missing file', async () => {
    expect(await readFilePreview(repo)).toBeNull();
    expect(await readFilePreview(path.join(dir, 'missing.txt'))).toBeNull();
  });
});

describe('resolveFilePreviewMode', () => {
  it('defaults to relaxed when not set', () => {
    expect(resolveFilePreviewMode(undefined)).toEqual({ mode: 'relaxed' });
  });

  it('takes the two exact values', () => {
    expect(resolveFilePreviewMode('relaxed')).toEqual({ mode: 'relaxed' });
    expect(resolveFilePreviewMode('strict')).toEqual({ mode: 'strict' });
  });

  it('falls back to strict with a warning for anything else', () => {
    for (const raw of ['Relaxed', 'loose', '', null, 1, true, {}]) {
      const r = resolveFilePreviewMode(raw);
      expect(r.mode).toBe('strict');
      expect(r.warning).toBe('filePreview must be "relaxed" or "strict"; using "strict"');
    }
  });
});

describe('resolveReadableFile: relaxed mode', () => {
  const relaxed = { mode: 'relaxed' } as const;

  it('reads what strict blocks: home dot entries, app data, .git, agent state and settings', () => {
    for (const rel of ['.aiswtw/x/plan.md', 'AppData/Roaming/tool/a.txt']) {
      write(path.join(dir, rel));
      expect(read(dir, rel, relaxed)).toEqual(ok(path.join(dir, rel)));
    }
    for (const rel of [
      'repo/.git/config',
      'repo/.claude/settings.json',
      'repo/.claude/projects/p/t.jsonl',
      'repo/.codex/sessions/s.jsonl',
      'agenthome/projects/a.jsonl',
      'agenthome/history.jsonl',
    ]) {
      expect(read(dir, rel, relaxed)).toEqual(ok(path.join(dir, rel)));
    }
  });

  it('still blocks secret names and the console data folder', () => {
    for (const rel of ['repo/.env', 'repo/secrets.json', 'repo/.claude.json', 'repo/data/x.txt']) {
      expect(read(dir, rel, relaxed)).toEqual(denied('sensitive'));
    }
  });

  it('blocks credential folders anywhere', () => {
    // Text check only: these files need not exist. Names avoid the secret-name rule so the folder rule is what blocks them.
    for (const rel of [
      '.ssh/config',
      'repo/.aws/config',
      '.gnupg/k',
      '.azure/a.json',
      '.kube/config',
      '.docker/config.json',
      '.config/gcloud/c.db',
      'AppData/Roaming/gcloud/x',
    ]) {
      expect(read(dir, rel, relaxed)).toEqual(denied('sensitive'));
    }
  });

  it('blocks the GitHub CLI hosts file and Codex secrets', () => {
    for (const rel of [
      '.config/gh/hosts.yml',
      'AppData/Roaming/GitHub CLI/hosts.yml',
      'repo/.codex/secrets/x',
      'repo/.codex/.sandbox-secrets/x',
      'agenthome/secrets/x',
      'agenthome/.sandbox-secrets/x',
    ]) {
      expect(read(dir, rel, relaxed)).toEqual(denied('sensitive'));
    }
    // A hosts.yml elsewhere is an ordinary file.
    write(path.join(repo, 'conf', 'hosts.yml'));
    expect(read(repo, 'conf/hosts.yml', relaxed)).toEqual(ok(path.join(repo, 'conf', 'hosts.yml')));
  });

  it('case and trailing dots do not slip past', () => {
    for (const rel of ['.SSH/config', 'AppData/Roaming/github cli/hosts.yml', 'repo/.Docker/config.json']) {
      expect(read(dir, rel, relaxed)).toEqual(denied('sensitive'));
    }
    if (win) expect(read(dir, '.ssh./config', relaxed)).toEqual(denied('sensitive'));
  });

  it('still rejects malformed paths', () => {
    expect(read(repo, 'src/a.ts:stream', relaxed)).toEqual(denied('invalid'));
  });

  it.skipIf(!canDirLink)('a junction into a credential folder is unavailable', () => {
    write(path.join(dir, '.ssh', 'config'));
    expect(tryLink(path.join(dir, '.ssh'), path.join(repo, 'keys'), dirLinkType)).toBe(true);
    expect(read(repo, 'keys/config', relaxed)).toEqual(denied('unavailable'));
  });

  it.skipIf(!win)('8.3 short names of a credential folder are unavailable', (ctx) => {
    write(path.join(dir, '.ssh', 'config'));
    const short = shortPath(path.join(dir, '.ssh'));
    if (short === path.join(dir, '.ssh')) ctx.skip();
    expect(read(dir, `${path.basename(short)}/config`, relaxed)).toEqual(denied('unavailable'));
  });

  it('strict blocks everything relaxed blocks, also outside the home folder', () => {
    for (const rel of [
      'repo/.kube/config',
      'repo/.docker/Dockerfile',
      'repo/.azure/a.json',
      'repo/gcloud/x',
      'repo/conf/gh/hosts.yml',
      'repo/.codex/secrets/x',
    ]) {
      expect(read(dir, rel)).toEqual(denied('sensitive'));
    }
  });

  it('strict stays the default', () => {
    expect(read(dir, 'repo/.claude/settings.json')).toEqual(denied('sensitive'));
  });
});
