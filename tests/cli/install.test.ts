import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyChange, hookCommands, runInstall, runUninstall } from '../../src/cli/main.js';
import type { InstallEnv } from '../../src/cli/install.js';
import { addHooks, removeHooks } from '../../src/cli/settings-merge.js';
import { ensureLauncher, launcherPath } from '../../src/server/hook-launcher.js';

const cmds = {
  Stop: { command: 'node "C:\\x\\agent-console\\dist\\hooks\\claude-stop.js"' },
  UserPromptSubmit: { command: 'node "C:\\x\\agent-console\\dist\\hooks\\claude-prompt.js"' },
};
let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-cli-'));
  file = path.join(dir, 'settings.json');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const quiet = () => {};
const orig = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node p.js' }] }] } };

describe('applyChange (temp settings file only)', () => {
  it('aborts without writing when not confirmed', async () => {
    fs.writeFileSync(file, JSON.stringify(orig));
    const changed = await applyChange(file, (s) => addHooks(s, cmds), async () => false, quiet);
    expect(changed).toBe(false);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(orig);
    expect(fs.readdirSync(dir)).toEqual(['settings.json']);
  });

  it('a custom view labels the diff and ignores changes outside it', async () => {
    fs.writeFileSync(file, JSON.stringify({ a: 1 }));
    const view = { label: 'remote', select: (s: object) => (s as { remote?: unknown }).remote ?? {} };
    const lines: string[] = [];
    const log = (l: string) => lines.push(l);
    expect(await applyChange(file, (s) => ({ ...s, remote: { enabled: true } }), async () => false, log, view)).toBe(false);
    expect(lines.join('\n')).toContain('--- remote (before)');
    expect(lines.join('\n')).toContain('+++ remote (after)');
    lines.length = 0;
    expect(await applyChange(file, (s) => ({ ...s, other: 2 }), async () => true, log, view)).toBe(false);
    expect(lines).toEqual(['Nothing to change.']);
  });

  it('writes a backup then the new file; uninstall restores', async () => {
    fs.writeFileSync(file, JSON.stringify(orig));
    expect(await applyChange(file, (s) => addHooks(s, cmds), async () => true, quiet)).toBe(true);
    const backups = fs.readdirSync(dir).filter((f) => f.startsWith('settings.json.agent-console-backup-'));
    expect(backups).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(path.join(dir, backups[0]), 'utf8'))).toEqual(orig);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(addHooks(orig, cmds));
    await applyChange(file, removeHooks, async () => true, quiet);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(orig);
  });

  it('refuses a non-object hooks value without writing', async () => {
    fs.writeFileSync(file, JSON.stringify({ hooks: [] }));
    await expect(applyChange(file, (s) => addHooks(s, cmds), async () => true, quiet)).rejects.toThrow(/not an object/);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ hooks: [] });
    expect(fs.readdirSync(dir)).toEqual(['settings.json']);
  });

  it('leaves no temp file behind', async () => {
    await applyChange(file, (s) => addHooks(s, cmds), async () => true, quiet);
    expect(fs.readdirSync(dir)).toEqual(['settings.json']);
  });

  it('treats a missing file as {}', async () => {
    await applyChange(file, (s) => addHooks(s, cmds), async () => true, quiet);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(addHooks({}, cmds));
  });
});

describe('runInstall / runUninstall and the hook launcher (temp dirs only)', () => {
  const windows = process.platform === 'win32';
  let data: string;
  let launcher: string;
  const targets = () => ({ claudeSettings: file, codexDir: path.join(dir, 'no-codex') });
  beforeEach(() => {
    data = path.join(dir, 'data');
    launcher = launcherPath(data);
  });
  afterEach(() => vi.unstubAllEnvs());

  function env(over: Partial<InstallEnv> = {}): InstallEnv {
    return { windows, dataDir: data, ensureLauncher: () => ensureLauncher({ dir: data }), ...over };
  }

  it('writes the launcher after the confirmation and before the settings', async () => {
    const seen: string[] = [];
    const e = env({
      ensureLauncher: () => {
        seen.push(fs.existsSync(file) ? 'launcher after settings' : 'launcher');
        return ensureLauncher({ dir: data });
      },
    });
    await runInstall(targets(), async () => (seen.push('confirm'), true), quiet, e);
    expect(seen).toEqual(['confirm', 'launcher']);
    expect(fs.existsSync(launcher)).toBe(true);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(addHooks({}, hookCommands(e)));
  });

  it('writes neither when not confirmed', async () => {
    await runInstall(targets(), async () => false, quiet, env());
    expect(fs.existsSync(file)).toBe(false);
    expect(fs.existsSync(data)).toBe(false);
  });

  it('restores a missing launcher when the settings need no change', async () => {
    await runInstall(targets(), async () => true, quiet, env());
    fs.rmSync(launcher);
    const logs: string[] = [];
    await runInstall(targets(), async () => true, (s) => logs.push(s), env());
    expect(logs).toContain('Nothing to change.');
    expect(fs.existsSync(launcher)).toBe(true);
  });

  it('leaves the settings alone when the launcher cannot be written', async () => {
    fs.writeFileSync(file, JSON.stringify(orig));
    const e = env({ ensureLauncher: () => ({ status: 'failed', path: launcher, reason: 'denied' }) });
    await expect(runInstall(targets(), async () => true, quiet, e)).rejects.toThrow(
      new Error(`The hook launcher could not be written (${launcher}): denied`),
    );
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(orig);
    expect(fs.readdirSync(dir)).toEqual(['settings.json']);
  });

  it('uninstall keeps the launcher and says so', async () => {
    vi.stubEnv('AGENT_CONSOLE_HOME', data);
    const note = `The hook launcher stays at ${launcher}, for clients that still run with the old settings. It goes away with the data folder.`;
    const logs: string[] = [];
    await runUninstall(targets(), async () => true, (s) => logs.push(s));
    expect(logs.join('\n')).not.toContain('hook launcher');
    await runInstall(targets(), async () => true, quiet, env());
    await runUninstall(targets(), async () => true, (s) => logs.push(s));
    expect(fs.existsSync(launcher)).toBe(true);
    expect(logs).toContain(note);
  });
});
