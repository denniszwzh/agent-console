import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IMAGE_EXTENSIONS } from '../shared/images.js';
import { dataDir, pathKey } from './paths.js';
import { projectOf, workTreeOf } from './project.js';
import { agentHomeDirs, isInside, isSensitiveName, realOr, tooBroad } from './turn-files.js';

/** 'no-root': no root survived the root checks; decided before the requested path is examined. */
export type ReadableDenied = 'invalid' | 'no-root' | 'outside' | 'sensitive' | 'unavailable';
export type ReadableResult = { ok: true; file: string } | { ok: false; reason: ReadableDenied };

export interface ReadableOptions {
  /** The home folder, never accepted as a root (default os.homedir()). */
  home?: string;
  /** Folders blocked whole (default: Agent Console's data folder). */
  excludedDirs?: string[];
  /**
   * Global agent folders (default agentHomeDirs()): only their AGENT_HOME_PUBLIC_ENTRIES may be read,
   * and of `plugins` only the PLUGINS_PUBLIC_ENTRIES (`cache`, `marketplaces`); everything else is blocked.
   */
  agentDirs?: string[];
  /** The project root; undefined derives it from cwd, null means there is none. */
  projectRoot?: string | null;
  /** The git work tree root holding cwd; undefined derives it from cwd, null means there is none. */
  workTree?: string | null;
}

/** Most bytes a preview reads. */
export const PREVIEW_MAX_BYTES = 1024 * 1024;
/** Bytes scanned for NUL to tell binary content from text. */
const BINARY_SNIFF_BYTES = 8192;

/** Folder names blocked anywhere in a path. */
const BLOCKED_SEGMENTS = new Set(['.git', '.ssh', '.aws', '.gnupg']);
/** Agent folder names whose private entries are blocked anywhere in a path. */
const AGENT_FOLDER_NAMES = new Set(['.claude', '.codex']);

/**
 * Entries of a `.claude` / `.codex` folder that hold transcripts, file snapshots, state, or
 * settings that may carry secrets (see also AGENT_PRIVATE_PATTERNS).
 */
export const AGENT_PRIVATE_ENTRIES: readonly string[] = [
  'projects',
  'sessions',
  'archived_sessions',
  'file-history',
  'shell-snapshots',
  'session-env',
  'todos',
  'debug',
  'statsig',
  'paste-cache',
  'ide',
  'log',
  'history.jsonl',
  'settings.json',
  'settings.local.json',
  'config.toml',
  'auth.json',
  'backups',
  'secrets',
  '.sandbox-secrets',
  'session_index.jsonl',
  'telemetry',
  'state',
  'jobs',
];
const PRIVATE_ENTRIES = new Set(AGENT_PRIVATE_ENTRIES);
/** Private entries matched by pattern: settings files and their backups, SQLite databases. */
const AGENT_PRIVATE_PATTERNS = [/^settings.*\.json/i, /\.sqlite/i];
const isPrivateEntry = (key: string) => PRIVATE_ENTRIES.has(key) || AGENT_PRIVATE_PATTERNS.some((re) => re.test(key));

/**
 * The only entries of a global agent home (matched by location) that may be read; everything
 * else there (transcripts, state, backups, databases, secrets) is blocked.
 */
export const AGENT_HOME_PUBLIC_ENTRIES: readonly string[] = [
  'rules',
  'skills',
  'agents',
  'commands',
  'hooks',
  'output-styles',
  'plugins',
  'prompts',
  'worktrees',
  'CLAUDE.md',
  'AGENTS.md',
];
const HOME_PUBLIC_ENTRIES = new Set(AGENT_HOME_PUBLIC_ENTRIES.map((e) => e.toLowerCase()));

/**
 * The only entries of a global agent home's `plugins` that may be read (installed plugin copies);
 * the rest (plugin data, stores, synced state, install records) may hold secrets.
 */
export const PLUGINS_PUBLIC_ENTRIES: readonly string[] = ['cache', 'marketplaces'];
const PLUGINS_PUBLIC = new Set(PLUGINS_PUBLIC_ENTRIES);

/** `.claude.json` and its backups (`.claude.json.backup.<ts>`), wherever they are. */
const CLAUDE_JSON_NAME = /^\.claude\.json/i;

/** Windows device names, reserved in any folder and with any extension. */
const RESERVED_NAME = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]|conin\$|conout\$)$/i;

/** A name as Windows opens it (trailing dots and spaces dropped), lower-cased for comparison. */
const nameKey = (s: string) => s.replace(/[. ]+$/, '').toLowerCase();
const segments = (p: string) => p.split(/[\\/]+/).filter(Boolean);

/** Paths rejected by their text alone: NUL, UNC/device, drive-relative, streams, reserved names. */
function malformed(p: string): boolean {
  if (!p || p.includes('\0')) return true;
  if (/^[\\/]{2}/.test(p)) return true;
  if (process.platform === 'win32' && /^[a-zA-Z]:(?![\\/])/.test(p)) return true;
  if (p.replace(/^[a-zA-Z]:/, '').includes(':')) return true;
  return segments(p).some((seg) => RESERVED_NAME.test(seg.split('.')[0].replace(/ +$/, '')));
}

/** A blocked folder, or an agent folder followed by a private entry, among these names. */
function blockedSegments(names: string[]): boolean {
  const keys = names.map(nameKey);
  return keys.some(
    (k, i) => BLOCKED_SEGMENTS.has(k) || (AGENT_FOLDER_NAMES.has(k) && i + 1 < keys.length && isPrivateEntry(keys[i + 1])),
  );
}

interface Guard {
  excluded: string[];
  agentDirs: string[];
}

/**
 * Inside an excluded folder, or inside a global agent home outside its public entries (for
 * `plugins`, outside its PLUGINS_PUBLIC_ENTRIES). The agent home and its `plugins` folder are not
 * blocked themselves, so they can serve as roots for their public entries.
 */
function inBlockedPlace(p: string, g: Guard): boolean {
  if (g.excluded.some((d) => isInside(p, d))) return true;
  return g.agentDirs.some((d) => {
    if (!isInside(p, d)) return false;
    const [first, second] = segments(path.relative(d, p)).map(nameKey);
    if (first === undefined) return false;
    if (!HOME_PUBLIC_ENTRIES.has(first)) return true;
    return first === 'plugins' && second !== undefined && !PLUGINS_PUBLIC.has(second);
  });
}

function isSensitive(abs: string, g: Guard): boolean {
  // Folder rules apply to the whole path, the root's part included, so a root inside `.git` or
  // `.claude/projects` protects nothing; `<repo>/.claude/worktrees/x` passes as `worktrees` is not private.
  if (blockedSegments(segments(abs))) return true;
  const name = nameKey(path.basename(abs));
  if (isSensitiveName(name) || CLAUDE_JSON_NAME.test(name)) return true;
  return inBlockedPlace(abs, g);
}

function uniqueByKey(paths: string[]): string[] {
  const seen = new Map<string, string>();
  for (const p of paths) if (!seen.has(pathKey(p))) seen.set(pathKey(p), p);
  return [...seen.values()];
}

const deny = (reason: ReadableDenied): ReadableResult => ({ ok: false, reason });

/**
 * Decides whether the panel may read `requested`, and returns its real path when it may.
 * Roots are cwd, the project root and the work tree root (each as given and resolved), minus the home folder, drive
 * roots, network paths and anything inside a blocked place; when none is left the answer is
 * 'no-root', whatever was requested. A path is first checked as text ('invalid', 'outside',
 * 'sensitive'); then its real path is checked again, and any failure from that point on is
 * 'unavailable' so the answer never tells whether a blocked path exists.
 */
export function resolveReadableFile(cwd: string, baseDir: string, requested: string, opts: ReadableOptions = {}): ReadableResult {
  try {
    if (typeof requested !== 'string' || malformed(requested)) return deny('invalid');

    // Defaults are computed per call: dataDir() and the agent folders follow environment variables.
    const home = opts.home ?? os.homedir();
    const homes = [home, realOr(home)];
    const expand = (dirs: string[]) => dirs.flatMap((d) => [path.resolve(d), realOr(d)]);
    const g: Guard = {
      excluded: expand(opts.excludedDirs ?? [dataDir()]),
      agentDirs: expand(opts.agentDirs ?? agentHomeDirs()),
    };

    // A network or relative folder is never a root; it is dropped before touching the disk.
    const usable = (r: string | null | undefined): r is string =>
      typeof r === 'string' && !!r && !r.includes('\0') && path.isAbsolute(r) && !/^[\\/]{2}/.test(r);
    // projectOf reads the disk, so it only runs for a cwd that passed the checks above.
    const projectRoot =
      opts.projectRoot === undefined ? (usable(cwd) ? (projectOf(cwd)?.root ?? null) : null) : opts.projectRoot;
    // A linked worktree may sit outside its main repository; its own checkout is in scope too.
    const workTree = opts.workTree === undefined ? (usable(cwd) ? (workTreeOf(cwd) ?? null) : null) : opts.workTree;
    // The home folder, any folder above it, and drive roots are too broad to serve as roots.
    const unsafeRoot = (r: string) =>
      homes.some((h) => tooBroad(r, h) || isInside(h, r)) || inBlockedPlace(r, g);
    const roots: { literal: string; real: string }[] = [];
    for (const r of uniqueByKey([cwd, projectRoot, workTree].filter(usable).flatMap((r) => [path.resolve(r), realOr(r)]))) {
      const real = realOr(r);
      if (!/^[\\/]{2}/.test(real) && !unsafeRoot(r) && !unsafeRoot(real)) roots.push({ literal: r, real });
    }
    if (roots.length === 0) return deny('no-root');

    const abs = path.resolve(baseDir, requested);
    const containing = roots.map((r) => r.literal).filter((r) => isInside(abs, r));
    if (containing.length === 0) return deny('outside');
    if (isSensitive(abs, g)) return deny('sensitive');

    // From here on every failure reads the same, whether or not the path exists.
    let real: string;
    try {
      real = fs.realpathSync.native(abs);
    } catch {
      return deny('unavailable');
    }
    if (malformed(real)) return deny('unavailable');
    const realContaining = uniqueByKey(roots.map((r) => r.real)).filter((r) => isInside(real, r));
    if (realContaining.length === 0 || isSensitive(real, g)) return deny('unavailable');
    if (!fs.statSync(real).isFile()) return deny('unavailable');
    return { ok: true, file: real };
  } catch {
    return deny('unavailable');
  }
}

/**
 * resolveReadableFile for a path written in a reply or answer. Agents write paths relative to the
 * work tree root, but cwd is wherever the session's shell was when the turn ended (after a `cd`).
 * So a relative path that cannot be read under baseDir is tried once more from the work tree root.
 * The first answer stands unless that second try finds the file; both tries pass the same guard.
 */
export function resolveLinkedFile(cwd: string, baseDir: string, requested: string, opts: ReadableOptions = {}): ReadableResult {
  const first = resolveReadableFile(cwd, baseDir, requested, opts);
  if (first.ok || first.reason !== 'unavailable' || typeof requested !== 'string' || path.isAbsolute(requested)) return first;
  // workTreeOf skips relative and network folders and never throws.
  const workTree = opts.workTree === undefined ? workTreeOf(cwd) : opts.workTree;
  if (!workTree || pathKey(path.resolve(workTree)) === pathKey(path.resolve(baseDir))) return first;
  const second = resolveReadableFile(cwd, workTree, requested, { ...opts, workTree });
  return second.ok ? second : first;
}

export interface PreviewRead {
  content: string;
  truncated: boolean;
  binary: boolean;
  lineCount: number;
}

/** The largest cut point at or before `end` that does not split a UTF-8 character. */
function utf8Boundary(buf: Buffer, end: number): number {
  let e = end;
  // Step back over continuation bytes (10xxxxxx) so a multi-byte character is never split.
  while (e > 0 && (buf[e] & 0xc0) === 0x80) e--;
  return e;
}

function countLines(text: string): number {
  if (text === '') return 0;
  return text.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n').length;
}

/** Reads a file returned by resolveReadableFile; null when it can no longer be read as a regular file. */
export async function readFilePreview(file: string): Promise<PreviewRead | null> {
  let handle: fs.promises.FileHandle | undefined;
  try {
    // O_NONBLOCK keeps a FIFO swapped in after the check from blocking the open (POSIX only).
    const flags = process.platform === 'win32' ? fs.constants.O_RDONLY : fs.constants.O_RDONLY | fs.constants.O_NONBLOCK;
    handle = await fs.promises.open(file, flags);
    if (!(await handle.stat()).isFile()) return null;

    const buf = Buffer.alloc(PREVIEW_MAX_BYTES + 1);
    let size = 0;
    while (size < buf.length) {
      const { bytesRead } = await handle.read(buf, size, buf.length - size, size);
      if (bytesRead === 0) break;
      size += bytesRead;
    }

    const ext = path.extname(file).slice(1).toLowerCase();
    const image = IMAGE_EXTENSIONS.has(ext) && ext !== 'svg';
    if (image || buf.subarray(0, Math.min(size, BINARY_SNIFF_BYTES)).includes(0)) {
      return { content: '', truncated: size > PREVIEW_MAX_BYTES, binary: true, lineCount: 0 };
    }
    const truncated = size > PREVIEW_MAX_BYTES;
    const end = truncated ? utf8Boundary(buf, PREVIEW_MAX_BYTES) : size;
    const content = buf.subarray(0, end).toString('utf8');
    return { content, truncated, binary: false, lineCount: countLines(content) };
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
