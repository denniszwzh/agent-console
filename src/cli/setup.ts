import fs from 'node:fs';
import path from 'node:path';
import { remoteUrls, resolveRemoteConfig, type RemoteConfig } from '../server/remote/config.js';
import { loadOrCreateCert } from '../server/remote/tls.js';
import { dataDirPath } from '../server/paths.js';
import type { CliArgs } from './args.js';
import { autostartFile, autostartState, autostartSupported, defaultAutostartEnv, enableAutostart, type AutostartEnv } from './autostart.js';
import { applyChange, defaultInstallEnv, defaultTargets, readSettings, runInstall, type InstallTargets, type Refusal } from './install.js';
import { probeRunningConsole } from './launch.js';
import { runSetPassword } from './password-cli.js';
import { detectHostnames, detectPlatform, realExec, type Exec, type HostnameCandidates, type PlatformKind } from './platform.js';
import { askYesNo, defaultPrompter, isInteractive, type Prompter } from './prompt.js';
import { firewallCommand, firewallStatus, resolveRemoteFromConfig, setRemote, WINDOWS_FIREWALL_NOTE } from './remote-setup.js';

export interface SetupDeps {
  platform: PlatformKind;
  exec: Exec;
  targets: InstallTargets;
  configFile: string;
  certDir: string;
  isTty: boolean;
  prompter: Prompter;
  confirm: (q: string) => Promise<boolean>;
  log: (s: string) => void;
  authExists: () => boolean;
  setPassword: (p: Prompter, log: (s: string) => void) => Promise<boolean>;
  detectHostnames: () => Promise<HostnameCandidates>;
  autostart: AutostartEnv;
  serverRunning: () => Promise<boolean>;
  /** Test hook: path of ufw.conf. */
  ufwConf?: string;
}

export interface SetupResult {
  done: string[];
  todo: Array<{ what: string; command?: string }>;
  errors: string[];
}

type Step = 'Hooks' | 'Remote access' | 'Start at login';

const APPLY = 'Apply? (y/N) ';
const PASSWORD_TODO = { what: 'Set the remote password', command: 'agent-console set-password' };

/** Real dependencies. Without a TTY nothing ever opens readline: every confirmation is "no". */
export function defaultSetupDeps(): SetupDeps {
  const platform = detectPlatform();
  const dir = dataDirPath();
  const isTty = isInteractive();
  return {
    platform,
    exec: realExec,
    targets: defaultTargets(),
    configFile: path.join(dir, 'config.json'),
    certDir: path.join(dir, 'tls'),
    isTty,
    prompter: defaultPrompter,
    confirm: isTty ? askYesNo : async () => false,
    log: console.log,
    authExists: () => fs.existsSync(path.join(dir, 'auth.json')),
    setPassword: runSetPassword,
    detectHostnames: () => detectHostnames(realExec, platform),
    autostart: defaultAutostartEnv(realExec, platform),
    // probeRunningConsole reads through dataDir(), which creates the folder; skip it when no server ever wrote server.json.
    serverRunning: async () => fs.existsSync(path.join(dir, 'server.json')) && (await probeRunningConsole()),
  };
}

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

const remoteOf = (s: object): unknown => (s as { remote?: unknown }).remote;

/** The re-runnable setup wizard. Never waits for input unless there is a TTY and no --yes. */
export async function runSetup(args: CliArgs, d: SetupDeps): Promise<SetupResult> {
  const r: SetupResult = { done: [], todo: [], errors: [] };
  const interactive = d.isTty && !args.yes;
  const noTerminal = new Set<Step>();
  const declined = new Set<Step>();

  /** --yes: always yes. No TTY: always no, with one "Action needed" entry per step. Otherwise ask. */
  const confirmFor =
    (step: Step) =>
    async (q: string): Promise<boolean> => {
      if (args.yes) return true;
      if (!d.isTty) {
        if (!noTerminal.has(step)) {
          noTerminal.add(step);
          r.todo.push({
            what: `${step} was not changed: no terminal to confirm in. Run setup in a terminal, or with --yes once the user agrees.`,
            command: 'agent-console setup',
          });
        }
        return false;
      }
      const ok = await d.confirm(q);
      if (!ok) declined.add(step);
      return ok;
    };

  /** --x / --no-x wins; otherwise ask when interactive; otherwise no. */
  const decide = async (flag: boolean | undefined, question: string): Promise<boolean> =>
    flag ?? (interactive ? d.confirm(question) : false);

  const logSkipped = (flag: boolean | undefined, name: string): void =>
    d.log(flag === false ? `Skipped (--no-${name}).` : interactive ? 'Skipped.' : `Skipped (pass --${name} to turn it on).`);

  d.log('[1/4] Hooks');
  await hooksStep();
  d.log('[2/4] Remote access');
  await remoteStep();
  d.log('[3/4] Start at login');
  await autostartStep();
  d.log('[4/4] Summary');
  return r;

  async function hooksStep(): Promise<void> {
    if (!args.hooks) {
      d.log('Skipped (--no-hooks).');
      return;
    }
    let refused: Refusal[];
    try {
      const env = defaultInstallEnv({ windows: d.platform === 'windows', exec: d.exec });
      refused = await runInstall(d.targets, confirmFor('Hooks'), d.log, env);
    } catch (e) {
      r.errors.push(`Hooks: ${message(e)}`);
      return;
    }
    // A path problem refuses both agents for one reason; list it once.
    for (const reason of new Set(refused.map((x) => x.reason))) r.todo.push({ what: reason });
    if (refused.length === 0 && !noTerminal.has('Hooks') && !declined.has('Hooks')) r.done.push('Hooks are installed');
    let codexHooks = '';
    try {
      codexHooks = JSON.stringify(readSettings(path.join(d.targets.codexDir, 'hooks.json')));
    } catch {
      // A broken hooks.json was already reported by runInstall.
    }
    if (codexHooks.includes('codex-stop.js')) r.todo.push({ what: 'Trust the hooks in Codex: open codex and run /hooks' });
  }

  /** Reads config.json; reports and returns null when it is not a JSON object. */
  function readConfigFile(): Record<string, unknown> | null {
    let cfg: unknown;
    try {
      cfg = readSettings(d.configFile);
    } catch (e) {
      r.errors.push(`Remote access: ${d.configFile} cannot be read: ${message(e)}`);
      return null;
    }
    if (typeof cfg !== 'object' || cfg === null || Array.isArray(cfg)) {
      r.errors.push(`Remote access: ${d.configFile} is not a JSON object`);
      return null;
    }
    return cfg as Record<string, unknown>;
  }

  async function remoteStep(): Promise<void> {
    if (d.platform === 'wsl') {
      d.log('Remote access is not supported under WSL; settings written here are for local testing only.');
    }
    const cfg = readConfigFile();
    if (!cfg) return;
    const existing = resolveRemoteFromConfig(cfg);

    let config: RemoteConfig;
    if (existing.status === 'ok' && args.hosts.length === 0 && args.remotePort === undefined) {
      config = existing.config;
      const line = `Remote access: already set up (${remoteUrls(config).join(', ')})`;
      d.log(line);
      r.done.push(line);
    } else {
      // An already enabled block counts as "yes": --host / --remote-port only change it.
      const enable = existing.status === 'ok' ? args.remote ?? true : await decide(args.remote, 'Allow other computers to connect? (y/N) ');
      if (!enable) {
        logSkipped(args.remote, 'remote');
        return;
      }
      const hostnames = await chooseHostnames(remoteOf(cfg));
      if (hostnames.length === 0) {
        r.errors.push('No host name found; pass --host <name>');
        return;
      }
      try {
        await applyChange(
          d.configFile,
          (s) => setRemote(s, { hostnames, port: args.remotePort }),
          confirmFor('Remote access'),
          d.log,
          { label: 'remote', select: (s) => remoteOf(s) ?? {} },
        );
      } catch (e) {
        r.errors.push(`Remote access: ${message(e)}`);
        return;
      }
      // Continue only with what is on disk: a declined change leaves nothing to check.
      const written = readConfigFile();
      if (!written) return;
      const now = resolveRemoteFromConfig(written);
      if (now.status !== 'ok') return;
      config = now.config;
      r.done.push(`Remote access: ${remoteUrls(config).join(', ')}`);
    }

    await passwordCheck();
    await certificateCheck(config);
    await firewallCheck(config);
  }

  /** --host, else valid host names already in config.json, else the detected ones (editable when interactive). */
  async function chooseHostnames(oldRemote: unknown): Promise<string[]> {
    if (args.hosts.length > 0) return args.hosts;
    const old = (oldRemote as { hostnames?: unknown } | undefined)?.hostnames;
    if (resolveRemoteConfig({ enabled: true, hostnames: old }).status === 'ok') return old as string[];
    const found = await d.detectHostnames();
    if (!interactive) return found.names;
    const answer = await d.prompter.ask('Host names (comma separated)', [...found.names, ...found.addresses].join(', '));
    return answer
      .split(',')
      .map((h) => h.trim())
      .filter((h) => h !== '');
  }

  async function passwordCheck(): Promise<void> {
    if (d.authExists()) {
      r.done.push('Remote password is set');
      return;
    }
    let ok = false;
    if (interactive) {
      try {
        ok = await d.setPassword(d.prompter, d.log);
      } catch (e) {
        d.log(message(e));
      }
    }
    if (ok) r.done.push('Remote password is set');
    else r.todo.push(PASSWORD_TODO);
  }

  async function certificateCheck(config: RemoteConfig): Promise<void> {
    if (config.certFile) {
      d.log(`Certificate: ${config.certFile} (remote.certFile)`);
      return;
    }
    let cert;
    try {
      cert = await loadOrCreateCert(config, { dir: d.certDir });
    } catch (e) {
      r.errors.push(`Remote access certificate: ${message(e)}`);
      return;
    }
    d.log(`Certificate: ${cert.certPath}`);
    d.log(`SHA-256 ${cert.fingerprint256}`);
    for (const url of remoteUrls(config)) d.log(`Address: ${url}`);
    r.done.push(`Certificate: SHA-256 ${cert.fingerprint256}`);
    if (!cert.regenerated) return;
    d.log('A new certificate was created; clients must import the new one.');
    r.todo.push({ what: 'Make the client kit and copy it to each client', command: 'agent-console client-kit' });
    if (await d.serverRunning()) r.todo.push({ what: 'Restart agent-console so it uses the new certificate' });
  }

  async function firewallCheck(config: RemoteConfig): Promise<void> {
    const command = firewallCommand(d.platform, config.port);
    if (command === null) return;
    const state = await firewallStatus(d.platform, d.exec, { ufwConf: d.ufwConf });
    if (state === 'not-needed') d.log('No firewall change is usually needed (ufw is not installed or not active).');
    if (state === 'needed' || state === 'unknown' || state === 'ufw-active') {
      r.todo.push({ what: d.platform === 'windows' ? 'Allow the port (run as administrator)' : 'Allow the port (run with sudo)', command });
    }
    if (d.platform === 'windows') d.log(WINDOWS_FIREWALL_NOTE);
  }

  async function autostartStep(): Promise<void> {
    if (!autostartSupported(d.platform)) {
      d.log(d.platform === 'wsl' ? 'Start at login is not supported under WSL.' : `Start at login is not supported on ${d.platform}.`);
      return;
    }
    const state = await autostartState(d.autostart);
    if (state === 'installed') {
      d.log('Start at login: already set up.');
      r.done.push('Start at login is on');
      return;
    }
    if (state === 'outdated') d.log('Start at login is set up for another installation or Node.js.');
    if (!(await decide(args.autostart, 'Start Agent Console when you sign in? (y/N) '))) {
      logSkipped(args.autostart, 'autostart');
      return;
    }
    d.log(`File: ${autostartFile(d.autostart)}`);
    if (!(await confirmFor('Start at login')(APPLY))) return;
    const result = await enableAutostart(d.autostart);
    if (!result.ok) {
      r.errors.push(`Start at login: ${result.message}`);
      return;
    }
    d.log(result.message);
    r.done.push('Start at login is on');
  }
}

export function formatSummary(r: SetupResult): string {
  const out: string[] = [];
  if (r.done.length > 0) out.push('Done:', ...r.done.map((s) => `  - ${s}`));
  if (r.todo.length > 0) {
    out.push('Action needed:');
    for (const t of r.todo) {
      out.push(`  - ${t.what}`);
      if (t.command) out.push(`      ${t.command}`);
    }
  }
  if (r.errors.length > 0) out.push('Errors:', ...r.errors.map((s) => `  - ${s}`));
  return out.length > 0 ? out.join('\n') : 'Nothing to do.';
}
