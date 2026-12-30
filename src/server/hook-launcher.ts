/**
 * The hook launcher: a small script in the data directory that finds Node.js, so the installed hook commands
 * keep working when Node.js moves. It always exits 0: a hook must not disturb the CLI that runs it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { dataDirPath, pathKey } from './paths.js';
import { writeFileAtomic } from './remote/fs-atomic.js';

export const MIN_NODE_MAJOR = 22;

/** Carried by every hook command install writes, so uninstall finds them wherever the package lives. */
export const HOOK_MARKER = '--agent-console-hook';

const HEADER = 'Written by Agent Console at every start. Do not edit.';
const isWindows = process.platform === 'win32';

/** One hook handler's command; with `args` the client starts `command` without a shell. */
export interface HookCommand {
  command: string;
  args?: string[];
}

interface HookOptions {
  windows?: boolean;
  systemRoot?: string;
}

const defaultSystemRoot = (): string => process.env.SystemRoot || 'C:\\Windows';

const shellQuote = (s: string): string => `'${s.replaceAll("'", "'\\''")}'`;

function shellHook(script: string, launcher: string): HookCommand {
  return { command: `/bin/sh ${shellQuote(launcher)} ${shellQuote(script)} ${HOOK_MARKER}` };
}

export function claudeHook(script: string, launcher: string, o: HookOptions = {}): HookCommand {
  if (!(o.windows ?? isWindows)) return shellHook(script, launcher);
  return {
    // The space is on purpose: a client too old to know `args` gives this to a shell, which then finds no
    // program instead of running the prompt on cmd.exe's stdin. Windows resolves `..` without the folder existing.
    command: `${o.systemRoot ?? defaultSystemRoot()}\\System32\\Agent Console\\..\\cmd.exe`,
    args: ['/d', '/c', 'call', path.win32.normalize(launcher), path.win32.normalize(script), HOOK_MARKER],
  };
}

export function codexHook(script: string, launcher: string, o: HookOptions = {}): HookCommand {
  if (!(o.windows ?? isWindows)) return shellHook(script, launcher);
  const cmd = `${o.systemRoot ?? defaultSystemRoot()}\\System32\\cmd.exe`;
  return {
    command: `${cmd} /d /c call "${path.win32.normalize(launcher)}" "${path.win32.normalize(script)}" ${HOOK_MARKER}`,
  };
}

/** Real path first, then execPath when it differs (compared with pathKey). */
export function nodeLocations(execPath: string = process.execPath): string[] {
  let real = execPath;
  try {
    real = fs.realpathSync(execPath);
  } catch {
    // Removed while running (an upgrade): the path it was started with is all there is.
  }
  return pathKey(real) === pathKey(execPath) ? [real] : [real, execPath];
}

/** Gone only for ENOENT / ENOTDIR; any other failure means it cannot be told. */
export async function fileState(
  file: string,
  stat: (file: string) => Promise<unknown> = (f) => fs.promises.stat(f),
): Promise<'present' | 'gone' | 'unknown'> {
  try {
    await stat(file);
    return 'present';
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? 'gone' : 'unknown';
  }
}

/** True only when the file is known to be gone. */
export async function fileGone(file: string): Promise<boolean> {
  return (await fileState(file)) === 'gone';
}

export function launcherPath(dir: string = dataDirPath(), windows: boolean = isWindows): string {
  return path.resolve(dir, 'bin', windows ? 'hook.cmd' : 'hook.sh');
}

function batchContent(nodes: string[]): string {
  return [
    '@echo off',
    `rem ${HEADER}`,
    'if "%~2"=="" exit /b 0',
    // cmd.exe reads the lines that follow in the console code page.
    ...(nodes.some((n) => /[^\x00-\x7f]/.test(n)) ? ['"%SystemRoot%\\System32\\chcp.com" 65001 >nul'] : []),
    ...nodes.map((n) => n.replaceAll('%', '%%')).map((n) => `if exist "${n}" ("${n}" "%~1" "%~2" & exit /b 0)`),
    // %~$PATH: searches PATH only, so a node.exe in the project folder is never run.
    'for %%N in (node.exe) do if not "%%~$PATH:N"=="" ("%%~$PATH:N" "%~1" "%~2" & exit /b 0)',
    'exit /b 0',
    '',
  ].join('\r\n');
}

function shellContent(nodes: string[]): string {
  const quoted = nodes.map(shellQuote).join(' ');
  return [
    '#!/bin/sh',
    `# ${HEADER}`,
    '[ $# -ge 2 ] || exit 0',
    `for n in ${quoted}; do`,
    '  [ -x "$n" ] && { "$n" "$@"; exit 0; }',
    'done',
    'n=$(command -v node) || exit 0',
    '"$n" "$@"',
    'exit 0',
    '',
  ].join('\n');
}

export function launcherContent(nodes: string[], windows: boolean = isWindows): string {
  return windows ? batchContent(nodes) : shellContent(nodes);
}

/** The recorded locations, unescaped; [] when the text is not a launcher of ours. */
export function launcherNodes(content: string, windows: boolean = isWindows): string[] {
  const lines = content.split(/\r?\n/);
  if (lines[1] !== `${windows ? 'rem' : '#'} ${HEADER}`) return [];
  if (windows) {
    return lines.flatMap((line) => {
      const found = /^if exist "([^"]*)" \(/.exec(line);
      return found ? [found[1].replaceAll('%%', '%')] : [];
    });
  }
  const list = lines.find((line) => line.startsWith('for n in ')) ?? '';
  return [...list.matchAll(/'((?:[^']|'\\'')*)'/g)].map((m) => m[1].replaceAll("'\\''", "'"));
}

export type LauncherResult =
  | { status: 'created' | 'updated' | 'unchanged'; path: string; node: string; was?: string }
  | { status: 'failed'; path: string; reason: string };

/** Writes only when the content differs. Never throws. */
export function ensureLauncher(
  o: { dir?: string; nodes?: string[]; nodeVersion?: string; windows?: boolean } = {},
): LauncherResult {
  const windows = o.windows ?? isWindows;
  const file = launcherPath(o.dir, windows);
  try {
    const version = o.nodeVersion ?? process.versions.node;
    if (Number.parseInt(version, 10) < MIN_NODE_MAJOR) {
      const reason = `Node.js ${version} is too old; Agent Console needs ${MIN_NODE_MAJOR} or newer`;
      return { status: 'failed', path: file, reason };
    }
    const nodes = o.nodes ?? nodeLocations();
    const content = launcherContent(nodes, windows);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    let old: string | undefined;
    try {
      old = fs.readFileSync(file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
    }
    const node = nodes[0];
    if (old === content) return { status: 'unchanged', path: file, node };
    writeFileAtomic(file, content);
    if (old === undefined) return { status: 'created', path: file, node };
    const was = launcherNodes(old, windows)[0];
    return { status: 'updated', path: file, node, ...(was === undefined ? {} : { was }) };
  } catch (e) {
    return { status: 'failed', path: file, reason: e instanceof Error ? e.message : String(e) };
  }
}
