import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { IMAGE_EXTENSIONS } from '../shared/images.js';
import { dataDir, pathKey } from './paths.js';
import { workTreeOf } from './project.js';
import { agentHomeDirs, isInside, isSensitiveName, realOr, tooBroad } from './turn-files.js';

/** File preview guard: `relaxed` blocks only key secret files, `strict` the wider blocklist. */
export type FilePreviewMode = 'relaxed' | 'strict';

/** Reads `config.json`'s `filePreview`: unset means relaxed; any value but the two exact ones means strict. */
export function resolveFilePreviewMode(raw: unknown): { mode: FilePreviewMode; warning?: string } {
  if (raw === undefined || raw === 'relaxed') return { mode: 'relaxed' };
  if (raw === 'strict') return { mode: 'strict' };
  return { mode: 'strict', warning: 'filePreview must be "relaxed" or "strict"; using "strict"' };
}

export type ReadableDenied = 'invalid' | 'sensitive' | 'unavailable';
export type ReadableResult = { ok: true; file: string } | { ok: false; reason: ReadableDenied };

export interface ReadableOptions {
  /** The home folder (default os.homedir()): its dot entries and app data folders are blocked. */
  home?: string;
  /**
   * The temp folder (default os.tmpdir()): exempt from the app data rules, though it may sit under AppData.
   * Ignored when it is the home folder, above it, a drive root, or less than three levels inside home.
   */
  tempDir?: string;
  /**
   * App data folders blocked wherever they are, for profiles moved out of the home folder (default:
   * the APPDATA, LOCALAPPDATA and XDG_CONFIG_HOME environment variables that are set).
   */
  appDataDirs?: string[];
  /** Folders blocked whole (default: Agent Console's data folder). */
  excludedDirs?: string[];
  /**
   * Global agent folders (default agentHomeDirs()): only their AGENT_HOME_PUBLIC_ENTRIES may be read,
   * and of `plugins` only the PLUGINS_PUBLIC_ENTRIES (`cache`, `marketplaces`); everything else is blocked.
   */
  agentDirs?: string[];
  /**
   * For resolveLinkedFile: the git work tree root holding cwd; undefined derives it from cwd, null
   * means there is none.
   */
  workTree?: string | null;
  /** Which rules apply (default 'strict'); see FilePreviewMode. */
  mode?: FilePreviewMode;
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

/**
 * Home folder entries blocked besides every dot entry (`.config`, `.docker`, `.kube`, `.git-credentials`
 * ...): per-user app data on Windows and macOS. Tools keep settings and credentials in these places.
 */
const HOME_APP_DATA = new Set(['appdata', 'library']);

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
  homes: string[];
  temps: string[];
  appData: string[];
}

/**
 * Inside an excluded folder; inside a global agent home outside its public entries (for `plugins`,
 * outside its PLUGINS_PUBLIC_ENTRIES); or, elsewhere in the home folder, inside a dot entry or an app
 * data folder (the temp folder excepted).
 */
function inBlockedPlace(p: string, g: Guard): boolean {
  if (g.excluded.some((d) => isInside(p, d))) return true;
  const agentDir = g.agentDirs.find((d) => isInside(p, d));
  if (agentDir !== undefined) {
    const [first, second] = segments(path.relative(agentDir, p)).map(nameKey);
    if (first === undefined) return false;
    if (!HOME_PUBLIC_ENTRIES.has(first)) return true;
    return first === 'plugins' && second !== undefined && !PLUGINS_PUBLIC.has(second);
  }
  if (g.temps.some((t) => isInside(p, t))) return false;
  if (g.appData.some((d) => isInside(p, d))) return true;
  return g.homes.some((h) => {
    if (!isInside(p, h)) return false;
    const first = segments(path.relative(h, p)).map(nameKey)[0];
    return first !== undefined && (first.startsWith('.') || HOME_APP_DATA.has(first));
  });
}

/** Relaxed mode: folders that hold credentials, blocked anywhere in a path. */
const RELAXED_BLOCKED_SEGMENTS = new Set(['.ssh', '.aws', '.gnupg', '.azure', '.kube', '.docker', 'gcloud']);
/** Relaxed mode: folders whose `hosts.yml` holds the GitHub CLI token. */
const GH_CONFIG_FOLDERS = new Set(['gh', 'github cli']);
/** Relaxed mode: Codex secret stores, inside a `.codex` folder or at the top of a global agent home. */
const AGENT_SECRET_ENTRIES = new Set(['secrets', '.sandbox-secrets']);

/**
 * Relaxed mode: only key secret files are blocked: Agent Console's data, secret-looking names,
 * credential folders, the GitHub CLI hosts file and Codex secret stores.
 */
function isSensitiveRelaxed(abs: string, g: Guard): boolean {
  if (g.excluded.some((d) => isInside(abs, d))) return true;
  const keys = segments(abs).map(nameKey);
  const name = keys[keys.length - 1] ?? '';
  if (isSensitiveName(name) || CLAUDE_JSON_NAME.test(name)) return true;
  if (keys.some((k) => RELAXED_BLOCKED_SEGMENTS.has(k))) return true;
  if (name === 'hosts.yml' && keys.length > 1 && GH_CONFIG_FOLDERS.has(keys[keys.length - 2])) return true;
  if (keys.some((k, i) => k === '.codex' && i + 1 < keys.length && AGENT_SECRET_ENTRIES.has(keys[i + 1]))) return true;
  return g.agentDirs.some((d) => {
    if (!isInside(abs, d)) return false;
    const first = segments(path.relative(d, abs)).map(nameKey)[0];
    return first !== undefined && AGENT_SECRET_ENTRIES.has(first);
  });
}

/** Strict mode: everything relaxed mode blocks, plus the wider folder and location rules. */
function isSensitive(abs: string, g: Guard): boolean {
  if (isSensitiveRelaxed(abs, g)) return true;
  // Folder rules apply to the whole path; `<repo>/.claude/worktrees/x` passes as `worktrees` is not private.
  if (blockedSegments(segments(abs))) return true;
  const name = nameKey(path.basename(abs));
  if (isSensitiveName(name) || CLAUDE_JSON_NAME.test(name)) return true;
  return inBlockedPlace(abs, g);
}

const deny = (reason: ReadableDenied): ReadableResult => ({ ok: false, reason });

function defaultAppDataDirs(): string[] {
  return [process.env.APPDATA, process.env.LOCALAPPDATA, process.env.XDG_CONFIG_HOME].filter(
    (d): d is string => !!d && path.isAbsolute(d),
  );
}

/**
 * Whether a temp folder is narrow enough to be exempt: a TEMP pointed at the home folder, above it, at a
 * drive root, or at `~/AppData` or `~/AppData/Local` would otherwise switch the home folder rule off.
 */
function narrowTemp(t: string, homes: string[]): boolean {
  return homes.every(
    (h) => !tooBroad(t, h) && !isInside(h, t) && (!isInside(t, h) || segments(path.relative(h, t)).length >= 3),
  );
}

/**
 * Decides whether the panel may read `requested` (resolved against baseDir when relative), and returns
 * its real path when it may. In strict mode (the default) any folder may be read except the sensitive
 * places: blocked folders and names, the private parts of agent folders, Agent Console's data, and the
 * home folder's dot entries and app data. Relaxed mode blocks only what isSensitiveRelaxed names. The path is first checked as text ('invalid', 'sensitive'); then its real path is checked
 * again, and any failure from that point on is 'unavailable', so the answer never tells whether a
 * blocked path exists.
 */
export function resolveReadableFile(baseDir: string, requested: string, opts: ReadableOptions = {}): ReadableResult {
  try {
    if (typeof requested !== 'string' || malformed(requested)) return deny('invalid');
    // A relative path needs a local, absolute folder to resolve against.
    if (!path.isAbsolute(requested) && (!path.isAbsolute(baseDir) || /^[\\/]{2}/.test(baseDir))) return deny('invalid');

    // Defaults are computed per call: dataDir(), the agent folders and the home folder follow environment variables.
    const expand = (dirs: string[]) => dirs.filter((d) => !!d).flatMap((d) => [path.resolve(d), realOr(d)]);
    const homes = expand([opts.home ?? os.homedir()]);
    const g: Guard = {
      excluded: expand(opts.excludedDirs ?? [dataDir()]),
      agentDirs: expand(opts.agentDirs ?? agentHomeDirs()),
      homes,
      temps: expand([opts.tempDir ?? os.tmpdir()]).filter((t) => narrowTemp(t, homes)),
      appData: expand(opts.appDataDirs ?? defaultAppDataDirs()),
    };

    const abs = path.resolve(baseDir, requested);
    const sensitive = opts.mode === 'relaxed' ? isSensitiveRelaxed : isSensitive;
    if (sensitive(abs, g)) return deny('sensitive');

    // From here on every failure reads the same, whether or not the path exists.
    let real: string;
    try {
      real = fs.realpathSync.native(abs);
    } catch {
      return deny('unavailable');
    }
    if (malformed(real) || sensitive(real, g)) return deny('unavailable');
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
 * A work tree at the home folder (a dotfiles repository) or above it is never used.
 */
export function resolveLinkedFile(cwd: string, baseDir: string, requested: string, opts: ReadableOptions = {}): ReadableResult {
  const first = resolveReadableFile(baseDir, requested, opts);
  if (first.ok || first.reason !== 'unavailable' || typeof requested !== 'string' || path.isAbsolute(requested)) return first;
  // workTreeOf skips relative and network folders and never throws.
  const workTree = opts.workTree === undefined ? workTreeOf(cwd) : opts.workTree;
  if (!workTree || pathKey(path.resolve(workTree)) === pathKey(path.resolve(baseDir))) return first;
  const home = opts.home ?? os.homedir();
  if ([home, realOr(home)].some((h) => tooBroad(workTree, h) || isInside(h, workTree))) return first;
  const second = resolveReadableFile(workTree, requested, opts);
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
