import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs, { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { ProjectResolver, workTreeOf } from '../../src/server/project.js';
import { WorktreeRegistry } from '../../src/server/worktree-registry.js';
import { pathKey } from '../../src/server/paths.js';

let root: string;
let repo: string;
beforeEach(() => {
  root = resolve(mkdtempSync(join(tmpdir(), 'ac-project-')));
  repo = join(root, 'repo');
  mkdirSync(join(repo, '.git', 'worktrees', 'feat-x'), { recursive: true });
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const projectOf = (cwd: string) => new ProjectResolver().projectOf(cwd);

describe('projectOf', () => {
  it('uses the folder holding .git', () => {
    const cwd = join(repo, 'src', 'web');
    mkdirSync(cwd, { recursive: true });
    expect(projectOf(cwd)).toEqual({ key: pathKey(repo), root: repo });
  });

  it('maps a git worktree to its main repository', () => {
    const wt = join(root, 'wt-abs');
    mkdirSync(wt);
    writeFileSync(join(wt, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'feat-x').replace(/\\/g, '/')}\n`);
    expect(projectOf(wt)).toEqual({ key: pathKey(repo), root: repo, worktree: 'wt-abs' });
  });

  it('resolves a relative gitdir against the worktree folder', () => {
    const wt = join(root, 'wt-rel');
    mkdirSync(join(wt, 'sub'), { recursive: true });
    writeFileSync(join(wt, '.git'), 'gitdir: ../repo/.git/worktrees/feat-x');
    expect(projectOf(join(wt, 'sub'))).toEqual({ key: pathKey(repo), root: repo, worktree: 'wt-rel' });
  });

  it('names a deleted worktree under a real repository', () => {
    const gone = join(repo, '.claude', 'worktrees', 'abc');
    expect(projectOf(gone)).toEqual({ key: pathKey(repo), root: repo, worktree: 'abc' });
    expect(projectOf(join(gone, 'deeper'))).toMatchObject({ root: repo, worktree: 'abc' });
  });

  it('falls back to the worktree path pattern without any .git', () => {
    const plain = join(root, 'plain');
    const cwd = join(plain, '.claude', 'worktrees', 'xyz');
    expect(projectOf(cwd)).toEqual({ key: pathKey(plain), root: plain, worktree: 'xyz' });
  });

  it('survives a malformed .git file', () => {
    const odd = join(root, 'odd');
    mkdirSync(odd);
    writeFileSync(join(odd, '.git'), '\u0000garbage');
    expect(projectOf(odd)).toEqual({ key: pathKey(odd), root: odd });
  });

  it('falls back to the cwd itself', () => {
    const lone = join(root, 'lone');
    mkdirSync(lone);
    expect(projectOf(lone)).toEqual({ key: pathKey(lone), root: lone });
    expect(basename(projectOf(lone)!.root)).toBe('lone');
  });

  it('returns undefined for empty, relative and UNC paths', () => {
    expect(projectOf('')).toBeUndefined();
    expect(projectOf('relative/dir')).toBeUndefined();
    expect(projectOf('\\\\server\\share\\x')).toBeUndefined();
    expect(projectOf('//server/share/x')).toBeUndefined();
  });
});

describe('projectOf after a worktree outside its repository was deleted', () => {
  let file: string;
  let wt: string;
  /** A resolver as a newly started server has it. */
  const started = () => new ProjectResolver(new WorktreeRegistry(file));
  const link = (folder: string, main = repo) => {
    mkdirSync(join(main, '.git', 'worktrees', 'x'), { recursive: true });
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, '.git'), `gitdir: ${join(main, '.git', 'worktrees', 'x')}\n`);
  };
  const seen = (...cwds: string[]) => started().learn(cwds);
  const remove = (folder: string) => rmSync(folder, { recursive: true, force: true });
  beforeEach(() => {
    file = join(root, 'data', 'worktrees.json');
    wt = join(root, 'ws', '功能');
    link(wt);
  });

  it('keeps the main repository and the worktree name, also for a folder inside it', () => {
    seen(join(wt, 'src'));
    remove(wt);
    const want = { key: pathKey(repo), root: repo, worktree: '功能' };
    expect(started().projectOf(wt)).toEqual(want);
    expect(started().projectOf(join(wt, 'src', 'web'))).toEqual(want);
  });

  it('does not guess without a record', () => {
    remove(wt);
    expect(started().projectOf(wt)).toEqual({ key: pathKey(wt), root: wt });
  });

  it('uses no record while the folder exists', () => {
    seen(wt);
    rmSync(join(wt, '.git'));
    expect(started().projectOf(wt)).toEqual({ key: pathKey(wt), root: wt });
  });

  it('uses no record when the main repository is gone', () => {
    seen(wt);
    remove(wt);
    remove(join(repo, '.git'));
    expect(started().projectOf(wt)).toEqual({ key: pathKey(wt), root: wt });
  });

  it('prefers a repository found above the deleted folder', () => {
    const outer = join(root, 'outer');
    mkdirSync(join(outer, '.git'), { recursive: true });
    link(join(outer, 'feat'));
    seen(join(outer, 'feat'));
    remove(join(outer, 'feat'));
    expect(started().projectOf(join(outer, 'feat'))).toEqual({ key: pathKey(outer), root: outer });
  });

  it('records only worktrees outside their repository', () => {
    link(join(repo, '.claude', 'worktrees', 'inside'));
    link(join(repo, '..feat'));
    seen(join(repo, '.claude', 'worktrees', 'inside'), join(repo, '..feat'), repo, root);
    expect(existsSync(file)).toBe(false);
  });

  it('forgets the record once a repository of its own sits in the folder', () => {
    seen(wt);
    remove(wt);
    mkdirSync(join(wt, '.git'), { recursive: true });
    seen(wt);
    remove(wt);
    expect(started().projectOf(wt)).toEqual({ key: pathKey(wt), root: wt });
  });

  it('forgets the record once the folder is a repository with its data elsewhere', () => {
    seen(wt);
    writeFileSync(join(wt, '.git'), `gitdir: ${join(root, 'data', 'separate')}\n`);
    seen(wt);
    remove(wt);
    expect(started().projectOf(wt)).toEqual({ key: pathKey(wt), root: wt });
  });

  it('keeps the record while .git cannot be understood', () => {
    seen(wt);
    writeFileSync(join(wt, '.git'), '');
    seen(wt);
    remove(wt);
    expect(started().projectOf(wt)).toMatchObject({ root: repo });
  });

  it('gives nothing for a folder that is not text', () => {
    const odd = 123 as unknown as string;
    expect(started().projectOf(odd)).toBeUndefined();
    expect(() => started().learn([odd, wt])).not.toThrow();
    expect(started().projectOf(wt)).toMatchObject({ root: repo });
  });

  it('looks again only at the folder of a hook when nothing changed there', () => {
    const server = started();
    server.learn([wt, repo]);
    server.refresh(wt);
    const stat = vi.spyOn(fs, 'statSync');
    expect(server.projectOf(repo)).toEqual({ key: pathKey(repo), root: repo });
    expect(stat).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });

  it('uses the record after a leftover folder without .git was finally deleted, also in a running server', () => {
    seen(wt);
    rmSync(join(wt, '.git'));
    const server = started();
    server.learn([wt]);
    remove(wt);
    server.refresh(root);
    expect(server.projectOf(wt)).toEqual({ key: pathKey(repo), root: repo, worktree: '功能' });
  });

  it('notices a worktree added again for the same repository from a prompt in a folder inside it', () => {
    seen(wt);
    remove(wt);
    mkdirSync(wt);
    const server = started();
    expect(server.projectOf(wt)).toEqual({ key: pathKey(wt), root: wt });
    link(wt);
    server.refresh(join(wt, 'src'));
    expect(server.projectOf(wt)).toEqual({ key: pathKey(repo), root: repo, worktree: '功能' });
  });

  it('follows a live folder that now belongs to another repository, also in a running server', () => {
    const other = join(root, 'other');
    const server = started();
    server.learn([wt]);
    remove(wt);
    link(wt, other);
    server.refresh(join(wt, 'src'));
    const want = { key: pathKey(other), root: other, worktree: '功能' };
    expect(server.projectOf(wt)).toEqual(want);
    remove(wt);
    expect(started().projectOf(wt)).toEqual(want);
  });
});

describe('workTreeOf', () => {
  it('uses the folder holding a .git folder', () => {
    const cwd = join(repo, 'src', 'web');
    mkdirSync(cwd, { recursive: true });
    expect(workTreeOf(cwd)).toBe(repo);
  });

  it('stops at a linked worktree instead of returning its main repository', () => {
    const wt = join(repo, '.claude', 'worktrees', 'feat-x');
    mkdirSync(join(wt, 'scripts', 'web'), { recursive: true });
    writeFileSync(join(wt, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'feat-x').replace(/\\/g, '/')}\n`);
    expect(workTreeOf(join(wt, 'scripts', 'web'))).toBe(wt);
  });

  it('walks past a submodule to the repository that holds it', () => {
    const sub = join(repo, 'packages', 'lib');
    mkdirSync(join(sub, 'test'), { recursive: true });
    writeFileSync(join(sub, '.git'), 'gitdir: ../../.git/modules/lib\n');
    expect(workTreeOf(join(sub, 'test'))).toBe(repo);
  });

  it('walks past an unreadable or malformed .git file', () => {
    const odd = join(repo, 'odd');
    mkdirSync(odd);
    writeFileSync(join(odd, '.git'), '\u0000garbage');
    expect(workTreeOf(odd)).toBe(repo);
  });

  it('keeps a deleted Claude worktree apart from its main repository', () => {
    const gone = join(repo, '.claude', 'worktrees', 'abc');
    expect(workTreeOf(join(gone, 'deeper'))).toBe(gone);
  });

  it('is undefined outside any git work tree', () => {
    const lone = join(root, 'lone');
    mkdirSync(lone);
    expect(workTreeOf(lone)).toBeUndefined();
  });

  it('returns undefined for empty, relative and UNC paths', () => {
    expect(workTreeOf('')).toBeUndefined();
    expect(workTreeOf('relative/dir')).toBeUndefined();
    expect(workTreeOf('\\\\server\\share\\x')).toBeUndefined();
    expect(workTreeOf('//server/share/x')).toBeUndefined();
  });
});

describe('repoOfDeletedWorktree', () => {
  const worktree = (dir: string) => {
    mkdirSync(join(dir, 'sub'), { recursive: true });
    writeFileSync(join(dir, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'feat-x')}\n`);
  };
  const resolver = () => new ProjectResolver(new WorktreeRegistry(join(root, 'worktrees.json')));

  it('gives the main repository of a deleted worktree outside it, also for a folder in it', () => {
    const wt = join(root, 'wt');
    worktree(wt);
    const r = resolver();
    r.learn([wt]);
    rmSync(wt, { recursive: true });
    expect(r.repoOfDeletedWorktree(wt)).toBe(repo);
    expect(r.repoOfDeletedWorktree(join(wt, 'sub'))).toBe(repo);
    expect(resolver().repoOfDeletedWorktree(wt)).toBe(repo); // After a restart.
  });

  it('gives the repository of a deleted Claude worktree', () => {
    expect(resolver().repoOfDeletedWorktree(join(repo, '.claude', 'worktrees', 'abc', 'src'))).toBe(repo);
  });

  it('gives nothing for another deleted folder below a repository: it may have been a repository of its own', () => {
    expect(resolver().repoOfDeletedWorktree(join(repo, '.worktrees', 'x'))).toBeUndefined();
    const wt = join(root, 'wt');
    worktree(wt);
    const r = resolver();
    r.learn([wt]);
    expect(r.repoOfDeletedWorktree(join(wt, 'gone'))).toBeUndefined();
  });

  it('gives nothing when the repository is the home folder: its .claude holds the user settings', () => {
    vi.stubEnv('HOME', repo);
    vi.stubEnv('USERPROFILE', repo);
    try {
      const inside = join(repo, '.claude', 'worktrees', 'abc');
      expect(resolver().repoOfDeletedWorktree(inside)).toBeNull();
      mkdirSync(join(inside, '.remember'), { recursive: true });
      expect(resolver().repoOfDeletedWorktree(inside)).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('gives nothing outside a repository or when the main repository is gone too', () => {
    expect(resolver().repoOfDeletedWorktree(join(root, 'plain', 'gone'))).toBeUndefined();
    const wt = join(root, 'wt');
    worktree(wt);
    const r = resolver();
    r.learn([wt]);
    rmSync(wt, { recursive: true });
    rmSync(repo, { recursive: true });
    expect(r.repoOfDeletedWorktree(wt)).toBeNull();
    mkdirSync(join(wt, '.remember'), { recursive: true }); // Created again by a plugin.
    expect(r.repoOfDeletedWorktree(wt)).toBeNull();
    expect(r.repoOfDeletedWorktree('')).toBeUndefined();
  });
});

describe('a deleted worktree whose folder a plugin created again', () => {
  const file = () => join(root, 'worktrees.json');
  let wt: string;
  /** What the "remember" plugin writes when a conversation ends. */
  const pluginFiles = (dir: string) => {
    mkdirSync(join(dir, '.remember', 'logs', 'autonomous'), { recursive: true });
    mkdirSync(join(dir, '.remember', 'tmp'));
    writeFileSync(join(dir, '.remember', '.gitignore'), '*\n');
    writeFileSync(join(dir, '.remember', '.install-marker'), '');
  };
  /** A panel started after `make` changed the folder. */
  const after = (make: () => void) => {
    const before = new ProjectResolver(new WorktreeRegistry(file()));
    before.learn([wt]);
    rmSync(wt, { recursive: true });
    make();
    return new ProjectResolver(new WorktreeRegistry(file()));
  };
  const own = () => ({ key: pathKey(wt), root: wt });
  const main = () => ({ key: pathKey(repo), root: repo, worktree: 'wt' });

  beforeEach(() => {
    wt = join(root, 'wt');
    mkdirSync(join(wt, 'sub'), { recursive: true });
    writeFileSync(join(wt, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'feat-x')}\n`);
  });

  it('stays in the project of its repository, and questions run there', () => {
    const r = after(() => pluginFiles(wt));
    for (const cwd of [wt, join(wt, 'sub')]) {
      expect(r.projectOf(cwd)).toEqual(main());
      expect(r.repoOfDeletedWorktree(cwd)).toBe(repo);
    }
  });

  it('also when the conversation started in a subfolder, so that this one was created again', () => {
    const r = after(() => pluginFiles(join(wt, 'sub')));
    expect(r.projectOf(join(wt, 'sub'))).toEqual(main());
    expect(r.repoOfDeletedWorktree(join(wt, 'sub'))).toBe(repo);
  });

  it('also for a worktree in .claude/worktrees', () => {
    const inside = join(repo, '.claude', 'worktrees', 'abc');
    pluginFiles(inside);
    expect(new ProjectResolver().repoOfDeletedWorktree(join(inside, 'sub'))).toBe(repo);
  });

  it.each<[string, () => void]>([
    ['a file of the user', () => writeFileSync(join(wt, 'notes.txt'), 'x')],
    ['a file of the user in a subfolder', () => (mkdirSync(join(wt, 'src')), writeFileSync(join(wt, 'src', 'a.ts'), ''))],
    ['an empty folder', () => mkdirSync(join(wt, 'src'))],
    ['a link', () => (pluginFiles(join(root, 'elsewhere')), symlinkSync(join(root, 'elsewhere'), join(wt, 'link'), 'junction'))],
  ])('is a folder in use once it also holds %s', (_name, add) => {
    const r = after(() => (pluginFiles(wt), add()));
    expect(r.projectOf(wt)).toEqual(own());
    expect(r.repoOfDeletedWorktree(wt)).toBeUndefined();
    expect(r.repoOfDeletedWorktree(join(wt, 'sub'))).toBeUndefined();
  });

  it('is a folder in use when it is empty, or when .remember is not a folder', () => {
    expect(after(() => mkdirSync(wt)).repoOfDeletedWorktree(wt)).toBeUndefined();
    writeFileSync(join(wt, '.remember'), '');
    expect(new ProjectResolver(new WorktreeRegistry(file())).repoOfDeletedWorktree(wt)).toBeUndefined();
  });

  it('is a folder in use when it has a .git of any kind, readable or not', () => {
    const r = after(() => (pluginFiles(wt), writeFileSync(join(wt, '.git'), 'damaged')));
    expect(r.repoOfDeletedWorktree(wt)).toBeUndefined();
    rmSync(join(wt, '.git'));
    mkdirSync(join(wt, '.git')); // A new repository.
    expect(new ProjectResolver(new WorktreeRegistry(file())).repoOfDeletedWorktree(wt)).toBeUndefined();
  });

  it('is a folder in use when .remember is a link', () => {
    const r = after(() => (mkdirSync(wt), symlinkSync(repo, join(wt, '.remember'), 'junction')));
    expect(r.repoOfDeletedWorktree(wt)).toBeUndefined();
  });

  it.each(['.', 'sub'])('is a folder in use when %s in it cannot be read', (unreadable) => {
    const r = after(() => (pluginFiles(wt), pluginFiles(join(wt, 'sub'))));
    expect(r.repoOfDeletedWorktree(wt)).toBe(repo);
    const real = fs.readdirSync;
    const spy = vi.spyOn(fs, 'readdirSync').mockImplementation(((p: string, ...a: never[]) => {
      if (pathKey(String(p)) === pathKey(join(wt, unreadable))) throw Object.assign(new Error('denied'), { code: 'EPERM' });
      return (real as (...x: unknown[]) => unknown)(p, ...a);
    }) as unknown as typeof fs.readdirSync);
    try {
      expect(r.repoOfDeletedWorktree(wt)).toBeUndefined();
      expect(r.projectOf(wt)).toEqual(own());
    } finally {
      spy.mockRestore();
    }
  });

  it('counts only for a known worktree', () => {
    const other = join(root, 'other');
    pluginFiles(other);
    const r = new ProjectResolver(new WorktreeRegistry(file()));
    expect(r.repoOfDeletedWorktree(other)).toBeUndefined();
    expect(r.projectOf(other)).toEqual({ key: pathKey(other), root: other });
  });
});
