import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type SpawnOptions } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { buildApp } from '../../src/server/app.js';
import { claudeHook, codexHook, ensureLauncher, type HookCommand } from '../../src/server/hook-launcher.js';
import { ensureToken, writeServerInfo } from '../../src/server/paths.js';
import { UnitStore } from '../../src/server/store.js';
import { findPwsh, findWindowsPowerShell } from '../scripts/shells.js';

// The installed commands, started the way each client starts them, with no Node.js on PATH.

const windows = process.platform === 'win32';
const system = windows ? path.join(process.env.SystemRoot!, 'System32') : '';
let home: string;
let empty: string;
let prevHome: string | undefined;
let launcher: string;
let store: UnitStore;
let app: ReturnType<typeof buildApp>;
let base: string;
let token: string;

beforeAll(async () => {
  prevHome = process.env.AGENT_CONSOLE_HOME;
  home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ac-delivery 節點 ')));
  empty = path.join(home, 'empty');
  fs.mkdirSync(empty);
  process.env.AGENT_CONSOLE_HOME = home;
  const made = ensureLauncher({ dir: home });
  expect(made.status).toBe('created');
  launcher = made.path;
  const port = await new Promise<number>((resolve) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });
  token = ensureToken();
  store = new UnitStore();
  app = buildApp({ store, token, port });
  await app.listen({ host: '127.0.0.1', port });
  writeServerInfo(port);
  base = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await app?.close();
  if (prevHome === undefined) delete process.env.AGENT_CONSOLE_HOME;
  else process.env.AGENT_CONSOLE_HOME = prevHome;
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

type Start = (hook: HookCommand) => [string, string[], SpawnOptions?];

/** Claude runs `command` with `args` itself; without `args` it uses a shell. */
const claude: Start = (h) => (h.args ? [h.command, h.args] : ['/bin/sh', ['-c', h.command]]);

/** Codex runs the command line through a shell. */
const codexShells: Array<[string, Start | null]> = windows
  ? [
      ['cmd.exe', (h) => [path.join(system, 'cmd.exe'), ['/C', h.command], { windowsVerbatimArguments: true }]],
      ['Windows PowerShell', powershell(findWindowsPowerShell())],
      ['pwsh', powershell(findPwsh())],
    ]
  : [['sh', (h) => ['/bin/sh', ['-c', h.command]]]];

function powershell(exe: string | null): Start | null {
  return exe ? (h) => [exe, ['-NoProfile', '-NonInteractive', '-Command', h.command]] : null;
}

function run(start: Start, hook: HookCommand, input: object): Promise<string> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) => !['PATH', 'AGENT_CONSOLE_FORK'].includes(k.toUpperCase())),
  );
  env.PATH = windows ? system : empty;
  const [command, args, options] = start(hook);
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, env, cwd: empty, windowsHide: true });
    let stdout = '';
    let stderr = '';
    child.stdout!.on('data', (d) => (stdout += d));
    child.stderr!.on('data', (d) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0 && stderr === '') resolve(stdout.trim());
      else reject(new Error(`exit ${code}: ${stderr}`));
    });
    child.stdin!.end(JSON.stringify(input));
  });
}

const script = (name: string) => path.resolve('dist', 'hooks', name);

async function responding(): Promise<string[]> {
  const res = await fetch(`${base}/api/activity`, { headers: { Authorization: `Bearer ${token}` } });
  return ((await res.json()) as Array<{ sessionId: string }>).map((a) => a.sessionId);
}

const units = (sessionId: string) => store.listBySession(sessionId);

describe('hooks run through the launcher', { timeout: 30_000 }, () => {
  it('delivers the Claude prompt and Stop hooks', async () => {
    const session = 'delivery-claude';
    const hook = (name: string) => claudeHook(script(name), launcher);
    await run(claude, hook('claude-prompt.js'), { session_id: session, cwd: empty, prompt: 'hello' });
    expect(await responding()).toContain(session);
    await run(claude, hook('claude-stop.js'), { session_id: session, cwd: empty, last_assistant_message: 'done 完成' });
    expect(units(session).map((u) => u.reply.content)).toEqual(['done 完成']);
    expect(await responding()).not.toContain(session);
  });

  describe.each(codexShells)('Codex through %s', (name, start) => {
    it.skipIf(!start)('delivers the UserPromptSubmit, Interrupt and Stop hooks', async () => {
      const session = `delivery-codex-${name.replace(/\W/g, '-')}`;
      const activity = codexHook(script('codex-activity.js'), launcher);
      const prompt = { hook_event_name: 'UserPromptSubmit', session_id: session, cwd: empty, prompt: 'hello' };
      await run(start!, activity, prompt);
      expect(await responding()).toContain(session);
      await run(start!, activity, { hook_event_name: 'Interrupt', session_id: session });
      expect(await responding()).not.toContain(session);
      const stop = codexHook(script('codex-stop.js'), launcher);
      expect(await run(start!, stop, { session_id: session, cwd: empty, last_assistant_message: 'done 完成' })).toBe('{}');
      expect(units(session).map((u) => u.reply.content)).toEqual(['done 完成']);
    });
  });
});
