import fs from 'node:fs';
import path from 'node:path';
import { pathKey } from './paths.js';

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

const cache = new Map<string, ProjectInfo | undefined>();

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

/** Main repository of a linked worktree, from its `.git` file; undefined when the file is not one. */
function mainRepoOf(gitFile: string): string | undefined {
  try {
    const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(gitFile, 'utf8'));
    if (!m) return undefined;
    const gitdir = path.resolve(path.dirname(gitFile), m[1]);
    return GITDIR_WORKTREE.exec(gitdir)?.[1];
  } catch {
    return undefined;
  }
}

function resolveProject(cwd: string): ProjectInfo | undefined {
  // UNC paths could block on the network; relative paths have no place to start from.
  if (!cwd || cwd.startsWith('\\\\') || cwd.startsWith('//') || !path.isAbsolute(cwd)) return undefined;
  const start = path.resolve(cwd);
  for (let dir = start; ; ) {
    const git = path.join(dir, '.git');
    const kind = statKind(git);
    if (kind === 'file') {
      const main = mainRepoOf(git);
      if (main) return info(main, path.basename(dir));
    } else if (kind === 'dir') {
      // A deleted Claude worktree still sits under the repository it came from.
      const below = path.relative(dir, start);
      const deleted = WORKTREE_PATH.exec(`${path.sep}${below}`);
      return info(dir, deleted && deleted.index === 0 ? deleted[1] : undefined);
    }
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const m = WORKTREE_PATH.exec(cwd);
  if (m) return info(cwd.slice(0, m.index), m[1]);
  return info(cwd);
}

/** The project (and worktree) a session's folder belongs to; cached per folder. Never throws. */
export function projectOf(cwd: string): ProjectInfo | undefined {
  const k = pathKey(cwd || '.');
  if (cache.has(k)) return cache.get(k);
  let result: ProjectInfo | undefined;
  try {
    result = resolveProject(cwd);
  } catch {
    result = undefined;
  }
  cache.set(k, result);
  return result;
}

/**
 * The project of a session that started in `startCwd` and whose newest turn ended in `cwd`. The start folder
 * decides the project, so a later cd elsewhere does not move the session. Within one project the newest
 * folder wins: it names a worktree entered later. Without a usable start folder, the newest one is used;
 * that includes a deleted folder whose repository is unknown (a removed worktree outside its repository),
 * which would otherwise be listed as a project of its own.
 */
export function sessionProjectOf(startCwd: string | undefined, cwd: string): ProjectInfo | undefined {
  const newest = projectOf(cwd);
  const start = startCwd ? projectOf(startCwd) : undefined;
  return start && start.key !== newest?.key && statKind(start.root) === 'dir' ? start : newest;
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
