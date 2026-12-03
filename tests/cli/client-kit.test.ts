import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { parseCliArgs } from '../../src/cli/args.js';
import { KIT_FILES, runClientKit, writeClientKit } from '../../src/cli/client-kit.js';
import type { RemoteConfig } from '../../src/server/remote/config.js';
import { loadOrCreateCert, type TlsMaterial } from '../../src/server/remote/tls.js';

const templateDir = path.join(import.meta.dirname, '..', '..', 'scripts', 'client');
const config: RemoteConfig = { port: 4318, bindHost: '0.0.0.0', hostnames: ['ws-01.example.test', '10.0.0.5'], sessionDays: 30 };

let certRoot: string;
let tls: TlsMaterial;
let otherTls: TlsMaterial;
beforeAll(async () => {
  certRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-kit-certs-'));
  tls = await loadOrCreateCert(config, { dir: path.join(certRoot, 'a') });
  otherTls = await loadOrCreateCert(config, { dir: path.join(certRoot, 'b') });
});
afterAll(() => fs.rmSync(certRoot, { recursive: true, force: true }));

let tmp: string;
let outDir: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-kit-'));
  outDir = path.join(tmp, 'kit');
  fs.mkdirSync(outDir);
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

const read = (f: string): string => fs.readFileSync(path.join(outDir, f), 'utf8');

describe('writeClientKit', () => {
  it('writes the kit with the fingerprint filled in and never the key', () => {
    const files = writeClientKit({ config, tls, outDir, templateDir });
    expect(files).toEqual(['.agent-console-client-kit', 'README.txt', 'cert.pem', 'setup-client.ps1', 'setup-client.sh']);
    expect(fs.readdirSync(outDir).sort()).toEqual([...KIT_FILES]);
    const fp = tls.fingerprint256.replaceAll(':', '');
    for (const f of ['setup-client.ps1', 'setup-client.sh', 'README.txt']) {
      expect(read(f)).not.toMatch(/__AC_[A-Z]+__/);
      expect(read(f)).toContain(fp);
    }
    const sh = read('setup-client.sh');
    expect(sh).not.toContain('\r');
    expect(sh).toContain("LABEL='ws-01.example.test'");
    expect(sh).toContain("URLS='https://ws-01.example.test:4318/ https://10.0.0.5:4318/'");
    const ps1 = read('setup-client.ps1');
    expect(ps1).toContain('\r\n');
    expect(ps1).not.toMatch(/[^\r]\n/);
    expect(ps1).toContain("$Label = 'ws-01.example.test'");
    expect(read('README.txt')).toContain('https://10.0.0.5:4318/');
    const pem = read('cert.pem');
    expect(pem).not.toContain('PRIVATE KEY');
    expect(pem).toContain('BEGIN CERTIFICATE');
  });

  it.skipIf(process.platform === 'win32')('makes the shell script executable', () => {
    writeClientKit({ config, tls, outDir, templateDir });
    expect(fs.statSync(path.join(outDir, 'setup-client.sh')).mode & 0o777).toBe(0o755);
  });

  it('creates a missing output folder', () => {
    const nested = path.join(tmp, 'a', 'b');
    writeClientKit({ config, tls, outDir: nested, templateDir });
    expect(fs.readdirSync(nested).sort()).toEqual([...KIT_FILES]);
  });

  it('refuses a non-empty foreign folder', () => {
    fs.writeFileSync(path.join(outDir, 'notes.txt'), 'mine');
    expect(() => writeClientKit({ config, tls, outDir, templateDir })).toThrow(/not a client kit/);
    expect(fs.readdirSync(outDir)).toEqual(['notes.txt']);
    expect(read('notes.txt')).toBe('mine');
  });

  it('overwrites its own earlier kit and leaves other files alone', () => {
    writeClientKit({ config, tls, outDir, templateDir });
    fs.writeFileSync(path.join(outDir, 'notes.txt'), 'mine');
    writeClientKit({ config, tls: otherTls, outDir, templateDir });
    expect(read('setup-client.sh')).toContain(otherTls.fingerprint256.replaceAll(':', ''));
    expect(read('setup-client.sh')).not.toContain(tls.fingerprint256.replaceAll(':', ''));
    expect(new crypto.X509Certificate(read('cert.pem')).fingerprint256).toBe(otherTls.fingerprint256);
    expect(read('notes.txt')).toBe('mine');
  });

  it('rejects a host name that is unsafe to embed', () => {
    const bad = { ...config, hostnames: ['ws-01', 'a$(rm)'] };
    expect(() => writeClientKit({ config: bad, tls, outDir, templateDir })).toThrow(/cannot use/);
    expect(fs.readdirSync(outDir)).toEqual([]);
  });

  it('checks host names before touching an existing kit', () => {
    writeClientKit({ config, tls, outDir, templateDir });
    const before = read('setup-client.ps1');
    const bad = { ...config, hostnames: ["it's"] };
    expect(() => writeClientKit({ config: bad, tls: otherTls, outDir, templateDir })).toThrow(/cannot use/);
    expect(read('setup-client.ps1')).toBe(before);
  });

  it('accepts an IPv6 address', () => {
    writeClientKit({ config: { ...config, hostnames: ['::1'] }, tls, outDir, templateDir });
    expect(read('setup-client.sh')).toContain("URLS='https://[::1]:4318/'");
  });
});

describe('runClientKit', () => {
  const home = (): string => process.env.AGENT_CONSOLE_HOME!;
  const writeConfig = (cfg: unknown): void => fs.writeFileSync(path.join(home(), 'config.json'), typeof cfg === 'string' ? cfg : JSON.stringify(cfg));
  let logs: string[];
  const log = (s: string): void => {
    logs.push(s);
  };
  beforeEach(() => {
    logs = [];
    for (const f of ['config.json', 'tls', 'client-kit']) fs.rmSync(path.join(home(), f), { recursive: true, force: true });
  });

  it('refuses when remote access is off', async () => {
    expect(await runClientKit(parseCliArgs(['client-kit']), log)).toBe(false);
    expect(logs.join('\n')).toContain('agent-console setup --remote');
    expect(fs.existsSync(path.join(home(), 'client-kit'))).toBe(false);
  });

  it('refuses when the remote block is invalid', async () => {
    writeConfig({ remote: { enabled: true, hostnames: [] } });
    expect(await runClientKit(parseCliArgs(['client-kit']), log)).toBe(false);
    expect(logs.join('\n')).toContain('remote.hostnames');
    expect(logs.join('\n')).toContain('agent-console setup --remote');
  });

  it('refuses when remote.port equals port', async () => {
    writeConfig({ port: 4400, remote: { enabled: true, hostnames: ['ws-01'], port: 4400 } });
    expect(await runClientKit(parseCliArgs(['client-kit']), log)).toBe(false);
    expect(logs.join('\n')).toContain('remote.port must differ from port');
  });

  it('refuses when config.json is not valid JSON', async () => {
    writeConfig('{ broken');
    expect(await runClientKit(parseCliArgs(['client-kit']), log)).toBe(false);
    expect(logs.join('\n')).toMatch(/config\.json is not valid JSON/);
    expect(logs.join('\n')).toContain('agent-console setup --remote');
  });

  it('refuses when a certFile is configured', async () => {
    writeConfig({ remote: { enabled: true, hostnames: ['ws-01'], certFile: 'c.pem', keyFile: 'k.pem' } });
    expect(await runClientKit(parseCliArgs(['client-kit']), log)).toBe(false);
    expect(logs).toContain('Clients should already trust your own certificate; no kit is needed.');
    expect(fs.existsSync(path.join(home(), 'tls'))).toBe(false);
  });

  it('writes the kit to <dataDir>/client-kit and warns when the certificate was just created', async () => {
    writeConfig({ remote: { enabled: true, hostnames: ['WS-01'] } });
    expect(await runClientKit(parseCliArgs(['client-kit']), log)).toBe(true);
    const kit = path.join(home(), 'client-kit');
    expect(fs.readdirSync(kit).sort()).toEqual([...KIT_FILES]);
    expect(fs.readFileSync(path.join(kit, 'setup-client.ps1'), 'utf8')).toContain("$Label = 'ws-01'");
    expect(logs).toContain('The certificate was just regenerated. Restart agent-console before using this kit.');
    expect(logs.join('\n')).toContain(kit);
    expect(logs).toContain('Copy only this folder to the client (never its parent folder).');

    logs = [];
    expect(await runClientKit(parseCliArgs(['client-kit']), log)).toBe(true);
    expect(logs.join('\n')).not.toContain('regenerated');
  });

  it('honours --out and reports a refused folder', async () => {
    writeConfig({ remote: { enabled: true, hostnames: ['ws-01'] } });
    const out = path.join(tmp, 'elsewhere');
    expect(await runClientKit(parseCliArgs(['client-kit', '--out', out]), log)).toBe(true);
    expect(fs.readdirSync(out).sort()).toEqual([...KIT_FILES]);

    fs.writeFileSync(path.join(tmp, 'kit', 'notes.txt'), 'mine');
    logs = [];
    expect(await runClientKit(parseCliArgs(['client-kit', '--out', path.join(tmp, 'kit')]), log)).toBe(false);
    expect(logs.join('\n')).toMatch(/not a client kit/);
  });
});

describe('packaging', () => {
  it('ships the script templates with the package', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', '..', 'package.json'), 'utf8'));
    expect(pkg.files).toContain('scripts/client');
  });
});
