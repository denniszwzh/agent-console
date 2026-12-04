import { describe, expect, it } from 'vitest';
import {
  commandExists,
  detectHostnames,
  detectPlatform,
  hostnameCandidates,
  realExec,
  type Exec,
  type PlatformKind,
} from '../../src/cli/platform.js';

describe('detectPlatform', () => {
  it('detects WSL from /proc/version or WSL_DISTRO_NAME', () => {
    expect(detectPlatform({ platform: 'linux', procVersion: 'Linux 5.15 microsoft-standard-WSL2' })).toBe('wsl');
    expect(detectPlatform({ platform: 'linux', procVersion: 'Linux 6.8 generic', wslDistro: 'Ubuntu' })).toBe('wsl');
    expect(detectPlatform({ platform: 'linux', procVersion: 'Linux 6.8 generic' })).toBe('linux');
    expect(detectPlatform({ platform: 'win32' })).toBe('windows');
    expect(detectPlatform({ platform: 'darwin' })).toBe('other');
  });
});

describe('hostnameCandidates', () => {
  it('separates names from addresses; lower-cased and unique', () => {
    expect(hostnameCandidates({ fqdn: 'WS-01.corp.example', shortName: 'WS-01', interfaces: {
      Ethernet: [{ family: 'IPv4', address: '192.168.1.20', internal: false } as any],
    } })).toEqual({ names: ['ws-01.corp.example', 'ws-01'], addresses: ['192.168.1.20'] });
  });
  it('keeps "Local Area Connection" but drops loopback, link-local, IPv6 and Linux bridges', () => {
    expect(hostnameCandidates({ fqdn: null, shortName: 'box', interfaces: {
      lo: [{ family: 'IPv4', address: '127.0.0.1', internal: true } as any],
      'Local Area Connection': [{ family: 'IPv4', address: '10.1.2.3', internal: false } as any],
      docker0: [{ family: 'IPv4', address: '172.17.0.1', internal: false } as any],
      'br-1a2b': [{ family: 'IPv4', address: '172.18.0.1', internal: false } as any],
      eth0: [{ family: 'IPv4', address: '169.254.3.4', internal: false } as any, { family: 'IPv6', address: 'fe80::1', internal: false } as any],
    } })).toEqual({ names: ['box'], addresses: ['10.1.2.3'] });
  });
  it('does not repeat the short name when the FQDN equals it', () => {
    expect(hostnameCandidates({ fqdn: 'box', shortName: 'box', interfaces: {} }).names).toEqual(['box']);
  });
  it('omits localhost names', () => {
    expect(hostnameCandidates({ fqdn: 'localhost.localdomain', shortName: 'localhost', interfaces: {} }).names).toEqual([]);
  });
});

describe('realExec and commandExists', () => {
  const here: PlatformKind = process.platform === 'win32' ? 'windows' : 'linux';
  it('runs a real program and captures stdout and exit code', async () => {
    const r = await realExec(process.execPath, ['-e', 'console.log(1)']);
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe('1');
  });
  it('returns the exit code of a failing program', async () => {
    const r = await realExec(process.execPath, ['-e', 'process.exit(3)']);
    expect(r.code).toBe(3);
  });
  it('merges env into process.env', async () => {
    const r = await realExec(process.execPath, ['-e', 'console.log(process.env.AC_TEST_VAR)'], { env: { AC_TEST_VAR: 'x' } });
    expect(r.stdout.trim()).toBe('x');
  });
  it('does not throw for a missing executable', async () => {
    const r = await realExec('definitely-not-a-real-command-xyz', []);
    expect(r.code).not.toBe(0);
    expect(r.stderr).not.toBe('');
  });
  it('does not throw on timeout', async () => {
    const r = await realExec(process.execPath, ['-e', 'setTimeout(()=>{},10000)'], { timeoutMs: 200 });
    expect(r.code).not.toBe(0);
  });
  it('commandExists finds node and rejects a nonexistent name', async () => {
    expect(await commandExists('node', realExec, here)).toBe(true);
    expect(await commandExists('definitely-not-a-real-command-xyz', realExec, here)).toBe(false);
  });
});

describe('detectHostnames', () => {
  it('uses hostname -f on linux', async () => {
    const calls: string[][] = [];
    const exec: Exec = async (cmd, args) => {
      calls.push([cmd, ...args]);
      return { code: 0, stdout: 'Box.Example.Org\n', stderr: '' };
    };
    const r = await detectHostnames(exec, 'linux');
    expect(calls).toEqual([['hostname', '-f']]);
    expect(r.names).toContain('box.example.org');
  });
  it('treats a failing hostname -f as no FQDN', async () => {
    const exec: Exec = async () => ({ code: 1, stdout: '', stderr: 'nope' });
    const r = await detectHostnames(exec, 'linux');
    expect(r.names.every((n) => !n.includes('\n'))).toBe(true);
    expect(r.names.length).toBeLessThanOrEqual(1);
  });
});
