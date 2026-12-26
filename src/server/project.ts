import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathKey } from './paths.js';
import { isLocalFolder, type WorktreeRegistry } from './worktree-registry.js';

export interface ProjectInfo {
  /** Same-folder key (case-insensitive on Windows), for grouping. */
  key: string;
  /** The project's root folder: the main repository for a git worktree. */
  root: string;
  /** Name of the worktree the session ran in, if any. */
  worktree?: string;
}

/** Claude Code desktop's worktree folders: <repo>/.claude/worktrees/<name>. */
const WORKTREE_PATH = /[\\/]\.claude[\\/]worktrees[\\/]([^\\/]+)/;
/** gitdir of a linked worktree: <repo>/.git/worktrees/<name>. */
const GITDIR_WORKTREE = /^(.*)[\\/]\.git[\\/]worktrees[\\/][^\\/]+[\\/]?$/;
/** The "remember" plugin creates this in a session's start folder when the session ends, also after that was deleted. */
const PLUGIN_FOLDER = '.remember';

function info(root: string, worktree?: string): ProjectInfo {
  return worktree ? { key: pathKey(root), root, worktree } : { key: pathKey(root), root };
}

function statKind(p: string): 'dir' | 'file' | null {
  try {
    const st = fs.statSync(p);
    return st.isDirectory() ? 'dir' : st.isFile() ? 'file' : null;
  } catch {
    return null;
  }
}

/** Where a `.git` file points; undefined when it cannot be read or is not one. */
function gitdirOf(gitFile: string): string | undefined {
  try {
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(gitFile, 'utf8'));
    return m ? path.resolve(path.dirname(gitFile), m[1]) : undefined;
  } catch {
    return undefined;
  }
}

/** Main repository of a linked worktree, from its `.git` file; undefined when the file is not one. */
function mainRepoOf(gitFile: string): string | undefined {
  return GITDIR_WORKTREE.exec(gitdirOf(gitFile) ?? '')?.[1];
}

/** The recorded project of a deleted worktree that held `start`, if its main repository still exists. */
function deletedWorktree(start: string, registry: WorktreeRegistry): ProjectInfo | undefined {
  for (let dir = start; ; ) {
    const main = registry.repoOf(dir);
    if (main !== undefined && isGoneOrLeftover(dir) && statKind(path.join(main, '.git')) === 'dir') return info(main, path.basename(dir));
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

function resolveProject(cwd: string, registry?: WorktreeRegistry): ProjectInfo | undefined {
  // UNC paths could block on the network; relative paths have no place to start from.
  if (!cwd || cwd.startsWith('\\\\') || cwd.startsWith('//') || !path.isAbsolute(cwd)) return undefined;
  const start = path.resolve(cwd);
  for (let dir = start; ; ) {
    const git = path.join(dir, '.git');
    const kind = statKind(git);
    if (kind === 'file') {
      const main = mainRepoOf(git);
      if (main) {
        // Inside its repository, a deleted worktree is still found by walking up.
        const outside = isLocalFolder(main) && !isInside(dir, main) && statKind(path.join(main, '.git')) === 'dir';
        if (outside) registry?.remember(dir, main);
        return info(main, path.basename(dir));
      }
      // A repository that keeps its data elsewhere took the place of a worktree recorded here.
      if (registry?.repoOf(dir) !== undefined && gitdirOf(git) !== undefined) registry.forget(dir);
    } else if (kind === 'dir') {
      // A repository of its own took the place of a worktree recorded here. A folder without .git may just be
      // what a failed removal left behind, so that alone does not end a record.
      registry?.forget(dir);
      // A deleted Claude worktree still sits under the repository it came from.
      const below = path.relative(dir, start);
      const deleted = WORKTREE_PATH.exec(`${path.sep}${below}`);
      return info(dir, deleted && deleted.index === 0 ? deleted[1] : undefined);
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const deleted = registry && deletedWorktree(start, registry);
  if (deleted) return deleted;
  const m = WORKTREE_PATH.exec(cwd);
  if (m) return info(cwd.slice(0, m.index), m[1]);
  return info(cwd);
}

/** Whether nothing exists at `p`; false when that cannot be told. */
export function isGone(p: string): boolean {
  try {
    return fs.statSync(p, { throwIfNoEntry: false }) === undefined;
  } catch {
    return false;
  }
}

/**
 * Whether `dir` is gone, or holds nothing but what a plugin wrote there afterwards. Says nothing about whether it was
 * a worktree. An empty folder, any other file, a link and anything unreadable count as a folder in use.
 */
function isGoneOrLeftover(dir: string): boolean {
  return isGone(dir) || isLeftover(dir);
}

function isLeftover(dir: string): boolean {
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    // All folders first: a real worktree has a `.git` file, so its folders are never walked.
    if (entries.length === 0 || !entries.every((e) => e.isDirectory())) return false;
    // A session that started in a subfolder gets the plugin's folder there.
    return entries.every((e) => e.name === PLUGIN_FOLDER || isLeftover(path.join(dir, e.name)));
  } catch {
    return false;
  }
}

function isInside(p: string, dir: string): boolean {
  const rel = path.relative(dir, p);
  return rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

/**
 * Finds the project (and worktree) a folder belongs to. Results are cached per folder. With a registry, it also
 * remembers the main repository of every worktree outside it, for when the folder is deleted. Never throws.
 */
export class ProjectResolver {
  private readonly cache = new Map<string, ProjectInfo | undefined>();

  constructor(private readonly registry?: WorktreeRegistry) {}

  projectOf(cwd: string): ProjectInfo | undefined {
    if (typeof cwd !== 'string') return undefined; // A damaged unit file can hold anything.
    const k = pathKey(cwd || '.');
    if (this.cache.has(k)) return this.cache.get(k);
    let result: ProjectInfo | undefined;
    try {
      result = resolveProject(cwd, this.registry);
    } catch {
      result = undefined;
    }
    this.cache.set(k, result);
    return result;
  }

  /**
   * The project of a session that started in `startCwd` and whose newest turn ended in `cwd`. The start folder
   * decides the project, so a later cd elsewhere does not move the session. Within one project the newest
   * folder wins: it names a worktree entered later. Without a usable start folder, the newest one is used;
   * that includes a deleted folder whose repository is unknown (a worktree outside its repository that was
   * never seen), which would otherwise be listed as a project of its own.
   */
  sessionProjectOf(startCwd: string | undefined, cwd: string): ProjectInfo | undefined {
    const newest = this.projectOf(cwd);
    const start = startCwd ? this.projectOf(startCwd) : undefined;
    return start && start.key !== newest?.key && statKind(start.root) === 'dir' ? start : newest;
  }

  /**
   * Looks again at a folder a session is working in right now. When its project is new or changed, folders above
   * or below it may have changed too, so all are looked at again. Otherwise the cache stays: some folders can be
   * slow to look at, such as those on a disconnected drive.
   */
  refresh(cwd: string): void {
    const k = pathKey(cwd || '.');
    const before = this.cache.get(k);
    this.cache.delete(k);
    const after = this.projectOf(cwd);
    if (!before || before.key !== after?.key || before.worktree !== after.worktree) {
      this.cache.clear();
      this.cache.set(k, after);
    }
    this.save();
  }

  /**
   * Main repository of the deleted worktree that `cwd` was or was in, also when a plugin created the folder again.
   * Null when that repository cannot be used. Undefined for any other folder, also for one below a repository: it may
   * have been a repository of its own. Never throws.
   */
  repoOfDeletedWorktree(cwd: string): string | null | undefined {
    if (!isLocalFolder(cwd)) return undefined;
    for (let dir = path.resolve(cwd); dir !== path.dirname(dir) && isGoneOrLeftover(dir); dir = path.dirname(dir)) {
      const m = WORKTREE_PATH.exec(dir);
      const recorded = this.registry?.repoOf(dir);
      const repo = recorded ?? (m && m.index + m[0].length === dir.length ? dir.slice(0, m.index) : undefined);
      if (repo === undefined) continue;
      // Without a record or a repository, only the name of the folder says that this was a worktree.
      if (statKind(path.join(repo, '.git')) !== 'dir') return recorded === undefined ? undefined : null;
      // The home folder's .claude holds the user's own settings, which must not apply to a fork.
      return pathKey(repo) === pathKey(os.homedir()) ? null : repo;
    }
    return undefined;
  }

  /** Remembers the worktrees among these folders while they still exist. */
  learn(cwds: Iterable<string>): void {
    for (const cwd of cwds) this.projectOf(cwd);
    this.save();
  }

  /** Saves what was remembered since the last save; writes nothing when that is nothing new. */
  save(): void {
    this.registry?.save();
  }
}

const workTreeCache = new Map<string, string | undefined>();

function resolveWorkTree(cwd: string): string | undefined {
  if (!cwd || cwd.startsWith('\\\\') || cwd.startsWith('//') || !path.isAbsolute(cwd)) return undefined;
  const start = path.resolve(cwd);
  for (let dir = start; ; ) {
    const git = path.join(dir, '.git');
    const kind = statKind(git);
    // Only a linked worktree's `.git` file counts. A submodule belongs to the repository above it, and
    // a malformed or unreadable file is skipped, as projectOf does.
    if (kind === 'file' && mainRepoOf(git)) return dir;
    if (kind === 'dir') {
      // A deleted Claude worktree must not fall through to its main repository: that is another checkout.
      const deleted = WORKTREE_PATH.exec(`${path.sep}${path.relative(dir, start)}`);
      return deleted && deleted.index === 0 ? path.join(dir, deleted[0]) : dir;
    }
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * The root of the git work tree that holds `cwd`: a linked worktree's own folder, never its main
 * repository. Undefined outside a work tree. Cached per folder. Never throws.
 */
export function workTreeOf(cwd: string): string | undefined {
  const k = pathKey(cwd || '.');
  if (workTreeCache.has(k)) return workTreeCache.get(k);
  let result: string | undefined;
  try {
    result = resolveWorkTree(cwd);
  } catch {
    result = undefined;
  }
  workTreeCache.set(k, result);
  return result;
}
