import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudeHook, codexHook, ensureLauncher, launcherPath, type LauncherResult } from '../server/hook-launcher.js';
import { MIN_HOOK_VERSION } from '../agents/claude-version.js';
import { dataDirPath } from '../server/paths.js';
import { autostartFile, disableAutostart, type AutostartEnv } from './autostart.js';
import { claudeHookProblem, claudeOnPath, hookPathProblem } from './install-checks.js';
import { realExec, type Exec } from './platform.js';
import { askYesNo } from './prompt.js';
import { addCodexHooks, addHooks, assertRecognisable, HooksShapeError, removeHooks, type CodexHookCmds, type HookCmds } from './settings-merge.js';

export function readSettings(file: string): object {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as object;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return {};
    throw e;
  }
}

export function hooksOf(s: object): unknown {
  return (s as { hooks?: unknown }).hooks ?? {};
}

/** Shared install/uninstall flow. The settings path is a parameter; only main() picks the default. */
export async function applyChange(
  settingsPath: string,
  transform: (s: object) => object,
  confirm: (q: string) => Promise<boolean> = askYesNo,
  log: (s: string) => void = console.log,
  view: { label: string; select: (s: object) => unknown } = { label: 'hooks', select: hooksOf },
  /** Runs before the change takes effect (also when there is nothing to write); a throw leaves the file as it is. */
  prepare?: () => void,
): Promise<boolean> {
  const before = readSettings(settingsPath);
  let after: object;
  try {
    after = transform(before); // throws on an unsafe settings shape
  } catch (e) {
    if (e instanceof HooksShapeError) throw new Error(`"hooks" in ${path.basename(settingsPath)} is not an object; refusing to modify it`);
    throw e;
  }
  const b = JSON.stringify(view.select(before), null, 2);
  const a = JSON.stringify(view.select(after), null, 2);
  if (a === b) {
    prepare?.();
    log('Nothing to change.');
    return false;
  }
  log(`File: ${settingsPath}\n--- ${view.label} (before)\n${b}\n+++ ${view.label} (after)\n${a}`);
  if (!(await confirm('Apply? (y/N) '))) {
    log('Aborted. No changes written.');
    return false;
  }
  prepare?.();
  if (fs.existsSync(settingsPath)) {
    fs.copyFileSync(settingsPath, `${settingsPath}.agent-console-backup-${Date.now()}`);
  } else {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  }
  const tmp = `${settingsPath}.agent-console-tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(after, null, 2) + '\n');
  fs.renameSync(tmp, settingsPath);
  log('Done.');
  return true;
}

/** What the installed hooks depend on, apart from the settings files. */
export interface InstallEnv {
  windows: boolean;
  dataDir: string;
  ensureLauncher: () => LauncherResult;
  /** Asks the installed `claude` for its version. */
  exec: Exec;
}

export function defaultInstallEnv(over: Partial<Pick<InstallEnv, 'windows' | 'exec'>> = {}): InstallEnv {
  const windows = over.windows ?? process.platform === 'win32';
  const dataDir = dataDirPath();
  return { windows, dataDir, ensureLauncher: () => ensureLauncher({ dir: dataDir, windows }), exec: over.exec ?? realExec };
}

/** Path of a built hook script of this installation. */
export function hookScript(name: string): string {
  return fileURLToPath(new URL(`../hooks/${name}`, import.meta.url));
}

/** The script behind each hook event. */
export const CLAUDE_SCRIPTS = { Stop: 'claude-stop.js', UserPromptSubmit: 'claude-prompt.js' } as const;
export const CODEX_SCRIPTS = { Stop: 'codex-stop.js', UserPromptSubmit: 'codex-activity.js', Interrupt: 'codex-activity.js' } as const;

/** Full paths of the hook scripts behind these events, each once. */
export function hookScripts(events: Record<string, string>): string[] {
  return [...new Set(Object.values(events))].map(hookScript);
}

/** What a hook command is made of. */
type CommandEnv = Pick<InstallEnv, 'windows' | 'dataDir'>;

export function hookCommands(env: CommandEnv = defaultInstallEnv()): HookCmds {
  const launcher = launcherPath(env.dataDir, env.windows);
  const p = (name: string) => claudeHook(hookScript(name), launcher, { windows: env.windows });
  return { Stop: p(CLAUDE_SCRIPTS.Stop), UserPromptSubmit: p(CLAUDE_SCRIPTS.UserPromptSubmit) };
}

export function codexHookCommands(env: CommandEnv = defaultInstallEnv()): CodexHookCmds {
  const launcher = launcherPath(env.dataDir, env.windows);
  const p = (name: string) => codexHook(hookScript(name), launcher, { windows: env.windows });
  return { Stop: p(CODEX_SCRIPTS.Stop), UserPromptSubmit: p(CODEX_SCRIPTS.UserPromptSubmit), Interrupt: p(CODEX_SCRIPTS.Interrupt) };
}

export const CODEX_TRUST_NOTICE =
  'Codex skips hooks it has not been told to trust. Open the Codex TUI and run /hooks once to review and trust the Agent Console hooks (Stop, UserPromptSubmit, Interrupt); until then they will not fire.';

export interface InstallTargets {
  claudeSettings: string;
  /** The Codex home directory (hooks.json lives inside it). */
  codexDir: string;
}

export function defaultTargets(): InstallTargets {
  return {
    claudeSettings: path.join(os.homedir(), '.claude', 'settings.json'),
    codexDir: process.env.CODEX_HOME || path.join(os.homedir(), '.codex'),
  };
}

/** An agent whose hooks install left as they were, and why. */
export interface Refusal {
  agent: 'claude' | 'codex';
  reason: string;
}

/**
 * Claude first, then Codex; each change is confirmed separately. Codex is skipped when its directory is missing.
 * Returns the changes it refused to make because the hooks could not work.
 */
export async function runInstall(
  t: InstallTargets,
  confirm: (q: string) => Promise<boolean> = askYesNo,
  log: (s: string) => void = console.log,
  env: InstallEnv = defaultInstallEnv(),
): Promise<Refusal[]> {
  const cmds = hookCommands(env);
  const codexCmds = codexHookCommands(env);
  assertRecognisable(cmds);
  assertRecognisable(codexCmds);
  const codex = fs.existsSync(t.codexDir);
  const skipCodex = () => log(`Skipping Codex: ${t.codexDir} does not exist.`);
  const scripts = [...hookScripts(CLAUDE_SCRIPTS), ...hookScripts(CODEX_SCRIPTS)];
  const pathProblem = hookPathProblem([launcherPath(env.dataDir, env.windows), ...scripts], env.windows);
  if (pathProblem !== null) {
    const reason = `Hooks were not changed: ${pathProblem}`;
    log(reason);
    if (!codex) skipCodex();
    const agents = codex ? (['claude', 'codex'] as const) : (['claude'] as const);
    return agents.map((agent) => ({ agent, reason }));
  }
  const refused: Refusal[] = [];
  // The launcher must be there before a settings file points at it.
  const prepare = () => {
    const r = env.ensureLauncher();
    if (r.status === 'failed') throw new Error(`The hook launcher could not be written (${r.path}): ${r.reason}`);
  };
  const claude = env.windows ? await claudeOnPath(env.exec) : null;
  const claudeProblem = claude && claudeHookProblem(claude);
  if (claudeProblem) {
    const reason = `Claude hooks were not changed: ${claudeProblem}`;
    log(reason);
    refused.push({ agent: 'claude', reason });
  } else {
    if (claude?.status === 'absent') {
      log(`Claude Code was not found on PATH; its hooks need version ${MIN_HOOK_VERSION} or newer.`);
    }
    await applyChange(t.claudeSettings, (s) => addHooks(s, cmds), confirm, log, undefined, prepare);
  }
  if (!codex) {
    skipCodex();
    return refused;
  }
  const hooksFile = path.join(t.codexDir, 'hooks.json');
  await applyChange(hooksFile, (s) => addCodexHooks(s, codexCmds), confirm, log, undefined, prepare);
  // Remind whenever our hook is present, also when it was already installed.
  if (JSON.stringify(readSettings(hooksFile)).includes('codex-stop.js')) log(CODEX_TRUST_NOTICE);
  return refused;
}

/** Removes our hooks, then start at login (when `autostart` is given and it is set up), each after confirming. */
export async function runUninstall(
  t: InstallTargets,
  confirm: (q: string) => Promise<boolean> = askYesNo,
  log: (s: string) => void = console.log,
  autostart?: AutostartEnv,
): Promise<void> {
  await applyChange(t.claudeSettings, removeHooks, confirm, log);
  if (fs.existsSync(t.codexDir)) {
    await applyChange(path.join(t.codexDir, 'hooks.json'), removeHooks, confirm, log);
  } else {
    log(`Skipping Codex: ${t.codexDir} does not exist.`);
  }
  // Kept on purpose: a client that is still open may hold the old settings and would fail on every turn.
  const launcher = launcherPath();
  if (fs.existsSync(launcher)) {
    log(`The hook launcher stays at ${launcher}, for clients that still run with the old settings. It goes away with the data folder.`);
  }
  const file = autostart ? autostartFile(autostart) : null;
  if (!autostart || !file || !fs.existsSync(file)) return;
  log(`Start at login: ${file}`);
  if (!(await confirm('Remove start at login? (y/N) '))) {
    log('Kept start at login.');
    return;
  }
  await disableAutostart(autostart);
  log('Start at login removed.');
}
