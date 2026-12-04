import fs from 'node:fs';
import { resolveRemoteConfig, type RemoteConfigResult } from '../server/remote/config.js';
import type { Exec, PlatformKind } from './platform.js';

const DEFAULT_PORT = 4317;
const DEFAULT_REMOTE_PORT = 4318;
const RULE_NAME = 'Agent Console remote';

export const WINDOWS_FIREWALL_NOTE =
  'If Windows asked whether to allow Node.js and you cancelled, Windows added Block rules for node.exe that override this rule. Remove them in "Windows Defender Firewall with Advanced Security" > Inbound Rules.';

/** 'ufw-active': ufw is on, but its rules cannot be listed without sudo, so it is unknown whether the port is allowed. */
export type FirewallState = 'open' | 'needed' | 'not-needed' | 'unknown' | 'ufw-active';

/**
 * Validates the `remote` block of a whole config.json object the way the server does, including the rule that
 * remote.port must differ from port. Shared by setup, doctor and client-kit.
 */
export function resolveRemoteFromConfig(config: unknown): RemoteConfigResult {
  const top = (typeof config === 'object' && config !== null && !Array.isArray(config) ? config : {}) as Record<string, unknown>;
  const r = resolveRemoteConfig(top.remote);
  if (r.status === 'ok' && r.config.port === (top.port ?? DEFAULT_PORT)) return { status: 'invalid', reason: 'remote.port must differ from port' };
  return r;
}

/** Returns a copy of config with the remote block enabled and its host names set. Throws Error(reason) when invalid. */
export function setRemote(config: object, opts: { hostnames: string[]; port?: number }): object {
  const base = config as Record<string, unknown>;
  const old = base.remote;
  const oldRemote = typeof old === 'object' && old !== null && !Array.isArray(old) ? (old as Record<string, unknown>) : {};
  const remote = { ...oldRemote, enabled: true, hostnames: [...opts.hostnames], ...(opts.port ? { port: opts.port } : {}) };

  const resolved = resolveRemoteConfig(remote);
  if (resolved.status === 'invalid') throw new Error(resolved.reason);

  const remotePort = (remote as { port?: unknown }).port ?? DEFAULT_REMOTE_PORT;
  if (remotePort === (base.port ?? DEFAULT_PORT)) throw new Error('remote.port must differ from port');

  return { ...base, remote };
}

/** The command the user runs (elevated) to open the remote port; null where there is nothing to suggest. */
export function firewallCommand(platform: PlatformKind, port: number): string | null {
  if (platform === 'windows') {
    return `New-NetFirewallRule -DisplayName "${RULE_NAME}" -Direction Inbound -Protocol TCP -LocalPort ${port} -Action Allow`;
  }
  if (platform === 'linux') return `sudo ufw allow ${port}/tcp`;
  return null;
}

const WINDOWS_CHECK = `if (Get-NetFirewallRule -DisplayName '${RULE_NAME}' -ErrorAction SilentlyContinue | Where-Object Enabled -eq 'True') { 'open' } else { 'needed' }`;

/** Read-only firewall check. On Windows only the rule name is checked, not its port. */
export async function firewallStatus(platform: PlatformKind, exec: Exec, opts?: { ufwConf?: string }): Promise<FirewallState> {
  if (platform === 'windows') {
    const r = await exec('powershell.exe', ['-NoProfile', '-Command', WINDOWS_CHECK], { timeoutMs: 15000 });
    const out = r.stdout.trim();
    return r.code === 0 && (out === 'open' || out === 'needed') ? out : 'unknown';
  }
  if (platform === 'linux') {
    let text: string;
    try {
      text = fs.readFileSync(opts?.ufwConf ?? '/etc/ufw/ufw.conf', 'utf8');
    } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'not-needed' : 'unknown';
    }
    let enabled: string | undefined;
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*ENABLED\s*=\s*["']?\s*([A-Za-z]+)\s*["']?\s*$/.exec(line);
      if (m) enabled = m[1].toLowerCase();
    }
    // Without sudo the rules cannot be listed, so an active ufw can only be reported as such.
    return enabled === 'yes' ? 'ufw-active' : 'not-needed';
  }
  return 'unknown';
}
