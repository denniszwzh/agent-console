// A run: one temporary folder that holds everything a script creates, disposable Claude conversations, and their removal.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CLAUDE_HOME, LIVE_HOME, cleanEnv, readJson, sleep } from './panel.mjs';

export const RUNS = path.join(fs.realpathSync.native(os.tmpdir()), 'agent-console-verify');
const RUN_NAME = /^(copy|trial|live)-[0-9a-f]{8}$/;

export const isInside = (p, dir) => {
  const rel = path.relative(dir, p);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
};

export class Run {
  sessions = new Set();

  constructor(purpose) {
    this.name = `${purpose}-${randomUUID().slice(0, 8)}`;
    this.root = path.join(RUNS, this.name);
    this.home = path.join(this.root, 'data');
    this.repo = path.join(this.root, 'verify-repo');
    this.plain = path.join(this.root, 'verify-plain');
    this.worktree = path.join(this.root, 'verify-worktree');
    fs.mkdirSync(this.root, { recursive: true });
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

  git(...args) {
    execFileSync('git', ['-C', this.repo, ...args], { stdio: 'pipe' });
  }

  /**
   * One turn of a real Claude conversation (`claude -p`). On a trial panel the hooks come from the build under test and
   * report to `home`; on the live panel (`hooksFrom` unset) the user's own settings and installed hooks apply.
   */
  claude({ id, resume, cwd = this.repo, prompt, args = [], env = {}, model, hooksFrom }) {
    this.sessions.add(id ?? resume);
    const full = ['-p', ...(resume ? ['--resume', resume] : ['--session-id', id]), '--model', model, '--strict-mcp-config', '--output-format', 'json', ...args];
    if (hooksFrom) full.push('--setting-sources', 'project,local', '--settings', this.#hookSettings(hooksFrom));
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

  #hookSettings(build) {
    const file = path.join(this.root, 'hooks.json');
    const hook = (name) => [{ hooks: [{ type: 'command', command: `node "${path.resolve(build, 'dist', 'hooks', name)}"` }] }];
    fs.writeFileSync(file, JSON.stringify({ hooks: { Stop: hook('claude-stop.js'), UserPromptSubmit: hook('claude-prompt.js') } }));
    return file;
  }

  transcript(id) {
    for (const dir of transcriptFolders(this.root)) {
      const file = path.join(dir, `${id}.jsonl`);
      if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8');
    }
    return '';
  }
}

/** Claude Code's transcript folders of conversations started inside `root`: their names are the path with dashes. */
function transcriptFolders(root) {
  const projects = path.join(CLAUDE_HOME, 'projects');
  const prefix = root.replace(/[^A-Za-z0-9]/g, '-');
  const names = fs.existsSync(projects) ? fs.readdirSync(projects) : [];
  return names.filter((n) => n === prefix || n.startsWith(`${prefix}-`)).map((n) => path.join(projects, n));
}

export const listRuns = () => (fs.existsSync(RUNS) ? fs.readdirSync(RUNS).filter((n) => RUN_NAME.test(n)) : []);

/** Unit files in `home` whose turn ran inside `root`. */
export function unitsOf(root, home) {
  const dir = path.join(home, 'units');
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.json')) : [];
  return names.map((n) => path.join(dir, n)).filter((f) => {
    const cwd = readJson(f, {}).cwd;
    return typeof cwd === 'string' && isInside(cwd, root);
  });
}

/**
 * Everything a run left behind. Only what lies in the run's own folder, or belongs to a conversation that ran there, is
 * listed. The live panel keeps its conversations in memory, so their unit files may only be removed while it is stopped
 * (restart-panel.mjs --clean); otherwise empty conversations stay in its sidebar.
 */
export function cleanupPlan(name) {
  if (!RUN_NAME.test(name)) throw new Error(`not a run: ${name}`);
  const root = path.join(RUNS, name);
  const records = readJson(path.join(LIVE_HOME, 'worktrees.json'), {}).worktrees ?? [];
  return {
    root,
    liveUnits: unitsOf(root, LIVE_HOME),
    liveRecords: records.filter((r) => isInside(r.folder, root)).length,
    paths: [...transcriptFolders(root), ...(fs.existsSync(root) ? [root] : [])],
  };
}

export function printPlan(name, plan) {
  console.log(`\nCleanup of ${name} removes:`);
  for (const p of plan.liveUnits) console.log(`  live unit   ${path.basename(p)}`);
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
