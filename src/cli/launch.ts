import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { callServer } from '../hooks/client.js';
import { start } from '../server/main.js';
import { dataDir, ensureToken, readConfig, readServerInfo } from '../server/paths.js';
import { autostartFile, defaultAutostartEnv, type AutostartEnv } from './autostart.js';
import { detectPlatform, realExec } from './platform.js';

/** Longest wait for the opener command; some xdg-open setups only return when the browser exits. */
export const OPEN_BROWSER_TIMEOUT_MS = 5_000;

type Exec = (cmd: string, args: string[], cb: (err: Error | null) => void) => unknown;

/**
 * Opens the URL in the default browser. Resolves once the opener command has finished (or after
 * OPEN_BROWSER_TIMEOUT_MS): a caller that exits the process right away would otherwise kill the opener
 * before it runs, as Node on Windows ends its child processes when it exits. Never rejects.
 */
export function openBrowser(url: string, exec: Exec = execFile): Promise<void> {
  const [cmd, args]: [string, string[]] =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, OPEN_BROWSER_TIMEOUT_MS);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    try {
      exec(cmd, args, done);
    } catch {
      // Opening the browser is best effort.
      done();
    }
  });
}

/**
 * How long the probe waits for an answer. A server that has just started can take seconds to answer while
 * it reads the session transcripts (that work blocks it), and a probe that gave up then would report the
 * port as taken by another program.
 */
export const PROBE_TIMEOUT_MS = 15_000;

/** True when server.json points at a live Agent Console that accepts our token. */
export async function probeRunningConsole(): Promise<boolean> {
  // /api/activity is answered from memory, so the probe adds no transcript reading of its own.
  return Array.isArray(await callServer('GET', '/api/activity', undefined, PROBE_TIMEOUT_MS));
}

/**
 * Whether the start-at-login entry is there. Its content is not compared: on Windows that starts
 * PowerShell, and writing a current entry again does no harm.
 */
export function startsAtLogin(env: AutostartEnv): boolean {
  const file = autostartFile(env);
  return file !== null && fs.existsSync(file);
}

export interface LaunchDeps {
  start: (opts: { showToken: boolean; startsAtLogin: () => boolean }) => Promise<unknown>;
  probe: () => Promise<boolean>;
  openBrowser: (url: string) => Promise<void> | void;
  log: (s: string) => void;
  /** Open the browser (default true). When false, nothing signed in is opened or printed. */
  open: boolean;
  error: (s: string) => void;
}

/**
 * Starts the server and opens the browser. Returns null while the server keeps running, or an
 * exit code when there is nothing more to do (a second launch while one already runs).
 */
export async function launch(deps: Partial<LaunchDeps> = {}): Promise<number | null> {
  const d: LaunchDeps = { start, probe: probeRunningConsole, openBrowser, log: console.log, open: true, error: console.error, ...deps };
  const port = readConfig().port;
  try {
    await d.start({ showToken: d.open, startsAtLogin: () => startsAtLogin(defaultAutostartEnv(realExec, detectPlatform())) });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e;
    const info = readServerInfo();
    if (info && (await d.probe())) {
      if (d.open) {
        d.log(`Agent Console is already running on port ${info.port}; opening it.`);
        // Wait: the caller exits with the returned code, which would kill the opener on Windows.
        await d.openBrowser(`http://127.0.0.1:${info.port}/auth?token=${ensureToken()}`);
      } else {
        d.log(`Agent Console is already running on port ${info.port}.`);
      }
      return 0;
    }
    d.error(
      `Port ${port} is already in use by another program (EADDRINUSE). ` +
        `Stop that program, or set a different "port" in ${path.join(dataDir(), 'config.json')}.`,
    );
    return 1;
  }
  // The server keeps the process alive here, so the opener needs no wait.
  if (d.open) void d.openBrowser(`http://127.0.0.1:${port}/auth?token=${ensureToken()}`);
  return null;
}
