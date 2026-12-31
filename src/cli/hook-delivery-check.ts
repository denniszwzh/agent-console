import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, accessSync, constants } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { isAbsolute, resolve } from 'node:path';

export interface HookDeliveryCheckOptions {
  /** Path to the hook configuration file (optional). */
  configPath?: string;
  /** Hook script or executable command to test. */
  hookScript: string;
  /** Arguments to pass to the hook script during bounded execution. */
  hookArgs?: string[];
  /** Timeout in milliseconds for the bounded hook execution (default: 5000). */
  timeoutMs?: number;
  /** Optional custom environment variables (merged over process.env). */
  env?: NodeJS.ProcessEnv;
}

export interface HookDeliveryDiagnosticResult {
  /** Whether the hook configuration file (if specified) exists on disk. */
  configExists: boolean;
  /** Whether the hook script/executable was resolved in the tested environment. */
  executableResolved: boolean;
  /** Resolved path of the executable, if found. */
  resolvedPath?: string;
  /** Whether the bounded synthetic hook execution exited cleanly (exit code 0). */
  hookLaunched: boolean;
  /** Whether the isolated disposable server received the synthetic event with the matching disposable ID. */
  syntheticEventDelivered: boolean;
  /** Disposable test event ID used for this diagnostic run (never reused). */
  disposableEventId: string;
  /** Exit status of the hook process, if launched. */
  exitCode: number | null;
  /** Always false: an already-running client's live PATH/environment cannot be verified without a client test turn. */
  runningClientVerified: false;
  /** Explicit environment caveat explaining shell PATH vs. running-client isolation. */
  environmentNote: string;
  /** Bounded diagnostic message (never contains auth tokens or secret material). */
  message: string;
}

const DEFAULT_TIMEOUT_MS = 5000;
const RUNNING_CLIENT_CAVEAT =
  'Tested in the current shell environment; fresh-shell PATH or an already-running client environment remains unverified unless that client performs a test turn.';

function resolveExecutable(command: string, envPath: string | undefined): string | undefined {
  if (!command) return undefined;
  if (command.includes('/') || command.includes('\\')) {
    const abs = isAbsolute(command) ? command : resolve(command);
    if (!existsSync(abs)) return undefined;
    try {
      accessSync(abs, constants.X_OK);
      return abs;
    } catch {
      return undefined;
    }
  }

  const dirs = (envPath ?? '').split(':').filter(Boolean);
  for (const dir of dirs) {
    const candidate = resolve(dir, command);
    if (existsSync(candidate)) {
      try {
        accessSync(candidate, constants.X_OK);
        return candidate;
      } catch {
        // Keep searching PATH
      }
    }
  }
  return undefined;
}

/**
 * Runs a bounded, isolated hook execution and synthetic event-delivery diagnostic.
 *
 * - Keeps ordinary `doctor` checks read-only by living as an explicit diagnostic helper.
 * - Spins up an ephemeral loopback HTTP listener to verify synthetic event receipt
 *   with disposable IDs, without printing auth material or bypassing Codex trust.
 */
export async function runHookDeliveryDiagnostic(
  options: HookDeliveryCheckOptions,
): Promise<HookDeliveryDiagnosticResult> {
  const disposableEventId = `diag-${randomUUID()}`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const mergedEnv: NodeJS.ProcessEnv = { ...process.env, ...options.env };

  const configExists = options.configPath ? existsSync(options.configPath) : true;
  if (!configExists) {
    return {
      configExists: false,
      executableResolved: false,
      hookLaunched: false,
      syntheticEventDelivered: false,
      disposableEventId,
      exitCode: null,
      runningClientVerified: false,
      environmentNote: RUNNING_CLIENT_CAVEAT,
      message: `Hook configuration not found at ${options.configPath}`,
    };
  }

  const resolvedPath = resolveExecutable(options.hookScript, mergedEnv.PATH);
  if (!resolvedPath) {
    return {
      configExists,
      executableResolved: false,
      hookLaunched: false,
      syntheticEventDelivered: false,
      disposableEventId,
      exitCode: null,
      runningClientVerified: false,
      environmentNote: RUNNING_CLIENT_CAVEAT,
      message: `Hook executable could not be resolved or is not executable: ${options.hookScript}`,
    };
  }

  let receivedMatchingEvent = false;
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      if (body.includes(disposableEventId) || req.url?.includes(disposableEventId)) {
        receivedMatchingEvent = true;
      }
      res.statusCode = 200;
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ ok: true, disposableEventId }));
    });
  });

  await new Promise<void>((resolveListen, rejectListen) => {
    server.once('error', rejectListen);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', rejectListen);
      resolveListen();
    });
  });

  try {
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('Failed to bind ephemeral diagnostic listener');
    }
    const endpointUrl = `http://127.0.0.1:${address.port}/hook-diagnostic`;

    const { exitCode, timedOut, spawnError } = await new Promise<{
      exitCode: number | null;
      timedOut: boolean;
      spawnError: boolean;
    }>((resolveChild) => {
      let settled = false;
      let didTimeout = false;
      const child = spawn(resolvedPath, options.hookArgs ?? [], {
        env: {
          ...mergedEnv,
          AGENT_CONSOLE_DIAGNOSTIC_URL: endpointUrl,
          AGENT_CONSOLE_DIAGNOSTIC_EVENT_ID: disposableEventId,
        },
        stdio: 'ignore',
      });

      const timer = setTimeout(() => {
        didTimeout = true;
        child.kill('SIGKILL');
      }, timeoutMs);

      child.once('error', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolveChild({ exitCode: null, timedOut: didTimeout, spawnError: true });
      });

      child.once('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolveChild({ exitCode: code, timedOut: didTimeout, spawnError: false });
      });
    });

    const hookLaunched = !spawnError && !timedOut && exitCode === 0;

    let message: string;
    if (timedOut) {
      message = `Hook execution timed out after ${timeoutMs}ms`;
    } else if (!hookLaunched) {
      message = `Hook execution failed with exit code ${exitCode ?? 'unknown'}`;
    } else if (!receivedMatchingEvent) {
      message = 'Hook launched cleanly, but synthetic diagnostic event was not received by isolated endpoint';
    } else {
      message = 'Hook executed cleanly and synthetic diagnostic event was received by isolated endpoint';
    }

    return {
      configExists,
      executableResolved: true,
      resolvedPath,
      hookLaunched,
      syntheticEventDelivered: receivedMatchingEvent,
      disposableEventId,
      exitCode,
      runningClientVerified: false,
      environmentNote: RUNNING_CLIENT_CAVEAT,
      message,
    };
  } finally {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
  }
}
