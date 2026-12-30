import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { createCodexAdapter } from '../../src/agents/codex.js';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import { start } from '../../src/server/main.js';
import { usePathOnlyForPrograms } from '../../src/server/program-lookup.js';

const SWITCH = 'NoDefaultCurrentDirectoryInExePath';
const seen = vi.hoisted(() => ({ atAdapterCreation: [] as (string | undefined)[] }));

// The real adapter needs the built guard script, so the one made by start() is a stub that notes the switch.
vi.mock('../../src/agents/claude.js', async (original) => ({
  ...(await original<typeof import('../../src/agents/claude.js')>()),
  createClaudeAdapter: () => {
    seen.atAdapterCreation.push(process.env.NoDefaultCurrentDirectoryInExePath);
    return {};
  },
}));

let root: string;
let app: FastifyInstance | undefined;
let saved: NodeJS.ProcessEnv;

beforeEach(() => {
  root = resolve(mkdtempSync(join(tmpdir(), 'ac-start-lookup-')));
  saved = { ...process.env };
  mkdirSync(join(root, 'home'));
  writeFileSync(join(root, 'home', 'config.json'), JSON.stringify({ port: 0 }));
  process.env.AGENT_CONSOLE_HOME = join(root, 'home');
  process.env.CLAUDE_CONFIG_DIR = join(root, 'claude');
  process.env.CODEX_HOME = join(root, 'codex');
  // A shell that already has the switch would hide a missing one.
  delete process.env[SWITCH];
  seen.atAdapterCreation = [];
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  vi.restoreAllMocks();
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
  Object.assign(process.env, saved);
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('usePathOnlyForPrograms', () => {
  it('sets the switch on Windows', () => {
    const env: NodeJS.ProcessEnv = {};
    usePathOnlyForPrograms(env, 'win32');
    expect(env).toEqual({ [SWITCH]: '1' });
  });

  it('changes nothing elsewhere', () => {
    const env: NodeJS.ProcessEnv = {};
    usePathOnlyForPrograms(env, 'linux');
    usePathOnlyForPrograms(env, 'darwin');
    expect(env).toEqual({});
  });
});

describe.runIf(process.platform === 'win32')('programs in a project folder on Windows', () => {
  /** The last event of a question asked in a folder that holds its own claude.exe and codex.exe; none is on PATH. */
  async function ask(adapter: AgentAdapter): Promise<string> {
    const cwd = join(root, 'project');
    mkdirSync(cwd, { recursive: true });
    for (const name of ['claude.exe', 'codex.exe']) {
      copyFileSync(join(process.env.SystemRoot!, 'System32', 'whoami.exe'), join(cwd, name));
    }
    process.env.PATH = join(root, 'empty');
    let last = '';
    const req = { parentSessionId: 'abc-123', prompt: 'hi', cwd, fork: true };
    for await (const ev of adapter.run(req, new AbortController().signal)) last = JSON.stringify(ev);
    return last;
  }

  async function adapters(): Promise<[string, AgentAdapter][]> {
    const guardScript = join(root, 'guard.js');
    writeFileSync(guardScript, '');
    const { createClaudeAdapter } = await vi.importActual<typeof import('../../src/agents/claude.js')>('../../src/agents/claude.js');
    return [
      ['claude', createClaudeAdapter({ guardScript, readVersion: async () => ({ status: 'ok', version: '99.0.0' }) })],
      ['codex', createCodexAdapter({ listMcpServers: async () => [] })],
    ];
  }

  it('are not started for a question once the server has started', async () => {
    app = await start({ showToken: false });
    for (const [name, adapter] of await adapters()) expect(await ask(adapter)).toContain(`spawn ${name} ENOENT`);
  });

  it('would be started without the switch', async () => {
    for (const [, adapter] of await adapters()) expect(await ask(adapter)).toMatch(/exited with code 1/);
  });

  it('has the switch before the agents are set up', async () => {
    app = await start({ showToken: false });
    expect(seen.atAdapterCreation).toEqual(['1']);
  });
});
