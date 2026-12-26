// Restarts a panel so that it outlives the session that restarts it, and removes disposable conversations meanwhile.
// Without --apply it only checks and prints what it would do.
//
// Usage: node restart-panel.mjs [--home <data folder>] [--build <folder with dist/>] [--clean <run name>] [--start-only]
//                              [--ignore <session id>,...] [--apply]
//   --home: default is the live panel. --build: default is the build that is running now.
//   --start-only: start a panel that is not running (needs --build).
//   --ignore: a conversation that only looks busy. One whose terminal was closed counts as responding for up to an hour.
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { LIVE_HOME, apiGet, cleanEnv, fail, parseArgs, portOf, processOnPort, readJson, sleep, waitForPanel } from './panel.mjs';
import { cleanupPlan, isInside, printPlan, removeRun } from './runs.mjs';

const args = parseArgs({ home: LIVE_HOME, build: '', clean: '', 'start-only': false, ignore: '', apply: false });
const home = path.resolve(args.home);
const isLive = home === path.resolve(LIVE_HOME);
if (args.clean && !isLive) fail('--clean is for the live panel.');
const port = portOf(home);
const running = processOnPort(port);

function mainOf(command) {
  return /"([^"]*[\\/]dist[\\/]cli[\\/]main\.js)"/.exec(command)?.[1] ?? /(\S*[\\/]dist[\\/]cli[\\/]main\.js)/.exec(command)?.[1];
}

/** What speaks against a restart now: sessions being answered, threads being answered, unsent drafts. */
async function reasonsToWait() {
  // The session that runs this script is always "responding"; its turn is recovered from its transcript if it ends meanwhile.
  const ignored = [process.env.CLAUDE_CODE_SESSION_ID, ...args.ignore.split(',')];
  const active = (await apiGet(home, '/api/activity')).filter((a) => !ignored.includes(a.sessionId));
  const minutes = (at) => Math.round((Date.now() - Date.parse(at)) / 60_000);
  const reasons = active.map((a) => `conversation ${a.sessionId} is being answered (last change ${minutes(a.lastChange)} min ago)`);
  const threads = { answering: 0, draft: 0 };
  const dir = path.join(home, 'units');
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.json')) : []) {
    for (const t of readJson(path.join(dir, f), {}).threads ?? []) if (t.status in threads) threads[t.status]++;
  }
  for (const [status, n] of Object.entries(threads)) if (n) reasons.push(`${n} thread(s) with status ${status}`);
  return reasons;
}

/**
 * Starts the panel outside this session. On Windows an agent's tools run in a job that ends everything started in it,
 * `Start-Process` included, when the session closes. WMI creates the process from a system service instead, with the
 * user's own environment, so it has no ORCA or CLAUDE variables either.
 */
function startDetached(main) {
  const log = path.join(home, 'panel.log');
  if (process.platform !== 'win32') {
    const fd = fs.openSync(log, 'w');
    const env = cleanEnv(isLive ? {} : { AGENT_CONSOLE_HOME: home });
    if (isLive && process.env.AGENT_CONSOLE_HOME) env.AGENT_CONSOLE_HOME = home;
    spawn(process.execPath, [main, '--no-open'], { cwd: path.dirname(main), detached: true, env, stdio: ['ignore', fd, fd] }).unref();
    return;
  }
  for (const p of [process.execPath, main, log]) if (/["%]/.test(p)) fail(`Cannot start from a path with " or %: ${p}`);
  const setHome = !isLive || process.env.AGENT_CONSOLE_HOME ? `set "AGENT_CONSOLE_HOME=${home}"&& ` : '';
  const command = `cmd.exe /d /s /c "${setHome}"${process.execPath}" "${main}" --no-open > "${log}" 2>&1"`;
  const script =
    '$s = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }; ' +
    '$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $env:AC_COMMAND; CurrentDirectory = $env:AC_DIR; ProcessStartupInformation = $s }; ' +
    'exit $r.ReturnValue';
  execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { env: { ...process.env, AC_COMMAND: command, AC_DIR: path.dirname(main) }, stdio: 'ignore' });
}

/** Removes a run's conversations and worktree records from the stopped panel's data folder. */
function cleanStopped(plan) {
  for (const f of plan.liveUnits) fs.rmSync(f, { force: true });
  const file = path.join(home, 'worktrees.json');
  const data = readJson(file, null);
  if (data?.version === 1 && Array.isArray(data.worktrees) && plan.liveRecords) {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...data, worktrees: data.worktrees.filter((r) => !isInside(r.folder, plan.root)) }, null, 2));
    fs.renameSync(tmp, file);
  }
}

if (args['start-only'] ? running : !running) fail(args['start-only'] ? `Port ${port} is already in use.` : `Nothing listens on port ${port}; use --start-only with --build.`);
const current = running && mainOf(running.command);
if (running && !current) fail(`The process on port ${port} is not an Agent Console.`);
const main = args.build ? path.resolve(args.build, 'dist', 'cli', 'main.js') : current;
if (!main || !fs.existsSync(main)) fail('No build to start: pass --build <folder with dist/>.');

const waits = running ? await reasonsToWait() : [];
console.log(running ? `Running now: PID ${running.pid}, port ${port}` : `Port ${port} is free`);
if (args.clean) printPlan(args.clean, cleanupPlan(args.clean));
if (waits.length) {
  console.log(`Not now: ${waits.join('; ')}. Wait and try again.`);
  process.exit(1);
}
if (!args.apply) {
  console.log('Ready. Nothing was changed; add --apply to do it.');
  process.exit(0);
}

const before = running ? (await apiGet(home, '/api/sessions')).map((s) => s.sessionId) : [];
if (running) {
  process.kill(running.pid);
  for (let i = 0; i < 40 && processOnPort(port); i++) await sleep(250);
}
const plan = args.clean ? cleanupPlan(args.clean) : null;
if (plan) cleanStopped(plan);
startDetached(main);
await waitForPanel(home);
const now = processOnPort(port);
const after = new Set((await apiGet(home, '/api/sessions')).map((s) => s.sessionId));
const gone = before.filter((id) => !after.has(id));
console.log(`Running: PID ${now.pid}, ${after.size} conversations, ${gone.length} fewer than before`);
if (gone.length && !args.clean) process.exitCode = 1;
if (args.clean) await removeRun(args.clean);
