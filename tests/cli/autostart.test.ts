import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import {
  autostartFile,
  autostartState,
  defaultAutostartEnv,
  disableAutostart,
  enableAutostart,
  unitContent,
  type AutostartEnv,
} from '../../src/cli/autostart.js';
import { realExec, type CommandResult, type Exec } from '../../src/cli/platform.js';

// The real profile locations, for the one test that needs a working PowerShell/COM child process.
const realHome = os.userInfo().homedir;
const realAppData = path.join(realHome, 'AppData', 'Roaming');

const ok: Exec = async () => ({ code: 0, stdout: '', stderr: '' });

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-autostart-'));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function winEnv(dir: string, exec: Exec = ok): AutostartEnv {
  return {
    platform: 'windows',
    nodePath: 'C:\\node\\node.exe',
    mainJs: 'C:\\repo\\dist\\cli\\main.js',
    startupDir: dir,
    systemdUserDir: path.join(dir, 'unused'),
    serviceEnv: { PATH: 'C:\\bin' },
    exec: vi.fn(exec),
  };
}

function linuxEnv(
  dir: string,
  serviceEnv: AutostartEnv['serviceEnv'] = { PATH: '/usr/bin' },
  exec: Exec = ok,
): AutostartEnv {
  return {
    platform: 'linux',
    nodePath: '/usr/bin/node',
    mainJs: '/opt/agent-console/dist/cli/main.js',
    startupDir: path.join(dir, 'unused'),
    systemdUserDir: dir,
    serviceEnv,
    exec: vi.fn(exec),
  };
}

describe('autostart', () => {
  it('creates the Windows shortcut through environment variables', async () => {
    const env = winEnv(tmp);
    expect((await enableAutostart(env)).ok).toBe(true);
    const [cmd, args, opts] = (env.exec as Mock).mock.calls[0];
    expect(cmd).toBe('powershell.exe');
    expect(args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-Command']);
    expect(opts.env).toMatchObject({
      AC_LNK: path.join(tmp, 'Agent Console.lnk'),
      AC_NODE: env.nodePath,
      AC_ARGS: `"${env.mainJs}" --no-open`,
    });
    expect(opts.env.AC_DIR).toBe(path.resolve(path.dirname(env.mainJs), '..', '..'));
    expect(opts.timeoutMs).toBe(15000);
  });

  it('reports a failed PowerShell run on Windows', async () => {
    const env = winEnv(tmp, async () => ({ code: 1, stdout: '', stderr: 'COM failed' }));
    const r = await enableAutostart(env);
    expect(r.ok).toBe(false);
    expect(r.message).toContain('COM failed');
  });

  it('writes a systemd unit with PATH, restart delay and escaped percent signs', async () => {
    const env = linuxEnv(tmp, { PATH: '/home/u/.nvm/bin:/usr/bin', AGENT_CONSOLE_HOME: '/home/u/ac%1' });
    const r = await enableAutostart(env);
    expect(r.ok).toBe(true);
    expect(r.message).toContain('loginctl enable-linger');
    const unit = fs.readFileSync(path.join(tmp, 'agent-console.service'), 'utf8');
    expect(unit).toMatch(/ExecStart=.*--no-open/);
    expect(unit).toContain('Environment="PATH=/home/u/.nvm/bin:/usr/bin"');
    expect(unit).toContain('Environment="AGENT_CONSOLE_HOME=/home/u/ac%%1"');
    expect(unit).not.toContain('CODEX_HOME');
    expect(unit).toContain('RestartSec=5');
    expect(env.exec).toHaveBeenCalledWith('systemctl', ['--user', 'daemon-reload'], expect.anything());
    expect(env.exec).toHaveBeenCalledWith('systemctl', ['--user', 'enable', '--now', 'agent-console.service'], expect.anything());
    expect(fs.readdirSync(tmp)).toEqual(['agent-console.service']);
  });

  it('creates the systemd user directory when missing', async () => {
    const dir = path.join(tmp, 'a', 'b');
    const env = linuxEnv(dir);
    expect((await enableAutostart(env)).ok).toBe(true);
    expect(fs.existsSync(path.join(dir, 'agent-console.service'))).toBe(true);
  });

  it('reports a failed systemctl without throwing', async () => {
    const env = linuxEnv(tmp, undefined, async () => ({ code: 1, stdout: '', stderr: 'Failed to connect to bus' }));
    const r = await enableAutostart(env);
    expect(r.ok).toBe(false);
    expect(r.message).toContain('Failed to connect to bus');
  });

  it('WSL is not supported and runs nothing', async () => {
    const env = { ...linuxEnv(tmp), platform: 'wsl' as const };
    expect(autostartFile(env)).toBeNull();
    const r = await enableAutostart(env);
    expect(r.ok).toBe(false);
    expect(r.message).toBe('Start at login is not supported on wsl.');
    expect(env.exec).not.toHaveBeenCalled();
    expect(await autostartState(env)).toBe('absent');
  });

  it('state: absent, installed, outdated (other node path), PATH change is not outdated', async () => {
    const env = linuxEnv(tmp);
    expect(await autostartState(env)).toBe('absent');
    await enableAutostart(env);
    expect(await autostartState(env)).toBe('installed');
    expect(await autostartState({ ...env, serviceEnv: { PATH: '/other' } })).toBe('installed');
    expect(await autostartState({ ...env, nodePath: '/opt/node/bin/node' })).toBe('outdated');
  });

  it('Windows state asks PowerShell to compare target and arguments', async () => {
    const reply = (stdout: string, code = 0) => async (): Promise<CommandResult> => ({ code, stdout, stderr: '' });
    const base = winEnv(tmp);
    fs.writeFileSync(path.join(tmp, 'Agent Console.lnk'), 'x');
    const good = { ...base, exec: vi.fn(reply('True\r\n')) };
    expect(await autostartState(good)).toBe('installed');
    const [, args, opts] = (good.exec as Mock).mock.calls[0];
    expect(args.join(' ')).toMatch(/^[\x20-\x7e]+$/);
    expect(opts.env).toEqual({
      AC_LNK: path.join(tmp, 'Agent Console.lnk'),
      AC_NODE: base.nodePath,
      AC_ARGS: `"${base.mainJs}" --no-open`,
    });
    expect(await autostartState({ ...base, exec: vi.fn(reply('False\r\n')) })).toBe('outdated');
    expect(await autostartState({ ...base, exec: vi.fn(reply('', 1)) })).toBe('outdated');
  });

  it('disable removes the file and reports whether there was one', async () => {
    const env = linuxEnv(tmp);
    expect(await disableAutostart(env)).toBe(false);
    await enableAutostart(env);
    expect(await disableAutostart(env)).toBe(true);
    expect(fs.existsSync(path.join(tmp, 'agent-console.service'))).toBe(false);
    expect(env.exec).toHaveBeenCalledWith('systemctl', ['--user', 'disable', '--now', 'agent-console.service'], expect.anything());
  });

  it('disable deletes the Windows shortcut without running anything', async () => {
    const env = winEnv(tmp);
    fs.writeFileSync(path.join(tmp, 'Agent Console.lnk'), 'x');
    expect(await disableAutostart(env)).toBe(true);
    expect(env.exec).not.toHaveBeenCalled();
  });

  it('unit content leaves other fields out when unset and escapes ExecStart', () => {
    const env = { ...linuxEnv(tmp), mainJs: '/opt/100%/main.js' };
    expect(unitContent(env)).toContain('ExecStart="/usr/bin/node" "/opt/100%%/main.js" --no-open');
  });

  it('unit content escapes backslash, quote, dollar and percent inside double quotes', () => {
    const env = { ...linuxEnv(tmp), mainJs: '/opt/a"b\\c$d%e/main.js', serviceEnv: { PATH: '/x$y:/usr/bin', AGENT_CONSOLE_HOME: '/h/"q"' } };
    const unit = unitContent(env);
    expect(unit).toContain('ExecStart="/usr/bin/node" "/opt/a\\"b\\\\c$$d%%e/main.js" --no-open');
    expect(unit).toContain('Environment="PATH=/x$$y:/usr/bin"');
    expect(unit).toContain('Environment="AGENT_CONSOLE_HOME=/h/\\"q\\""');
  });

  it('defaults come from the process environment', () => {
    const env = defaultAutostartEnv(ok, 'linux');
    expect(env.nodePath).toBe(process.execPath);
    expect(path.basename(env.mainJs)).toBe('main.js');
    expect(env.systemdUserDir).toBe(path.join(process.env.XDG_CONFIG_HOME!, 'systemd', 'user'));
    expect(env.startupDir).toBe(path.join(process.env.APPDATA!, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'));
    expect(env.serviceEnv.AGENT_CONSOLE_HOME).toBe(process.env.AGENT_CONSOLE_HOME);
  });

  it.skipIf(process.platform !== 'win32')('real shortcut in a folder with a non-ASCII name', async () => {
    const dir = path.join(tmp, '張三 Startup');
    fs.mkdirSync(dir);
    const realExecWithHome: Exec = (cmd, args, opts) =>
      realExec(cmd, args, { ...opts, env: { USERPROFILE: realHome, APPDATA: realAppData, ...opts?.env } });
    // The shortcut target is non-ASCII too: a copy of node under the same folder.
    const nodePath = path.join(dir, 'node.exe');
    fs.copyFileSync(process.execPath, nodePath);
    const env = { ...defaultAutostartEnv(realExecWithHome, 'windows'), startupDir: dir, nodePath };
    expect((await enableAutostart(env)).ok).toBe(true);
    expect(await autostartState(env)).toBe('installed');
    expect(await disableAutostart(env)).toBe(true);
  });
});
