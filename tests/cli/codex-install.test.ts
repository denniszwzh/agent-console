import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { autostartFile, enableAutostart, type AutostartEnv } from '../../src/cli/autostart.js';
import { defaultInstallEnv } from '../../src/cli/install.js';
import { CODEX_TRUST_NOTICE, codexHookCommands, makeCliConfirm, runInstall, runUninstall } from '../../src/cli/main.js';
import type { Exec } from '../../src/cli/platform.js';
import { addCodexHooks, assertRecognisable, removeHooks } from '../../src/cli/settings-merge.js';

const cmd = {
  Stop: { command: 'node "C:\\x\\agent-console\\dist\\hooks\\codex-stop.js"' },
  UserPromptSubmit: { command: 'node "C:\\x\\agent-console\\dist\\hooks\\codex-activity.js"' },
  Interrupt: { command: 'node "C:\\x\\agent-console\\dist\\hooks\\codex-activity.js"' },
};
let dir: string;
let claude: string;
let codexDir: string;
let hooksFile: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-cxi-'));
  claude = path.join(dir, 'claude', 'settings.json');
  codexDir = path.join(dir, 'codex');
  hooksFile = path.join(codexDir, 'hooks.json');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('codex hooks.json merge', () => {
  const other = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node other.js' }] }], PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node p.js' }] }] } };

  it('adds Stop, UserPromptSubmit and Interrupt (with a 3 s timeout) and keeps everything else', () => {
    const out = addCodexHooks(other, cmd) as { hooks: Record<string, unknown[]> };
    expect(Object.keys(out.hooks).sort()).toEqual(['Interrupt', 'PreToolUse', 'Stop', 'UserPromptSubmit']);
    expect(out.hooks.Stop).toHaveLength(2);
    expect(out.hooks.Stop[1]).toEqual({ hooks: [{ type: 'command', command: cmd.Stop.command }] });
    expect(out.hooks.UserPromptSubmit).toEqual([{ hooks: [{ type: 'command', command: cmd.UserPromptSubmit.command }] }]);
    expect(out.hooks.Interrupt).toEqual([{ hooks: [{ type: 'command', command: cmd.Interrupt.command, timeout: 3 }] }]);
    expect(out.hooks.PreToolUse).toEqual(other.hooks.PreToolUse);
  });

  it('upgrades a Stop-only install without duplicating the Stop hook', () => {
    const stopOnly = { hooks: { Stop: [{ hooks: [{ type: 'command', command: cmd.Stop.command }] }] } };
    const out = addCodexHooks(stopOnly, cmd) as { hooks: Record<string, unknown[]> };
    expect(out.hooks.Stop).toEqual(stopOnly.hooks.Stop);
    expect(out.hooks.UserPromptSubmit).toHaveLength(1);
    expect(out.hooks.Interrupt).toHaveLength(1);
  });

  it('is idempotent and removeHooks restores the original', () => {
    const once = addCodexHooks(other, cmd);
    expect(addCodexHooks(once, cmd)).toEqual(once);
    expect(removeHooks(once)).toEqual(other);
    expect(removeHooks(addCodexHooks({}, cmd))).toEqual({ hooks: {} });
  });

  it('refuses a non-object hooks value, and an unrecognisable command', () => {
    expect(() => addCodexHooks({ hooks: [] }, cmd)).toThrow(/not an object/);
    expect(() => assertRecognisable({ Stop: { command: 'node "C:\\elsewhere\\codex-stop.js"' } })).toThrow(/agent-console/);
  });

  it('builds a recognisable command from the real script path', () => {
    expect(() => assertRecognisable(codexHookCommands())).not.toThrow();
    expect(codexHookCommands().Stop.command).toMatch(/hooks[\\/]codex-stop\.js/);
    expect(codexHookCommands().UserPromptSubmit.command).toMatch(/hooks[\\/]codex-activity\.js/);
    expect(codexHookCommands().Interrupt).toEqual(codexHookCommands().UserPromptSubmit);
    expect(codexHookCommands().Stop.args).toBeUndefined();
  });
});

describe('runInstall / runUninstall (temp dirs only)', () => {
  const quiet = () => {};
  // No test may start the real `claude`.
  const installEnv = () => defaultInstallEnv({ exec: async () => ({ code: 1, stdout: '', stderr: '' }) });

  it('skips Codex with a note when its directory does not exist', async () => {
    const logs: string[] = [];
    await runInstall({ claudeSettings: claude, codexDir }, async () => true, (s) => logs.push(s), installEnv());
    expect(fs.existsSync(claude)).toBe(true);
    expect(fs.existsSync(codexDir)).toBe(false);
    expect(logs.some((l) => l.startsWith('Skipping Codex'))).toBe(true);
  });

  it('writes hooks.json after a separate confirmation, with backup and trust notice', async () => {
    fs.mkdirSync(codexDir, { recursive: true });
    const orig = { hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: 'node p.js' }] }] } };
    fs.writeFileSync(hooksFile, JSON.stringify(orig));
    const questions: string[] = [];
    const logs: string[] = [];
    await runInstall({ claudeSettings: claude, codexDir }, async (q) => (questions.push(q), true), (s) => logs.push(s), installEnv());
    expect(questions).toHaveLength(2); // Claude, then Codex
    const written = JSON.parse(fs.readFileSync(hooksFile, 'utf8'));
    expect(written).toEqual(addCodexHooks(orig, codexHookCommands()));
    expect(written.hooks.UserPromptSubmit[0].hooks[0].command).toContain('codex-activity.js');
    const backups = fs.readdirSync(codexDir).filter((f) => f.startsWith('hooks.json.agent-console-backup-'));
    expect(backups).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(path.join(codexDir, backups[0]), 'utf8'))).toEqual(orig);
    expect(logs).toContain(CODEX_TRUST_NOTICE);
    expect(CODEX_TRUST_NOTICE).toContain('/hooks');
  });

  it('prints the trust notice even when the hook is already installed (nothing to change)', async () => {
    fs.mkdirSync(codexDir, { recursive: true });
    await runInstall({ claudeSettings: claude, codexDir }, async () => true, () => {}, installEnv());
    const logs: string[] = [];
    await runInstall({ claudeSettings: claude, codexDir }, async () => true, (s) => logs.push(s), installEnv());
    expect(logs).toContain('Nothing to change.');
    expect(logs).toContain(CODEX_TRUST_NOTICE);
  });

  it('names the offending file in the hooks-shape error', async () => {
    fs.mkdirSync(codexDir, { recursive: true });
    fs.writeFileSync(hooksFile, JSON.stringify({ hooks: [] }));
    await expect(runInstall({ claudeSettings: claude, codexDir }, async () => true, () => {}, installEnv())).rejects.toThrow(/"hooks" in hooks.json/);
  });

  it('declining the Codex change leaves hooks.json untouched and prints no trust notice', async () => {
    fs.mkdirSync(codexDir, { recursive: true });
    const logs: string[] = [];
    let n = 0;
    await runInstall({ claudeSettings: claude, codexDir }, async () => ++n === 1, (s) => logs.push(s), installEnv());
    expect(fs.existsSync(hooksFile)).toBe(false);
    expect(logs).not.toContain(CODEX_TRUST_NOTICE);
  });

  it('uninstall removes our Codex hook and skips a missing directory', async () => {
    fs.mkdirSync(codexDir, { recursive: true });
    await runInstall({ claudeSettings: claude, codexDir }, async () => true, quiet, installEnv());
    await runUninstall({ claudeSettings: claude, codexDir }, async () => true, quiet);
    expect(JSON.parse(fs.readFileSync(hooksFile, 'utf8'))).toEqual({ hooks: {} });
    const logs: string[] = [];
    await runUninstall({ claudeSettings: claude, codexDir: path.join(dir, 'nope') }, async () => true, (s) => logs.push(s));
    expect(logs.some((l) => l.startsWith('Skipping Codex'))).toBe(true);
  });

  describe('start at login', () => {
    const exec: Exec = vi.fn(async () => ({ code: 0, stdout: '', stderr: '' }));
    const env = (): AutostartEnv => ({
      platform: 'linux',
      nodePath: '/usr/bin/node',
      mainJs: '/opt/agent-console/dist/cli/main.js',
      startupDir: path.join(dir, 'startup'),
      systemdUserDir: path.join(dir, 'systemd'),
      serviceEnv: { PATH: '/usr/bin' },
      exec,
    });

    it('uninstall also removes start-at-login after confirming', async () => {
      const a = env();
      await enableAutostart(a);
      const unit = autostartFile(a)!;
      expect(fs.existsSync(unit)).toBe(true);
      const questions: string[] = [];
      await runUninstall({ claudeSettings: claude, codexDir }, async (q) => (questions.push(q), true), quiet, a);
      expect(fs.existsSync(unit)).toBe(false);
      expect(questions.some((q) => /start at login/i.test(q))).toBe(true);
    });

    it('declining keeps start-at-login, and a missing Codex folder does not skip it', async () => {
      const a = env();
      await enableAutostart(a);
      await runUninstall({ claudeSettings: claude, codexDir: path.join(dir, 'nope') }, async (q) => !/start at login/i.test(q), quiet, a);
      expect(fs.existsSync(autostartFile(a)!)).toBe(true);
    });

    describe('confirmation without a terminal (makeCliConfirm)', () => {
      const neverAsk = async (): Promise<boolean> => {
        throw new Error('stdin must not be read');
      };

      it('uninstall without --yes and without a terminal asks nothing and removes nothing', async () => {
        const a = env();
        fs.mkdirSync(codexDir, { recursive: true });
        await runInstall({ claudeSettings: claude, codexDir }, async () => true, quiet, installEnv());
        await enableAutostart(a);
        const hooksBefore = fs.readFileSync(hooksFile, 'utf8');
        const claudeBefore = fs.readFileSync(claude, 'utf8');
        const logs: string[] = [];
        const c = makeCliConfirm({ yes: false, interactive: false }, neverAsk, (s) => logs.push(s));
        await runUninstall({ claudeSettings: claude, codexDir }, c.confirm, (s) => logs.push(s), a);
        expect(fs.readFileSync(hooksFile, 'utf8')).toBe(hooksBefore);
        expect(fs.readFileSync(claude, 'utf8')).toBe(claudeBefore);
        expect(fs.existsSync(autostartFile(a)!)).toBe(true);
        expect(c.skipped).toHaveLength(3);
        expect(logs.some((l) => /no terminal/.test(l))).toBe(true);
      });

      it('uninstall --yes without a terminal removes hooks and start at login without asking', async () => {
        const a = env();
        fs.mkdirSync(codexDir, { recursive: true });
        await runInstall({ claudeSettings: claude, codexDir }, async () => true, quiet, installEnv());
        await enableAutostart(a);
        const c = makeCliConfirm({ yes: true, interactive: false }, neverAsk, quiet);
        await runUninstall({ claudeSettings: claude, codexDir }, c.confirm, quiet, a);
        expect(JSON.parse(fs.readFileSync(hooksFile, 'utf8'))).toEqual({ hooks: {} });
        expect(fs.readFileSync(claude, 'utf8')).not.toContain('claude-stop.js');
        expect(fs.existsSync(autostartFile(a)!)).toBe(false);
        expect(c.skipped).toEqual([]);
      });

      it('with a terminal and no --yes it asks', async () => {
        const asked: string[] = [];
        const c = makeCliConfirm({ yes: false, interactive: true }, async (q) => (asked.push(q), true), quiet);
        expect(await c.confirm('Go? ')).toBe(true);
        expect(asked).toEqual(['Go? ']);
      });
    });

    it('does not ask when start-at-login is not set up', async () => {
      const questions: string[] = [];
      await runUninstall({ claudeSettings: claude, codexDir }, async (q) => (questions.push(q), true), quiet, env());
      expect(questions.some((q) => /start at login/i.test(q))).toBe(false);
    });
  });
});
