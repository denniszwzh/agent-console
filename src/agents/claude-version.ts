/** The Claude Code versions Agent Console depends on. */
import { spawn, type ChildProcess } from 'node:child_process';
import os from 'node:os';
import { killTree } from './kill.js';

/** Windows hooks are started with `args`, which older versions ignore. */
export const MIN_HOOK_VERSION = '2.1.139';
/** The first version that knows `onFailure`: older ones let a tool run when the read-only guard cannot start. */
export const MIN_ASK_VERSION = '2.1.295';

/** First line that starts with x.y.z, or null. */
export function parseClaudeVersion(text: string): string | null {
  return /^\d+\.\d+\.\d+/m.exec(text)?.[0] ?? null;
}

export function atLeast(version: string, min: string): boolean {
  const have = version.split('.').map(Number);
  const need = min.split('.').map(Number);
  const i = need.findIndex((n, at) => have[at] !== n);
  return i === -1 || have[i] > need[i];
}

export type VersionRead =
  | { status: 'ok'; version: string }
  | { status: 'unreadable' }
  | { status: 'failed'; message: string }
  | { status: 'aborted' };

const VERSION_TIMEOUT_MS = 10_000;

/** Runs `<bin> --version`. Never rejects; anything but a clean exit with a version is not `ok`. */
export function readClaudeVersion(
  bin: string,
  binArgs: string[],
  o: { signal?: AbortSignal; timeoutMs?: number },
): Promise<VersionRead> {
  const { signal, timeoutMs = VERSION_TIMEOUT_MS } = o;
  if (signal?.aborted) return Promise.resolve({ status: 'aborted' });
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(bin, [...binArgs, '--version'], {
        // Not the question's folder: that one may be deleted, which would look like a missing Claude Code.
        cwd: os.homedir(),
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
    } catch (e) {
      resolve({ status: 'failed', message: e instanceof Error ? e.message : String(e) });
      return;
    }
    const finish = (result: VersionRead) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(result);
    };
    const onAbort = () => {
      killTree(child);
      finish({ status: 'aborted' });
    };
    const timer = setTimeout(() => {
      killTree(child);
      finish({ status: 'unreadable' });
    }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });

    let stdout = '';
    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (d: string) => {
      stdout += d;
    });
    child.on('error', (e) => finish({ status: 'failed', message: e.message }));
    child.on('close', (code) => {
      const version = code === 0 ? parseClaudeVersion(stdout) : null;
      finish(version === null ? { status: 'unreadable' } : { status: 'ok', version });
    });
  });
}
