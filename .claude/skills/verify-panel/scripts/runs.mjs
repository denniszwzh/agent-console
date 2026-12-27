// A run: one temporary folder that holds everything a script creates, disposable Claude conversations, and their removal.
import { execFile, execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CLAUDE_HOME, CODEX_HOME, LIVE_HOME, cleanEnv, holdFile, holderOf, readJson, sleep } from './panel.mjs';

export const RUNS = path.join(fs.realpathSync.native(os.tmpdir()), 'agent-console-verify');
const SESSIONS_FILE = 'sessions.json';
const PID_FILE = 'pid';
const RUN_NAME = /^(copy|trial|live)-[0-9a-f]{8}$/;

export const isInside = (p, dir) => {
  const rel = path.relative(dir, p);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

export class Run {
  /** Ids of the conversations this run started; also saved in the run's folder, for a later clean-up. */
  sessions = new Set();

  #running = new Set();

  constructor(purpose) {
    this.live = purpose === 'live';
    this.name = `${purpose}-${randomUUID().slice(0, 8)}`;
    this.root = path.join(RUNS, this.name);
    this.home = path.join(this.root, 'data');
    this.repo = path.join(this.root, 'verify-repo');
    this.plain = path.join(this.root, 'verify-plain');
    this.worktree = path.join(this.root, 'verify-worktree');
    // Only for this user: a copy of the conversations may go in here.
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    holdFile(path.join(this.root, PID_FILE));
  }

  /** The folders conversations run in: a git repository, a worktree outside it, and a folder that is neither. */
  createFolders() {
    fs.mkdirSync(this.repo);
    fs.mkdirSync(this.plain);
    fs.writeFileSync(path.join(this.repo, 'note.txt'), 'disposable\n');
    this.git('init', '-q', '-b', 'main');
    this.git('add', '.');
    this.git('-c', 'user.name=verify', '-c', 'user.email=verify@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init');
    this.addWorktree('verify-worktree');
  }

  addWorktree(name) {
    const folder = path.join(this.root, name);
    this.git('worktree', 'add', '-q', '-b', name, folder);
    return folder;
  }

  /** Deletes a folder of this run. Windows holds a folder for some seconds after a process in it ended. */
  async deleteFolder(folder) {
    if (!isInside(folder, this.root)) throw new Error('refused: not a folder of this run');
    for (let i = 0; fs.existsSync(folder); i++) {
      try {
        fs.rmSync(folder, { recursive: true, force: true });
      } catch (e) {
        if (i > 60) throw e;
        await sleep(500);
      }
    }
    this.git('worktree', 'prune');
  }

  addSession(id) {
    this.sessions.add(id);
    fs.writeFileSync(path.join(this.root, SESSIONS_FILE), JSON.stringify([...this.sessions]));
  }

  git(...args) {
    execFileSync('git', ['-C', this.repo, ...args], { stdio: 'pipe' });
  }

  /**
   * One turn of a real Claude conversation (`claude -p`). With `hooksFrom` only the hooks of that build run, and none of
   * the user's plugins; without it the user's own settings and installed hooks apply.
   */
  claude(options) {
    const { id, resume } = options;
    // The browser may write to the run's conversations and the clean-up deletes them, so none of the user's may get in.
    if (resume && !this.sessions.has(resume)) throw new Error('refused: only conversations this run started can be continued');
    if (!resume && (!id || hasTranscript(id))) throw new Error('refused: a new conversation needs a new id');
    return this.#track(this.#start(options));
  }

  /** Waits for every conversation still running: its hook could report a turn after the clean-up. */
  async finished() {
    await Promise.allSettled([...this.#running]);
  }

  async #start({ id, resume, cwd = this.repo, prompt, args = [], env = {}, model, hooksFrom }) {
    this.addSession(id ?? resume);
    const full = ['-p', ...(resume ? ['--resume', resume] : ['--session-id', id]), '--model', model, '--strict-mcp-config', '--output-format', 'json', ...args];
    if (hooksFrom) {
      const file = path.join(this.root, 'hooks.json');
      fs.writeFileSync(file, JSON.stringify(await hookSettings(hooksFrom, this.home)));
      full.push('--setting-sources', 'project,local', '--settings', file);
    }
    return new Promise((resolve, reject) => {
      const child = spawn('claude', full, { cwd, env: cleanEnv({ ...this.#panelHome(), ...env }), windowsHide: true });
      let out = '';
      let err = '';
      child.stdout.on('data', (d) => (out += d));
      child.stderr.on('data', (d) => (err += d));
      child.on('error', reject);
      child.on('close', (code) => {
        let result;
        try {
          result = JSON.parse(out);
        } catch {
          /* reported below */
        }
        if (code === 0 && result && !result.is_error) resolve(result.result);
        else reject(new Error(`claude ended with ${code}: ${String(result?.result ?? err).slice(0, 200)}`));
      });
      child.stdin.end(prompt);
    });
  }

  /** Hooks find their panel through this variable; without it they use the default data folder. */
  #panelHome() {
    if (!this.live) return { AGENT_CONSOLE_HOME: this.home };
    return process.env.AGENT_CONSOLE_HOME ? { AGENT_CONSOLE_HOME: LIVE_HOME } : {};
  }

  /**
   * A new Codex conversation of one turn (`codex exec`); resolves to its id. Codex runs only hooks the user trusted, so
   * the installed ones report it, also to a trial panel.
   */
  codex({ prompt, cwd = this.repo }) {
    const turn = new Promise((resolve, reject) => {
      const child = spawn('codex', ['exec', '-s', 'read-only', '--json', '-'], { cwd, env: cleanEnv(this.#panelHome()), windowsHide: true });
      let out = '';
      let id;
      child.stdout.on('data', (d) => {
        out += d;
        if (id || !(id = /"thread_id":"([0-9a-f-]{36})"/.exec(out)?.[1])) return;
        this.addSession(id);
      });
      child.stderr.resume();
      child.on('error', reject);
      child.on('close', (code) => (code === 0 && id ? resolve(id) : reject(new Error(`codex ended with ${code}`))));
      child.stdin.end(prompt);
    });
    return this.#track(turn);
  }

  #track(turn) {
    this.#running.add(turn);
    const done = () => this.#running.delete(turn);
    turn.then(done, done);
    return turn;
  }

  transcript(id) {
    for (const dir of transcriptFolders(this.root)) {
      const file = path.join(dir, `${id}.jsonl`);
      if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
    }
    return '';
  }
}

/**
 * Claude settings with the two hooks of the build in `build`, run the way that build installs them. The launcher in
 * `home` must exist before a conversation starts: the trial panel of the build writes it at its start.
 * A build from before the launcher has no such module; its hooks start `node` from PATH.
 */
export async function hookSettings(build, home) {
  const module = path.resolve(build, 'dist', 'server', 'hook-launcher.js');
  const launcher = fs.existsSync(module) ? await import(pathToFileURL(module).href) : null;
  const hook = (name) => {
    const script = path.resolve(build, 'dist', 'hooks', name);
    const command = launcher ? launcher.claudeHook(script, launcher.launcherPath(home)) : { command: `node "${script}"` };
    return [{ hooks: [{ type: 'command', ...command }] }];
  };
  return { hooks: { Stop: hook('claude-stop.js'), UserPromptSubmit: hook('claude-prompt.js') } };
}

function hasTranscript(id) {
  const projects = path.join(CLAUDE_HOME, 'projects');
  return fs.existsSync(projects) && fs.readdirSync(projects).some((n) => fs.existsSync(path.join(projects, n, `${id}.jsonl`)));
}

/** Claude Code's transcript folders of conversations started inside `root`: their names are the path with dashes. */
function transcriptFolders(root) {
  const projects = path.join(CLAUDE_HOME, 'projects');
  const prefix = root.replace(/[^A-Za-z0-9]/g, '-');
  const names = fs.existsSync(projects) ? fs.readdirSync(projects) : [];
  return names.filter((n) => n === prefix || n.startsWith(`${prefix}-`)).map((n) => path.join(projects, n));
}

/** The process of a run that is still going, or 0. Its conversations must not be removed under it. */
const goingPid = (name) => holderOf(path.join(RUNS, name, PID_FILE));

export const isGoing = (name) => goingPid(name) !== 0;

export const listRuns = () => (fs.existsSync(RUNS) ? fs.readdirSync(RUNS).filter((n) => RUN_NAME.test(n)) : []);

/** The turns of these conversations in a panel's data folder. */
function unitsOf(sessions, home) {
  const dir = path.join(home, 'units');
  const names = sessions.size && fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.json')) : [];
  return names.flatMap((n) => {
    const { sessionId, cwd, threads = [] } = readJson(path.join(dir, n), {});
    return sessions.has(sessionId) ? [{ file: path.join(dir, n), sessionId, cwd, threads: threads.map((t) => t.sessionId).filter(Boolean) }] : [];
  });
}

/** The saved Codex conversations with these ids, if they ran inside `root`: Codex keeps all of them in one place. */
function codexSessions(ids, root) {
  const dirs = ids.size ? ['sessions', 'archived_sessions'].map((d) => path.join(CODEX_HOME, d)).filter((d) => fs.existsSync(d)) : [];
  return dirs.flatMap((dir) => fs.readdirSync(dir, { recursive: true }).flatMap((name) => {
    const id = /([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\.jsonl$/.exec(name)?.[1];
    if (!id || !ids.has(id)) return [];
    const cwd = /"cwd":("(?:[^"\\]|\\.)*")/.exec(fs.readFileSync(path.join(dir, name), 'utf8'))?.[1];
    return cwd && isInside(JSON.parse(cwd).replace(/^\\\\\?\\/, ''), root) ? [id] : [];
  }));
}

/**
 * Everything a run left behind: its own folder, the transcripts of conversations started in there, the Codex
 * conversations it started with the threads asked on them, and the turns of the conversations it started. A user's
 * conversation that only passed through the folder is not one of them.
 *
 * The live panel keeps its conversations in memory, so their unit files may only be removed while it is stopped
 * (restart-panel.mjs --clean); otherwise empty conversations stay in its sidebar.
 */
export function cleanupPlan(name) {
  if (!RUN_NAME.test(name)) throw new Error(`not a run: ${name}`);
  const root = path.join(RUNS, name);
  const sessions = new Set(readJson(path.join(root, SESSIONS_FILE), []));
  const records = readJson(path.join(LIVE_HOME, 'worktrees.json'), {}).worktrees ?? [];
  const liveUnits = unitsOf(sessions, LIVE_HOME);
  const threads = [...liveUnits, ...unitsOf(sessions, path.join(root, 'data'))].flatMap((u) => u.threads);
  return {
    name,
    root,
    sessions,
    liveUnits,
    liveRecords: records.filter((r) => isInside(r.folder, root)).length,
    codex: codexSessions(new Set([...sessions, ...threads]), root),
    paths: [...transcriptFolders(root), ...(fs.existsSync(root) ? [root] : [])],
  };
}

/** Whether removing it needs a stopped live panel. */
export const needsRestart = (plan) => plan.liveUnits.length > 0 || plan.liveRecords > 0;

export function printPlan(plan) {
  console.log(`\nCleanup of ${plan.name} removes:`);
  for (const u of plan.liveUnits) console.log(`  live turn   ${path.basename(u.file)} of conversation ${u.sessionId}, in ${path.basename(u.cwd)}`);
  if (plan.liveRecords) console.log(`  live record ${plan.liveRecords} of worktrees.json`);
  for (const id of plan.codex) console.log(`  Codex       conversation ${id}`);
  for (const p of plan.paths) console.log(`  folder      ${path.basename(p)}`);
}

/**
 * Deletes a run's saved Codex conversations with Codex's own command, which also updates its list of them. It refuses a
 * conversation that others were forked from, so this takes some rounds.
 */
export async function removeCodex(plan) {
  let left = plan.codex;
  for (let round = 0; left.length && round < 5; round++) {
    await Promise.all(left.map((id) => new Promise((resolve) => {
      execFile('codex', ['delete', '--force', id], { env: cleanEnv(), windowsHide: true, timeout: 60_000 }, resolve).stdin.end();
    })));
    left = codexSessions(new Set(left), plan.root);
  }
  if (left.length) console.log(`Codex conversations left behind: ${left.join(', ')}. Try "codex delete --force <id>", then the clean-up again.`);
  return left.length === 0;
}

/** Removes a run. Refuses while it is still going, or while the live panel holds conversations of it. */
export async function removeRun(name) {
  const plan = cleanupPlan(name);
  printPlan(plan);
  if (isGoing(name)) {
    console.log(`Not removed: this run is still going (PID ${goingPid(name)}).`);
    return false;
  }
  if (needsRestart(plan)) {
    console.log(`Not removed: the live panel holds these conversations. Run restart-panel.mjs --clean ${name}`);
    return false;
  }
  return (await removeCodex(plan)) && removePaths(name);
}

/** Removes the folders and transcripts of a run. */
export async function removePaths(name) {
  // A plugin's hook or a closing process can hold or re-create a folder for a moment.
  for (let i = 0; i < 12; i++) {
    for (const p of cleanupPlan(name).paths) {
      try {
        fs.rmSync(p, { recursive: true, force: true });
      } catch {
        /* tried again */
      }
    }
    await sleep(250);
    if (i > 1 && cleanupPlan(name).paths.length === 0) break;
  }
  const left = cleanupPlan(name).paths;
  console.log(left.length ? `Left behind: ${left.map((p) => path.basename(p)).join(', ')} (run cleanup.mjs --apply later)` : 'Removed.');
  return left.length === 0;
}
