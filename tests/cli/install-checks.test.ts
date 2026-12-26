import { afterEach, describe, expect, it, vi } from 'vitest';
import { claudeHookProblem, claudeOnPath, hookPathProblem } from '../../src/cli/install-checks.js';
import type { CommandResult, Exec } from '../../src/cli/platform.js';

const script = (folder: string) => `C:\\${folder}\\dist\\hooks\\claude-stop.js`;

describe('hookPathProblem', () => {
  it.each(['^', '%', '$', '`', '“', '”', '„'])('refuses %s anywhere on Windows', (c) => {
    for (const folder of [`a${c}b`, `a ${c} b`]) {
      expect(hookPathProblem([script(folder)], true)).toContain(`cannot pass on (${c})`);
    }
  });

  it.each(['&', '(', ')', ';', ',', '='])('refuses %s only in a path without whitespace', (c) => {
    expect(hookPathProblem([script(`a${c}b`)], true)).toContain(`cannot pass on (${c})`);
    expect(hookPathProblem([script(`a ${c} b`)], true)).toBeNull();
  });

  it("accepts an apostrophe and non-Latin names", () => {
    expect(hookPathProblem([script("O'Neil"), script('工具')], true)).toBeNull();
  });

  it('counts only space and tab as whitespace, as Windows argument quoting does', () => {
    for (const c of ['\u3000', '\u00a0']) expect(hookPathProblem([script(`a${c}&b`)], true)).toContain('(&)');
    expect(hookPathProblem([script('a\t&b')], true)).toBeNull();
  });

  it('checks nothing on other systems', () => {
    expect(hookPathProblem(['/opt/a^%$`b/claude-stop.js'], false)).toBeNull();
  });

  it('suggests moving the install folder, or the data folder for the launcher', () => {
    expect(hookPathProblem([script('a%b^c')], true)).toBe(
      `Hooks were not changed: the path ${script('a%b^c')} contains characters that Windows shells cannot pass on (% ^). Move the Agent Console folder.`,
    );
    const launcher = 'C:\\d$\\bin\\hook.cmd';
    expect(hookPathProblem([launcher, script('ok')], true)).toBe(
      `Hooks were not changed: the path ${launcher} contains characters that Windows shells cannot pass on ($). Move the folder, or set AGENT_CONSOLE_HOME to another one.`,
    );
  });
});

const result = (stdout: string, code: number | null = 0): CommandResult => ({ code, stdout, stderr: '' });

afterEach(() => vi.unstubAllEnvs());

const isWhere = (cmd: string) => cmd.endsWith('where.exe');

/** `where` prints `found`; anything else answers with `version`. */
const fake = (found: CommandResult, version: CommandResult = result('2.1.200 (Claude Code)\r\n')) =>
  vi.fn<Exec>(async (cmd) => (isWhere(cmd) ? found : version));

describe('claudeOnPath', () => {
  it('looks on PATH only and runs an .exe directly', async () => {
    vi.stubEnv('SystemRoot', 'D:\\Win');
    const exec = fake(result('C:\\n\\claude\r\nC:\\b\\claude.EXE\r\nC:\\n\\claude.cmd\r\n'));
    expect(await claudeOnPath(exec)).toEqual({ status: 'ok', version: '2.1.200' });
    expect(exec.mock.calls[0].slice(0, 2)).toEqual(['D:\\Win\\System32\\where.exe', ['$PATH:claude']]);
    expect(exec.mock.calls[1]).toEqual(['C:\\b\\claude.EXE', ['--version'], { timeoutMs: 10000 }]);
  });

  it('runs a .cmd through cmd.exe without searching the current folder', async () => {
    vi.stubEnv('SystemRoot', '');
    const exec = fake(result('C:\\n\\claude\r\nC:\\n\\claude.cmd\r\nC:\\b\\claude.exe\r\n'));
    expect(await claudeOnPath(exec)).toEqual({ status: 'ok', version: '2.1.200' });
    expect(exec.mock.calls[1]).toEqual([
      'C:\\Windows\\System32\\cmd.exe',
      ['/d', '/c', 'claude', '--version'],
      { timeoutMs: 10000, env: { NoDefaultCurrentDirectoryInExePath: '1' } },
    ]);
  });

  // Non-ASCII comes out as other bytes; characters outside the console code page come out as `?`.
  it.each(['\uFFFDi\uFFFDT', 'a??'])('runs an .exe through cmd.exe when where garbled its path (%s)', async (name) => {
    vi.stubEnv('SystemRoot', 'C:\\Windows');
    const exec = fake(result(`C:\\Users\\${name}\\claude.exe\r\n`));
    expect(await claudeOnPath(exec)).toEqual({ status: 'ok', version: '2.1.200' });
    expect(exec.mock.calls[1].slice(0, 2)).toEqual(['C:\\Windows\\System32\\cmd.exe', ['/d', '/c', 'claude', '--version']]);
  });

  it('is unreadable when where timed out or could not start', async () => {
    const exec = fake(result('', null));
    expect(await claudeOnPath(exec)).toEqual({ status: 'unreadable' });
    expect(exec).toHaveBeenCalledTimes(1);
  });

  it('is absent when where finds nothing', async () => {
    const exec = fake(result('', 1));
    expect(await claudeOnPath(exec)).toEqual({ status: 'absent' });
    expect(exec).toHaveBeenCalledTimes(1);
  });

  it('is unreadable without a version, after a failed run, or without a program to run', async () => {
    const found = result('C:\\b\\claude.exe\r\n');
    expect(await claudeOnPath(fake(found, result('garbage')))).toEqual({ status: 'unreadable' });
    expect(await claudeOnPath(fake(found, result('2.1.200', null)))).toEqual({ status: 'unreadable' });
    const exec = fake(result('C:\\n\\claude\r\n'));
    expect(await claudeOnPath(exec)).toEqual({ status: 'unreadable' });
    expect(exec).toHaveBeenCalledTimes(1);
  });
});

describe('claudeHookProblem', () => {
  it('names a version that is too old or cannot be read', () => {
    expect(claudeHookProblem({ status: 'ok', version: '2.1.138' })).toBe(
      'Claude hooks were not changed: Claude Code 2.1.138 is too old; update it to 2.1.139 or newer, then run agent-console install again.',
    );
    expect(claudeHookProblem({ status: 'unreadable' })).toBe(
      'Claude hooks were not changed: the Claude Code version could not be read; check that "claude --version" works, then run agent-console install again.',
    );
    expect(claudeHookProblem({ status: 'ok', version: '2.1.139' })).toBeNull();
    expect(claudeHookProblem({ status: 'absent' })).toBeNull();
  });
});
