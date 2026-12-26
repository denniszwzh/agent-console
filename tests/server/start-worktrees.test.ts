import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { start } from '../../src/server/main.js';
import { UnitStore } from '../../src/server/store.js';

// The real adapter needs the built guard script; no agent runs here.
vi.mock('../../src/agents/claude.js', () => ({ createClaudeAdapter: () => ({}) }));

let root: string;
let repo: string;
let app: FastifyInstance | undefined;
const saved = { home: process.env.AGENT_CONSOLE_HOME, claude: process.env.CLAUDE_CONFIG_DIR };
const restore = (name: string, v: string | undefined) => (v === undefined ? delete process.env[name] : (process.env[name] = v));

beforeEach(() => {
  root = resolve(mkdtempSync(join(tmpdir(), 'ac-start-wt-')));
  repo = join(root, 'repo');
  mkdirSync(join(repo, '.git', 'worktrees', 'x'), { recursive: true });
  mkdirSync(join(root, 'home'));
  process.env.AGENT_CONSOLE_HOME = join(root, 'home');
  process.env.CLAUDE_CONFIG_DIR = join(root, 'claude');
  writeFileSync(join(root, 'home', 'config.json'), JSON.stringify({ port: 0 })); // Any free port.
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  vi.restoreAllMocks();
  restore('AGENT_CONSOLE_HOME', saved.home);
  restore('CLAUDE_CONFIG_DIR', saved.claude);
  rmSync(root, { recursive: true, force: true });
});

const worktree = (name: string) => {
  const wt = join(root, name);
  mkdirSync(wt);
  writeFileSync(join(wt, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'x')}\n`);
  return wt;
};
const records = () => (JSON.parse(readFileSync(join(root, 'home', 'worktrees.json'), 'utf8')) as { worktrees: unknown[] }).worktrees;

describe('server start', () => {
  it('records the outside worktrees of known sessions without anyone listing them', async () => {
    const wt = worktree('known');
    new UnitStore().save({
      id: 'u1', agent: 'claude', sessionId: 's1', cwd: wt, createdAt: new Date().toISOString(),
      reply: { id: 'r', kind: 'reply', content: 'hi', blocks: [] }, files: [], threads: [], status: 'open', warnings: [],
    });
    app = await start({ showToken: false });
    expect(records()).toEqual([{ folder: wt, repo }]);
  });

  it('records the worktree of a turn recovered from a transcript', async () => {
    const wt = worktree('recovered');
    const dir = join(root, 'claude', 'projects', 'p');
    mkdirSync(dir, { recursive: true });
    const at = (sec: number) => new Date(Date.now() - 3_600_000 + sec * 1000).toISOString();
    const rec = (o: object) => `${JSON.stringify({ sessionId: 's2', cwd: wt, entrypoint: 'cli', isSidechain: false, ...o })}\n`;
    writeFileSync(
      join(dir, 's2.jsonl'),
      rec({ type: 'user', uuid: 'a', parentUuid: null, timestamp: at(0), message: { role: 'user', content: 'hello' } }) +
        rec({ type: 'assistant', uuid: 'b', parentUuid: 'a', timestamp: at(5), message: { id: 'm', role: 'assistant', stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] } }) +
        rec({ type: 'system', subtype: 'turn_duration', uuid: 'c', parentUuid: 'b', timestamp: at(6) }),
    );
    app = await start({ showToken: false });
    await vi.waitFor(() => expect(records()).toEqual([{ folder: wt, repo }]), { timeout: 4000 });
  });
});
