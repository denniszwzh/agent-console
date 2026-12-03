import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { dataDir } from '../server/paths.js';
import { remoteUrls, resolveRemoteConfig, type RemoteConfig } from '../server/remote/config.js';
import { loadOrCreateCert, type TlsMaterial } from '../server/remote/tls.js';
import type { CliArgs } from './args.js';

/** Every file a kit consists of, sorted; the first one marks a folder as a kit. */
export const KIT_FILES = ['.agent-console-client-kit', 'README.txt', 'cert.pem', 'setup-client.ps1', 'setup-client.sh'] as const;
/** Characters a host name may use to be embedded in the scripts (inside single quotes, unescaped). */
export const SAFE_HOST = /^[a-z0-9.\-:\[\]]+$/;

const MARKER = KIT_FILES[0];
/** Holds setup-client.ps1 / .sh; two levels up from both src/cli and dist/cli. */
const DEFAULT_TEMPLATE_DIR = fileURLToPath(new URL('../../scripts/client/', import.meta.url));
const SETUP_HINT = 'Run "agent-console setup --remote" first.';

const README = `Agent Console client kit
========================

This folder lets this computer open Agent Console without a certificate warning:
  __AC_URLS__
It holds the server's certificate (cert.pem) and two scripts that check its SHA-256 fingerprint and then trust it
for your own user account only. The fingerprint must be:
  __AC_FINGERPRINT__

Windows (Edge and Chrome):
  powershell -ExecutionPolicy Bypass -File .\\setup-client.ps1
  Windows asks you to confirm the new certificate; choose Yes. Then close every Edge and Chrome window.

Ubuntu (Chrome and Chromium only; Firefox is not handled):
  bash setup-client.sh
  Then quit Chrome / Chromium completely and start it again.

To remove the certificate again:
  powershell -ExecutionPolicy Bypass -File .\\setup-client.ps1 -Remove   (Windows asks you to confirm; choose Yes)
  bash setup-client.sh --remove

When the server creates a new certificate, make a new kit with "agent-console client-kit" and run the script again.
`;

export interface KitInput {
  config: RemoteConfig;
  tls: TlsMaterial;
  outDir: string;
  templateDir: string;
}

function fill(template: string, values: Record<string, string>): string {
  return template.replace(/__AC_[A-Z]+__/g, (p) => {
    const v = values[p];
    if (v === undefined) throw new Error(`Unknown placeholder ${p} in a client kit template`);
    return v;
  });
}

const lf = (s: string): string => s.replace(/\r\n/g, '\n');
const crlf = (s: string): string => lf(s).replace(/\n/g, '\r\n');

/** Empty or missing → ready; an earlier kit → its own files removed; anything else → throws. */
function prepareOutDir(outDir: string): void {
  if (!fs.existsSync(outDir)) {
    fs.mkdirSync(outDir, { recursive: true });
    return;
  }
  const entries = fs.readdirSync(outDir);
  if (entries.length === 0) return;
  if (!entries.includes(MARKER)) throw new Error(`${outDir} is not empty and is not a client kit; choose another --out`);
  for (const f of KIT_FILES) fs.rmSync(path.join(outDir, f), { force: true });
}

/** Writes the client kit into k.outDir and returns the file names written (sorted). Never writes the private key. */
export function writeClientKit(k: KitInput): string[] {
  const { hostnames } = k.config;
  for (const h of hostnames) {
    if (!SAFE_HOST.test(h)) throw new Error(`Host name "${h}" contains characters the client scripts cannot use`);
  }
  const values = {
    __AC_FINGERPRINT__: k.tls.fingerprint256.replaceAll(':', '').toUpperCase(),
    __AC_LABEL__: hostnames[0]!,
    __AC_URLS__: remoteUrls(k.config).join(' '),
  };
  // Everything is prepared before outDir is touched, so a failure leaves an earlier kit as it was.
  const ps1 = crlf(fill(fs.readFileSync(path.join(k.templateDir, 'setup-client.ps1'), 'utf8'), values));
  const sh = lf(fill(fs.readFileSync(path.join(k.templateDir, 'setup-client.sh'), 'utf8'), values));
  const readme = crlf(fill(README, values));
  // Re-encode so only the certificate itself can reach the kit, whatever else the PEM text holds.
  const cert = new crypto.X509Certificate(k.tls.cert).toString();

  prepareOutDir(k.outDir);
  const out = (f: string): string => path.join(k.outDir, f);
  // The marker comes first, so a kit left half-written by an error is still recognised and can be overwritten.
  fs.writeFileSync(out(MARKER), 'Written by "agent-console client-kit". Copy this whole folder to the client.\n');
  fs.writeFileSync(out('README.txt'), readme);
  fs.writeFileSync(out('cert.pem'), cert);
  fs.writeFileSync(out('setup-client.ps1'), ps1);
  fs.writeFileSync(out('setup-client.sh'), sh, { mode: 0o755 });
  fs.chmodSync(out('setup-client.sh'), 0o755);
  return [...KIT_FILES];
}

function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** Reads the raw `remote` block the same way the server does, but reports an unreadable config.json. */
function readRemoteBlock(file: string): { raw: unknown } | { error: string } {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { raw: undefined };
    return { error: `${file} cannot be read: ${describe(e)}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { error: `${file} is not valid JSON` };
  }
  return { raw: typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, unknown>).remote : undefined };
}

/** `agent-console client-kit`: writes the kit for the configured remote entry. Returns false when no kit was written. */
export async function runClientKit(args: CliArgs, log: (s: string) => void): Promise<boolean> {
  const dir = dataDir();
  const block = readRemoteBlock(path.join(dir, 'config.json'));
  if ('error' in block) {
    log(`${block.error}. ${SETUP_HINT}`);
    return false;
  }
  const resolved = resolveRemoteConfig(block.raw);
  if (resolved.status === 'disabled') {
    log(`Remote access is not turned on. ${SETUP_HINT}`);
    return false;
  }
  if (resolved.status === 'invalid') {
    log(`Remote access is not set up correctly: ${resolved.reason}. ${SETUP_HINT}`);
    return false;
  }
  const config = resolved.config;
  if (config.certFile) {
    log('Clients should already trust your own certificate; no kit is needed.');
    return false;
  }
  const outDir = path.resolve(args.out ?? path.join(dir, 'client-kit'));
  try {
    const tls = await loadOrCreateCert(config);
    if (tls.regenerated) log('The certificate was just regenerated. Restart agent-console before using this kit.');
    writeClientKit({ config, tls, outDir, templateDir: DEFAULT_TEMPLATE_DIR });
    log(`Client kit written to ${outDir} (certificate SHA-256 ${tls.fingerprint256})`);
  } catch (e) {
    log(describe(e));
    return false;
  }
  log('Copy only this folder to the client (never its parent folder).');
  return true;
}
