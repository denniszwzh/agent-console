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

/** Which part of a file to read: around a linked line, from a line on, or up to a line. At most one is used. */
export interface PreviewRequest {
  /** Centre on this line (a link's target). */
  line?: number;
  /** Start the window at this line (paging forward). */
  from?: number;
  /** End the window at this line (paging back). */
  until?: number;
}

export interface PreviewLimits {
  /** Most bytes scanned to find a line (default PREVIEW_SEARCH_MAX_BYTES). */
  searchBytes?: number;
}

export interface PreviewRead {
  /** The lines of the window, at most PREVIEW_MAX_BYTES and PREVIEW_MAX_LINES. */
  content: string;
  /** Number of the window's first line in the file (1-based). */
  startLine: number;
  /** Lines in `content`. */
  lineCount: number;
  /** The file goes on after the window. */
  truncated: boolean;
  binary: boolean;
  /** Lines in the whole file, when the read reached its end. */
  totalLines?: number;
  /** The requested line is not in the window: past the end of the file, or beyond the search limit. */
  missedLine?: { line: number; reason: 'past-end' | 'too-far' };
}

/** Most lines a preview window holds, so the browser never renders an unbounded number of lines. */
export const PREVIEW_MAX_LINES = 20_000;
/** Most bytes scanned to find a linked line; a line further in is reported as 'too-far'. */
export const PREVIEW_SEARCH_MAX_BYTES = 256 * 1024 * 1024;
/** Lines shown before a linked line when the window cannot start at line 1. */
const CONTEXT_LINES = 200;
/** Bytes shown before a linked line (or before the end of the file) at most. */
const CONTEXT_BYTES = 256 * 1024;
const SCAN_CHUNK = 64 * 1024;
const LF = 0x0a;
const CR = 0x0d;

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

/**
 * Calls `onEnd(next)` for each line end in `buf[from, to)` with the index just after it. CR, LF and CRLF
 * each end a line, as countLines counts them. A CR as the last byte is reported as a line end of its own;
 * the caller decides whether an LF may follow. Stops early when `onEnd` returns true.
 */
function eachLineEnd(buf: Buffer, from: number, to: number, onEnd: (next: number) => boolean): void {
  const view = buf.subarray(0, to);
  let lf = view.indexOf(LF, from);
  let cr = view.indexOf(CR, from);
  while (lf !== -1 || cr !== -1) {
    let next: number;
    if (cr !== -1 && (lf === -1 || cr < lf)) next = cr + 1 < to && view[cr + 1] === LF ? cr + 2 : cr + 1;
    else next = lf + 1;
    if (onEnd(next)) return;
    if (lf !== -1 && lf < next) lf = view.indexOf(LF, next);
    if (cr !== -1 && cr < next) cr = view.indexOf(CR, next);
  }
}

interface LineStart {
  line: number;
  offset: number;
}

interface LineSearch {
  /** Starts of the last lines seen (at most keep + 1), oldest first; the last is line `stop` when found. */
  starts: LineStart[];
  found: boolean;
  /** Lines in the file, when the scan reached its end without finding `stop`. */
  total?: number;
}

/**
 * Scans the file from its start for the start of line `stop`, keeping the starts of the `keep` lines
 * before it. Memory stays bounded by one chunk and the kept starts; about `searchBytes` are read at most.
 */
async function findLine(handle: fs.promises.FileHandle, size: number, stop: number, keep: number, searchBytes: number): Promise<LineSearch> {
  // A ring of the last keep + 1 line starts, in typed arrays: a long scan allocates nothing per line.
  const cap = keep + 1;
  const ringLine = new Float64Array(cap);
  const ringOffset = new Float64Array(cap);
  let count = 0;
  const push = (s: LineStart) => {
    ringLine[count % cap] = s.line;
    ringOffset[count % cap] = s.offset;
    count++;
  };
  const ordered = (): LineStart[] => {
    const out: LineStart[] = [];
    for (let i = Math.max(0, count - cap); i < count; i++) out.push({ line: ringLine[i % cap], offset: ringOffset[i % cap] });
    return out;
  };
  if (size === 0) return { starts: [], found: false, total: 0 };

  let line = 1;
  push({ line: 1, offset: 0 });
  if (stop === 1) return { starts: ordered(), found: true };

  const buf = Buffer.alloc(SCAN_CHUNK);
  let pos = 0;
  while (pos < size && pos < searchBytes) {
    const n = (await handle.read(buf, 0, Math.min(SCAN_CHUNK, size - pos), pos)).bytesRead;
    if (n === 0) return { starts: ordered(), found: false, total: line };
    // A CR that ends the chunk may be the first half of a CRLF: leave it for the next chunk.
    const upto = buf[n - 1] === CR && pos + n < size && n > 1 ? n - 1 : n;
    let found = false;
    eachLineEnd(buf, 0, upto, (next) => {
      // A line starts after each line end, except at the end of the file.
      if (pos + next >= size) return false;
      push({ line: ++line, offset: pos + next });
      found = line === stop;
      return found;
    });
    if (found) return { starts: ordered(), found: true };
    pos += upto;
  }
  return { starts: ordered(), found: false, ...(pos >= size ? { total: line } : {}) };
}
interface Window {
  content: string;
  lineCount: number;
  /** Offset just past the window. */
  end: number;
}

/**
 * Reads whole lines from `start` up to offset `limit`, keeping to PREVIEW_MAX_BYTES and PREVIEW_MAX_LINES.
 * A first line longer than PREVIEW_MAX_BYTES is cut without splitting a UTF-8 character.
 */
async function readWindow(handle: fs.promises.FileHandle, start: LineStart, limit: number): Promise<Window> {
  const buf = Buffer.alloc(Math.max(0, Math.min(PREVIEW_MAX_BYTES + 1, limit - start.offset)));
  let got = 0;
  while (got < buf.length) {
    const { bytesRead } = await handle.read(buf, got, buf.length - got, start.offset + got);
    if (bytesRead === 0) break;
    got += bytesRead;
  }
  const reachesLimit = start.offset + got >= limit && got <= PREVIEW_MAX_BYTES;
  let ends = 0;
  let lastFit = 0; // end of the last whole line within both caps
  eachLineEnd(buf, 0, got, (next) => {
    ends++;
    if (next <= PREVIEW_MAX_BYTES && ends <= PREVIEW_MAX_LINES) lastFit = next;
    // Past either cap nothing more fits, and the window cannot be the whole read.
    return ends > PREVIEW_MAX_LINES || next > PREVIEW_MAX_BYTES;
  });
  // Lines in the bytes read: one per line end, plus a last line with no line end.
  const linesRead = ends + (lastEndBefore(buf, got) < got ? 1 : 0);
  let cut: number;
  if (reachesLimit && linesRead <= PREVIEW_MAX_LINES) cut = got;
  else if (lastFit > 0) cut = lastFit;
  else cut = utf8Boundary(buf, Math.min(got, PREVIEW_MAX_BYTES));
  const content = buf.subarray(0, cut).toString('utf8');
  return { content, lineCount: countLines(content), end: start.offset + cut };
}

/** Index just past the last line end in buf[0, got), or 0. */
function lastEndBefore(buf: Buffer, got: number): number {
  for (let i = got - 1; i >= 0; i--) if (buf[i] === LF || buf[i] === CR) return i + 1;
  return 0;
}

/** The earliest kept start within `bytes` of offset `before` (never past `before`); the last one otherwise. */
function earliestWithin(starts: LineStart[], before: number, bytes: number, minLine: number): LineStart | undefined {
  return starts.find((s) => s.offset <= before && before - s.offset <= bytes && s.line >= minLine);
}

/** Lines are numbered from 1; anything else is not a line. */
const validLine = (n: number | undefined): n is number => n !== undefined && Number.isSafeInteger(n) && n >= 1;

/**
 * Reads a window of a file returned by resolveReadableFile: around `request.line`, from `request.from` on,
 * or up to `request.until`; the start of the file otherwise. The window keeps the file's line numbers
 * (startLine) and holds at most PREVIEW_MAX_BYTES and PREVIEW_MAX_LINES. A requested line past the end of
 * the file shows the end of the file. Null when the file can no longer be read as a regular file.
 */
export async function readFilePreview(file: string, request: PreviewRequest = {}, limits: PreviewLimits = {}): Promise<PreviewRead | null> {
  let handle: fs.promises.FileHandle | undefined;
  try {
    // O_NONBLOCK keeps a FIFO swapped in after the check from blocking the open (POSIX only).
    const flags = process.platform === 'win32' ? fs.constants.O_RDONLY : fs.constants.O_RDONLY | fs.constants.O_NONBLOCK;
    handle = await fs.promises.open(file, flags);
    const stat = await handle.stat();
    if (!stat.isFile()) return null;
    const size = stat.size;

    const sniff = Buffer.alloc(Math.min(size, BINARY_SNIFF_BYTES));
    const { bytesRead: sniffed } = await handle.read(sniff, 0, sniff.length, 0);
    const ext = path.extname(file).slice(1).toLowerCase();
    const image = IMAGE_EXTENSIONS.has(ext) && ext !== 'svg';
    if (image || sniff.subarray(0, sniffed).includes(0)) {
      return { content: '', startLine: 1, truncated: size > PREVIEW_MAX_BYTES, binary: true, lineCount: 0 };
    }

    const searchBytes = limits.searchBytes ?? PREVIEW_SEARCH_MAX_BYTES;
    const first: LineStart = { line: 1, offset: 0 };
    const wholeFileFits = (total: number) => size <= PREVIEW_MAX_BYTES && total <= PREVIEW_MAX_LINES;
    /** The window ending at the end of the file, from a search that reached it. */
    const tail = (r: LineSearch) =>
      wholeFileFits(r.total ?? Infinity) ? first : (earliestWithin(r.starts, size, CONTEXT_BYTES, 1) ?? r.starts.at(-1) ?? first);

    let start = first;
    let limit = size;
    let total: number | undefined;
    let missed: PreviewRead['missedLine'];

    if (validLine(request.from)) {
      const want = request.from;
      const r = await findLine(handle, size, want, CONTEXT_LINES + 1, searchBytes);
      total = r.total;
      if (r.found) start = r.starts.at(-1)!;
      else if (r.total !== undefined) {
        missed = { line: want, reason: 'past-end' };
        start = tail(r);
      } else missed = { line: want, reason: 'too-far' };
    } else if (validLine(request.until)) {
      const want = request.until;
      // Find where the next line starts (the end of `want`), keeping a full window of starts before it.
      const r = await findLine(handle, size, want + 1, PREVIEW_MAX_LINES, searchBytes);
      total = r.total;
      const exists = r.found || (r.total !== undefined && want <= r.total);
      if (exists) {
        limit = r.found ? r.starts.at(-1)!.offset : size;
        const before = r.starts.filter((s) => s.line <= want);
        start = earliestWithin(before, limit, PREVIEW_MAX_BYTES, want - PREVIEW_MAX_LINES + 1) ?? before.at(-1)!;
      } else if (r.total !== undefined) {
        missed = { line: want, reason: 'past-end' };
        start = tail(r);
      } else missed = { line: want, reason: 'too-far' };
    } else if (validLine(request.line)) {
      const want = request.line;
      const r = await findLine(handle, size, want + 1, CONTEXT_LINES + 1, searchBytes);
      total = r.total;
      const exists = r.found || (r.total !== undefined && want <= r.total);
      if (exists) {
        const target = r.starts.find((s) => s.line === want)!;
        const targetEnd = r.found ? r.starts.at(-1)!.offset : size;
        // Start at line 1 when the first window already holds the whole target line.
        if (!(targetEnd <= PREVIEW_MAX_BYTES && want <= PREVIEW_MAX_LINES)) {
          start = earliestWithin(r.starts, target.offset, CONTEXT_BYTES, want - CONTEXT_LINES) ?? target;
          // A long target line: give up context until the whole line fits; a line over 1 MiB starts the window, cut.
          if (targetEnd - start.offset > PREVIEW_MAX_BYTES) {
            start = earliestWithin(r.starts, target.offset, PREVIEW_MAX_BYTES - (targetEnd - target.offset), start.line) ?? target;
          }
        }
      } else if (r.total !== undefined) {
        missed = { line: want, reason: 'past-end' };
        start = tail(r);
      } else missed = { line: want, reason: 'too-far' };
    }

    const w = await readWindow(handle, start, limit);
    const truncated = w.end < size;
    if (!truncated) total = start.line - 1 + w.lineCount;
    // A search stopped by its limit, though the window reached the end of the file after all.
    if (missed?.reason === 'too-far' && total !== undefined) {
      missed = missed.line > total ? { line: missed.line, reason: 'past-end' } : undefined;
    }
    return {
      content: w.content,
      startLine: start.line,
      lineCount: w.lineCount,
      truncated,
      binary: false,
      ...(total !== undefined ? { totalLines: total } : {}),
      ...(missed ? { missedLine: missed } : {}),
    };
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}
