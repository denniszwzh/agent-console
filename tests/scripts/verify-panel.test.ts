import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
// @ts-expect-error plain ESM script without type declarations
import { backupData, copyData, restartDifferences } from '../../.claude/skills/verify-panel/scripts/data-copy.mjs';
// @ts-expect-error plain ESM script without type declarations
import { CANNED_REPLY, startFakeModel } from '../../.claude/skills/verify-panel/scripts/fake-model.mjs';
// @ts-expect-error plain ESM script without type declarations
import { isolatedEnv, removeIsolated } from '../../.claude/skills/verify-panel/scripts/isolated.mjs';
// @ts-expect-error plain ESM script without type declarations
import { CLAUDE_HOME, CODEX_HOME, LIVE_HOME, REPO, Report, cleanEnv } from '../../.claude/skills/verify-panel/scripts/panel.mjs';
// @ts-expect-error plain ESM script without type declarations
import { Run, cleanupPlan, hookSettings, removeRun } from '../../.claude/skills/verify-panel/scripts/runs.mjs';
// @ts-expect-error plain ESM script without type declarations
import { expectedRoot } from '../../.claude/skills/verify-panel/scripts/view-checks.mjs';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-verify-skill-'));
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const write = (file: string, content: unknown) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content));
};

describe('verify-panel: copy of the data folder', () => {
  it('leaves out secrets, logs and the live addresses, and keeps the other settings', async () => {
    const from = path.join(dir, 'live');
    const to = path.join(dir, 'copy');
    for (const f of ['token', 'auth.json', 'sessions.json', 'server.json', 'panel.log', 'tls/key.pem', 'units/.x.tmp']) write(path.join(from, f), 'secret');
    write(path.join(from, 'units/u1.json'), { id: 'u1' });
    write(path.join(from, 'worktrees.json'), { version: 1, worktrees: [] });
    write(path.join(from, 'config.json'), { port: 4317, remote: { enabled: true }, drawingHints: 'off' });
    fs.utimesSync(path.join(from, 'units/u1.json'), 1000, 1000);

    await copyData(from, to, 4398);

    expect(fs.readdirSync(to).sort()).toEqual(['config.json', 'units', 'worktrees.json']);
    expect(fs.readdirSync(path.join(to, 'units'))).toEqual(['u1.json']);
    expect(fs.statSync(path.join(to, 'units/u1.json')).mtimeMs).toBe(1_000_000);
    expect(JSON.parse(fs.readFileSync(path.join(to, 'config.json'), 'utf8'))).toEqual({ port: 4398, drawingHints: 'off' });
    await expect(copyData(from, from, 4398)).rejects.toThrow();
  });
});

describe('verify-panel: expected project of a start folder', () => {
  it('follows git, then the records of deleted worktrees, and does not guess', () => {
    const repo = path.join(dir, 'repo');
    const worktree = path.join(dir, 'wt');
    const gone = path.join(dir, 'gone');
    const plain = path.join(dir, 'plain');
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
    fs.mkdirSync(plain);
    write(path.join(worktree, '.git'), `gitdir: ${path.join(repo, '.git', 'worktrees', 'wt')}\n`);

    expect(expectedRoot(path.join(repo, 'src'), [])).toBe(repo);
    expect(expectedRoot(worktree, [])).toBe(repo);
    expect(expectedRoot(plain, [])).toBe(plain);
    expect(expectedRoot(path.join(gone, 'src'), [{ folder: gone, repo }])).toBe(repo);
    expect(expectedRoot(gone, [])).toBeUndefined();
    expect(expectedRoot(gone, [{ folder: gone, repo: path.join(dir, 'no-repo') }])).toBeUndefined();
  });
});

describe('verify-panel: backup', () => {
  it('leaves out secrets, and shares the space of files that did not change', async () => {
    const home = path.join(dir, 'home');
    for (const f of ['token', 'auth.json', 'sessions.json', 'server.json', 'panel.log', 'tls/key.pem']) write(path.join(home, f), 'secret');
    for (const f of ['units/u1.json', 'units/u2.json', 'config.json']) write(path.join(home, f), { v: 1 });

    const first = await backupData(home, new Date(2026, 0, 2, 3, 4, 5));
    expect(path.basename(first.folder)).toBe('home-backup-20260102-030405');
    expect((fs.readdirSync(first.folder, { recursive: true }) as string[]).map((f) => f.replaceAll('\\', '/')).sort()).toEqual(['config.json', 'units', 'units/u1.json', 'units/u2.json']);

    write(path.join(home, 'units/u2.json'), { v: 'changed' });
    const second = await backupData(home, new Date(2026, 0, 3));
    expect(second.older).toEqual([first.folder]);
    const inode = (folder: string, f: string) => fs.statSync(path.join(folder, f), { bigint: true }).ino;
    expect(inode(second.folder, 'units/u1.json')).toBe(inode(first.folder, 'units/u1.json'));
    // Never shared with the panel's own file, which would change the backup with it.
    expect(inode(second.folder, 'units/u1.json')).not.toBe(inode(home, 'units/u1.json'));

    fs.rmSync(first.folder, { recursive: true });
    expect(['u1', 'u2'].map((u) => fs.readFileSync(path.join(second.folder, `units/${u}.json`), 'utf8'))).toEqual(['{"v":1}', '{"v":"changed"}']);
  });
});

describe('verify-panel: results', () => {
  it('tells a timeout from a failed check', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const code = process.exitCode;
    const exit = (...errors: Error[]) => {
      const report = new Report('test');
      for (const e of errors) report.error('x', e);
      report.finish('-');
      return process.exitCode;
    };
    try {
      expect(exit()).toBe(0);
      expect(exit(new Error('locator.click: Timeout 30000ms exceeded.'))).toBe(3);
      expect(exit(new Error('no answer within 120 seconds'))).toBe(3);
      expect(exit(new Error('no answer within 120 seconds'), new Error('broken'))).toBe(1);
    } finally {
      process.exitCode = code;
      log.mockRestore();
    }
  });
});

describe('verify-panel: cleanup', () => {
  it('selects Codex conversations by id, with their threads, and only when they ran inside the run', () => {
    const run = new Run('live');
    const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
    const rollout = (n: number, cwd: string) => write(path.join(CODEX_HOME, 'sessions', '2026', `rollout-2026-01-01T00-00-00-${id(n)}.jsonl`), { payload: { id: id(n), cwd } });
    const unit = path.join(LIVE_HOME, 'units', 'codex.json');
    try {
      run.addSession(id(1));
      run.addSession(id(4));
      write(unit, { id: 'codex', sessionId: id(1), cwd: run.repo, threads: [{ sessionId: id(2) }, {}] });
      rollout(1, run.repo);
      rollout(2, run.repo);
      rollout(3, run.repo); // not started by the run
      rollout(4, dir); // elsewhere
      expect(cleanupPlan(run.name).codex.sort()).toEqual([id(1), id(2)]);
    } finally {
      for (const p of [run.root, unit, path.join(CODEX_HOME, 'sessions')]) fs.rmSync(p, { recursive: true, force: true });
    }
  });

  it('refuses a run that is still going', async () => {
    const run = new Run('trial');
    try {
      write(path.join(run.root, 'pid'), String(process.ppid));
      expect(await removeRun(run.name)).toBe(false);
      expect(fs.existsSync(run.root)).toBe(true);
      // Long without a sign of life: the id belongs to another program now.
      fs.utimesSync(path.join(run.root, 'pid'), 0, 0);
      expect(await removeRun(run.name)).toBe(true);
    } finally {
      fs.rmSync(run.root, { recursive: true, force: true });
    }
  });

  it('removes only the conversations the run started, and refuses while the live panel holds its conversations', async () => {
    const run = new Run('live');
    const other = new Run('live');
    const slug = (p: string) => path.join(CLAUDE_HOME, 'projects', p.replace(/[^A-Za-z0-9]/g, '-'));
    const mine = path.join(LIVE_HOME, 'units', 'mine.json');
    const users = path.join(LIVE_HOME, 'units', 'users.json');
    try {
      run.addSession('s-run');
      // The run's turn ended elsewhere; the user's own conversation ended inside the run's folder.
      write(mine, { id: 'mine', sessionId: 's-run', cwd: dir });
      write(users, { id: 'users', sessionId: 's-user', cwd: run.repo });
      for (const p of [run.repo, other.repo, dir]) write(path.join(slug(p), 's.jsonl'), '{}');

      expect(cleanupPlan(run.name).liveUnits.map((u: { file: string }) => u.file)).toEqual([mine]);
      expect(await removeRun(run.name)).toBe(false);
      expect(fs.existsSync(run.root)).toBe(true);

      fs.rmSync(mine);
      expect(await removeRun(run.name)).toBe(true);
      expect([run.root, slug(run.repo)].map((p) => fs.existsSync(p))).toEqual([false, false]);
      expect([other.root, slug(other.repo), slug(dir), users].map((p) => fs.existsSync(p))).toEqual([true, true, true, true]);
    } finally {
      for (const p of [run.root, other.root]) fs.rmSync(p, { recursive: true, force: true });
    }
    for (const name of ['', '..', 'live-1', '../live-12345678']) expect(() => cleanupPlan(name)).toThrow('not a run');
  });
});

describe('verify-panel: conversations of a run', () => {
  it('refuses to continue or reuse a conversation the run did not start', () => {
    const run = new Run('live');
    const users = path.join(CLAUDE_HOME, 'projects', 'some-project', 'users-id.jsonl');
    try {
      write(users, '{}');
      expect(() => run.claude({ resume: 'users-id', prompt: 'x' })).toThrow('refused');
      expect(() => run.claude({ id: 'users-id', prompt: 'x' })).toThrow('refused');
      expect([...run.sessions]).toEqual([]);
    } finally {
      fs.rmSync(path.dirname(users), { recursive: true, force: true });
      fs.rmSync(run.root, { recursive: true, force: true });
    }
  });
});

describe('verify-panel: hooks of the disposable conversations', () => {
  it('run through the launcher of the build under test', async () => {
    const build = path.join(dir, 'build');
    const home = path.join(dir, 'data');
    write(path.join(build, 'package.json'), { type: 'module' });
    write(
      path.join(build, 'dist', 'server', 'hook-launcher.js'),
      `export const launcherPath = (dir) => dir + '/bin/hook';
       export const claudeHook = (script, launcher) => ({ command: 'run', args: [launcher, script] });`,
    );
    const hook = (name: string) => [{ hooks: [{ type: 'command', command: 'run', args: [`${home}/bin/hook`, path.join(build, 'dist', 'hooks', name)] }] }];
    expect(await hookSettings(build, home)).toEqual({ hooks: { Stop: hook('claude-stop.js'), UserPromptSubmit: hook('claude-prompt.js') } });
  });

  // Against the real build, so a renamed or changed function of the launcher module fails here.
  it('match what the launcher module of this build exports', async () => {
    const home = path.join(dir, 'data');
    const launcher = path.join(home, 'bin', process.platform === 'win32' ? 'hook.cmd' : 'hook.sh');
    const { hooks } = await hookSettings(REPO, home);
    for (const [event, script] of [['Stop', 'claude-stop.js'], ['UserPromptSubmit', 'claude-prompt.js']] as const) {
      const [{ type, command, args = [] }] = hooks[event][0].hooks;
      const line = [command, ...args].join(' ');
      expect(type).toBe('command');
      expect(command).not.toMatch(/^node /);
      expect(line).toContain(launcher);
      expect(line).toContain(path.join(REPO, 'dist', 'hooks', script));
      expect(line).toContain('--agent-console-hook');
    }
  });

  it('start node directly in a build without a launcher', async () => {
    const build = path.join(dir, 'old-build');
    const hook = (name: string) => [{ hooks: [{ type: 'command', command: `node "${path.join(build, 'dist', 'hooks', name)}"` }] }];
    expect(await hookSettings(build, dir)).toEqual({ hooks: { Stop: hook('claude-stop.js'), UserPromptSubmit: hook('claude-prompt.js') } });
  });
});

describe('verify-panel: comparison after a restart', () => {
  const sidebar = [{ root: 'A', sessions: ['a1', 'a2'] }, { root: 'B', sessions: ['b1'] }];
  type State = { busy: boolean; transcript: string; stored: string };
  const state = (change: Record<string, Partial<State>> = {}) =>
    new Map(['a1', 'a2', 'b1'].map((id) => [id, { busy: false, transcript: 't', stored: 's', ...change[id] }]));
  const none = { lost: [], moved: [], retimed: [], projectsMoved: false, compared: 3 };

  it('finds lost, moved and retimed conversations and reordered projects', () => {
    expect(restartDifferences(sidebar, state(), sidebar, state())).toEqual(none);
    expect(restartDifferences(sidebar, state(), [sidebar[1], sidebar[0]], state())).toEqual({ ...none, projectsMoved: true });
    const swapped = [{ root: 'A', sessions: ['a2', 'a1'] }, sidebar[1]];
    expect(restartDifferences(sidebar, state(), swapped, state({ a2: { stored: 'new' } }))).toEqual({ ...none, moved: ['a1', 'a2'], retimed: ['a2'] });
    expect(restartDifferences(sidebar, state(), [sidebar[0]], state()).lost).toEqual(['b1']);
  });

  it('leaves out only conversations that went on or are being answered', () => {
    const swapped = [{ root: 'A', sessions: ['a2', 'a1'] }, sidebar[1]];
    expect(restartDifferences(sidebar, state(), swapped, state({ a2: { transcript: 'new', stored: 'new' } }))).toEqual({ ...none, compared: 2 });
    expect(restartDifferences(sidebar, state({ a2: { busy: true } }), swapped, state())).toEqual({ ...none, compared: 2 });
  });
});

describe('verify-panel: environment of started processes', () => {
  it('has no variables of the agent session', () => {
    process.env.ORCA_PANE_KEY = 'x';
    process.env.CLAUDECODE = '1';
    try {
      const env = cleanEnv({ AGENT_CONSOLE_HOME: 'trial' });
      expect(Object.keys(env).filter((k) => /^(ORCA|CLAUDE)/i.test(k) && k !== 'CLAUDE_CONFIG_DIR')).toEqual([]);
      expect(env.AGENT_CONSOLE_HOME).toBe('trial');
    } finally {
      delete process.env.ORCA_PANE_KEY;
      delete process.env.CLAUDECODE;
    }
  });
});

describe('verify-panel: fake model', () => {
  type Reply = { text?: string; hold?: boolean; tool?: { name: string; input: object } };
  const user = (text: string) => ({ role: 'user', content: [{ type: 'text', text }] });
  /** The two APIs: how a prompt is sent, how a tool's outcome follows it, and where each stream ends. */
  const apis = {
    codex: { path: '/v1/responses', body: (p: string) => ({ input: [user(p)], tools: [{ name: 'shell' }] }), outcome: { type: 'function_call_output', output: 'refused' }, list: 'input', end: 'response.completed' },
    claude: { path: '/v1/messages?beta=true', body: (p: string) => ({ stream: true, messages: [user(p)], tools: [{ name: 'shell' }] }), outcome: { role: 'user', content: [{ type: 'tool_result', content: 'refused' }] }, list: 'messages', end: 'message_stop' },
  } as const;

  it.each(['codex', 'claude'] as const)('answers, asks for a tool and holds a reply for %s', async (agent) => {
    const api = apis[agent];
    const answer = (r: { prompt: string; toolResult?: string }): Reply =>
      r.toolResult ? { text: `outcome ${r.toolResult}` } : r.prompt === 'use' ? { tool: { name: 'shell', input: { cmd: 'x' } } } : r.prompt === 'wait' ? { hold: true } : { text: CANNED_REPLY };
    const model = await startFakeModel({ answer });
    const post = (body: object, signal?: AbortSignal) => fetch(model.url + api.path, { method: 'POST', body: JSON.stringify(body), signal });
    try {
      const plain = await (await post(api.body('hello'))).text();
      expect(plain).toContain(CANNED_REPLY);
      expect(plain).toContain(`event: ${api.end}`);

      const asked = await (await post(api.body('use'))).text();
      expect(asked).toContain('"name":"shell"');
      const body = api.body('use') as Record<string, unknown>;
      expect(await (await post({ ...body, [api.list]: [...(body[api.list] as object[]), api.outcome] })).text()).toContain('outcome');

      const stop = new AbortController();
      const held = await post(api.body('wait'), stop.signal);
      const last = model.log.at(-1);
      expect([held.status, last.agent, last.tools, last.left]).toEqual([200, agent, ['shell'], false]);
      stop.abort();
      await vi.waitFor(() => expect(last.left).toBe(true));
    } finally {
      model.close();
    }
  });
});

describe('verify-panel: isolated trial', () => {
  it('has an environment built from empty, with every home folder in the trial folder', () => {
    vi.stubEnv('NoDefaultCurrentDirectoryInExePath', '1');
    vi.stubEnv('OPENAI_API_KEY', 'secret');
    try {
      const env = isolatedEnv(dir, [path.join(dir, 'bin', 'codex.exe')]);
      const homes = ['USERPROFILE', 'HOME', 'APPDATA', 'LOCALAPPDATA', 'TEMP', 'TMP', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'AGENT_CONSOLE_HOME'];
      for (const k of homes) expect(env[k].startsWith(dir)).toBe(true);
      const system = ['SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATHEXT', 'ProgramFiles', 'ProgramData'];
      expect(Object.keys(env).sort()).toEqual([...homes, ...system, 'PATH'].sort());
      expect(env.PATH.split(path.delimiter)[0]).toBe(path.join(dir, 'bin'));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('removes nothing but a trial folder', async () => {
    write(path.join(dir, 'pid'), '1');
    await expect(removeIsolated(dir)).rejects.toThrow('Not a trial folder');
    expect(fs.existsSync(dir)).toBe(true);
  });
});
