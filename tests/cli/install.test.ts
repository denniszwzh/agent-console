import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyChange, hookCommands, runInstall, runInstallCommand, runUninstall } from '../../src/cli/main.js';
import type { Exec } from '../../src/cli/platform.js';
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
/** No test may start the real `claude`: `where` finds nothing unless a test says otherwise. */
const noClaude: Exec = async () => ({ code: 1, stdout: '', stderr: '' });
const claudeVersion = (version: string): Exec => async (cmd) => ({
  code: 0,
  stdout: cmd.endsWith('where.exe') ? 'C:\\b\\claude.exe\r\n' : version,
  stderr: '',
});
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
    return { windows, dataDir: data, ensureLauncher: () => ensureLauncher({ dir: data }), exec: noClaude, ...over };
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

  it('leaves hooks.json byte for byte when only Codex needs a change and the launcher fails', async () => {
    const codexDir = path.join(dir, 'codex');
    const hooksFile = path.join(codexDir, 'hooks.json');
    const before = '{"hooks":{}}  \r\n';
    fs.mkdirSync(codexDir);
    fs.writeFileSync(hooksFile, before);
    const t = { claudeSettings: file, codexDir };
    await runInstall({ ...t, codexDir: path.join(dir, 'no-codex') }, async () => true, quiet, env());
    let calls = 0;
    const e = env({
      // The first call belongs to the Claude step, which has nothing to change.
      ensureLauncher: () => (++calls === 1 ? ensureLauncher({ dir: data }) : { status: 'failed', path: launcher, reason: 'denied' }),
    });
    await expect(runInstall(t, async () => true, quiet, e)).rejects.toThrow(/could not be written/);
    expect(calls).toBe(2);
    expect(fs.readFileSync(hooksFile, 'utf8')).toBe(before);
    expect(fs.readdirSync(codexDir)).toEqual(['hooks.json']);
  });

  describe('refusals', () => {
    let t: { claudeSettings: string; codexDir: string };
    let hooksFile: string;
    beforeEach(() => {
      t = { claudeSettings: file, codexDir: path.join(dir, 'codex') };
      hooksFile = path.join(t.codexDir, 'hooks.json');
      fs.mkdirSync(t.codexDir);
      fs.writeFileSync(file, JSON.stringify(orig));
    });

    it('a path Windows shells cannot pass on: nothing is written', async () => {
      const bad = path.join(dir, 'a^b');
      const logs: string[] = [];
      const confirm = vi.fn(async () => true);
      const ensure = vi.fn(() => ensureLauncher({ dir: bad }));
      const exec = vi.fn(noClaude);
      const e = env({ windows: true, dataDir: bad, ensureLauncher: ensure, exec });
      const refused = await runInstall(t, confirm, (s) => logs.push(s), e);
      expect(refused.map((r) => r.agent)).toEqual(['claude', 'codex']);
      expect(refused[0].reason).toBe(
        `Hooks were not changed: the path ${launcherPath(bad, true)} contains characters that Windows shells cannot pass on (^). Move the folder, or set AGENT_CONSOLE_HOME to another one.`,
      );
      expect(refused[1].reason).toBe(refused[0].reason);
      expect(logs).toEqual([refused[0].reason]);
      expect(confirm).not.toHaveBeenCalled();
      expect(ensure).not.toHaveBeenCalled();
      expect(exec).not.toHaveBeenCalled();
      expect(fs.readdirSync(dir).sort()).toEqual(['codex', 'settings.json']);
      expect(fs.readdirSync(t.codexDir)).toEqual([]);
      expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(orig);
    });

    it.each([
      [
        '2.1.138 (Claude Code)',
        'Claude hooks were not changed: Claude Code 2.1.138 is too old; update it to 2.1.139 or newer, then run agent-console install again.',
      ],
      [
        'garbage',
        'Claude hooks were not changed: the Claude Code version could not be read; check that "claude --version" works, then run agent-console install again.',
      ],
    ])('claude printing %s: Claude settings stay, Codex goes on', async (printed, reason) => {
      const logs: string[] = [];
      const e = env({ windows: true, exec: claudeVersion(printed) });
      const refused = await runInstall(t, async () => true, (s) => logs.push(s), e);
      expect(refused).toEqual([{ agent: 'claude', reason }]);
      expect(logs).toContain(refused[0].reason);
      expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(orig);
      expect(fs.readFileSync(hooksFile, 'utf8')).toContain('codex-stop.js');
    });

    it('a new enough claude: both are installed', async () => {
      const e = env({ windows: true, exec: claudeVersion('2.1.139 (Claude Code)') });
      expect(await runInstall(t, async () => true, quiet, e)).toEqual([]);
      expect(fs.readFileSync(file, 'utf8')).toContain('claude-stop.js');
    });

    it('no claude on PATH: installs and names the version it needs', async () => {
      const logs: string[] = [];
      expect(await runInstall(t, async () => true, (s) => logs.push(s), env({ windows: true }))).toEqual([]);
      expect(logs).toContain('Claude Code was not found on PATH; its hooks need version 2.1.139 or newer.');
      expect(fs.readFileSync(file, 'utf8')).toContain('claude-stop.js');
    });

    it('does not ask for the version on other systems', async () => {
      const exec = vi.fn(noClaude);
      expect(await runInstall(t, async () => true, quiet, env({ windows: false, exec }))).toEqual([]);
      expect(exec).not.toHaveBeenCalled();
    });

    it('the install command exits with 1 when something was refused', async () => {
      const old = env({ windows: true, exec: claudeVersion('2.1.0') });
      expect(await runInstallCommand(async () => true, t, quiet, old)).toBe(1);
      expect(await runInstallCommand(async () => true, t, quiet, env())).toBe(0);
    });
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
