import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Config } from '../shared/types.js';

const DEFAULT_CONFIG: Config = { port: 4317, concurrency: 3, hardGate: false, runTimeoutMs: 600_000 };

/** Path of the data directory without creating it; AGENT_CONSOLE_HOME overrides the default ~/.agent-console. */
export function dataDirPath(): string {
  return process.env.AGENT_CONSOLE_HOME || path.join(os.homedir(), '.agent-console');
}

/** Data directory, created on demand. */
export function dataDir(): string {
  const dir = dataDirPath();
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Comparison key for an absolute path (Windows paths are case-insensitive). */
export function pathKey(p: string): string {
  const n = path.normalize(p);
  return process.platform === 'win32' ? n.toLowerCase() : n;
}

function isCode(e: unknown, code: string): boolean {
  return (e as NodeJS.ErrnoException)?.code === code;
}

function readTokenFile(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8').trim() || null;
  } catch (e) {
    if (isCode(e, 'ENOENT')) return null;
    throw e;
  }
}

export function ensureToken(): string {
  const file = path.join(dataDir(), 'token');
  const existing = readTokenFile(file);
  if (existing) return existing;
  const token = crypto.randomBytes(32).toString('hex');
  try {
    // 'wx' makes creation race-safe. Mode 0o600 has no effect on Windows.
    fs.writeFileSync(file, token, { mode: 0o600, flag: 'wx' });
    return token;
  } catch (e) {
    if (!isCode(e, 'EEXIST')) throw e;
  }
  // Another process created the file first (or it exists but is empty).
  const winner = readTokenFile(file);
  if (winner) return winner;
  fs.writeFileSync(file, token, { mode: 0o600 });
  return token;
}

/**
 * Reads config.json over the defaults. A missing file means the defaults. A file that cannot be read or
 * parsed also means the defaults, except that file previews fall back to strict, so a broken file never
 * loosens them; `error` then says so.
 */
export function readConfigFile(): { config: Config; error?: string } {
  let text: string;
  try {
    text = fs.readFileSync(path.join(dataDir(), 'config.json'), 'utf8');
  } catch (e) {
    if (isCode(e, 'ENOENT')) return { config: { ...DEFAULT_CONFIG } };
    return brokenConfig();
  }
  try {
    return { config: { ...DEFAULT_CONFIG, ...JSON.parse(text) } };
  } catch {
    return brokenConfig();
  }
}

function brokenConfig(): { config: Config; error: string } {
  return {
    config: { ...DEFAULT_CONFIG, filePreview: 'strict' },
    error: 'config.json cannot be parsed; using default settings with strict file previews',
  };
}

export function readConfig(): Config {
  return readConfigFile().config;
}

export function writeServerInfo(port: number): void {
  fs.writeFileSync(path.join(dataDir(), 'server.json'), JSON.stringify({ port }));
}

export function readServerInfo(): { port: number } | null {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dataDir(), 'server.json'), 'utf8'));
    return typeof raw?.port === 'number' ? { port: raw.port } : null;
  } catch {
    return null;
  }
}
