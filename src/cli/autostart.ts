import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Exec, PlatformKind } from './platform.js';

export interface AutostartEnv {
  platform: PlatformKind;
  nodePath: string;
  mainJs: string;
  startupDir: string;
  systemdUserDir: string;
  serviceEnv: { PATH: string; AGENT_CONSOLE_HOME?: string; CODEX_HOME?: string };
  exec: Exec;
}

export type AutostartState = 'installed' | 'outdated' | 'absent';

const SERVICE_NAME = 'agent-console.service';
const LNK_NAME = 'Agent Console.lnk';
// COM start-up can be slow on a cold machine.
const POWERSHELL_TIMEOUT_MS = 15000;

export function defaultAutostartEnv(exec: Exec, platform: PlatformKind): AutostartEnv {
  const appData = process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming');
  const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  const serviceEnv: AutostartEnv['serviceEnv'] = { PATH: process.env.PATH ?? '' };
  if (process.env.AGENT_CONSOLE_HOME) serviceEnv.AGENT_CONSOLE_HOME = process.env.AGENT_CONSOLE_HOME;
  if (process.env.CODEX_HOME) serviceEnv.CODEX_HOME = process.env.CODEX_HOME;
  return {
    platform,
    nodePath: process.execPath,
    mainJs: fileURLToPath(new URL('./main.js', import.meta.url)),
    startupDir: path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'),
    systemdUserDir: path.join(configHome, 'systemd', 'user'),
    serviceEnv,
    exec,
  };
}

export function autostartSupported(platform: PlatformKind): boolean {
  return platform === 'windows' || platform === 'linux';
}

export function autostartFile(env: AutostartEnv): string | null {
  if (env.platform === 'windows') return path.join(env.startupDir, LNK_NAME);
  if (env.platform === 'linux') return path.join(env.systemdUserDir, SERVICE_NAME);
  return null;
}

/** Escapes a value placed inside double quotes in a systemd unit: backslash, quote, $ (variables) and % (specifiers). */
const esc = (value: string): string => value.replace(/[\\"]/g, '\\$&').replace(/[$%]/g, '$&$&');

function execStartLine(env: AutostartEnv): string {
  return `ExecStart="${esc(env.nodePath)}" "${esc(env.mainJs)}" --no-open`;
}

export function unitContent(env: AutostartEnv): string {
  const lines = ['[Unit]', 'Description=Agent Console', '', '[Service]', execStartLine(env)];
  lines.push(`Environment="PATH=${esc(env.serviceEnv.PATH)}"`);
  if (env.serviceEnv.AGENT_CONSOLE_HOME) lines.push(`Environment="AGENT_CONSOLE_HOME=${esc(env.serviceEnv.AGENT_CONSOLE_HOME)}"`);
  if (env.serviceEnv.CODEX_HOME) lines.push(`Environment="CODEX_HOME=${esc(env.serviceEnv.CODEX_HOME)}"`);
  lines.push('Restart=on-failure', 'RestartSec=5', '', '[Install]', 'WantedBy=default.target', '');
  return lines.join('\n');
}

/** The folder that contains dist/, two levels above dist/cli/main.js. */
const repoRoot = (mainJs: string): string => path.resolve(path.dirname(mainJs), '..', '..');
const shortcutArguments = (env: AutostartEnv): string => `"${env.mainJs}" --no-open`;

// PowerShell scripts are ASCII only and read every path from the environment.
const CREATE_SHORTCUT_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:AC_LNK)',
  '$s.TargetPath = $env:AC_NODE',
  '$s.Arguments = $env:AC_ARGS',
  '$s.WorkingDirectory = $env:AC_DIR',
  '$s.WindowStyle = 7',
  '$s.Save()',
].join('; ');

// The comparison happens inside PowerShell: its stdout uses the console code page, which would garble non-ASCII paths.
const CHECK_SHORTCUT_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  '$s = (New-Object -ComObject WScript.Shell).CreateShortcut($env:AC_LNK)',
  '($s.TargetPath -ieq $env:AC_NODE) -and ($s.Arguments -ceq $env:AC_ARGS)',
].join('; ');

export async function autostartState(env: AutostartEnv): Promise<AutostartState> {
  const file = autostartFile(env);
  if (!file || !fs.existsSync(file)) return 'absent';
  if (env.platform === 'linux') {
    try {
      const line = fs.readFileSync(file, 'utf8').split(/\r?\n/).find((l) => l.startsWith('ExecStart='));
      return line === execStartLine(env) ? 'installed' : 'outdated';
    } catch {
      return 'outdated';
    }
  }
  const r = await env.exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', CHECK_SHORTCUT_SCRIPT], {
    timeoutMs: POWERSHELL_TIMEOUT_MS,
    env: { AC_LNK: file, AC_NODE: env.nodePath, AC_ARGS: shortcutArguments(env) },
  });
  return r.code === 0 && r.stdout.trim() === 'True' ? 'installed' : 'outdated';
}

function writeAtomic(file: string, content: string): void {
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, file);
}

export async function enableAutostart(env: AutostartEnv): Promise<{ ok: boolean; message: string }> {
  const file = autostartFile(env);
  if (!file) return { ok: false, message: `Start at login is not supported on ${env.platform}.` };

  if (env.platform === 'windows') {
    const r = await env.exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', CREATE_SHORTCUT_SCRIPT], {
      timeoutMs: POWERSHELL_TIMEOUT_MS,
      env: { AC_LNK: file, AC_NODE: env.nodePath, AC_ARGS: shortcutArguments(env), AC_DIR: repoRoot(env.mainJs) },
    });
    if (r.code !== 0) {
      return { ok: false, message: `Could not create the Startup shortcut: ${(r.stderr || r.stdout).trim()}` };
    }
    return { ok: true, message: `Agent Console will start (minimized) when you sign in: ${file}` };
  }

  try {
    fs.mkdirSync(env.systemdUserDir, { recursive: true });
    writeAtomic(file, unitContent(env));
  } catch (e) {
    return { ok: false, message: `Could not write ${file}: ${e instanceof Error ? e.message : String(e)}` };
  }
  for (const args of [['--user', 'daemon-reload'], ['--user', 'enable', '--now', SERVICE_NAME]]) {
    const r = await env.exec('systemctl', args, { timeoutMs: POWERSHELL_TIMEOUT_MS });
    if (r.code !== 0) {
      return { ok: false, message: `systemctl ${args.join(' ')} failed: ${(r.stderr || r.stdout).trim()}` };
    }
  }
  return {
    ok: true,
    message:
      `Agent Console will start when you log in (${file}). ` +
      'To also start it at boot without a login, run: sudo loginctl enable-linger $USER',
  };
}

export async function disableAutostart(env: AutostartEnv): Promise<boolean> {
  const file = autostartFile(env);
  if (!file || !fs.existsSync(file)) return false;
  if (env.platform === 'linux') {
    await env.exec('systemctl', ['--user', 'disable', '--now', SERVICE_NAME], { timeoutMs: POWERSHELL_TIMEOUT_MS });
  }
  fs.rmSync(file, { force: true });
  return true;
}
