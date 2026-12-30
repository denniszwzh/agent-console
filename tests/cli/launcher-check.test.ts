import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { checkLauncher, realRunHook, runHookWithin, type RunHook } from '../../src/cli/launcher-check.js';
import type { CommandResult, Exec } from '../../src/cli/platform.js';
import { ensureLauncher, launcherContent, launcherPath } from '../../src/server/hook-launcher.js';

const windows = process.platform === 'win32';
const checkScript = path.resolve('dist/hooks/launcher-check.js');
let tmp: string;
beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ac-check-')));
});
afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const noShells: Exec = async () => ({ code: 1, stdout: '', stderr: '' });
const result = (stdout: string, code: number | null = 0, stderr = ''): CommandResult => ({ code, stdout, stderr });

/** Answers as launcher-check.js would. */
const answer = (version = '24.1.0', node = '/n/node'): RunHook =>
  async (_file, _args, stdin) =>
    result(`${JSON.stringify({ node, version, sha256: createHash('sha256').update(stdin).digest('hex') })}\n`);

function writeLauncher(isWindows: boolean, nodes: string[] = [process.execPath]): string {
  const file = launcherPath(tmp, isWindows);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, launcherContent(nodes, isWindows));
  return file;
}

/** A SystemRoot with a PowerShell 5.1 in it, so the tests do not depend on the computer. */
function fakeSystemRoot(powershell = true): string {
  const root = path.join(tmp, 'Windows');
  const dir = `${root}\\System32\\WindowsPowerShell\\v1.0`;
  fs.mkdirSync(dir, { recursive: true });
  if (powershell) fs.writeFileSync(`${dir}\\powershell.exe`, '');
  vi.stubEnv('SystemRoot', root);
  return root;
}

const check = (over: Partial<Parameters<typeof checkLauncher>[0]> = {}) =>
  checkLauncher({ windows: false, dataDir: tmp, claude: true, codex: true, exec: noShells, run: answer(), script: '/s/launcher-check.js', ...over });

describe('checkLauncher', () => {
  it('is skipped when no hooks use the launcher', async () => {
    const run = vi.fn<RunHook>();
    expect(await check({ claude: false, codex: false, run })).toEqual({ status: 'skipped', message: 'no hooks of this installation use the launcher' });
    expect(run).not.toHaveBeenCalled();
  });

  it('reports a missing launcher, and creates nothing', async () => {
    expect(await check()).toEqual({ status: 'missing', message: expect.stringContaining(launcherPath(tmp, false)), fix: 'agent-console install' });
    expect(fs.readdirSync(tmp)).toEqual([]);
  });

  it('reports a damaged launcher', async () => {
    const file = writeLauncher(false);
    fs.writeFileSync(file, 'something else');
    expect(await check()).toEqual({ status: 'action-needed', message: `the launcher file is damaged (${file})`, fix: 'restart Agent Console' });
  });

  it('reports recorded Node.js locations that are all gone, without running anything', async () => {
    const gone = path.join(tmp, 'old', 'node');
    writeLauncher(false, [gone, path.join(tmp, 'older', 'node')]);
    const run = vi.fn<RunHook>();
    expect(await check({ run })).toEqual({ status: 'action-needed', message: `the recorded Node.js is gone (${gone})`, fix: 'restart Agent Console' });
    expect(run).not.toHaveBeenCalled();
  });

  it('is ok with the Node.js the launcher used', async () => {
    writeLauncher(false, [path.join(tmp, 'gone'), process.execPath]);
    expect(await check()).toEqual({
      status: 'ok',
      message: 'hooks run with Node.js 24.1.0 (/n/node); this tests the launcher, not clients that are already open',
    });
  });

  it('reports a Node.js that is too old', async () => {
    writeLauncher(false);
    expect(await check({ run: answer('22.11.0') })).toEqual({ status: 'error', message: 'the launcher uses Node.js 22.11.0, but 22.12 or newer is needed' });
  });

  it('runs the shell command once on other systems', async () => {
    const file = writeLauncher(false);
    const run = vi.fn(answer());
    await check({ run });
    expect(run.mock.calls.map((c) => [c[0], c[1]])).toEqual([
      ['/bin/sh', ['-c', `/bin/sh '${file}' '/s/launcher-check.js' --agent-console-hook`]],
    ]);
  });

  it('runs the Claude form and the Codex command in every Windows shell that is there', async () => {
    const root = fakeSystemRoot();
    writeLauncher(true);
    const pwsh = path.join(tmp, 'pwsh.exe');
    fs.writeFileSync(pwsh, '');
    const exec = vi.fn<Exec>(async () => result(`${pwsh}\r\n`));
    const run = vi.fn(answer());
    expect((await check({ windows: true, exec, run })).status).toBe('ok');
    expect(exec.mock.calls).toEqual([[`${root}\\System32\\where.exe`, ['$PATH:pwsh']]]);
    const [claude, cmd, five, seven] = run.mock.calls;
    expect(claude![0]).toBe(`${root}\\System32\\Agent Console\\..\\cmd.exe`);
    expect(claude![1].slice(0, 3)).toEqual(['/d', '/c', 'call']);
    expect(cmd![0]).toBe(`${root}\\System32\\cmd.exe`);
    expect(cmd![1]).toEqual(['/C', expect.stringMatching(/^".*cmd\.exe \/d \/c call ".*" --agent-console-hook"$/)]);
    expect(cmd![3]).toEqual({ verbatim: true });
    expect(five![0]).toBe(`${root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe`);
    expect(five![1].slice(0, 2)).toEqual(['-NoProfile', '-Command']);
    expect(seven![0]).toBe(pwsh);
    expect(run.mock.calls).toHaveLength(4);
  });

  it('does not test a shell that was not found', async () => {
    fakeSystemRoot(false);
    writeLauncher(true);
    // A printed path that is not there (mangled by the console code page) counts as not found.
    for (const exec of [noShells, (async () => result(`${path.join(tmp, 'no', 'pwsh.exe')}\r\n`)) as Exec]) {
      const run = vi.fn(answer());
      expect((await check({ windows: true, claude: false, exec, run })).status).toBe('ok');
      expect(run.mock.calls).toHaveLength(1);
    }
  });

  it('tests only the side that is installed', async () => {
    fakeSystemRoot();
    writeLauncher(true);
    const claudeOnly = vi.fn(answer());
    const exec = vi.fn(noShells);
    await check({ windows: true, codex: false, exec, run: claudeOnly });
    expect(claudeOnly.mock.calls).toHaveLength(1);
    expect(claudeOnly.mock.calls[0]![0]).toContain('Agent Console\\..');
    expect(exec).not.toHaveBeenCalled();
    const codexOnly = vi.fn(answer());
    await check({ windows: true, claude: false, run: codexOnly });
    expect(codexOnly.mock.calls.map((c) => c[0]).join()).not.toContain('Agent Console\\..');
    expect(codexOnly.mock.calls).toHaveLength(2);
  });

  it.each([
    ['Claude Code', 0],
    ['cmd', 1],
    ['PowerShell', 2],
    ['PowerShell 7', 3],
  ])('names %s when it fails there', async (name, at) => {
    fakeSystemRoot();
    writeLauncher(true);
    const pwsh = path.join(tmp, 'pwsh.exe');
    fs.writeFileSync(pwsh, '');
    let calls = 0;
    const run: RunHook = (...args) => (calls++ === at ? Promise.resolve(result('', 1, 'boom\n')) : answer()(...args));
    const c = await check({ windows: true, exec: async () => result(`${pwsh}\r\n`), run });
    expect(c).toEqual({ status: 'error', message: `the launcher does not work in ${name}: exit code 1: boom` });
  });

  it.each<[string, CommandResult, string]>([
    ['nothing came back', result(''), 'no output'],
    ['the script could not start', result('', 0, 'node:internal/x:1\n  throw err;\nError: Cannot find module\n'), 'Error: Cannot find module'],
    ['it did not start or timed out', result('', null, 'timed out after 15 s'), 'timed out after 15 s'],
    ['the input changed', result('{"node":"n","version":"24.0.0","sha256":"00"}\n'), 'the input did not arrive unchanged'],
  ])('is an error when %s', async (_what, r, reason) => {
    writeLauncher(false);
    expect(await check({ run: async () => r })).toEqual({ status: 'error', message: `the launcher does not work in sh: ${reason}` });
  });
});

describe('realRunHook', () => {
  it('leaves only the system folders on PATH', async () => {
    vi.stubEnv('PATH', `${tmp}${path.delimiter}${process.env.PATH}`);
    const root = process.env.SystemRoot || 'C:\\Windows';
    const r = windows
      ? await realRunHook(`${root}\\System32\\cmd.exe`, ['/d', '/c', 'echo %PATH%'], Buffer.alloc(0))
      : await realRunHook('/bin/sh', ['-c', 'echo "$PATH"'], Buffer.alloc(0));
    expect(r.stdout.trim()).toBe(windows ? `${root}\\System32;${root}` : '/usr/bin:/bin');
  }, 30_000);

  it('ends the whole process tree when a hook hangs', async () => {
    const script = path.join(tmp, 'hang.js');
    const pidFile = path.join(tmp, 'pid');
    fs.writeFileSync(script, "require('node:fs').writeFileSync(process.argv[2], String(process.pid)); setTimeout(() => {}, 60000);");
    // More than a pipe holds, so the write is still pending when the time runs out.
    const input = Buffer.alloc(8 * 1024 * 1024);
    const run = runHookWithin(3000);
    const r = windows
      ? await run(`${process.env.SystemRoot}\\System32\\cmd.exe`, ['/C', `""${process.execPath}" "${script}" "${pidFile}""`], input, { verbatim: true })
      : // The second command keeps the shell from replacing itself with node.
        await run('/bin/sh', ['-c', `'${process.execPath}' '${script}' '${pidFile}'; :`], input);
    expect(r).toMatchObject({ code: null, stderr: 'timed out after 3 s' });
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    const alive = () => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    try {
      await vi.waitFor(() => expect(alive()).toBe(false), { timeout: 10_000, interval: 100 });
    } finally {
      if (alive()) process.kill(pid);
    }
  }, 30_000);

  it('runs the real launcher in every shell here, and changes no file', async () => {
    const dataDir = path.join(tmp, "data dir ü O'Neil");
    ensureLauncher({ dir: dataDir });
    const snapshot = () =>
      (fs.readdirSync(tmp, { recursive: true }) as string[]).sort().map((f) => [f, fs.statSync(path.join(tmp, f)).mtimeMs]);
    const before = snapshot();
    const exec: Exec = (await import('../../src/cli/platform.js')).realExec;
    const results: CommandResult[] = [];
    const run: RunHook = async (...args) => {
      const r = await realRunHook(...args);
      results.push(r);
      return r;
    };
    const c = await checkLauncher({ windows, dataDir, claude: true, codex: true, exec, run, script: checkScript });
    expect(c.message).toContain(`(${fs.realpathSync(process.execPath)})`);
    expect(c.status).toBe('ok');
    for (const r of results) expect(JSON.parse(r.stdout).node).toBe(fs.realpathSync(process.execPath));
    expect(results.length).toBeGreaterThanOrEqual(windows ? 3 : 1);
    expect(snapshot()).toEqual(before);
  }, 30_000);
});
