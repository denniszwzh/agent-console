import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AgentEvent, RunRequest } from '../../src/agents/adapter.js';
import {
  buildCodexArgs,
  createCodexAdapter,
  listCodexMcpServers,
  parseCodexStream,
} from '../../src/agents/codex.js';

const req: RunRequest = { parentSessionId: 'parent-1', fork: true, prompt: 'SECRET PROMPT "q" \\ x', cwd: '.' };

async function* lines(arr: string[]): AsyncIterable<string> {
  for (const l of arr) yield l;
}
async function collect(it: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}
const fixtureLines = (name: string) =>
  fs.readFileSync(path.join(import.meta.dirname, '..', 'fixtures', name), 'utf8').split('\n').filter(Boolean);

describe('buildCodexArgs', () => {
  const ISOLATION = ['--disable', 'plugins', '--disable', 'apps', '-c', 'features.hooks=false'];

  it('forks with -s read-only and the isolation flags placed before the subcommand', () => {
    expect(buildCodexArgs({ ...req, fork: true })).toEqual(['exec', '-s', 'read-only', ...ISOLATION, '--json', 'fork', 'parent-1', '-']);
  });

  it('resumes with -s read-only and the isolation flags placed before the subcommand', () => {
    expect(buildCodexArgs({ ...req, fork: false })).toEqual(['exec', '-s', 'read-only', ...ISOLATION, '--json', 'resume', 'parent-1', '-']);
  });

  it('disables every configured MCP server by name', () => {
    expect(buildCodexArgs(req, ['node_repl', 'my-notion2'])).toEqual([
      'exec', '-s', 'read-only', ...ISOLATION,
      '-c', 'mcp_servers.node_repl.enabled=false',
      '-c', 'mcp_servers.my-notion2.enabled=false',
      '--json', 'fork', 'parent-1', '-',
    ]);
  });

  it('refuses MCP server names that cannot be addressed as a bare -c key', () => {
    for (const bad of ['a.b', 'with space', '"q"', '', 'x=y']) expect(() => buildCodexArgs(req, [bad])).toThrow(/MCP server/);
  });

  it('never puts the prompt in argv', () => {
    expect(buildCodexArgs(req).join(' ')).not.toContain('SECRET');
  });

  it('rejects ids that could be parsed as flags', () => {
    for (const bad of ['--oss', '-c', '', 'a b', 'x;y']) expect(() => buildCodexArgs({ ...req, parentSessionId: bad })).toThrow(/invalid/i);
  });
});

describe('parseCodexStream', () => {
  it('maps the fork fixture to session, text, done', async () => {
    const ev = await collect(parseCodexStream(lines(fixtureLines('codex-fork.jsonl'))));
    expect(ev).toEqual([
      { type: 'session', sessionId: '01a1dd95-f8c5-7380-8dde-9aff6533a935' },
      { type: 'text', text: 'I replied: hi' },
      { type: 'done', finalText: 'I replied: hi' },
    ]);
  });

  it('maps a plain exec and a shell run (command items ignored)', async () => {
    const exec = await collect(parseCodexStream(lines(fixtureLines('codex-exec.jsonl'))));
    expect(exec.map((e) => e.type)).toEqual(['session', 'text', 'done']);
    const shell = await collect(parseCodexStream(lines(fixtureLines('codex-exec-shell.jsonl'))));
    expect(shell[0].type).toBe('session');
    expect(shell[shell.length - 1].type).toBe('done');
    expect(shell.every((e) => e.type !== 'error')).toBe(true);
  });

  it('uses the LAST agent message as finalText when narration precedes the answer', async () => {
    const ev = await collect(parseCodexStream(lines(fixtureLines('codex-exec-apply-patch-blocked.jsonl'))));
    const texts = ev.filter((e): e is Extract<AgentEvent, { type: 'text' }> => e.type === 'text');
    expect(texts.length).toBeGreaterThan(1);
    const done = ev[ev.length - 1] as { type: string; finalText: string };
    expect(done.type).toBe('done');
    expect(done.finalText).toBe(texts[texts.length - 1].text);
  });

  it('resume reuses the parent thread id', async () => {
    const ev = await collect(parseCodexStream(lines(fixtureLines('codex-resume.jsonl'))));
    expect(ev[0]).toEqual({ type: 'session', sessionId: '01a1dd95-2d4f-7b60-99eb-5e63136a8137' });
  });

  it('emits error for turn.failed and error events, then stops', async () => {
    const failed = await collect(
      parseCodexStream(
        lines([
          JSON.stringify({ type: 'thread.started', thread_id: 't' }),
          JSON.stringify({ type: 'turn.failed', error: { message: 'rate limited' } }),
          JSON.stringify({ type: 'turn.completed' }),
        ]),
      ),
    );
    expect(failed).toEqual([
      { type: 'session', sessionId: 't' },
      { type: 'error', message: 'rate limited' },
    ]);
  });

  it('treats a transient error event as non-terminal: a later turn.completed still gives done', async () => {
    const ev = await collect(
      parseCodexStream(
        lines([
          JSON.stringify({ type: 'thread.started', thread_id: 't' }),
          JSON.stringify({ type: 'error', message: 'Reconnecting... 1/5' }),
          JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'ok' } }),
          JSON.stringify({ type: 'turn.completed' }),
        ]),
      ),
    );
    expect(ev.map((e) => e.type)).toEqual(['session', 'text', 'done']);
  });

  it('reports the last error message when the stream ends without turn.completed', async () => {
    const ev = await collect(
      parseCodexStream(lines([JSON.stringify({ type: 'error', message: 'first' }), JSON.stringify({ type: 'error', message: 'boom' })])),
    );
    expect(ev).toEqual([{ type: 'error', message: 'boom' }]);
  });

  it('skips garbage and blank lines; a stream without turn.completed yields no terminal event', async () => {
    const ev = await collect(parseCodexStream(lines(['', 'garbage', '{"type":', JSON.stringify({ type: 'thread.started', thread_id: 't' })])));
    expect(ev).toEqual([{ type: 'session', sessionId: 't' }]);
  });
});

describe('createCodexAdapter.run', () => {
  let home: string;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-codex-'));
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  function fake(body: string, servers: string[] = []) {
    const file = path.join(home, 'fake-codex.mjs');
    fs.writeFileSync(file, body);
    return createCodexAdapter({ bin: process.execPath, binArgs: [file], listMcpServers: async () => servers });
  }

  it('is a codex adapter', () => {
    expect(createCodexAdapter().kind).toBe('codex');
  });

  it('passes the prompt via stdin, sets AGENT_CONSOLE_FORK, and streams events', async () => {
    const adapter = fake(`
      let data = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (c) => (data += c));
      process.stdin.on('end', () => {
        const text = JSON.stringify({ stdin: data, fork: process.env.AGENT_CONSOLE_FORK, argv: process.argv.slice(2) });
        console.log(JSON.stringify({ type: 'thread.started', thread_id: 'new-id' }));
        console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text } }));
        console.log(JSON.stringify({ type: 'turn.completed' }));
      });`);
    const prompt = '請逐字重複：「引號"與\\反斜線」\n第二行';
    const ev = await collect(adapter.run({ parentSessionId: 'p', fork: true, prompt, cwd: home }));
    expect(ev.map((e) => e.type)).toEqual(['session', 'text', 'done']);
    expect(ev[0]).toEqual({ type: 'session', sessionId: 'new-id' });
    const got = JSON.parse((ev[2] as { finalText: string }).finalText);
    expect(got.stdin).toBe(prompt);
    expect(got.fork).toBe('1');
    expect(got.argv).toEqual(['exec', '-s', 'read-only', '--disable', 'plugins', '--disable', 'apps', '-c', 'features.hooks=false', '--json', 'fork', 'p', '-']);
  });

  it('disables the listed MCP servers in the spawned argv', async () => {
    const adapter = fake(
      `console.log(JSON.stringify({ type: 'thread.started', thread_id: 'i' }));
       console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(process.argv.slice(2)) } }));
       console.log(JSON.stringify({ type: 'turn.completed' }));`,
      ['node_repl'],
    );
    const ev = await collect(adapter.run({ parentSessionId: 'p', fork: false, prompt: 'x', cwd: home }));
    const argv = JSON.parse((ev[ev.length - 1] as { finalText: string }).finalText) as string[];
    expect(argv.join(' ')).toContain('-c mcp_servers.node_repl.enabled=false --json resume p -');
  });

  it('looks for MCP servers in the folder that takes the place of a deleted worktree', async () => {
    const asked: (string | undefined)[] = [];
    const file = path.join(home, 'fake-codex.mjs');
    fs.writeFileSync(file, `
      console.log(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: process.argv.slice(2).join(' ') } }));
      console.log(JSON.stringify({ type: 'turn.completed' }));`);
    const adapter = createCodexAdapter({ bin: process.execPath, binArgs: [file], listMcpServers: async (cwd) => (asked.push(cwd), ['proj']) });
    const text = async (folderGone?: boolean) =>
      ((await collect(adapter.run({ parentSessionId: 'p', fork: true, prompt: 'x', cwd: home, folderGone }))).at(-1) as { finalText: string }).finalText;
    await text();
    expect(await text(true)).toContain('-c mcp_servers.proj.enabled=false');
    expect(asked).toEqual([undefined, home]);
  });

  it('fails closed (no exec spawned) when the MCP servers cannot be listed', async () => {
    const marker = path.join(home, 'spawned.txt');
    const file = path.join(home, 'fake-codex.mjs');
    fs.writeFileSync(file, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'x');`);
    const adapter = createCodexAdapter({
      bin: process.execPath,
      binArgs: [file],
      listMcpServers: async () => {
        throw new Error('boom');
      },
    });
    const ev = await collect(adapter.run({ parentSessionId: 'p', fork: true, prompt: 'x', cwd: home }));
    expect(ev).toEqual([{ type: 'error', message: 'Could not list Codex MCP servers to disable them: boom' }]);
    expect(fs.existsSync(marker)).toBe(false);
  });

  it('ignores stderr noise when the run succeeds', async () => {
    const adapter = fake(`
      console.error('ERROR codex_api::endpoint::responses_websocket: failed to connect');
      console.log(JSON.stringify({ type: 'thread.started', thread_id: 'i' }));
      console.log(JSON.stringify({ type: 'turn.completed' }));`);
    const ev = await collect(adapter.run({ parentSessionId: 'p', fork: false, prompt: 'x', cwd: home }));
    expect(ev[ev.length - 1]).toEqual({ type: 'done', finalText: '' });
  });

  it('emits an error with the stderr tail on a non-zero exit without a turn', async () => {
    const adapter = fake(`console.error('kaboom'); process.exit(3);`);
    const ev = await collect(adapter.run({ parentSessionId: 'p', fork: true, prompt: 'x', cwd: home }));
    const last = ev[ev.length - 1] as { type: string; message: string };
    expect(last.type).toBe('error');
    expect(last.message).toContain('kaboom');
    expect(last.message).toContain('3');
  });

  it('emits an error when the exit is non-zero even after turn.completed', async () => {
    const adapter = fake(`
      console.log(JSON.stringify({ type: 'turn.completed' }));
      process.exitCode = 1;`);
    const ev = await collect(adapter.run({ parentSessionId: 'p', fork: true, prompt: 'x', cwd: home }));
    expect(ev[ev.length - 1].type).toBe('error');
    expect(ev.some((e) => e.type === 'done')).toBe(false);
  });

  it('emits an error when the stream ends without turn.completed', async () => {
    const adapter = fake(`console.log(JSON.stringify({ type: 'thread.started', thread_id: 'i' }));`);
    const ev = await collect(adapter.run({ parentSessionId: 'p', fork: true, prompt: 'x', cwd: home }));
    expect(ev[ev.length - 1].type).toBe('error');
  });

  it('emits an error when the binary cannot be spawned', async () => {
    const adapter = createCodexAdapter({ bin: path.join(home, 'no-such-binary') });
    const ev = await collect(adapter.run({ parentSessionId: 'p', fork: true, prompt: 'x', cwd: home }));
    expect(ev[ev.length - 1].type).toBe('error');
  });

  it('reports an invalid parent id as an error event instead of spawning', async () => {
    const adapter = createCodexAdapter({ bin: path.join(home, 'no-such-binary') });
    const ev = await collect(adapter.run({ parentSessionId: '--oss', fork: true, prompt: 'x', cwd: home }));
    expect(ev).toHaveLength(1);
    expect(ev[0].type).toBe('error');
  });

  it('kills the child and reports aborted', async () => {
    const adapter = fake(`setInterval(() => {}, 1000);`);
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(), 300);
    const ev = await collect(adapter.run({ parentSessionId: 'p', fork: true, prompt: 'x', cwd: home }, ctl.signal));
    expect(ev[ev.length - 1]).toEqual({ type: 'error', message: 'aborted' });
  });
});

describe('listCodexMcpServers', () => {
  let home: string;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-codex-mcp-'));
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  const fakeBin = (body: string) => {
    const file = path.join(home, 'fake-codex.mjs');
    fs.writeFileSync(file, body);
    return { bin: process.execPath, binArgs: [file] };
  };

  it('runs `mcp list --json --disable plugins` and returns the server names', async () => {
    const o = fakeBin(`
      const argv = process.argv.slice(2);
      if (argv.join(' ') !== 'mcp list --json --disable plugins') process.exit(9);
      console.log(JSON.stringify([{ name: 'node_repl', enabled: true }, { name: 'notion', enabled: false }]));`);
    expect(await listCodexMcpServers(o)).toEqual(['node_repl', 'notion']);
  });

  it('rejects on a non-zero exit or output that is not a JSON array', async () => {
    await expect(listCodexMcpServers(fakeBin('process.exit(2);'))).rejects.toThrow(/code 2/);
    await expect(listCodexMcpServers(fakeBin('console.log("Error: failed");'))).rejects.toThrow();
    await expect(listCodexMcpServers(fakeBin('console.log("{}");'))).rejects.toThrow();
  });
});
