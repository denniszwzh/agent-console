/** Reasons to leave the hook settings as they are, because the installed hooks could not work. */
import { atLeast, MIN_HOOK_VERSION, parseClaudeVersion } from '../agents/claude-version.js';
import type { Exec } from './platform.js';

const VERSION_TIMEOUT_MS = 10_000;

// cmd.exe `call` or PowerShell rewrites these even inside quotes (PowerShell also treats curly quotes as quotes).
const ALWAYS_UNSAFE = /[\^%$`“”„]/g;
// These only split a path that reaches the shell unquoted, which happens when it has no space or tab.
const UNSAFE_UNQUOTED = /[&();,=]/g;

export function hookPathProblem(paths: string[], windows: boolean): string | null {
  if (!windows) return null;
  for (const p of paths) {
    const found = [...(p.match(ALWAYS_UNSAFE) ?? []), ...(/[ \t]/.test(p) ? [] : (p.match(UNSAFE_UNQUOTED) ?? []))];
    if (found.length === 0) continue;
    // The launcher lives in the data folder; every other path is inside the installation.
    const remedy = /[\\/]bin[\\/]hook\.cmd$/i.test(p)
      ? 'Move the folder, or set AGENT_CONSOLE_HOME to another one.'
      : 'Move the Agent Console folder.';
    return `Hooks were not changed: the path ${p} contains characters that Windows shells cannot pass on (${[...new Set(found)].join(' ')}). ${remedy}`;
  }
  return null;
}

export type ClaudeOnPath = { status: 'absent' } | { status: 'unreadable' } | { status: 'ok'; version: string };

/** A bare name would also run a program planted in the current folder. */
const system32 = (file: string): string => `${process.env.SystemRoot || 'C:\\Windows'}\\System32\\${file}`;

/** The version of the `claude` found on PATH. Windows only. */
export async function claudeOnPath(exec: Exec): Promise<ClaudeOnPath> {
  // `$PATH:` keeps `where` from also looking in the current folder.
  const where = await exec(system32('where.exe'), ['$PATH:claude']);
  // No exit code means `where` timed out or did not start, so nothing is known.
  if (where.code === null) return { status: 'unreadable' };
  if (where.code !== 0) return { status: 'absent' };
  const program = where.stdout.split(/\r?\n/).find((line) => /\.(exe|cmd)$/i.test(line));
  if (program === undefined) return { status: 'unreadable' };
  // `where` prints in the console code page: a non-ASCII path arrives garbled, and characters that page lacks arrive
  // as `?`, which no Windows path contains. Neither can be started directly.
  const direct = /\.exe$/i.test(program) && !/[^\x00-\x7f]|\?/.test(program);
  const r = direct
    ? await exec(program, ['--version'], { timeoutMs: VERSION_TIMEOUT_MS })
    : // A .cmd (npm install) needs cmd.exe, which also finds an .exe by name. The command line is fixed text, so no path has to be quoted.
      await exec(system32('cmd.exe'), ['/d', '/c', 'claude', '--version'], {
        timeoutMs: VERSION_TIMEOUT_MS,
        env: { NoDefaultCurrentDirectoryInExePath: '1' },
      });
  const version = r.code === 0 ? parseClaudeVersion(r.stdout) : null;
  return version === null ? { status: 'unreadable' } : { status: 'ok', version };
}

export function claudeHookProblem(c: ClaudeOnPath): string | null {
  if (c.status === 'unreadable') {
    return 'Claude hooks were not changed: the Claude Code version could not be read; check that "claude --version" works, then run agent-console install again.';
  }
  if (c.status === 'ok' && !atLeast(c.version, MIN_HOOK_VERSION)) {
    return `Claude hooks were not changed: Claude Code ${c.version} is too old; update it to ${MIN_HOOK_VERSION} or newer, then run agent-console install again.`;
  }
  return null;
}
