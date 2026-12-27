// A run: one temporary folder that holds everything a script creates, disposable Claude conversations, and their removal.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CLAUDE_HOME, LIVE_HOME, cleanEnv, readJson, sleep } from './panel.mjs';

export const RUNS = path.join(fs.realpathSync.native(os.tmpdir()), 'agent-console-verify');
const SESSIONS_FILE = 'sessions.json';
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
    this.name = `${purpose}-${randomUUID().slice(0, 8)}`;
    this.root = path.join(RUNS, this.name);
    this.home = path.join(this.root, 'data');
    this.repo = path.join(this.root, 'verify-repo');
    this.plain = path.join(this.root, 'verify-plain');
    this.worktree = path.join(this.root, 'verify-worktree');
    // Only for this user: a copy of the conversations may go in here.
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
  }

  /** The folders conversations run in: a git repository, a worktree outside it, and a folder that is neither. */
  createFolders() {
    fs.mkdirSync(this.repo);
    fs.mkdirSync(this.plain);
    fs.writeFileSync(path.join(this.repo, 'note.txt'), 'disposable\n');
    this.git('init', '-q', '-b', 'main');
    this.git('add', '.');
    this.git('-c', 'user.name=verify', '-c', 'user.email=verify@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init');
    this.git('worktree', 'add', '-q', '-b', 'verify', this.worktree);
  }

  addSession(id) {
    this.sessions.add(id);
    fs.writeFileSync(path.join(this.root, SESSIONS_FILE), JSON.stringify([...this.sessions]));
  }

  git(...args) {
    execFileSync('git', ['-C', this.repo, ...args], { stdio: 'pipe' });
  }

  /**
   * One turn of a real Claude conversation (`claude -p`). On a trial panel the hooks come from the build under test and
   * report to `home`; on the live panel (`hooksFrom` unset) the user's own settings and installed hooks apply.
   */
  claude(options) {
    const { id, resume } = options;
    // The browser may write to the run's conversations and the clean-up deletes them, so none of the user's may get in.
    if (resume && !this.sessions.has(resume)) throw new Error('refused: only conversations this run started can be continued');
    if (!resume && (!id || hasTranscript(id))) throw new Error('refused: a new conversation needs a new id');
    const turn = this.#start(options);
    this.#running.add(turn);
    const done = () => this.#running.delete(turn);
    turn.then(done, done);
    return turn;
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
    // Hooks find their panel through this variable; without it they use the default data folder.
    const home = hooksFrom ? { AGENT_CONSOLE_HOME: this.home } : process.env.AGENT_CONSOLE_HOME ? { AGENT_CONSOLE_HOME: LIVE_HOME } : {};
    return new Promise((resolve, reject) => {
      const child = spawn('claude', full, { cwd, env: cleanEnv({ ...home, ...env }), windowsHide: true });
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

export const listRuns = () => (fs.existsSync(RUNS) ? fs.readdirSync(RUNS).filter((n) => RUN_NAME.test(n)) : []);

/** The turns of these conversations in the live panel's data folder. */
function liveUnitsOf(sessions) {
  const dir = path.join(LIVE_HOME, 'units');
  const names = sessions.size && fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.json')) : [];
  return names.flatMap((n) => {
    const { sessionId, cwd } = readJson(path.join(dir, n), {});
    return sessions.has(sessionId) ? [{ file: path.join(dir, n), sessionId, cwd }] : [];
  });
}

/**
 * Everything a run left behind: its own folder, the transcripts of conversations started in there, and the turns of the
 * conversations it started. A user's conversation that only passed through the folder is not one of them.
 *
 * The live panel keeps its conversations in memory, so their unit files may only be removed while it is stopped
 * (restart-panel.mjs --clean); otherwise empty conversations stay in its sidebar.
 */
export function cleanupPlan(name) {
  if (!RUN_NAME.test(name)) throw new Error(`not a run: ${name}`);
  const root = path.join(RUNS, name);
  const sessions = new Set(readJson(path.join(root, SESSIONS_FILE), []));
  const records = readJson(path.join(LIVE_HOME, 'worktrees.json'), {}).worktrees ?? [];
  return {
    root,
    sessions,
    liveUnits: liveUnitsOf(sessions),
    liveRecords: records.filter((r) => isInside(r.folder, root)).length,
    paths: [...transcriptFolders(root), ...(fs.existsSync(root) ? [root] : [])],
  };
}

export function printPlan(name, plan) {
  console.log(`\nCleanup of ${name} removes:`);
  for (const u of plan.liveUnits) console.log(`  live turn   ${path.basename(u.file)} of conversation ${u.sessionId}, in ${path.basename(u.cwd)}`);
  if (plan.liveRecords) console.log(`  live record ${plan.liveRecords} of worktrees.json`);
  for (const p of plan.paths) console.log(`  folder      ${path.basename(p)}`);
}

/** Removes a run's folders and transcripts. Refuses while the live panel still holds conversations of the run. */
export async function removeRun(name) {
  const plan = cleanupPlan(name);
  printPlan(name, plan);
  if (plan.liveUnits.length || plan.liveRecords) {
    console.log(`Not removed: the live panel holds these conversations. Run restart-panel.mjs --clean ${name}`);
    return false;
  }
  return removePaths(name);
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
