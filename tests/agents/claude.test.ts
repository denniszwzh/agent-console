import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentEvent, RunRequest } from '../../src/agents/adapter.js';
import {
  buildClaudeArgs,
  createClaudeAdapter,
  guardSettings,
  parseClaudeStream,
  type ClaudeAdapterOptions,
} from '../../src/agents/claude.js';
import type { VersionRead } from '../../src/agents/claude-version.js';

const req: RunRequest = { parentSessionId: 'parent-1', fork: true, prompt: 'SECRET PROMPT "q" \\ x', cwd: '.' };

const SETTINGS = guardSettings('N', 'S');

async function* lines(arr: string[]): AsyncIterable<string> {
  for (const l of arr) yield l;
}
async function collect(it: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const e of it) out.push(e);
  return out;
}
const fixture = fs
  .readFileSync(path.join(import.meta.dirname, '..', 'fixtures', 'claude-stream-fork.jsonl'), 'utf8')
  .split('\n')
  .filter(Boolean);

describe('guardSettings', () => {
  const settings = (args: string[]) => ({
    // Verified with Claude Code 2.1.302: flag settings win over project and local settings (docs/manual-test-claude.md).
    disableAllHooks: false,
    // Every tool goes through the guard, not only the shells.
    hooks: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'N', args, timeout: 30, onFailure: 'block' }] }] },
  });

  it('starts the guard without a shell and blocks the tool when it cannot run', () => {
    expect(JSON.parse(guardSettings('N', 'S'))).toEqual(settings(['S']));
  });

  it('tells the guard when the folder is gone', () => {
    expect(JSON.parse(guardSettings('N', 'S', true))).toEqual(settings(['S', 'folder-gone']));
  });
});

describe('buildClaudeArgs', () => {
  it('includes --fork-session only when fork is true', () => {
    expect(buildClaudeArgs({ ...req, fork: true }, SETTINGS)).toContain('--fork-session');
    expect(buildClaudeArgs({ ...req, fork: false }, SETTINGS)).not.toContain('--fork-session');
  });

  it('never puts the prompt in argv', () => {
    expect(buildClaudeArgs(req, SETTINGS).join(' ')).not.toContain('SECRET');
  });

  it('always locks down tools and MCP', () => {
    const a = buildClaudeArgs({ ...req, fork: false }, SETTINGS);
    expect(a).toContain('--strict-mcp-config');
    expect(a).not.toContain('--mcp-config');
    expect(a[a.indexOf('--tools') + 1]).toBe('Read,Grep,Glob,Bash,PowerShell');
    // Removing tools changes the request prefix and defeats the main session's prompt cache;
    // write tools are blocked by the --settings guard hook instead.
    expect(a).not.toContain('--disallowedTools');
    expect(JSON.parse(a[a.indexOf('--settings') + 1])).toEqual(JSON.parse(SETTINGS));
    expect(a[a.indexOf('--permission-mode') + 1]).toBe('default');
  });

  it('keeps user-level hooks and plugins out of forks', () => {
    const a = buildClaudeArgs(req, SETTINGS);
    expect(a[a.indexOf('--setting-sources') + 1]).toBe('project,local');
  });

  it('matches the documented argv shape', () => {
    expect(buildClaudeArgs(req, SETTINGS)).toEqual([
      '-p', '--resume', 'parent-1', '--fork-session', '--output-format', 'stream-json', '--verbose',
      '--tools', 'Read,Grep,Glob,Bash,PowerShell',
      '--strict-mcp-config', '--permission-mode', 'default', '--settings', SETTINGS,
      '--setting-sources', 'project,local',
    ]);
  });
});

describe('parseClaudeStream', () => {
  it('turns a real fork run into session, text, done', async () => {
    const ev = await collect(parseClaudeStream(lines(fixture)));
    expect(ev.map((e) => e.type)).toEqual(['session', 'text', 'done']);
    expect(ev[0]).toEqual({ type: 'session', sessionId: 'd30b440b-9fbf-4a85-9966-e4edb368ad42' });
    const text = ev[1] as { text: string };
    const done = ev[2] as { finalText: string };
    expect(text.text).toContain('blocked by agent-console read-only guard');
    expect(done.finalText).toBe(text.text);
  });

  it('emits error when result.is_error is true', async () => {
    const ev = await collect(
      parseClaudeStream(
        lines([
          JSON.stringify({ type: 'system', subtype: 'init', session_id: 's1' }),
          JSON.stringify({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'boom', session_id: 's1' }),
        ]),
      ),
    );
    expect(ev).toEqual([
      { type: 'session', sessionId: 's1' },
      { type: 'error', message: 'boom' },
    ]);
  });

  it('falls back to subtype for the error message', async () => {
    const ev = await collect(
      parseClaudeStream(lines([JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true, session_id: 's1' })])),
    );
    expect(ev[ev.length - 1]).toEqual({ type: 'error', message: 'error_max_turns' });
  });

  it('skips non-JSON lines and blank lines', async () => {
    const ev = await collect(
      parseClaudeStream(
        lines([
          'garbage',
          '',
          '{"type":',
          JSON.stringify({
            type: 'assistant',
            session_id: 's2',
            message: { content: [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }] },
          }),
          JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'ab', session_id: 's2' }),
        ]),
      ),
    );
    expect(ev).toEqual([
      { type: 'session', sessionId: 's2' },
      { type: 'text', text: 'a\nb' },
      { type: 'done', finalText: 'ab' },
    ]);
  });

  it('ignores assistant messages without text and anything after the result', async () => {
    const ev = await collect(
      parseClaudeStream(
        lines([
          JSON.stringify({ type: 'assistant', session_id: 's3', message: { content: [{ type: 'tool_use', name: 'Bash' }] } }),
          JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'x', session_id: 's3' }),
          JSON.stringify({ type: 'assistant', session_id: 's3', message: { content: [{ type: 'text', text: 'late' }] } }),
        ]),
      ),
    );
    expect(ev.map((e) => e.type)).toEqual(['session', 'done']);
  });
});

describe('createClaudeAdapter.run', () => {
  let home: string;
  const prev = process.env.AGENT_CONSOLE_HOME;
  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-claude-'));
    process.env.AGENT_CONSOLE_HOME = home;
  });
  afterEach(() => {
    if (prev === undefined) delete process.env.AGENT_CONSOLE_HOME;
    else process.env.AGENT_CONSOLE_HOME = prev;
    fs.rmSync(home, { recursive: true, force: true });
  });

  let guardStub: string;
  const supported = async (): Promise<VersionRead> => ({ status: 'ok', version: '2.1.295' });
  function fake(body: string, opts: ClaudeAdapterOptions = {}) {
    guardStub = path.join(home, 'dist', 'hooks', 'claude-guard.js');
    fs.mkdirSync(path.dirname(guardStub), { recursive: true });
    fs.writeFileSync(guardStub, '');
    const file = path.join(home, 'fake-claude.mjs');
    fs.writeFileSync(file, body);
    return createClaudeAdapter({ bin: process.execPath, binArgs: [file], guardScript: guardStub, readVersion: supported, ...opts });
  }

  const ask = { parentSessionId: 'p', fork: true, prompt: 'x' };
  /** Answers with its own arguments. */
  const ECHO_ARGS = `
    process.stdin.resume();
    console.log(JSON.stringify({ type: 'result', is_error: false, result: JSON.stringify(process.argv.slice(2)), session_id: 'i' }));`;
  const argvOf = (ev: AgentEvent[]) => JSON.parse((ev.at(-1) as { finalText: string }).finalText) as string[];
  const guardOf = (argv: string[]) => JSON.parse(argv[argv.indexOf('--settings') + 1]).hooks.PreToolUse[0].hooks[0];

  it('throws when the guard script does not exist (never run unguarded)', () => {
    expect(() => createClaudeAdapter({ bin: 'x', guardScript: path.join(home, 'missing.js') })).toThrow(/guard script/i);
  });

  it('passes the prompt via stdin, sets AGENT_CONSOLE_FORK, and streams events', async () => {
    const adapter = fake(`
      let data = '';
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (c) => (data += c));
      process.stdin.on('end', () => {
        const text = JSON.stringify({ stdin: data, fork: process.env.AGENT_CONSOLE_FORK, locks: process.env.GIT_OPTIONAL_LOCKS, argv: process.argv.slice(2) });
        console.log(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'new-id' }));
        console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: 'new-id' }));
      });`);
    const prompt = '請逐字重複：「引號"與\\反斜線\'」\n第二行';
    const ev = await collect(adapter.run({ parentSessionId: 'p', fork: true, prompt, cwd: home }));
    expect(ev[0]).toEqual({ type: 'session', sessionId: 'new-id' });
    const done = ev[1] as { type: string; finalText: string };
    expect(done.type).toBe('done');
    const got = JSON.parse(done.finalText);
    expect(got.stdin).toBe(prompt);
    expect(got.fork).toBe('1');
    expect(got.locks).toBe('0');
    expect(got.argv).toContain('--strict-mcp-config');
    expect(got.argv.join(' ')).not.toContain('引號');
  });

  it('emits an error with the stderr tail when the process exits without a result', async () => {
    const adapter = fake(`console.error('kaboom'); process.exit(3);`);
    const ev = await collect(adapter.run({ parentSessionId: 'p', fork: true, prompt: 'x', cwd: home }));
    const last = ev[ev.length - 1] as { type: string; message: string };
    expect(last.type).toBe('error');
    expect(last.message).toContain('kaboom');
    expect(last.message).toContain('3');
  });

  it('emits an error when the binary cannot be spawned', async () => {
    fake('');
    const bin = path.join(home, 'no-such-binary');
    const adapter = createClaudeAdapter({ bin, guardScript: guardStub, readVersion: supported });
    const ev = await collect(adapter.run({ ...ask, cwd: home }));
    expect(ev).toEqual([{ type: 'error', message: expect.stringContaining(`failed to start ${bin}: `) }]);
  });

  it('emits an error when the version cannot be read because the binary is missing', async () => {
    fake('');
    const bin = path.join(home, 'no-such-binary');
    const adapter = createClaudeAdapter({ bin, guardScript: guardStub });
    const ev = await collect(adapter.run({ ...ask, cwd: home }));
    expect(ev).toEqual([{ type: 'error', message: expect.stringContaining(`failed to start ${bin}: `) }]);
  });

  it('ends the version read when the question is cancelled', async () => {
    const pidFile = path.join(home, 'version.pid');
    const adapter = fake(
      `import fs from 'node:fs';
      if (process.argv.includes('--version')) {
        fs.writeFileSync(${JSON.stringify(`${pidFile}.new`)}, String(process.pid));
        fs.renameSync(${JSON.stringify(`${pidFile}.new`)}, ${JSON.stringify(pidFile)});
        setInterval(() => {}, 1000);
      }`,
      { readVersion: undefined },
    );
    const ac = new AbortController();
    const result = collect(adapter.run({ ...ask, cwd: home }, ac.signal));
    // Well under the 10 s after which the version read gives up by itself.
    await vi.waitFor(() => expect(fs.existsSync(pidFile)).toBe(true), { timeout: 8000 });
    const cancelled = Date.now();
    ac.abort();
    expect(await result).toEqual([{ type: 'error', message: 'aborted' }]);
    expect(Date.now() - cancelled).toBeLessThan(1500);
    const pid = Number(fs.readFileSync(pidFile, 'utf8'));
    await vi.waitFor(() => expect(() => process.kill(pid, 0)).toThrow(), { timeout: 10_000 });
  }, 30_000);

  it('takes less along when it runs in the place of a deleted worktree', async () => {
    const adapter = fake(ECHO_ARGS);
    const runWith = async (folderGone?: boolean) => {
      const argv = argvOf(await collect(adapter.run({ ...ask, cwd: home, folderGone })));
      return { sources: argv[argv.indexOf('--setting-sources') + 1], guard: guardOf(argv).args as string[] };
    };
    expect(await runWith()).toEqual({ sources: 'project,local', guard: [guardStub] });
    // The main folder's own local settings never applied in the worktree.
    expect(await runWith(true)).toEqual({ sources: 'project', guard: [guardStub, 'folder-gone'] });
  });

  it('kills the child when the signal aborts', async () => {
    const adapter = fake(`setInterval(() => {}, 1000); process.stdin.resume();`);
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 300);
    const started = Date.now();
    const ev = await collect(adapter.run({ parentSessionId: 'p', fork: true, prompt: 'x', cwd: home }, ac.signal));
    expect(Date.now() - started).toBeLessThan(10000);
    expect(ev[ev.length - 1].type).toBe('error');
  });

  it('neither writes nor reads a guard settings file', async () => {
    // Left by an older version, which may still be running.
    const old = path.join(home, 'guard-settings.json');
    fs.writeFileSync(old, '{}');
    const adapter = fake(ECHO_ARGS);
    const argv = argvOf(await collect(adapter.run({ ...ask, cwd: home })));
    expect(argv).toEqual(buildClaudeArgs({ ...ask, cwd: home }, guardSettings(fs.realpathSync(process.execPath), guardStub)));
    argvOf(await collect(adapter.run({ ...ask, cwd: home, folderGone: true })));
    expect(fs.readFileSync(old, 'utf8')).toBe('{}');
    expect(fs.readdirSync(home).filter((f) => f.startsWith('guard-settings'))).toEqual(['guard-settings.json']);
  });

  it('starts the guard with the first Node.js location that is still there', async () => {
    const adapter = fake(ECHO_ARGS, { nodes: [path.join(home, 'gone', 'node.exe'), process.execPath] });
    expect(guardOf(argvOf(await collect(adapter.run({ ...ask, cwd: home })))).command).toBe(process.execPath);
  });

  it('reads the version again for every question', async () => {
    const versionFile = path.join(home, 'version.txt');
    const adapter = fake(
      `import fs from 'node:fs';
      if (process.argv.includes('--version')) console.log(fs.readFileSync(${JSON.stringify(versionFile)}, 'utf8') + ' (Claude Code)');
      else {${ECHO_ARGS}}`,
      { readVersion: undefined },
    );
    fs.writeFileSync(versionFile, '2.1.294');
    expect((await collect(adapter.run({ ...ask, cwd: home }))).at(-1)?.type).toBe('error');
    fs.writeFileSync(versionFile, '2.1.295');
    expect((await collect(adapter.run({ ...ask, cwd: home }))).at(-1)?.type).toBe('done');
    fs.writeFileSync(versionFile, '2.1.294');
    expect((await collect(adapter.run({ ...ask, cwd: home }))).at(-1)?.type).toBe('error');
  }, 30_000);

  describe('refuses before it starts Claude', () => {
    const marker = () => path.join(home, 'started');
    const recording = (opts: ClaudeAdapterOptions = {}) =>
      fake(`import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(marker())}, '');`, opts);
    const refusal = async (adapter: ReturnType<typeof fake>, signal?: AbortSignal) => {
      const ev = await collect(adapter.run({ ...ask, cwd: home }, signal));
      expect(fs.existsSync(marker())).toBe(false);
      expect(ev).toHaveLength(1);
      return ev[0];
    };
    const reading = (read: VersionRead) => recording({ readVersion: async () => read });

    it('would notice a start', async () => {
      await collect(recording().run({ ...ask, cwd: home }));
      expect(fs.existsSync(marker())).toBe(true);
    });

    it('when Node.js is gone from every location', async () => {
      const adapter = recording({ nodes: [path.join(home, 'a', 'node'), path.join(home, 'b', 'node')] });
      expect(await refusal(adapter)).toEqual({ type: 'error', message: 'Node.js was moved or removed; restart Agent Console' });
    });

    it('when the guard script was deleted after the start', async () => {
      const adapter = recording();
      fs.rmSync(guardStub);
      expect(await refusal(adapter)).toEqual({ type: 'error', message: expect.stringContaining(`guard script not found: ${guardStub}`) });
    });

    it.each<[VersionRead, string]>([
      [{ status: 'ok', version: '2.1.294' }, 'Update Claude Code to 2.1.295 or newer to ask questions'],
      [{ status: 'unreadable' }, 'Could not read the Claude Code version; try again'],
      [{ status: 'failed', message: 'spawn ENOENT' }, `failed to start ${process.execPath}: spawn ENOENT`],
      [{ status: 'aborted' }, 'aborted'],
    ])('when the version read is %o', async (read, message) => {
      expect(await refusal(reading(read))).toEqual({ type: 'error', message });
    });

    it('when the question is cancelled just as the version arrives', async () => {
      const ac = new AbortController();
      const adapter = recording({
        readVersion: async () => {
          ac.abort();
          return { status: 'ok', version: '2.1.295' };
        },
      });
      expect(await refusal(adapter, ac.signal)).toEqual({ type: 'error', message: 'aborted' });
    });
  });
});
