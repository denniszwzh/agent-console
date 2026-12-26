import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { canonicalHost, remoteUrls, type RemoteConfig } from '../server/remote/config.js';
import { dataDirPath } from '../server/paths.js';
import type { HookCommand } from '../server/hook-launcher.js';
import { resolveFilePreviewMode } from '../server/readable-file.js';
import { autostartState, autostartSupported, defaultAutostartEnv, type AutostartEnv } from './autostart.js';
import { CODEX_TRUST_NOTICE, codexHookCommands, defaultTargets, hookCommands, hookScript, readSettings, type InstallTargets } from './install.js';
import { probeRunningConsole } from './launch.js';
import { sameHook, type CodexHookCmds, type HookCmds } from './settings-merge.js';
import { commandExists, detectPlatform, realExec, type Exec, type PlatformKind } from './platform.js';
import { firewallCommand, firewallStatus, resolveRemoteFromConfig, WINDOWS_FIREWALL_NOTE } from './remote-setup.js';

export type CheckStatus = 'ok' | 'missing' | 'action-needed' | 'unknown' | 'error' | 'skipped';
export type CheckId =
  | 'platform'
  | 'node'
  | 'claude-cli'
  | 'codex-cli'
  | 'claude-hooks'
  | 'codex-hooks'
  | 'codex-trust'
  | 'server'
  | 'file-preview'
  | 'remote-config'
  | 'remote-password'
  | 'remote-cert'
  | 'firewall'
  | 'autostart';

export interface Check {
  id: CheckId;
  status: CheckStatus;
  message: string;
  fix?: string;
}

export interface DoctorDeps {
  platform: PlatformKind;
  nodeVersion: string;
  exec: Exec;
  targets: InstallTargets;
  configFile: string;
  authExists: () => boolean;
  certDir: string;
  probeServer: () => Promise<boolean>;
  autostart: AutostartEnv;
  now: () => Date;
  /** Test hook: path of ufw.conf. */
  ufwConf?: string;
}

/** Builds the real dependencies. Every path derives from dataDirPath(), so nothing is created. */
export function defaultDoctorDeps(): DoctorDeps {
  const platform = detectPlatform();
  const dir = dataDirPath();
  return {
    platform,
    nodeVersion: process.versions.node,
    exec: realExec,
    targets: defaultTargets(),
    configFile: path.join(dir, 'config.json'),
    authExists: () => fs.existsSync(path.join(dir, 'auth.json')),
    certDir: path.join(dir, 'tls'),
    // probeRunningConsole reads through dataDir(), which creates the folder; skip it when no server ever wrote server.json.
    probeServer: async () => fs.existsSync(path.join(dir, 'server.json')) && (await probeRunningConsole()),
    autostart: defaultAutostartEnv(realExec, platform),
    now: () => new Date(),
  };
}

const DEFAULT_REMOTE_PORT = 4318;
const RENEW_BEFORE_MS = 30 * 24 * 60 * 60 * 1000;
const PLATFORM_NAMES: Record<PlatformKind, string> = { windows: 'Windows', linux: 'Linux', wsl: 'WSL (Linux on Windows)', other: 'other' };
const WSL_UNSUPPORTED = 'remote access and start at login are not supported under WSL';

type HookState = { status: 'ok' } | { status: 'missing'; message: string; fix: string } | { status: 'error'; message: string };

function hasHook(hooks: unknown, event: string, wanted: HookCommand): boolean {
  const groups = (hooks as Record<string, unknown> | undefined)?.[event];
  if (!Array.isArray(groups)) return false;
  return groups.some((g) => Array.isArray(g?.hooks) && (g.hooks as unknown[]).some((h) => sameHook(h, wanted)));
}

function checkHooksFile(file: string, expected: HookCmds | CodexHookCmds, scripts: string[], where: string): HookState {
  let settings: object;
  try {
    settings = readSettings(file);
  } catch (e) {
    return { status: 'error', message: `${file} cannot be read: ${e instanceof Error ? e.message : String(e)}` };
  }
  const hooks = (settings as { hooks?: unknown }).hooks;
  const absent = Object.entries(expected as unknown as Record<string, HookCommand>)
    .filter(([ev, wanted]) => !hasHook(hooks, ev, wanted))
    .map(([ev]) => ev);
  if (absent.length > 0) {
    return { status: 'missing', message: `${where} hooks are not installed or point at another folder (${absent.join(', ')})`, fix: 'agent-console install' };
  }
  const lost = scripts.map(hookScript).filter((s) => !fs.existsSync(s));
  if (lost.length > 0) {
    return { status: 'missing', message: `${where} hooks are installed but a hook script is missing: ${lost[0]}`, fix: 'npm run build' };
  }
  return { status: 'ok' };
}

/**
 * True when a self-signed certificate would be reused as is at startup.
 * Keep in sync with reuseExisting in src/server/remote/tls.ts (same SAN, validity and renewal rules).
 */
function certUsable(x509: crypto.X509Certificate, hostnames: string[], now: Date): boolean {
  try {
    if (new Date(x509.validTo).getTime() - now.getTime() <= RENEW_BEFORE_MS) return false;
    if (new Date(x509.validFrom).getTime() > now.getTime()) return false;
    const have = new Set<string>();
    for (const part of (x509.subjectAltName ?? '').split(',')) {
      const m = /^\s*(DNS|IP Address):(.*)$/.exec(part);
      if (m) have.add(canonicalHost(m[2]!.replace(/^"(.*)"$/, '$1')));
    }
    const want = new Set(hostnames.map(canonicalHost));
    return have.size === want.size && [...want].every((h) => have.has(h));
  } catch {
    return false;
  }
}

/** The filePreview mode the server will use, read from config.json as the server reads it. */
function checkFilePreview(d: DoctorDeps): Check {
  const id = 'file-preview';
  const relaxedNote = 'only key secret files are blocked';
  let text: string;
  try {
    text = fs.readFileSync(d.configFile, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') {
      return { id, status: 'error', message: `config.json cannot be read: ${e instanceof Error ? e.message : String(e)}` };
    }
    text = '{}';
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text); // no BOM stripping, as in readConfig
  } catch {
    return { id, status: 'error', message: 'config.json cannot be parsed, so the server uses default settings with strict file previews' };
  }
  const value = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>).filePreview : undefined;
  const r = resolveFilePreviewMode(value);
  if (r.warning) return { id, status: 'action-needed', message: r.warning };
  if (r.mode === 'strict') return { id, status: 'ok', message: 'file previews: strict' };
  return { id, status: 'ok', message: `file previews: relaxed${value === undefined ? ' (default)' : ''}; ${relaxedNote}` };
}

type RemoteState = { check: Check; config: RemoteConfig | null };

function checkRemoteConfig(d: DoctorDeps): RemoteState {
  const id = 'remote-config';
  const skipped = (message: string): RemoteState => ({ check: { id, status: 'skipped', message }, config: null });
  let text: string;
  try {
    text = fs.readFileSync(d.configFile, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return skipped('remote access is not set up (optional)');
    return { check: { id, status: 'error', message: `config.json cannot be read: ${e instanceof Error ? e.message : String(e)}` }, config: null };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text); // no BOM stripping: the server does not strip it either
  } catch {
    const bom = text.startsWith('\uFEFF') ? ' (it starts with a byte order mark)' : '';
    return { check: { id, status: 'error', message: `config.json is not valid JSON; the server ignores it${bom}` }, config: null };
  }
  const top = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>;
  if (top.remote === undefined) return skipped('remote access is not set up (optional)');
  const r = resolveRemoteFromConfig(top);
  if (r.status === 'disabled') return skipped('remote access is turned off');
  if (r.status === 'invalid') return { check: { id, status: 'error', message: r.reason }, config: null };
  if (d.platform === 'wsl') {
    return { check: { id, status: 'action-needed', message: `remote access is configured but ${WSL_UNSUPPORTED}` }, config: null };
  }
  return { check: { id, status: 'ok', message: `remote access is on: ${remoteUrls(r.config).join(', ')}` }, config: r.config };
}

function checkCert(d: DoctorDeps, c: RemoteConfig): Check {
  const id = 'remote-cert';
  if (c.certFile) return { id, status: 'ok', message: 'using your own certificate' };
  const certPath = path.join(d.certDir, 'cert.pem');
  let x509: crypto.X509Certificate;
  try {
    x509 = new crypto.X509Certificate(fs.readFileSync(certPath, 'utf8'));
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') {
      return { id, status: 'missing', message: `no certificate yet (${certPath})`, fix: 'agent-console setup --remote (or start the server)' };
    }
    return { id, status: 'action-needed', message: `${certPath} is not a usable certificate; a new one is created at startup and clients must import it again` };
  }
  if (!certUsable(x509, c.hostnames, d.now())) {
    return {
      id,
      status: 'action-needed',
      message: 'the certificate is expiring, not yet valid, or does not match remote.hostnames; a new one is created at startup and clients must import it again',
    };
  }
  return { id, status: 'ok', message: `certificate valid until ${new Date(x509.validTo).toISOString().slice(0, 10)} (SHA-256 ${x509.fingerprint256})` };
}

/** Runs every check in CheckId order. Read-only: writes no files and creates no folders. */
export async function runDoctor(d: DoctorDeps): Promise<Check[]> {
  const out: Check[] = [];
  out.push({
    id: 'platform',
    status: 'ok',
    message: PLATFORM_NAMES[d.platform] + (d.platform === 'wsl' ? `; ${WSL_UNSUPPORTED}` : ''),
  });

  const major = Number.parseInt(d.nodeVersion.split('.')[0] ?? '', 10);
  out.push(
    major >= 22
      ? { id: 'node', status: 'ok', message: `Node.js ${d.nodeVersion}` }
      : { id: 'node', status: 'error', message: `Node.js ${d.nodeVersion} is too old; Agent Console needs 22 or newer`, fix: 'install Node.js 22 or newer' },
  );

  const hasClaude = await commandExists('claude', d.exec, d.platform);
  const hasCodex = await commandExists('codex', d.exec, d.platform);
  out.push(
    hasClaude
      ? { id: 'claude-cli', status: 'ok', message: 'claude is on PATH' }
      : hasCodex
        ? { id: 'claude-cli', status: 'skipped', message: 'not installed' }
        : { id: 'claude-cli', status: 'missing', message: 'neither claude nor codex is installed', fix: 'install Claude Code or Codex' },
  );
  out.push(hasCodex ? { id: 'codex-cli', status: 'ok', message: 'codex is on PATH' } : { id: 'codex-cli', status: 'skipped', message: 'not installed' });

  if (!hasClaude) {
    out.push({ id: 'claude-hooks', status: 'skipped', message: 'Claude Code is not installed' });
  } else {
    const s = checkHooksFile(d.targets.claudeSettings, hookCommands(), ['claude-stop.js', 'claude-prompt.js'], 'Claude');
    out.push(
      s.status === 'ok'
        ? { id: 'claude-hooks', status: 'ok', message: 'Stop and UserPromptSubmit hooks are installed' }
        : { ...s, id: 'claude-hooks' },
    );
  }

  let codexOk = false;
  if (!fs.existsSync(d.targets.codexDir)) {
    out.push({ id: 'codex-hooks', status: 'skipped', message: `${d.targets.codexDir} does not exist` });
  } else {
    const s = checkHooksFile(path.join(d.targets.codexDir, 'hooks.json'), codexHookCommands(), ['codex-stop.js', 'codex-activity.js'], 'Codex');
    codexOk = s.status === 'ok';
    out.push(
      s.status === 'ok'
        ? { id: 'codex-hooks', status: 'ok', message: 'Stop, UserPromptSubmit and Interrupt hooks are installed' }
        : { ...s, id: 'codex-hooks' },
    );
  }
  out.push(
    codexOk
      ? { id: 'codex-trust', status: 'action-needed', message: CODEX_TRUST_NOTICE }
      : { id: 'codex-trust', status: 'skipped', message: 'Codex hooks are not installed' },
  );

  out.push(
    (await d.probeServer())
      ? { id: 'server', status: 'ok', message: 'Agent Console is running' }
      : { id: 'server', status: 'action-needed', message: 'Agent Console is not running', fix: 'agent-console' },
  );

  out.push(checkFilePreview(d));

  const remote = checkRemoteConfig(d);
  out.push(remote.check);
  const c = remote.config;
  const off = (message: string): Check[] => [
    { id: 'remote-password', status: 'skipped', message },
    { id: 'remote-cert', status: 'skipped', message },
    { id: 'firewall', status: 'skipped', message },
  ];
  if (!c) {
    out.push(...off('remote access is not active'));
  } else {
    out.push(
      d.authExists()
        ? { id: 'remote-password', status: 'ok', message: 'exists (content not checked)' }
        : { id: 'remote-password', status: 'missing', message: 'no remote password is set', fix: 'agent-console set-password' },
    );
    out.push(checkCert(d, c));
    const fw = await firewallStatus(d.platform, d.exec, { ufwConf: d.ufwConf });
    const note = d.platform === 'windows' ? ` ${WINDOWS_FIREWALL_NOTE}` : '';
    if (fw === 'needed') {
      const cmd = firewallCommand(d.platform, c.port);
      out.push({ id: 'firewall', status: 'action-needed', message: `port ${c.port} is not open in the firewall.${note}`, ...(cmd ? { fix: cmd } : {}) });
    } else if (fw === 'ufw-active') {
      const cmd = firewallCommand(d.platform, c.port);
      out.push({
        id: 'firewall',
        status: 'unknown',
        message: `ufw is active; its rules cannot be read without sudo. If port ${c.port} is not allowed yet, run: ${cmd}`,
        ...(cmd ? { fix: cmd } : {}),
      });
    } else if (fw === 'unknown') {
      out.push({ id: 'firewall', status: 'unknown', message: `could not tell whether port ${c.port} is open.${note}` });
    } else {
      out.push({ id: 'firewall', status: 'ok', message: fw === 'open' ? `port ${c.port} is open.${note}` : 'no firewall rule is needed' });
    }
  }

  if (!autostartSupported(d.platform)) {
    out.push({ id: 'autostart', status: 'skipped', message: d.platform === 'wsl' ? WSL_UNSUPPORTED : 'not supported on this platform' });
  } else {
    const st = await autostartState(d.autostart);
    out.push(
      st === 'installed'
        ? { id: 'autostart', status: 'ok', message: 'starts at sign-in' }
        : st === 'outdated'
          ? { id: 'autostart', status: 'action-needed', message: 'the start-at-login entry points at another install', fix: 'agent-console setup --autostart' }
          : { id: 'autostart', status: 'skipped', message: 'not set up (optional)' },
    );
  }
  return out;
}

const TAGS: Record<CheckStatus, string> = {
  ok: '[ok]',
  missing: '[missing]',
  'action-needed': '[action]',
  unknown: '[?]',
  error: '[error]',
  skipped: '[skip]',
};

export function formatChecks(checks: Check[]): string {
  return checks
    .map((c) => `${TAGS[c.status]} ${c.id}: ${c.message}${c.fix ? `\n    fix: ${c.fix}` : ''}`)
    .join('\n');
}

export function doctorExitCode(checks: Check[]): 0 | 1 {
  return checks.some((c) => c.status === 'error' || c.status === 'missing') ? 1 : 0;
}
