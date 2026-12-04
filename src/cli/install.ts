import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { autostartFile, disableAutostart, type AutostartEnv } from './autostart.js';
import { askYesNo } from './prompt.js';
import { addCodexHooks, addHooks, assertRecognisable, HOOK_MARKER, HooksShapeError, removeHooks } from './settings-merge.js';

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
    log('Nothing to change.');
    return false;
  }
  log(`File: ${settingsPath}\n--- ${view.label} (before)\n${b}\n+++ ${view.label} (after)\n${a}`);
  if (!(await confirm('Apply? (y/N) '))) {
    log('Aborted. No changes written.');
    return false;
  }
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

export function hookCommands(): { Stop: string; UserPromptSubmit: string } {
  const p = (name: string) => fileURLToPath(new URL(`../hooks/${name}`, import.meta.url));
  return {
    Stop: `node "${p('claude-stop.js')}" ${HOOK_MARKER}`,
    UserPromptSubmit: `node "${p('claude-prompt.js')}" ${HOOK_MARKER}`,
  };
}

export function codexHookCommands(): { Stop: string; UserPromptSubmit: string; Interrupt: string } {
  const p = (name: string) => `node "${fileURLToPath(new URL(`../hooks/${name}`, import.meta.url))}" ${HOOK_MARKER}`;
  return { Stop: p('codex-stop.js'), UserPromptSubmit: p('codex-activity.js'), Interrupt: p('codex-activity.js') };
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

/** Claude first, then Codex; each change is confirmed separately. Codex is skipped when its directory is missing. */
export async function runInstall(
  t: InstallTargets,
  confirm: (q: string) => Promise<boolean> = askYesNo,
  log: (s: string) => void = console.log,
): Promise<void> {
  const cmds = hookCommands();
  const codexCmds = codexHookCommands();
  assertRecognisable(cmds);
  assertRecognisable(codexCmds);
  await applyChange(t.claudeSettings, (s) => addHooks(s, cmds), confirm, log);
  if (!fs.existsSync(t.codexDir)) {
    log(`Skipping Codex: ${t.codexDir} does not exist.`);
    return;
  }
  const hooksFile = path.join(t.codexDir, 'hooks.json');
  await applyChange(hooksFile, (s) => addCodexHooks(s, codexCmds), confirm, log);
  // Remind whenever our hook is present, also when it was already installed.
  if (JSON.stringify(readSettings(hooksFile)).includes('codex-stop.js')) log(CODEX_TRUST_NOTICE);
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
