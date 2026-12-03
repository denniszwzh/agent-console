import { describe, expect, it } from 'vitest';
import { parseCliArgs, UsageError } from '../../src/cli/args.js';

describe('parseCliArgs', () => {
  it('no arguments starts the server and opens the browser', () => {
    expect(parseCliArgs([])).toMatchObject({ command: 'start', open: true });
  });
  it('--no-open without a command starts without the browser', () => {
    expect(parseCliArgs(['--no-open'])).toMatchObject({ command: 'start', open: false });
  });
  it('setup flags', () => {
    expect(parseCliArgs(['setup', '--yes', '--remote', '--host', 'ws-01.corp', '--host', '10.0.0.5', '--remote-port', '4400', '--no-autostart', '--no-hooks']))
      .toMatchObject({ command: 'setup', yes: true, hooks: false, remote: true, hosts: ['ws-01.corp', '10.0.0.5'], remotePort: 4400, autostart: false });
  });
  it('remote and autostart stay undefined when not given', () => {
    const a = parseCliArgs(['setup']);
    expect(a.remote).toBeUndefined();
    expect(a.autostart).toBeUndefined();
    expect(a.hooks).toBe(true);
  });
  it('doctor --json and client-kit --out', () => {
    expect(parseCliArgs(['doctor', '--json'])).toMatchObject({ command: 'doctor', json: true });
    expect(parseCliArgs(['client-kit', '--out', 'C:/kit'])).toMatchObject({ command: 'client-kit', out: 'C:/kit' });
  });
  it('rejects unknown commands, unknown flags, bad ports, extra positionals and contradicting pairs', () => {
    for (const bad of [['frobnicate'], ['setup', '--bogus'], ['setup', '--remote-port', '0'], ['setup', '--remote-port', 'x'],
      ['setup', '--remote-port', '70000'], ['setup', 'doctor'],
      ['setup', '--remote', '--no-remote'], ['setup', '--autostart', '--no-autostart']]) {
      expect(() => parseCliArgs(bad)).toThrow(UsageError);
    }
  });
  it('--help and -h', () => {
    expect(parseCliArgs(['--help']).command).toBe('help');
    expect(parseCliArgs(['-h']).command).toBe('help');
    expect(parseCliArgs(['setup', '-h']).command).toBe('help');
  });
  it('keeps the existing commands', () => {
    for (const c of ['install', 'uninstall', 'set-password', 'logout-all']) expect(parseCliArgs([c]).command).toBe(c);
  });
});
