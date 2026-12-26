import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { start } from '../../src/server/main.js';
import { launcherContent, launcherNodes, launcherPath, nodeLocations } from '../../src/server/hook-launcher.js';

// The real adapter needs the built guard script; no agent runs here.
vi.mock('../../src/agents/claude.js', () => ({ createClaudeAdapter: () => ({}) }));

let root: string;
let app: FastifyInstance | undefined;
const saved = { home: process.env.AGENT_CONSOLE_HOME, claude: process.env.CLAUDE_CONFIG_DIR };
const restore = (name: string, v: string | undefined) => (v === undefined ? delete process.env[name] : (process.env[name] = v));
const config = (port: number) => writeFileSync(join(root, 'home', 'config.json'), JSON.stringify({ port }));
const printed = () => [...vi.mocked(console.log).mock.calls, ...vi.mocked(console.warn).mock.calls].map((c) => String(c[0]));

beforeEach(() => {
  root = resolve(mkdtempSync(join(tmpdir(), 'ac-start-launcher-')));
  mkdirSync(join(root, 'home'));
  process.env.AGENT_CONSOLE_HOME = join(root, 'home');
  process.env.CLAUDE_CONFIG_DIR = join(root, 'claude');
  config(0); // Any free port.
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  vi.restoreAllMocks();
  restore('AGENT_CONSOLE_HOME', saved.home);
  restore('CLAUDE_CONFIG_DIR', saved.claude);
  rmSync(root, { recursive: true, force: true });
});

describe('server start and the hook launcher', () => {
  it('creates the launcher', async () => {
    app = await start({ showToken: false });
    expect(launcherNodes(readFileSync(launcherPath(), 'utf8'))).toEqual(nodeLocations());
    expect(printed().filter((l) => l.startsWith('Hook launcher'))).toEqual([]);
  });

  it('says so when the recorded Node.js changes', async () => {
    mkdirSync(dirname(launcherPath()));
    writeFileSync(launcherPath(), launcherContent(['/old/node']));
    app = await start({ showToken: false });
    expect(printed()).toContain(`Hook launcher now uses ${nodeLocations()[0]} (was /old/node)`);
  });

  it('writes nothing when the port is taken', async () => {
    const other = createServer();
    await new Promise<void>((done) => other.listen(0, '127.0.0.1', done));
    try {
      config((other.address() as { port: number }).port);
      await expect(start({ showToken: false })).rejects.toThrow(/EADDRINUSE/);
      expect(existsSync(launcherPath())).toBe(false);
    } finally {
      other.close();
    }
  });

  it('still starts when the launcher cannot be written', async () => {
    writeFileSync(join(root, 'home', 'bin'), 'x');
    app = await start({ showToken: false });
    expect(app.server.listening).toBe(true);
    expect(printed().filter((l) => l.startsWith('Hook launcher was not updated: '))).toHaveLength(1);
  });
});
