import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseCliArgs } from '../../src/cli/args.js';
import type { AutostartEnv } from '../../src/cli/autostart.js';
import type { Exec, HostnameCandidates, PlatformKind } from '../../src/cli/platform.js';
import { firewallCommand, WINDOWS_FIREWALL_NOTE } from '../../src/cli/remote-setup.js';
import { formatSummary, runSetup, type SetupDeps } from '../../src/cli/setup.js';

let tmp: string;
let targets: SetupDeps['targets'];
let configFile: string;
let certDir: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-setup-'));
  targets = { claudeSettings: path.join(tmp, 'claude', 'settings.json'), codexDir: path.join(tmp, 'codex') };
  configFile = path.join(tmp, 'data', 'config.json');
  certDir = path.join(tmp, 'data', 'tls');
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** Every file and folder under root, as sorted relative paths. */
function listAllFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, e.name);
      out.push(path.relative(root, full));
      if (e.isDirectory()) walk(full);
    }
  };
  walk(root);
  return out.sort();
}

/** Every file under root with its modification time. */
function listAllFilesWithMtime(root: string): Array<[string, number]> {
  return listAllFiles(root)
    .filter((rel) => fs.statSync(path.join(root, rel)).isFile())
    .map((rel) => [rel, fs.statSync(path.join(root, rel)).mtimeMs]);
}

/** Fake exec: systemctl succeeds; powershell.exe prints `powershellOut`. */
function fakeExec(powershellOut = ''): Exec {
  return vi.fn(async (cmd: string) => ({ code: 0, stdout: cmd === 'powershell.exe' ? powershellOut : '', stderr: '' }));
}

type Over = Partial<Omit<SetupDeps, 'platform'>> & { platform?: PlatformKind };

function deps(over: Over = {}) {
  const platform = over.platform ?? 'linux';
  const exec = over.exec ?? fakeExec();
  const autostart: AutostartEnv = {
    platform,
    nodePath: '/usr/bin/node',
    mainJs: '/opt/agent-console/dist/cli/main.js',
    startupDir: path.join(tmp, 'startup'),
    systemdUserDir: path.join(tmp, 'systemd'),
    serviceEnv: { PATH: '/usr/bin' },
    exec,
  };
  const d = {
    platform,
    exec,
    targets,
    configFile,
    certDir,
    isTty: false,
    prompter: { ask: vi.fn(async (_q: string, def?: string) => def ?? ''), askHidden: vi.fn(async () => '') },
    confirm: vi.fn(async () => true),
    log: () => {},
    authExists: () => false,
    setPassword: vi.fn(async () => false),
    detectHostnames: async (): Promise<HostnameCandidates> => ({ names: ['ws-01'], addresses: [] }),
    autostart,
    serverRunning: async () => false,
    ...over,
  };
  return d as typeof d & SetupDeps;
}

const readConfig = () => JSON.parse(fs.readFileSync(configFile, 'utf8'));

describe('runSetup', () => {
  it('non-interactive --yes --no-remote installs hooks only', async () => {
    const r = await runSetup(parseCliArgs(['setup', '--yes', '--no-remote']), deps({ isTty: false }));
    expect(fs.existsSync(targets.claudeSettings)).toBe(true);
    expect(fs.existsSync(configFile)).toBe(false);
    expect(r.errors).toEqual([]);
  });

  it('without a TTY and without --yes nothing is written and nothing is asked', async () => {
    const d = deps({ isTty: false });
    const r = await runSetup(parseCliArgs(['setup', '--remote', '--host', 'ws-01', '--autostart']), d);
    expect(d.confirm).not.toHaveBeenCalled();
    expect(d.prompter.ask).not.toHaveBeenCalled();
    expect(listAllFiles(tmp)).toEqual([]);
    expect(r.todo.some((t) => t.what.includes('no terminal to confirm in'))).toBe(true);
    // One entry per step that had a change to confirm.
    const skipped = r.todo.filter((t) => t.what.includes('no terminal to confirm in')).map((t) => t.what.split(' was not')[0]);
    expect(skipped).toEqual(['Hooks', 'Remote access', 'Start at login']);
    expect(r.todo.find((t) => t.what.startsWith('Hooks'))).toEqual({
      what: 'Hooks was not changed: no terminal to confirm in. Run setup in a terminal, or with --yes once the user agrees.',
      command: 'agent-console setup',
    });
  });

  it('--yes never asks for a password, even with a TTY', async () => {
    const d = deps({ isTty: true, authExists: () => false });
    const r = await runSetup(parseCliArgs(['setup', '--yes', '--remote', '--host', 'ws-01']), d);
    expect(d.setPassword).not.toHaveBeenCalled();
    expect(d.prompter.askHidden).not.toHaveBeenCalled();
    expect(d.confirm).not.toHaveBeenCalled();
    expect(r.todo).toContainEqual({ what: 'Set the remote password', command: 'agent-console set-password' });
  });

  it('asks for the password with a TTY and without --yes', async () => {
    const d = deps({ isTty: true, authExists: () => false, setPassword: vi.fn(async () => true) });
    const r = await runSetup(parseCliArgs(['setup', '--remote', '--host', 'ws-01', '--no-hooks', '--no-autostart']), d);
    expect(d.setPassword).toHaveBeenCalledWith(d.prompter, d.log);
    expect(r.todo.find((t) => t.command === 'agent-console set-password')).toBeUndefined();
  });

  it('writes the remote block and creates the certificate', async () => {
    const r = await runSetup(parseCliArgs(['setup', '--yes', '--remote', '--host', 'ws-01', '--remote-port', '4400']), deps());
    expect(readConfig().remote).toEqual({ enabled: true, hostnames: ['ws-01'], port: 4400 });
    expect(fs.existsSync(path.join(certDir, 'cert.pem'))).toBe(true);
    expect(r.todo).toContainEqual({ what: 'Make the client kit and copy it to each client', command: 'agent-console client-kit' });
    expect(r.todo.find((t) => t.what.startsWith('Restart agent-console'))).toBeUndefined();
  });

  it('asks to restart a running server when the certificate is new', async () => {
    const r = await runSetup(parseCliArgs(['setup', '--yes', '--remote', '--host', 'ws-01']), deps({ serverRunning: async () => true }));
    expect(r.todo).toContainEqual({ what: 'Restart agent-console so it uses the new certificate' });
  });

  it('declining the config change creates no certificate', async () => {
    const d = deps({ isTty: true, confirm: vi.fn(async () => false) });
    await runSetup(parseCliArgs(['setup', '--remote', '--host', 'ws-01', '--no-autostart', '--no-hooks']), d);
    expect(fs.existsSync(configFile)).toBe(false);
    expect(fs.existsSync(path.join(certDir, 'cert.pem'))).toBe(false);
  });

  it('asks whether to allow remote access and which host names to use when interactive', async () => {
    const d = deps({
      isTty: true,
      detectHostnames: async () => ({ names: ['ws-01.corp'], addresses: ['10.0.0.5'] }),
      prompter: { ask: vi.fn(async () => 'ws-01.corp, ws-01'), askHidden: vi.fn(async () => '') },
    });
    await runSetup(parseCliArgs(['setup', '--no-hooks', '--no-autostart']), d);
    expect(d.confirm).toHaveBeenCalledWith(expect.stringContaining('Allow other computers to connect? (y/N)'));
    expect(d.prompter.ask).toHaveBeenCalledWith('Host names (comma separated)', 'ws-01.corp, 10.0.0.5');
    expect(readConfig().remote.hostnames).toEqual(['ws-01.corp', 'ws-01']);
  });

  it('second run changes nothing', async () => {
    const a = parseCliArgs(['setup', '--yes', '--remote', '--host', 'ws-01', '--autostart']);
    await runSetup(a, deps());
    const snapshot = listAllFilesWithMtime(tmp);
    expect(snapshot.map(([f]) => f)).toContain(path.join('systemd', 'agent-console.service'));
    const r = await runSetup(a, deps());
    expect(listAllFilesWithMtime(tmp)).toEqual(snapshot); // no writes, no backups, same cert
    expect(r.todo.find((t) => t.command === 'agent-console client-kit')).toBeUndefined();
    expect(r.errors).toEqual([]);
  });

  it('second run with --remote and no --host keeps the host names', async () => {
    await runSetup(parseCliArgs(['setup', '--yes', '--remote', '--host', 'ws-01']), deps());
    const snapshot = listAllFilesWithMtime(tmp);
    const d = deps({ detectHostnames: async () => ({ names: ['other-name'], addresses: ['10.9.9.9'] }) });
    const r = await runSetup(parseCliArgs(['setup', '--yes', '--remote']), d);
    expect(listAllFilesWithMtime(tmp)).toEqual(snapshot);
    expect(r.done.some((s) => s.includes('already set up') && s.includes('https://ws-01:4318/'))).toBe(true);
  });

  it('the already-set-up path still reports a missing password', async () => {
    await runSetup(parseCliArgs(['setup', '--yes', '--remote', '--host', 'ws-01']), deps());
    const r = await runSetup(parseCliArgs(['setup', '--yes']), deps());
    expect(r.todo).toContainEqual({ what: 'Set the remote password', command: 'agent-console set-password' });
  });

  it('non-interactive detection uses names only, never addresses', async () => {
    const d = deps({ detectHostnames: async () => ({ names: ['ws-01.corp'], addresses: ['10.0.0.5'] }) });
    await runSetup(parseCliArgs(['setup', '--yes', '--remote']), d);
    expect(readConfig().remote.hostnames).toEqual(['ws-01.corp']);
    expect(d.prompter.ask).not.toHaveBeenCalled();
  });

  it('no host found and none given is an error, nothing written', async () => {
    const r = await runSetup(parseCliArgs(['setup', '--yes', '--remote']), deps({ detectHostnames: async () => ({ names: [], addresses: [] }) }));
    expect(r.errors[0]).toContain('--host');
    expect(fs.existsSync(configFile)).toBe(false);
  });

  it('a malformed config.json is reported in errors and remote access is skipped', async () => {
    fs.mkdirSync(path.dirname(configFile), { recursive: true });
    fs.writeFileSync(configFile, '{bad');
    const r = await runSetup(parseCliArgs(['setup', '--yes', '--remote', '--host', 'ws-01', '--no-hooks']), deps());
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toContain('config.json');
    expect(fs.readFileSync(configFile, 'utf8')).toBe('{bad');
    expect(fs.existsSync(certDir)).toBe(false);
  });

  it('a malformed settings.json is reported in errors, not thrown', async () => {
    fs.mkdirSync(path.dirname(targets.claudeSettings), { recursive: true });
    fs.writeFileSync(targets.claudeSettings, '{bad');
    const r = await runSetup(parseCliArgs(['setup', '--yes', '--no-remote', '--no-autostart']), deps());
    expect(r.errors).toHaveLength(1);
    expect(r.errors[0]).toMatch(/^Hooks: /);
    expect(fs.readFileSync(targets.claudeSettings, 'utf8')).toBe('{bad');
  });

  it('a hooks value that is not an object is reported in errors, not thrown', async () => {
    fs.mkdirSync(path.dirname(targets.claudeSettings), { recursive: true });
    fs.writeFileSync(targets.claudeSettings, JSON.stringify({ hooks: [] }));
    const r = await runSetup(parseCliArgs(['setup', '--yes', '--no-remote', '--no-autostart']), deps());
    expect(r.errors).toEqual([expect.stringContaining('"hooks" in settings.json is not an object')]);
  });

  it('asks to trust the Codex hooks once they are installed', async () => {
    fs.mkdirSync(targets.codexDir, { recursive: true });
    const r = await runSetup(parseCliArgs(['setup', '--yes', '--no-remote', '--no-autostart']), deps());
    expect(r.todo).toContainEqual({ what: 'Trust the hooks in Codex: open codex and run /hooks' });
  });

  it('lists each refused hook change under Action needed instead of reporting the hooks as installed', async () => {
    fs.mkdirSync(targets.codexDir, { recursive: true });
    const exec: Exec = vi.fn(async (cmd: string) => ({
      code: 0,
      stdout: cmd.endsWith('where.exe') ? 'C:\\b\\claude.exe\r\n' : '2.1.138 (Claude Code)',
      stderr: '',
    }));
    const args = parseCliArgs(['setup', '--yes', '--no-remote', '--no-autostart']);
    const r = await runSetup(args, deps({ platform: 'windows', exec }));
    expect(r.done).not.toContain('Hooks are installed');
    expect(r.todo).toContainEqual({ what: expect.stringContaining('Claude Code 2.1.138 is too old') });
    expect(r.errors).toEqual([]);
    expect(fs.existsSync(targets.claudeSettings)).toBe(false);
    expect(fs.existsSync(path.join(targets.codexDir, 'hooks.json'))).toBe(true);
  });

  it('lists the firewall command when the port needs opening', async () => {
    const logs: string[] = [];
    const d = deps({ platform: 'windows', exec: fakeExec('needed\n'), log: (s: string) => logs.push(s) });
    const r = await runSetup(parseCliArgs(['setup', '--yes', '--remote', '--host', 'ws-01', '--no-hooks', '--no-autostart']), d);
    expect(r.todo).toContainEqual({ what: 'Allow the port (run as administrator)', command: firewallCommand('windows', 4318)! });
    expect(logs).toContain(WINDOWS_FIREWALL_NOTE);
  });

  it('lists no firewall command when the rule is already there', async () => {
    const d = deps({ platform: 'windows', exec: fakeExec('open\n') });
    const r = await runSetup(parseCliArgs(['setup', '--yes', '--remote', '--host', 'ws-01', '--no-hooks', '--no-autostart']), d);
    expect(r.todo.find((t) => t.what.startsWith('Allow the port'))).toBeUndefined();
  });

  it('an existing remote.port equal to port is not reported as already set up', async () => {
    fs.mkdirSync(path.dirname(configFile), { recursive: true });
    const cfg = { port: 4400, remote: { enabled: true, hostnames: ['ws-01'], port: 4400 } };
    fs.writeFileSync(configFile, JSON.stringify(cfg));
    const r = await runSetup(parseCliArgs(['setup', '--yes', '--remote', '--no-hooks', '--no-autostart']), deps());
    expect(r.done.join('\n')).not.toContain('already set up');
    expect(r.errors).toEqual([expect.stringContaining('remote.port must differ from port')]);
    expect(readConfig()).toEqual(cfg);
  });

  it('on Linux without an active ufw it says no firewall change is usually needed', async () => {
    const logs: string[] = [];
    const ufwConf = path.join(tmp, 'ufw.conf');
    fs.writeFileSync(ufwConf, 'ENABLED=no\n');
    const d = deps({ platform: 'linux', ufwConf, log: (s: string) => logs.push(s) });
    const r = await runSetup(parseCliArgs(['setup', '--yes', '--remote', '--host', 'ws-01', '--no-hooks', '--no-autostart']), d);
    expect(logs.some((l) => l.startsWith('No firewall change is usually needed'))).toBe(true);
    expect(r.todo.find((t) => t.what.startsWith('Allow the port'))).toBeUndefined();
  });

  it('on Linux with ufw active it lists the sudo command under Action needed', async () => {
    const ufwConf = path.join(tmp, 'ufw.conf');
    fs.writeFileSync(ufwConf, 'ENABLED=yes\n');
    const r = await runSetup(parseCliArgs(['setup', '--yes', '--remote', '--host', 'ws-01', '--no-hooks', '--no-autostart']), deps({ platform: 'linux', ufwConf }));
    expect(r.todo).toContainEqual({ what: 'Allow the port (run with sudo)', command: 'sudo ufw allow 4318/tcp' });
  });

  it('a remote.port equal to port is reported, not written', async () => {
    fs.mkdirSync(path.dirname(configFile), { recursive: true });
    fs.writeFileSync(configFile, JSON.stringify({ port: 4400 }));
    const r = await runSetup(parseCliArgs(['setup', '--yes', '--remote', '--host', 'ws-01', '--remote-port', '4400', '--no-hooks']), deps());
    expect(r.errors).toEqual([expect.stringContaining('remote.port must differ from port')]);
    expect(readConfig()).toEqual({ port: 4400 });
    expect(fs.readdirSync(path.dirname(configFile))).toEqual(['config.json']);
  });

  it('WSL writes the config but explains remote access is not supported', async () => {
    const logs: string[] = [];
    const r = await runSetup(
      parseCliArgs(['setup', '--yes', '--remote', '--host', 'ws-01', '--no-hooks']),
      deps({ platform: 'wsl', log: (s: string) => logs.push(s) }),
    );
    expect(readConfig().remote.hostnames).toEqual(['ws-01']);
    expect(logs.some((l) => /not supported under WSL/.test(l))).toBe(true);
    expect(r.todo.find((t) => t.what.startsWith('Allow the port'))).toBeUndefined();
  });

  it('reports start at login as done when it is already installed', async () => {
    await runSetup(parseCliArgs(['setup', '--yes', '--no-remote', '--no-hooks', '--autostart']), deps());
    const d = deps({ isTty: true });
    const r = await runSetup(parseCliArgs(['setup', '--no-remote', '--no-hooks']), d);
    expect(d.confirm).not.toHaveBeenCalled();
    expect(r.done.some((s) => /start at login/i.test(s))).toBe(true);
  });

  it('a failed systemctl call is an error', async () => {
    const exec: Exec = vi.fn(async () => ({ code: 1, stdout: '', stderr: 'no user bus' }));
    const r = await runSetup(parseCliArgs(['setup', '--yes', '--no-remote', '--no-hooks', '--autostart']), deps({ exec }));
    expect(r.errors).toEqual([expect.stringContaining('no user bus')]);
  });

  it('skips start at login where it is not supported', async () => {
    const d = deps({ platform: 'wsl' });
    const r = await runSetup(parseCliArgs(['setup', '--yes', '--no-remote', '--no-hooks', '--autostart']), d);
    expect(r.errors).toEqual([]);
    expect(listAllFiles(tmp)).toEqual([]);
  });

  it('prints the step titles in order', async () => {
    const logs: string[] = [];
    await runSetup(parseCliArgs(['setup', '--yes', '--no-remote', '--no-hooks', '--no-autostart']), deps({ log: (s: string) => logs.push(s) }));
    expect(logs.filter((l) => /^\[\d\/4\]/.test(l))).toEqual(['[1/4] Hooks', '[2/4] Remote access', '[3/4] Start at login', '[4/4] Summary']);
  });
});

describe('formatSummary', () => {
  it('lists done items, actions with their commands, and errors', () => {
    const text = formatSummary({
      done: ['Hooks are installed'],
      todo: [{ what: 'Set the remote password', command: 'agent-console set-password' }, { what: 'Trust the hooks in Codex: open codex and run /hooks' }],
      errors: ['Remote access: bad'],
    });
    const lines = text.split('\n');
    expect(lines.indexOf('Done:')).toBeLessThan(lines.indexOf('Action needed:'));
    expect(lines.indexOf('Action needed:')).toBeLessThan(lines.indexOf('Errors:'));
    expect(text).toContain('Hooks are installed');
    expect(text).toContain('agent-console set-password');
    expect(text).toContain('Trust the hooks in Codex');
    expect(text).toContain('Remote access: bad');
  });

  it('leaves out empty sections', () => {
    const text = formatSummary({ done: ['x'], todo: [], errors: [] });
    expect(text).toContain('Done:');
    expect(text).not.toContain('Action needed:');
    expect(text).not.toContain('Errors:');
  });
});
