import { execFile } from 'node:child_process';
import path from 'node:path';
import { callServer } from '../hooks/client.js';
import { start } from '../server/main.js';
import { dataDir, ensureToken, readConfig, readServerInfo } from '../server/paths.js';

export function openBrowser(url: string): void {
  const [cmd, args]: [string, string[]] =
    process.platform === 'win32'
      ? ['cmd', ['/c', 'start', '', url]]
      : process.platform === 'darwin'
        ? ['open', [url]]
        : ['xdg-open', [url]];
  try {
    execFile(cmd, args, () => {});
  } catch {
    // Opening the browser is best effort.
  }
}

/** True when server.json points at a live Agent Console that accepts our token. */
export async function probeRunningConsole(): Promise<boolean> {
  return Array.isArray(await callServer('GET', '/api/sessions'));
}

export interface LaunchDeps {
  start: (opts: { showToken: boolean }) => Promise<void>;
  probe: () => Promise<boolean>;
  openBrowser: (url: string) => void;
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
    await d.start({ showToken: d.open });
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e;
    const info = readServerInfo();
    if (info && (await d.probe())) {
      if (d.open) {
        d.log(`Agent Console is already running on port ${info.port}; opening it.`);
        d.openBrowser(`http://127.0.0.1:${info.port}/auth?token=${ensureToken()}`);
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
  if (d.open) d.openBrowser(`http://127.0.0.1:${port}/auth?token=${ensureToken()}`);
  return null;
}
