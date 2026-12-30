/** Doctor's test of the hook launcher: runs it the way the installed hooks do, with no Node.js on PATH. */
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { killTree } from '../agents/kill.js';
import { claudeHook, codexHook, fileGone, launcherNodes, launcherPath } from '../server/hook-launcher.js';
import { MIN_NODE, nodeTooOld } from '../server/node-version.js';
import type { Check } from './doctor.js';
import type { CommandResult, Exec } from './platform.js';

export type RunHook = (file: string, args: string[], stdin: Buffer, o?: { verbatim?: boolean }) => Promise<CommandResult>;

const RUN_TIMEOUT_MS = 15_000;
// Characters a shell or a code page could damage on the way to the script.
const PAYLOAD = Buffer.from(`${JSON.stringify({ check: 'agent-console doctor', text: 'a "b" %PATH% & é 節點' })}\n`);

const systemRoot = (): string => process.env.SystemRoot || 'C:\\Windows';

/** Ends the shell and what it started. */
function endTree(child: ChildProcess): void {
  if (process.platform === 'win32') {
    // Once the shell has ended, its pid may belong to another process.
    if (child.exitCode !== null || child.signalCode !== null) return;
    // killTree names taskkill without a folder, which would also run one planted in the current folder.
    killTree(child, 'win32', (_file, args, opts, cb) => execFile(`${systemRoot()}\\System32\\taskkill.exe`, args, opts, cb));
    return;
  }
  try {
    // The child leads its own process group.
    if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL');
  } catch {
    // Already gone.
  }
}

export const runHookWithin = (timeoutMs: number): RunHook => (file, args, stdin, o) =>
  new Promise((resolve) => {
    // Windows names are case-insensitive, so every spelling of PATH has to go.
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'PATH'));
    env.PATH = process.platform === 'win32' ? `${systemRoot()}\\System32;${systemRoot()}` : '/usr/bin:/bin';
    let stdout = '';
    let stderr = '';
    const done = (code: number | null, error = stderr) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr: error });
    };
    let timer: NodeJS.Timeout | undefined;
    try {
      // windowsHide also gives the child its own console, so the launcher's `chcp` cannot change the user's.
      const detached = process.platform !== 'win32';
      const child = spawn(file, args, { env, detached, windowsHide: true, windowsVerbatimArguments: o?.verbatim });
      // Not spawn's own timeout: a grandchild can hold the pipes open after the shell was killed.
      timer = setTimeout(() => {
        endTree(child);
        child.stdin.destroy();
        child.stdout.destroy();
        child.stderr.destroy();
        done(null, `timed out after ${timeoutMs / 1000} s`);
      }, timeoutMs);
      child.stdout.setEncoding('utf8').on('data', (s: string) => (stdout += s));
      child.stderr.setEncoding('utf8').on('data', (s: string) => (stderr += s));
      child.on('error', (e) => done(null, e.message));
      child.on('close', (code) => done(code));
      // A program that exits without reading closes the pipe; the exit result says enough.
      child.stdin.on('error', () => {});
      child.stdin.end(stdin);
    } catch (e) {
      done(null, e instanceof Error ? e.message : String(e));
    }
  });

export const realRunHook: RunHook = runHookWithin(RUN_TIMEOUT_MS);

interface Shell {
  name: string;
  file: string;
  args: string[];
  verbatim?: boolean;
}

interface Options {
  windows: boolean;
  dataDir: string;
  /** Whether the hooks installed for this client use the launcher. */
  claude: boolean;
  codex: boolean;
  exec: Exec;
  run: RunHook;
  script?: string;
}

/** The first `pwsh` on PATH. A path `where` mangled in the console code page is not there, so it is left out. */
async function findPwsh(exec: Exec): Promise<string | null> {
  const where = await exec(`${systemRoot()}\\System32\\where.exe`, ['$PATH:pwsh']);
  if (where.code !== 0) return null;
  for (const line of where.stdout.split(/\r?\n/)) {
    if (/\.exe$/i.test(line) && !(await fileGone(line))) return line;
  }
  return null;
}

/** Every way the installed clients can start the hook on this computer. */
async function shells(o: Options, launcher: string, script: string): Promise<Shell[]> {
  const options = { windows: o.windows };
  if (!o.windows) {
    // Both clients give the same command string to a shell.
    const { command } = codexHook(script, launcher, options);
    return [{ name: 'sh', file: '/bin/sh', args: ['-c', command] }];
  }
  const out: Shell[] = [];
  if (o.claude) {
    const { command, args } = claudeHook(script, launcher, options);
    out.push({ name: 'Claude Code', file: command, args: args ?? [] });
  }
  if (o.codex) {
    const { command } = codexHook(script, launcher, options);
    out.push({ name: 'cmd', file: `${systemRoot()}\\System32\\cmd.exe`, args: ['/C', `"${command}"`], verbatim: true });
    const powershell = `${systemRoot()}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`;
    const found = [
      { name: 'PowerShell', file: (await fileGone(powershell)) ? null : powershell },
      { name: 'PowerShell 7', file: await findPwsh(o.exec) },
    ];
    for (const { name, file } of found) {
      if (file !== null) out.push({ name, file, args: ['-NoProfile', '-Command', command] });
    }
  }
  return out;
}

/** What the script reported, or why the run does not count. */
function reportOf(r: CommandResult): { node: string; version: string } | { reason: string } {
  const lines = r.stderr.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  // Node.js prints the source line before the error itself.
  const said = (lines.find((l) => /^\w*Error\b/.test(l)) ?? lines[0])?.slice(0, 200);
  if (r.code !== 0) return { reason: r.code === null ? (said ?? 'it could not be run') : `exit code ${r.code}${said ? `: ${said}` : ''}` };
  try {
    const { node, version, sha256 } = JSON.parse(r.stdout) as Record<string, unknown>;
    if (typeof node === 'string' && typeof version === 'string') {
      if (sha256 !== createHash('sha256').update(PAYLOAD).digest('hex')) return { reason: 'the input did not arrive unchanged' };
      return { node, version };
    }
  } catch {
    // The launcher exits 0 whatever happens, so missing output is how a failure shows.
  }
  return { reason: said ?? 'no output' };
}

/** Read-only: writes no file, creates no folder and does not contact the panel. */
export async function checkLauncher(o: Options): Promise<Omit<Check, 'id'>> {
  if (!o.claude && !o.codex) return { status: 'skipped', message: 'no hooks of this installation use the launcher' };
  const launcher = launcherPath(o.dataDir, o.windows);
  let content: string;
  try {
    content = fs.readFileSync(launcher, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return { status: 'missing', message: `the launcher file does not exist (${launcher})`, fix: 'agent-console install' };
    }
    return { status: 'error', message: `the launcher file cannot be read (${launcher}): ${e instanceof Error ? e.message : String(e)}` };
  }
  const nodes = launcherNodes(content, o.windows);
  if (nodes.length === 0) {
    return { status: 'action-needed', message: `the launcher file is damaged (${launcher})`, fix: 'restart Agent Console' };
  }
  if ((await Promise.all(nodes.map(fileGone))).every(Boolean)) {
    return { status: 'action-needed', message: `the recorded Node.js is gone (${nodes[0]})`, fix: 'restart Agent Console' };
  }
  const script = o.script ?? fileURLToPath(new URL('../hooks/launcher-check.js', import.meta.url));
  const results = await Promise.all(
    (await shells(o, launcher, script)).map(async (s) => ({
      name: s.name,
      report: reportOf(await o.run(s.file, s.args, PAYLOAD, s.verbatim ? { verbatim: true } : undefined)),
    })),
  );
  const ran: Array<{ node: string; version: string }> = [];
  for (const { name, report } of results) {
    if ('reason' in report) return { status: 'error', message: `the launcher does not work in ${name}: ${report.reason}` };
    ran.push(report);
  }
  const old = ran.find((r) => nodeTooOld(r.version));
  if (old) return { status: 'error', message: `the launcher uses Node.js ${old.version}, but ${MIN_NODE} or newer is needed` };
  const { node, version } = ran[0]!;
  return { status: 'ok', message: `hooks run with Node.js ${version} (${node}); this tests the launcher, not clients that are already open` };
}
