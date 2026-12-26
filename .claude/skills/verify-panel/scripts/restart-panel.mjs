// Restarts a panel so that it outlives the session that restarts it, and removes disposable conversations meanwhile.
// Without --apply it only checks and prints what it would do.
//
// Usage: node restart-panel.mjs [--home <data folder>] [--rebuild | --build <folder with dist/>] [--clean <run name>]
//                              [--start-only] [--ignore <session id>,...] [--apply]
//   --rebuild: first run "npm run build" in the checkout the panel runs from. When that build does not start, its dist/
//              is put back and the panel starts again as it was.
//   --home: default is the live panel. --build: default is the build that is running now.
//   --start-only: start a panel that is not running (needs --build).
//   --ignore: a conversation that only looks busy. One whose terminal was closed counts as responding for up to an hour.
import { execFileSync, execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { LIVE_HOME, apiGet, checkoutOf, cleanEnv, fail, isPortFree, mainOf, parseArgs, portOf, processOnPort, readJson, runScript, sleep, waitForPanel } from './panel.mjs';
import { cleanupPlan, isInside, printPlan, removePaths } from './runs.mjs';

const SERVICE = 'agent-console.service';

let args;
let home;
let isLive;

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
    const child = spawn(process.execPath, [main, '--no-open'], { cwd: home, detached: true, env, stdio: ['ignore', fd, fd] });
    child.unref();
    return child.pid;
  }
  const setHome = !isLive || process.env.AGENT_CONSOLE_HOME ? `set "AGENT_CONSOLE_HOME=${home}"&& ` : '';
  const command = `cmd.exe /d /s /c "${setHome}"${process.execPath}" "${main}" --no-open > "${log}" 2>&1"`;
  const script =
    '$s = New-CimInstance -ClassName Win32_ProcessStartup -ClientOnly -Property @{ ShowWindow = [uint16]0 }; ' +
    '$r = Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{ CommandLine = $env:AC_COMMAND; CurrentDirectory = $env:AC_DIR; ProcessStartupInformation = $s }; ' +
    '$r.ProcessId; exit $r.ReturnValue';
  return Number(execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { env: { ...process.env, AC_COMMAND: command, AC_DIR: home }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
}

/** Ends what startDetached() started, also when it does not listen yet. */
function endStarted(pid) {
  try {
    if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
    else process.kill(pid);
  } catch {
    /* it has ended */
  }
}

/** Removes a run's conversations and worktree records from the stopped panel's data folder. */
function cleanStopped(plan) {
  for (const u of plan.liveUnits) fs.rmSync(u.file, { force: true });
  const file = path.join(home, 'worktrees.json');
  const data = readJson(file, null);
  if (data?.version === 1 && Array.isArray(data.worktrees) && plan.liveRecords) {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...data, worktrees: data.worktrees.filter((r) => !isInside(r.folder, plan.root)) }, null, 2));
    fs.renameSync(tmp, file);
  }
}

/** The systemd service that `agent-console setup --autostart` installs on Linux, if it runs this panel. */
function serviceActive() {
  if (process.platform !== 'linux' || !isLive) return false;
  try {
    execFileSync('systemctl', ['--user', 'is-active', '--quiet', SERVICE], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function stopWith(message) {
  console.error(message);
  process.exitCode = 1;
}

await runScript(async () => {
  args = parseArgs({ home: LIVE_HOME, rebuild: false, build: '', clean: '', 'start-only': false, ignore: '', apply: false });
  home = path.resolve(args.home);
  isLive = home === path.resolve(LIVE_HOME);
  if (args.clean && !isLive) fail('--clean is for the live panel.');
  const port = portOf(home);
  const running = processOnPort(port);
  if (!running && !(await isPortFree(port))) fail(`Port ${port} answers, but its process cannot be found${process.platform === 'win32' ? '' : ' (is lsof installed?)'}.`);
  if (args['start-only'] && running) fail(`Port ${port} is already in use.`);
  if (!args['start-only'] && !running) fail(`Nothing listens on port ${port}; use --start-only with --build.`);
  const current = running && mainOf(running.command);
  if (running && !current) fail(`The process on port ${port} is not an Agent Console.`);
  const main = args.build ? path.resolve(args.build, 'dist', 'cli', 'main.js') : current;
  if (!main || !fs.existsSync(main)) fail('No build to start: pass --build <folder with dist/>.');
  if (args.rebuild && (args.build || !running)) fail('--rebuild is for a running panel, and without --build.');
  if (args.rebuild && !fs.existsSync(path.join(checkoutOf(main), 'src'))) fail('The panel does not run from a checkout, so it cannot be rebuilt.');
  const service = Boolean(running) && serviceActive();
  if (service && args.build) fail(`The panel runs as the systemd service ${SERVICE}, which has its own build; restart it without --build.`);
  for (const p of [process.execPath, main, home]) if (/["%]/.test(p)) fail(`Cannot start from a path with " or %: ${p}`);

  const plan = args.clean ? cleanupPlan(args.clean) : null;
  console.log(running ? `Running now: PID ${running.pid}, port ${port}` : `Port ${port} is free`);
  if (plan) printPlan(args.clean, plan);
  const waits = running ? await reasonsToWait() : [];
  if (waits.length) {
    console.log(`Not now: ${waits.join('; ')}. Wait and try again.`);
    process.exitCode = 1;
    return;
  }
  if (!args.apply) return console.log('Ready. Nothing was changed; add --apply to do it.');

  const before = running ? (await apiGet(home, '/api/sessions')).map((s) => s.sessionId) : [];
  const dist = path.dirname(path.dirname(fs.realpathSync(main)));
  const kept = path.join(home, 'dist-before-rebuild');
  const putBack = () => {
    if (!args.rebuild) return;
    fs.cpSync(kept, dist, { recursive: true, preserveTimestamps: true });
    // File by file: Windows does not let go of a folder that a running panel was started in.
    for (const f of fs.readdirSync(dist, { recursive: true, withFileTypes: true })) {
      const file = path.join(f.parentPath, f.name);
      if (f.isFile() && !fs.existsSync(path.join(kept, path.relative(dist, file)))) fs.rmSync(file, { force: true });
    }
  };
  const dropKept = () => {
    if (!args.rebuild || !fs.existsSync(kept)) return;
    // Renamed first: a half deleted folder must never look like a good build.
    fs.rmSync(`${kept}.tmp`, { recursive: true, force: true });
    fs.renameSync(kept, `${kept}.tmp`);
    fs.rmSync(`${kept}.tmp`, { recursive: true, force: true });
  };
  if (args.rebuild) {
    // One that is already there comes from an interrupted run: then it is the good build and dist/ may be half built.
    if (fs.existsSync(kept)) console.log('Using the build kept by an earlier, interrupted run as the previous one.');
    else {
      fs.rmSync(`${kept}.tmp`, { recursive: true, force: true });
      fs.cpSync(dist, `${kept}.tmp`, { recursive: true, preserveTimestamps: true });
      fs.renameSync(`${kept}.tmp`, kept);
    }
    try {
      execSync('npm run build', { cwd: checkoutOf(main), encoding: 'utf8', stdio: 'pipe', maxBuffer: 1 << 26 });
    } catch (e) {
      console.error(`${e.stdout ?? ''}${e.stderr ?? ''}`.slice(-3000));
      putBack();
      dropKept();
      return stopWith('The build failed. The previous dist/ was put back; the panel was not restarted.');
    }
  }

  let started;
  const start = async (file) => {
    if (service) execFileSync('systemctl', ['--user', 'start', SERVICE]);
    else started = startDetached(file);
    await waitForPanel(home);
  };
  const stop = async () => {
    try {
      if (started) endStarted(started);
      const now = processOnPort(port);
      if (service) execFileSync('systemctl', ['--user', 'stop', SERVICE]);
      else if (now && mainOf(now.command)) process.kill(now.pid);
    } catch (e) {
      console.error(`Stopping the panel: ${e.message}`);
    }
    for (let i = 0; i < 40; i++) {
      if (await isPortFree(port)) return true;
      await sleep(250);
    }
    return false;
  };
  // Plugins in the user's settings can write to a session's folder some seconds after it ended, and so re-create it.
  const sweep = async () => {
    if (plan && cleanupPlan(args.clean).paths.length && !(await removePaths(args.clean))) process.exitCode = 1;
  };

  if (running && !(await stop())) {
    putBack();
    dropKept();
    return stopWith(`The panel did not stop (PID ${running.pid}). No conversation was deleted.`);
  }
  let sessions;
  let lost;
  let pid;
  try {
    if (plan) {
      // All of it before the start: the start-up recovery would bring back a conversation that still has a transcript.
      cleanStopped(plan);
      await sweep();
    }
    await start(main);
    // Watched for a while: a build can also fail in its background work. And conversations that are being answered have
    // nothing stored yet, so the panel finds them only some seconds after a start.
    for (const end = Date.now() + 20_000; Date.now() < end; await sleep(1000)) {
      sessions = await apiGet(home, '/api/sessions');
      await sweep();
    }
    const listed = new Set(sessions.map((s) => s.sessionId));
    lost = before.filter((id) => !listed.has(id) && !plan?.sessions.has(id));
    pid = processOnPort(port)?.pid;
    if (!pid || pid === running?.pid) throw new Error('no new process listens');
  } catch (e) {
    console.error(`The panel did not start, or ended soon after: ${e.message}`);
    try {
      const log = path.join(home, 'panel.log');
      if (fs.existsSync(log)) fs.copyFileSync(log, `${log}.failed`);
      if (!current) throw new Error('there is no previous build');
      if (!(await stop())) throw new Error('the failed start still holds the port');
      putBack();
      await start(current);
      dropKept();
      await sweep();
      return stopWith(`THE PREVIOUS BUILD RUNS AGAIN: PID ${processOnPort(port)?.pid}. Output of the failed start: ${log}.failed`);
    } catch (again) {
      const old = fs.existsSync(kept) ? ` The previous dist/ is in ${kept}: copy it over ${dist}.` : '';
      return stopWith(`THE PANEL IS DOWN: ${again.message}.${old} Start a working build with:\nnode restart-panel.mjs --start-only --build <folder>${isLive ? '' : ` --home "${home}"`} --apply`);
    }
  }
  const back = plan ? sessions.filter((s) => plan.sessions.has(s.sessionId) || isInside(s.cwd ?? '', plan.root)) : [];
  console.log(`Running: PID ${pid}, ${sessions.length} conversations, ${lost.length} lost${plan ? `, ${back.length} of the run still listed` : ''}`);
  if (lost.length) console.log(`Lost: ${lost.join(', ')}`);
  if (args.rebuild && lost.length) console.log(`The previous dist/ is kept in ${kept}; delete it when it is no longer needed.`);
  else if (args.rebuild) dropKept();
  if (lost.length || back.length) process.exitCode = 1;
});
