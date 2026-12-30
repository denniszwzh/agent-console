import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { findBash, findPwsh, findWindowsPowerShell } from './shells.js';

const repo = path.join(import.meta.dirname, '..', '..');
const installPs1 = path.join(repo, 'scripts', 'install.ps1');
const installSh = path.join(repo, 'scripts', 'install.sh');
const TIMEOUT = 60_000;

const powershells = [
  { name: 'pwsh', exe: findPwsh() },
  { name: 'Windows PowerShell', exe: findWindowsPowerShell() },
];
const bash = findBash();
// A worktree has a `.git` file instead of a directory; a source archive has neither.
const hasGit = fs.existsSync(path.join(repo, '.git'));

function run(exe: string, args: string[], env: NodeJS.ProcessEnv = {}): { status: number | null; out: string } {
  const r = spawnSync(exe, args, { encoding: 'utf8', timeout: TIMEOUT, cwd: repo, env: { ...process.env, ...env } });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? String(r.error) : ''}` };
}

function dryRunPs(exe: string, ...args: string[]): { status: number | null; out: string } {
  return run(exe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', installPs1, ...args], { AC_INSTALL_DRY_RUN: '1' });
}

function dryRunSh(...args: string[]): { status: number | null; out: string } {
  return run(bash!, [installSh.replaceAll('\\', '/'), ...args], { AC_INSTALL_DRY_RUN: '1' });
}

function lines(out: string): string[] {
  return out.split(/\r?\n/).filter((l) => l !== '');
}

const REFUSED = ['20.19.0', '22.0.0', '22.11.0'];
const ACCEPTED = ['22.12.0', '23.0.0', '24.1.0', '100.0.0'];
let fake = '';

// A PATH with only a `node` that reports FAKE_NODE_VERSION. npm and git are missing on it, so the script always
// stops after its checks and never installs anything.
beforeAll(() => {
  fake = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-install-'));
  fs.writeFileSync(path.join(fake, 'node.cmd'), '@echo %FAKE_NODE_VERSION%\r\n');
  fs.writeFileSync(path.join(fake, 'node'), '#!/bin/sh\necho "$FAKE_NODE_VERSION"\n', { mode: 0o755 });
});
afterAll(() => fs.rmSync(fake, { recursive: true, force: true }));

function expectVersionCheck(r: { status: number | null; out: string }, version: string): void {
  // Proves that the script got past the Node.js check, and that nothing was installed.
  expect(r.out).toContain('npm was not found.');
  expect(r.out).not.toContain('Running npm install');
  expect(r.status).toBe(1);
  expect(r.out).not.toContain('Could not read the Node.js version');
  if (REFUSED.includes(version)) expect(r.out).toContain(`Node.js ${version} is too old. Install Node.js 22.12 or newer`);
  else expect(r.out).not.toContain('is too old');
}

describe('install.ps1', () => {
  it('is ASCII only', () => {
    const bytes = fs.readFileSync(installPs1);
    expect(bytes.findIndex((b) => b > 0x7e || (b < 0x20 && b !== 0x0a && b !== 0x0d && b !== 0x09))).toBe(-1);
  });

  it('has no param block and no CmdletBinding', () => {
    const text = fs.readFileSync(installPs1, 'utf8');
    expect(text).not.toMatch(/^\s*param\s*\(/im);
    expect(text).not.toMatch(/CmdletBinding/i);
  });
});

for (const { name, exe } of powershells) {
  describe.skipIf(exe === null)(`install.ps1 under ${name}`, () => {
    const shell = exe!;

    it('parses without errors', () => {
      const r = run(
        shell,
        [
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          '$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile($env:AC_PATH, [ref]$null, [ref]$e); ' +
            'foreach ($x in $e) { Write-Output $x.Message }; exit $e.Count',
        ],
        { AC_PATH: installPs1 },
      );
      expect(r.out.trim()).toBe('');
      expect(r.status).toBe(0);
    }, TIMEOUT);

    it('argument parsing: ignores a lone --', () => {
      const r = dryRunPs(shell, '--', '--yes');
      expect(lines(r.out)).toEqual(['skip-install=false', 'setup-args=--yes']);
      expect(r.status).toBe(0);
    }, TIMEOUT);

    it('argument parsing: --skip-install is taken, the rest passes through', () => {
      const r = dryRunPs(shell, '--skip-install', '--yes', '--no-remote');
      expect(lines(r.out)).toEqual(['skip-install=true', 'setup-args=--yes --no-remote']);
      expect(r.status).toBe(0);
    }, TIMEOUT);

    it('argument parsing: rejects single-dash options', () => {
      for (const opt of ['-s', '-SkipInstall']) {
        const r = dryRunPs(shell, opt);
        expect(r.out).toContain(`Unknown option ${opt}. Options start with two dashes, for example --skip-install.`);
        expect(r.out).not.toContain('skip-install=');
        expect(r.status).toBe(1);
      }
    }, TIMEOUT);

    it.skipIf(process.platform !== 'win32').each([...REFUSED, ...ACCEPTED])('checks Node.js %s', (version) => {
      // One spelling only: Windows would otherwise get both `Path` and `PATH`.
      const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
      const r = spawnSync(shell, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', installPs1], {
        encoding: 'utf8', timeout: TIMEOUT, cwd: repo, env: { ...env, PATH: fake, FAKE_NODE_VERSION: version },
      });
      expectVersionCheck({ status: r.status, out: `${r.stdout}${r.stderr}` }, version);
    }, TIMEOUT);
  });
}

describe('install.sh', () => {
  it('starts with #!/usr/bin/env bash', () => {
    const first = fs.readFileSync(installSh, 'utf8').split('\n')[0];
    expect(first).toBe('#!/usr/bin/env bash');
  });

  it.skipIf(!hasGit)('is stored with LF line endings', () => {
    const r = spawnSync('git', ['ls-files', '--eol', 'scripts/install.sh'], { encoding: 'utf8', cwd: repo });
    expect(r.stdout).toContain('i/lf');
  });
});

describe.skipIf(bash === null)('install.sh under bash', () => {
  it('passes bash -n', () => {
    const r = run(bash!, ['-n', installSh.replaceAll('\\', '/')]);
    expect(r.out).toBe('');
    expect(r.status).toBe(0);
  }, TIMEOUT);

  it('argument parsing: ignores a lone --', () => {
    const r = dryRunSh('--', '--yes');
    expect(lines(r.out)).toEqual(['skip-install=false', 'setup-args=--yes']);
    expect(r.status).toBe(0);
  }, TIMEOUT);

  it('argument parsing: --skip-install is taken, the rest passes through', () => {
    const r = dryRunSh('--skip-install', '--yes', '--no-remote');
    expect(lines(r.out)).toEqual(['skip-install=true', 'setup-args=--yes --no-remote']);
    expect(r.status).toBe(0);
  }, TIMEOUT);

  it.each([...REFUSED, ...ACCEPTED])('checks Node.js %s', (version) => {
    // PATH is replaced inside bash, so npm and git of this computer are not found. The script itself needs dirname
    // before its checks, and the fake node needs nothing.
    const script = 'export AC_DIRNAME="$(command -v dirname)"; dirname() { "$AC_DIRNAME" "$@"; }; grep() { return 1; }; ' +
      'export -f dirname grep; PATH="$(cd "$1" && pwd)" exec "$BASH" "$2"';
    const r = run(bash!, ['-c', script, 'bash', fake.replaceAll('\\', '/'), installSh.replaceAll('\\', '/')], {
      FAKE_NODE_VERSION: version, WSL_DISTRO_NAME: '',
    });
    expectVersionCheck(r, version);
  }, TIMEOUT);
});
