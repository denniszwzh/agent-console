// An isolated place for the real `codex` and `claude` programs: home folders, settings and hooks of its own, a record of
// what the hooks send, and its removal. Nothing of the user is written. Windows only so far.
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CLAUDE_HOME, CODEX_HOME, LIVE_HOME, fail, holdFile, holderOf, portOf, sleep } from './panel.mjs';

const PID_FILE = 'pid';
/** Short and outside TEMP: the socket of Codex's background server lies in here and has a length limit. */
export const TRIAL_ROOTS = { codex: path.join(os.homedir(), 'ac-trial-codex'), claude: path.join(os.homedir(), 'ac-trial-claude') };

export async function until(probe, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const value = await probe();
    if (value || Date.now() > end) return value;
    await sleep(150);
  }
}

/** The .exe the user's PATH leads to, which is what the panel starts too. */
export function findProgram(name) {
  const files = (process.env.PATH ?? '').split(path.delimiter).filter((d) => path.isAbsolute(d)).map((d) => path.join(d, `${name}.exe`));
  return files.find((f) => fs.existsSync(f)) ?? fail(`${name}.exe was not found on PATH.`);
}

/**
 * The environment of everything in a trial folder, with only the folders of `programs` and of Windows on PATH. It is
 * built from empty: a copy of the current one brings the variables of the agent session along, and those can hide a
 * problem. NoDefaultCurrentDirectoryInExePath, for one, keeps Windows from starting programs in the current folder.
 */
export function isolatedEnv(root, programs) {
  const env = Object.fromEntries(['SystemRoot', 'SystemDrive', 'windir', 'ComSpec', 'PATHEXT', 'ProgramFiles', 'ProgramData'].map((k) => [k, process.env[k]]));
  const inRoot = (...p) => path.join(root, ...p);
  const system32 = path.join(process.env.SystemRoot ?? '', 'System32');
  return {
    ...env,
    USERPROFILE: root,
    HOME: root,
    APPDATA: inRoot('AppData', 'Roaming'),
    LOCALAPPDATA: inRoot('AppData', 'Local'),
    TEMP: inRoot('tmp'),
    TMP: inRoot('tmp'),
    CLAUDE_CONFIG_DIR: inRoot('.claude'),
    CODEX_HOME: inRoot('.codex'),
    AGENT_CONSOLE_HOME: inRoot('data'),
    PATH: [...programs.map((p) => path.dirname(p)), system32, path.dirname(system32), path.join(system32, 'WindowsPowerShell', 'v1.0')].join(path.delimiter),
  };
}

/** Creates the trial folder, with a git repository to work in, and finds the installed program. */
export async function createIsolated(agent) {
  if (process.platform !== 'win32') fail('This trial runs only on Windows so far.');
  const root = TRIAL_ROOTS[agent];
  const programs = [findProgram(agent), findProgram('git'), process.execPath];
  if (fs.existsSync(root) && !(await removeIsolated(root))) fail(`The folder of an earlier trial cannot be removed: ${root}`);
  fs.mkdirSync(root);
  holdFile(path.join(root, PID_FILE));
  const env = isolatedEnv(root, programs);
  const work = path.join(root, 'work');
  for (const d of [env.APPDATA, env.LOCALAPPDATA, env.TEMP, env.CLAUDE_CONFIG_DIR, env.CODEX_HOME, env.AGENT_CONSOLE_HOME, work]) fs.mkdirSync(d, { recursive: true });
  // Codex answers questions of the panel only in a git repository.
  if ((await start(programs[1], ['init', '-q', '-b', 'main'], { cwd: work, env }).done).code !== 0) throw new Error('git init failed');
  return { root, work, home: env.AGENT_CONSOLE_HOME, program: programs[0], env };
}

/** Points the program at the fake model. The trial folder has no sign-in, so it could not reach a real one anyway. */
export function useFakeModel(agent, { env, work }, url) {
  if (agent === 'codex') {
    // Everything is allowed here, so that only the panel's own arguments can keep a question from writing.
    // Without plugins: Codex would download its list of them at the first start, which takes up to 30 seconds. Without a
    // login shell: Windows does not look for the user's PowerShell profile in the environment, so it would run here too.
    fs.writeFileSync(path.join(env.CODEX_HOME, 'config.toml'), [
      'model = "fake"', 'model_provider = "fake"', 'approval_policy = "never"', 'sandbox_mode = "danger-full-access"', 'check_for_update_on_startup = false', 'allow_login_shell = false',
      '[features]', 'plugins = false',
      '[model_providers.fake]', 'name = "fake"', `base_url = "${url}/v1"`, 'wire_api = "responses"',
      `[projects.'${work}']`, 'trust_level = "trusted"', '',
    ].join('\n'));
    return;
  }
  const key = 'no-key-this-is-a-fake-model';
  Object.assign(env, { ANTHROPIC_BASE_URL: url, ANTHROPIC_API_KEY: key, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1' });
  // The answers to the questions of a first start: theme, use of the key, trust in the folder.
  fs.writeFileSync(path.join(env.CLAUDE_CONFIG_DIR, '.claude.json'), JSON.stringify({
    hasCompletedOnboarding: true,
    theme: 'dark',
    customApiKeyResponses: { approved: [key.slice(-20)], rejected: [] },
    projects: { [work.replaceAll('\\', '/')]: { hasTrustDialogAccepted: true, hasCompletedProjectOnboarding: true } },
  }));
}

/** Installs the hooks of a build with its own installer, into the trial's settings files. */
export async function installHooks(build, { env, home }) {
  const load = (file) => import(pathToFileURL(path.join(path.resolve(build), 'dist', file)).href);
  const { runInstall } = await load('cli/install.js');
  // A build from before the launcher has no such module, and an installer that asks for none.
  const launcher = await load('server/hook-launcher.js').catch(() => null);
  const targets = { claudeSettings: path.join(env.CLAUDE_CONFIG_DIR, 'settings.json'), codexDir: env.CODEX_HOME };
  const refused = await runInstall(targets, async () => true, () => {}, {
    windows: true,
    dataDir: home,
    ensureLauncher: () => launcher?.ensureLauncher({ dir: home }),
    exec: async (file, args) => {
      const r = await start(file, args, { env }).done;
      return { code: r.code, stdout: r.out, stderr: r.err };
    },
  });
  if (refused?.length) throw new Error(`the installer refused: ${refused.map((r) => r.reason).join(' ')}`);
}

/** Ends a process this trial started, with everything that one started. */
export const endTree = ({ pid }) => pid && spawnSync('taskkill.exe', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });

/**
 * Starts a program with `input` on stdin; `done` resolves to { code, out, err }, also when it was ended, did not start, or
 * was still running after `timeout` milliseconds.
 */
export function start(file, args, { input = '', timeout = 90_000, ...options } = {}) {
  const child = spawn(file, args, { windowsHide: true, ...options });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  child.stdin.on('error', () => {});
  child.stdin.end(input);
  const timer = setTimeout(() => {
    err += `\nended after ${timeout / 1000} seconds`;
    endTree(child);
  }, timeout);
  const done = new Promise((resolve) => {
    child.on('error', (e) => (err += e.message));
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out, err });
    });
  });
  return { child, done };
}

const EVENTS = { prompt: 'UserPromptSubmit', stop: 'Stop', interrupt: 'Interrupt' };

/**
 * Stands between the hooks and the panel: writes down which hook reached it, what it sent (`url`, `body`) and the status
 * of the panel's answer, and passes everything on. Hooks find the panel through server.json, which every start of the panel writes: `attach` again then.
 */
export async function recordHooks(home) {
  const events = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks);
    const [, agent, name] = /^\/api\/hooks\/(\w+)\/(\w+)/.exec(req.url) ?? [];
    const target = { host: '127.0.0.1', port: portOf(home), method: req.method, path: req.url };
    const forward = http.request({ ...target, headers: { ...req.headers, host: `127.0.0.1:${target.port}` } }, (answer) => {
      events.push({ agent, event: EVENTS[name] ?? req.url, url: req.url, body: body.toString('utf8'), status: answer.statusCode });
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    });
    forward.on('error', () => res.destroy());
    forward.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const file = path.join(home, 'server.json');
  return {
    events,
    saw: (event) => events.some((e) => e.event === event && e.status === 200),
    attach: async () => {
      if (!(await until(() => fs.existsSync(file)))) throw new Error('the panel wrote no server.json');
      fs.writeFileSync(file, JSON.stringify({ port: server.address().port }));
    },
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

/**
 * Opens the trial panel in Edge with a profile of its own. Cookies ignore the port, so in the user's usual browser the
 * sign-in of the trial would replace that of their panel. The token in the address opens only this throw-away panel.
 */
export function openEdge({ root, home }) {
  const edge = ['ProgramFiles(x86)', 'ProgramFiles'].map((k) => path.join(process.env[k] ?? '', 'Microsoft', 'Edge', 'Application', 'msedge.exe')).find((f) => fs.existsSync(f));
  if (!edge) return false;
  const token = fs.readFileSync(path.join(home, 'token'), 'utf8').trim();
  spawn(edge, [`--user-data-dir=${path.join(root, 'edge')}`, '--no-first-run', '--disable-extensions', '--new-window', `http://127.0.0.1:${portOf(home)}/auth?token=${token}`], { stdio: 'ignore' }).on('error', () => {});
  return true;
}

/** Ends what still runs from the trial folder, and nothing else: Codex's background server, and Edge on the trial's profile. */
function endPrograms(root) {
  const script =
    'Get-CimInstance Win32_Process | Where-Object { ($_.ExecutablePath -and $_.ExecutablePath.StartsWith("$env:TRIAL_ROOT\\", "OrdinalIgnoreCase")) -or ' +
    '($_.Name -eq "msedge.exe" -and $_.CommandLine -and $_.CommandLine.Contains("$env:TRIAL_ROOT\\edge")) } | ' +
    'ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }';
  spawnSync('powershell.exe', ['-NoProfile', '-Command', script], { env: { ...process.env, TRIAL_ROOT: root }, stdio: 'ignore', windowsHide: true });
}

/** Removes a trial folder; false when something still holds a file in it. Refuses a folder that is not one, or is in use. */
export async function removeIsolated(root) {
  const pid = path.join(root, PID_FILE);
  if (!Object.values(TRIAL_ROOTS).includes(root) || !fs.existsSync(pid)) fail(`Not a trial folder, so it is left alone: ${root}`);
  if (holderOf(pid)) fail(`Another trial is still running (PID ${holderOf(pid)}). Close its window first.`);
  const rm = (p) => fs.rmSync(p, { recursive: true, force: true });
  // A program that just ended, or a virus scanner, holds files for some seconds.
  for (let i = 0; i < 20; i++) {
    endPrograms(root);
    try {
      // The PID file goes last: it is what marks the folder as a trial when the rest cannot be removed yet.
      for (const name of fs.readdirSync(root)) if (name !== PID_FILE) rm(path.join(root, name));
      rm(root);
      return true;
    } catch {
      await sleep(500);
    }
  }
  return false;
}

/** The trial folders that exist, with the process that still uses each, or 0. */
export function listIsolated() {
  const roots = Object.values(TRIAL_ROOTS).filter((r) => fs.existsSync(path.join(r, PID_FILE)));
  return roots.map((root) => ({ root, going: holderOf(path.join(root, PID_FILE)) }));
}

/** A fingerprint of the user's own settings and hooks, to show that a trial left them alone. */
export function ownSettings() {
  const files = [path.join(CLAUDE_HOME, 'settings.json'), path.join(CODEX_HOME, 'config.toml'), path.join(CODEX_HOME, 'hooks.json'), path.join(LIVE_HOME, 'config.json')];
  const hash = createHash('sha256');
  for (const f of files) hash.update(fs.existsSync(f) ? fs.readFileSync(f) : 'none').update('\0');
  return hash.digest('hex');
}
