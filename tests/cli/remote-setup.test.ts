import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { firewallCommand, firewallStatus, setRemote, WINDOWS_FIREWALL_NOTE } from '../../src/cli/remote-setup.js';

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'remote-setup-'));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('setRemote', () => {
  it('keeps unrelated keys', () => {
    const before = { port: 4317, hardGate: true, remote: { sessionDays: 7, certFile: 'C:/c.pem', keyFile: 'C:/k.pem', bindHost: '10.0.0.5' } };
    expect(setRemote(before, { hostnames: ['ws-01'] })).toEqual({
      port: 4317,
      hardGate: true,
      remote: { sessionDays: 7, certFile: 'C:/c.pem', keyFile: 'C:/k.pem', bindHost: '10.0.0.5', enabled: true, hostnames: ['ws-01'] },
    });
    expect(before.remote).not.toHaveProperty('enabled');
  });

  it('writes the port only when given', () => {
    expect((setRemote({}, { hostnames: ['a'], port: 4400 }) as any).remote.port).toBe(4400);
    expect((setRemote({}, { hostnames: ['a'] }) as any).remote).not.toHaveProperty('port');
  });

  it('starts from an empty block when remote is not an object', () => {
    expect((setRemote({ remote: 'x' }, { hostnames: ['a'] }) as any).remote).toEqual({ enabled: true, hostnames: ['a'] });
  });

  it('rejects empty or malformed host names and a clashing port', () => {
    expect(() => setRemote({}, { hostnames: [] })).toThrow(/hostnames/);
    expect(() => setRemote({}, { hostnames: ['https://x'] })).toThrow(/bare host name/);
    expect(() => setRemote({ port: 4318 }, { hostnames: ['a'] })).toThrow('remote.port must differ from port');
    expect(() => setRemote({ remote: { port: 4317 } }, { hostnames: ['a'] })).toThrow('remote.port must differ from port');
  });
});

describe('firewallCommand', () => {
  it('returns a command per platform', () => {
    expect(firewallCommand('windows', 4318)).toBe(
      'New-NetFirewallRule -DisplayName "Agent Console remote" -Direction Inbound -Protocol TCP -LocalPort 4318 -Action Allow',
    );
    expect(firewallCommand('linux', 4400)).toBe('sudo ufw allow 4400/tcp');
    expect(firewallCommand('wsl', 4318)).toBeNull();
    expect(firewallCommand('other', 4318)).toBeNull();
    expect(WINDOWS_FIREWALL_NOTE).toContain('Block rules');
  });
});

describe('firewallStatus', () => {
  const conf = (text: string | null) => {
    const f = path.join(tmp, 'ufw.conf');
    if (text !== null) fs.writeFileSync(f, text);
    return f;
  };

  it('reads ufw state from ufw.conf without running anything', async () => {
    const noExec = vi.fn();
    expect(await firewallStatus('linux', noExec, { ufwConf: conf(null) })).toBe('not-needed');
    expect(await firewallStatus('linux', noExec, { ufwConf: conf('# x\nENABLED=yes\n') })).toBe('ufw-active');
    expect(await firewallStatus('linux', noExec, { ufwConf: conf('ENABLED=no\n') })).toBe('not-needed');
    expect(await firewallStatus('linux', noExec, { ufwConf: conf('  ENABLED = "yes"  \r\n') })).toBe('ufw-active');
    expect(await firewallStatus('linux', noExec, { ufwConf: conf('ENABLED=yes\nENABLED=no\n') })).toBe('not-needed');
    expect(await firewallStatus('linux', noExec, { ufwConf: conf('LOGLEVEL=low\n') })).toBe('not-needed');
    expect(await firewallStatus('linux', noExec, { ufwConf: tmp })).toBe('unknown'); // a directory: EISDIR
    expect(noExec).not.toHaveBeenCalled();
  });

  it('maps the Windows check output', async () => {
    const exec = (code: number, stdout = '') => async () => ({ code, stdout, stderr: '' });
    expect(await firewallStatus('windows', exec(0, 'open\r\n'))).toBe('open');
    expect(await firewallStatus('windows', exec(0, 'needed\r\n'))).toBe('needed');
    expect(await firewallStatus('windows', exec(0, 'weird'))).toBe('unknown');
    expect(await firewallStatus('windows', exec(1))).toBe('unknown');
    expect(await firewallStatus('wsl', exec(0))).toBe('unknown');
    expect(await firewallStatus('other', exec(0))).toBe('unknown');
  });

  it('runs powershell.exe with a 15 s timeout on Windows', async () => {
    const exec = vi.fn(async () => ({ code: 0, stdout: 'open', stderr: '' }));
    await firewallStatus('windows', exec);
    expect(exec).toHaveBeenCalledWith('powershell.exe', expect.arrayContaining(['-NoProfile', '-Command']), { timeoutMs: 15000 });
  });
});
