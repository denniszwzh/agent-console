import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';

export type PlatformKind = 'windows' | 'linux' | 'wsl' | 'other';

export interface PlatformEnv {
  platform: NodeJS.Platform;
  procVersion?: string;
  wslDistro?: string;
}

function readProcVersion(): string | undefined {
  try {
    return fs.readFileSync('/proc/version', 'utf8');
  } catch {
    return undefined;
  }
}

export function detectPlatform(env?: PlatformEnv): PlatformKind {
  const platform = env ? env.platform : process.platform;
  if (platform === 'win32') return 'windows';
  if (platform !== 'linux') return 'other';
  const procVersion = env ? env.procVersion : readProcVersion();
  const wslDistro = env ? env.wslDistro : process.env.WSL_DISTRO_NAME;
  if (wslDistro || (procVersion && /microsoft/i.test(procVersion))) return 'wsl';
  return 'linux';
}

export interface CommandResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export type Exec = (
  cmd: string,
  args: string[],
  opts?: { timeoutMs?: number; env?: Record<string, string> },
) => Promise<CommandResult>;

/** Runs a program without a shell. Never rejects: failures come back as a result with the error text in stderr. */
export const realExec: Exec = (cmd, args, opts) =>
  new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        timeout: opts?.timeoutMs ?? 5000,
        windowsHide: true,
        encoding: 'utf8',
        env: opts?.env ? { ...process.env, ...opts.env } : process.env,
      },
      (error, stdout, stderr) => {
        if (!error) return resolve({ code: 0, stdout, stderr });
        const code = typeof (error as { code?: unknown }).code === 'number' ? ((error as { code: number }).code) : null;
        resolve({ code, stdout: stdout ?? '', stderr: stderr || error.message });
      },
    );
  });

export async function commandExists(name: string, exec: Exec, platform: PlatformKind): Promise<boolean> {
  const r =
    platform === 'windows'
      ? await exec('where', [name])
      : await exec('sh', ['-c', 'command -v "$1"', 'sh', name]);
  return r.code === 0;
}

export interface HostnameSources {
  fqdn: string | null;
  shortName: string;
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]>;
}

export interface HostnameCandidates {
  names: string[];
  addresses: string[];
}

const LOCAL_NAMES = new Set(['localhost', 'localhost.localdomain']);
const BRIDGE_PREFIXES = ['docker', 'br-', 'veth', 'virbr'];

export function hostnameCandidates(src: HostnameSources): HostnameCandidates {
  const names: string[] = [];
  for (const raw of [src.fqdn, src.shortName]) {
    const name = raw?.trim().toLowerCase();
    if (name && !LOCAL_NAMES.has(name) && !names.includes(name)) names.push(name);
  }
  const addresses: string[] = [];
  for (const [ifName, infos] of Object.entries(src.interfaces)) {
    const lower = ifName.toLowerCase();
    if (ifName === 'lo' || BRIDGE_PREFIXES.some((p) => lower.startsWith(p))) continue;
    for (const info of infos ?? []) {
      if (info.family !== 'IPv4' || info.internal || info.address.startsWith('169.254.')) continue;
      if (!addresses.includes(info.address)) addresses.push(info.address);
    }
  }
  return { names, addresses };
}

export async function detectHostnames(exec: Exec, platform: PlatformKind): Promise<HostnameCandidates> {
  const shortName = os.hostname().split('.')[0] ?? '';
  let fqdn: string | null = null;
  if (platform === 'windows') {
    const domain = process.env.USERDNSDOMAIN?.trim();
    fqdn = domain ? `${shortName}.${domain}` : null;
  } else {
    const r = await exec('hostname', ['-f']);
    const out = r.code === 0 ? r.stdout.trim() : '';
    fqdn = out || null;
  }
  return hostnameCandidates({ fqdn, shortName, interfaces: os.networkInterfaces() });
}
