import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { writeClientKit } from '../../src/cli/client-kit.js';
import type { RemoteConfig } from '../../src/server/remote/config.js';
import { loadOrCreateCert, type TlsMaterial } from '../../src/server/remote/tls.js';
import { findBash, findPwsh, findWindowsPowerShell } from './shells.js';

const templateDir = path.join(import.meta.dirname, '..', '..', 'scripts', 'client');
const LABEL = 'ws-01.example.test';
const config: RemoteConfig = { port: 4318, bindHost: '0.0.0.0', hostnames: [LABEL], sessionDays: 30 };
const TIMEOUT = 60_000;

const powershells = [
  { name: 'pwsh', exe: findPwsh() },
  { name: 'Windows PowerShell', exe: findWindowsPowerShell() },
];
const bash = findBash();
const bashHasOpenssl = bash !== null && run(bash, ['-c', 'command -v openssl']).status === 0;

function run(exe: string, args: string[], env: NodeJS.ProcessEnv = {}): { status: number | null; out: string } {
  const r = spawnSync(exe, args, { encoding: 'utf8', timeout: TIMEOUT, env: { ...process.env, ...env } });
  return { status: r.status, out: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? String(r.error) : ''}` };
}

function ps(exe: string, file: string, ...args: string[]): { status: number | null; out: string } {
  return run(exe, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', file, ...args]);
}

/** Runs a PowerShell command; the path of interest is passed in AC_PATH so it needs no quoting. */
function psCommand(exe: string, command: string, target = ''): { status: number | null; out: string } {
  return run(exe, ['-NoProfile', '-NonInteractive', '-Command', command], { AC_PATH: target });
}

let root: string;
let kit: string;
let tls: TlsMaterial;
let other: TlsMaterial;
beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-client-scripts-'));
  tls = await loadOrCreateCert(config, { dir: path.join(root, 'tls-a') });
  other = await loadOrCreateCert(config, { dir: path.join(root, 'tls-b') });
  kit = path.join(root, 'kit');
});
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
beforeEach(() => {
  fs.rmSync(kit, { recursive: true, force: true });
  writeClientKit({ config, tls, outDir: kit, templateDir });
});

describe('setup-client.ps1 template', () => {
  it('is ASCII only', () => {
    const bytes = fs.readFileSync(path.join(templateDir, 'setup-client.ps1'));
    expect(bytes.findIndex((b) => b > 0x7e || (b < 0x20 && b !== 0x0a && b !== 0x0d && b !== 0x09))).toBe(-1);
  });
});

for (const { name, exe } of powershells) {
  describe.skipIf(exe === null)(`setup-client.ps1 under ${name}`, () => {
    const shell = exe!;

    it('parses without errors', () => {
      const r = psCommand(
        shell,
        '$e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile($env:AC_PATH, [ref]$null, [ref]$e); ' +
          'foreach ($x in $e) { Write-Output $x.Message }; exit $e.Count',
        path.join(kit, 'setup-client.ps1'),
      );
      expect(r.out.trim()).toBe('');
      expect(r.status).toBe(0);
    }, TIMEOUT);

    it('-CheckOnly accepts the matching certificate and rejects another one', () => {
      const ok = ps(shell, path.join(kit, 'setup-client.ps1'), '-CheckOnly');
      expect(ok.out).toContain('Fingerprint OK');
      expect(ok.status).toBe(0);

      fs.writeFileSync(path.join(kit, 'cert.pem'), other.cert);
      const bad = ps(shell, path.join(kit, 'setup-client.ps1'), '-CheckOnly');
      expect(bad.out).not.toContain('Fingerprint OK');
      expect(bad.out).toContain('does not match');
      expect(bad.status).toBe(1);
    }, TIMEOUT);

    // CurrentUser\My never shows a confirmation dialog, unlike CurrentUser\Root. It is still the real user store,
    // so the test only runs when AC_TEST_CERT_STORE=1 is set.
    it.skipIf(process.platform !== 'win32' || process.env.AC_TEST_CERT_STORE !== '1')('adds and removes the certificate in a user store', () => {
      const thumb = new crypto.X509Certificate(tls.cert).fingerprint.replaceAll(':', '');
      const lookup = (): string =>
        psCommand(shell, '$c = Get-Item -LiteralPath $env:AC_PATH -ErrorAction SilentlyContinue; if ($c) { Write-Output "FOUND:$($c.FriendlyName)" }', `Cert:\\CurrentUser\\My\\${thumb}`).out.trim();
      try {
        const add = ps(shell, path.join(kit, 'setup-client.ps1'), '-StoreName', 'My');
        expect(add.out).toContain('https://ws-01.example.test:4318/');
        expect(add.status).toBe(0);
        expect(lookup()).toBe(`FOUND:Agent Console (${LABEL})`);

        const again = ps(shell, path.join(kit, 'setup-client.ps1'), '-StoreName', 'My');
        expect(again.out).toContain('Already trusted');
        expect(again.status).toBe(0);

        const remove = ps(shell, path.join(kit, 'setup-client.ps1'), '-StoreName', 'My', '-Remove');
        expect(remove.status).toBe(0);
        expect(lookup()).toBe('');
      } finally {
        psCommand(shell, 'Get-Item -LiteralPath $env:AC_PATH -ErrorAction SilentlyContinue | Remove-Item', `Cert:\\CurrentUser\\My\\${thumb}`);
      }
    }, TIMEOUT);
  });
}

describe.skipIf(bash === null)('setup-client.sh', () => {
  const sh = (): string => path.join(kit, 'setup-client.sh').replaceAll('\\', '/');

  it('passes bash -n', () => {
    const r = run(bash!, ['-n', sh()]);
    expect(r.out).toBe('');
    expect(r.status).toBe(0);
  }, TIMEOUT);

  it.skipIf(!bashHasOpenssl)('--check-only accepts the matching certificate and rejects another one', () => {
    const ok = run(bash!, [sh(), '--check-only']);
    expect(ok.out).toContain('Fingerprint OK');
    expect(ok.status).toBe(0);

    fs.writeFileSync(path.join(kit, 'cert.pem'), other.cert);
    const bad = run(bash!, [sh(), '--check-only']);
    expect(bad.out).not.toContain('Fingerprint OK');
    expect(bad.out).toContain('does not match');
    expect(bad.status).toBe(1);
  }, TIMEOUT);
});
