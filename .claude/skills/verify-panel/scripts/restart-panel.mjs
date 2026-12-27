// Restarts a panel so that it outlives the session that restarts it, and removes disposable conversations meanwhile.
// Without --apply it only checks and prints what it would do.
//
// Usage: node restart-panel.mjs [--home <data folder>] [--rebuild | --build <folder with dist/>] [--clean all|<run>,...]
//                              [--wait <minutes>] [--start-only] [--ignore <session id>,...] [--apply]
//   --rebuild: first back the data up and run "npm run build" in the checkout the panel runs from. When that build does not start, its dist/
//              is put back and the panel starts again as it was.
//   --home: default is the live panel. --build: default is the build that is running now.
//   --clean: remove the conversations of these finished runs; all: of every finished --live run. One restart for all.
//   --wait: when the panel is busy, try again for so many minutes instead of ending.
//   --start-only: start a panel that is not running (needs --build).
//   --ignore: a conversation that only looks busy. One whose terminal was closed counts as responding for up to an hour.
import { execFileSync, execSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { LIVE_HOME, apiGet, checkoutOf, cleanEnv, fail, holdFile, holderOf, isPortFree, mainOf, parseArgs, portOf, processOnPort, readJson, runScript, sleep, waitForPanel } from './panel.mjs';
import { backupData } from './data-copy.mjs';
import { cleanupPlan, isGoing, isInside, listRuns, needsRestart, printPlan, removeCodex, removePaths } from './runs.mjs';

const SERVICE = 'agent-console.service';

let args;
let home;
let isLive;

/** What speaks against a restart now: conversations and threads being answered, and unsent drafts. */
async function reasonsToWait() {
  // The session that runs this script is always "responding"; its turn is recovered from its transcript if it ends meanwhile.
  const ignored = [process.env.CLAUDE_CODE_SESSION_ID, ...args.ignore.split(',')];
  const minutes = (at) => Math.round((Date.now() - Date.parse(at)) / 60_000);
  const reasons = [];
  const dir = path.join(home, 'units');
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.json')) : []) {
    const unit = readJson(path.join(dir, f), {});
    for (const t of unit.threads ?? []) {
      const where = `in the panel, on conversation ${unit.sessionId} in "${path.basename(unit.cwd)}"`;
      if (t.status === 'answering') reasons.push(`a question asked ${where}: being answered`);
      if (t.status === 'draft') reasons.push(`a question written ${where}: not sent yet`);
    }
  }
  const active = (await apiGet(home, '/api/activity')).filter((a) => !ignored.includes(a.sessionId)).map((a) =>
    `the ${a.agent} conversation ${a.sessionId} in "${path.basename(a.cwd)}": answering for ${minutes(a.since)} min, last output ${minutes(a.lastChange)} min ago`);
  return [...active, ...reasons];
}

/** Whether nothing speaks against a restart, now or before `deadline`. Prints what it waits for whenever that changes. */
async function isFree(deadline) {
  let shown;
  for (;;) {
    const reasons = await reasonsToWait();
    if (!reasons.length) return true;
    const key = reasons.map((r) => r.split(': answering')[0]).join();
    const last = Date.now() >= deadline;
    if (key !== shown || last) console.log(`${last ? 'Not now' : 'Waiting'}, the panel is busy with:\n${reasons.map((r) => `  ${r}`).join('\n')}`);
    if (last) return false;
    shown = key;
    await sleep(Math.min(15_000, Math.max(0, deadline - Date.now())));
  }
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

/** Removes the conversations and worktree records of runs from the stopped panel's data folder. */
function cleanStopped(plans) {
  for (const u of plans.flatMap((p) => p.liveUnits)) fs.rmSync(u.file, { force: true });
  const file = path.join(home, 'worktrees.json');
  const data = readJson(file, null);
  if (data?.version === 1 && Array.isArray(data.worktrees) && plans.some((p) => p.liveRecords)) {
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ ...data, worktrees: data.worktrees.filter((r) => !plans.some((p) => isInside(r.folder, p.root))) }, null, 2));
    fs.renameSync(tmp, file);
  }
}

/** The runs to clean up. "all" leaves out runs that are still going, a named one is refused then. */
function plansOf(clean) {
  const names = clean === 'all' ? listRuns().filter((n) => n.startsWith('live-')) : clean.split(',').filter(Boolean);
  const going = names.filter(isGoing);
  if (going.length && clean !== 'all') fail(`Still going: ${going.join(', ')}. Wait for it to end.`);
  if (going.length) console.log(`Left out, still going: ${going.join(', ')}`);
  return names.filter((n) => !going.includes(n)).map(cleanupPlan);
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
  args = parseArgs({ home: LIVE_HOME, rebuild: false, build: '', clean: '', wait: '0', 'start-only': false, ignore: '', apply: false });
  home = path.resolve(args.home);
  isLive = home === path.resolve(LIVE_HOME);
  if (args.clean && !isLive) fail('--clean is for the live panel.');
  if (!(Number(args.wait) >= 0)) fail('Invalid --wait: a number of minutes.');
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

  if (args.apply) {
    const lock = path.join(home, 'restart-panel.lock');
    const other = holderOf(lock);
    if (other) fail(`Another restart-panel.mjs is at work or waiting (PID ${other}). Wait for it to end.`);
    fs.rmSync(lock, { force: true });
    holdFile(lock);
    process.on('exit', () => fs.rmSync(lock, { force: true }));
  }
  const plans = plansOf(args.clean);
  console.log(running ? `Running now: PID ${running.pid}, port ${port}` : `Port ${port} is free`);
  plans.forEach(printPlan);
  if (args.clean && !args.rebuild && !args.build && !plans.some(needsRestart)) {
    if (!plans.length) return console.log('Nothing to clean up.');
    console.log('\nNo restart is needed: the panel holds nothing of these runs.');
    if (!args.apply) return console.log('Nothing was changed; add --apply to do it.');
    for (const p of plans) if (!(await removeCodex(p)) || !(await removePaths(p.name))) process.exitCode = 1;
    return;
  }
  if (args.rebuild) console.log(`The data is backed up first, next to ${home}.`);
  const deadline = Date.now() + (args.apply ? Number(args.wait) * 60_000 : 0);
  if (running && !(await isFree(deadline))) {
    process.exitCode = 1;
    return;
  }
  if (!args.apply) return console.log('Ready. Nothing was changed; add --apply to do it.');

  if (args.rebuild) {
    const backup = await backupData(home);
    console.log(`Backup: ${backup.folder} (${backup.total} files, ${Math.round(backup.copied / 1e6)} MB new)`);
    if (backup.unfinished.length) console.log(`Unfinished backups of interrupted runs, to delete:\n${backup.unfinished.map((b) => `  ${b}`).join('\n')}`);
    if (backup.older.length) console.log(`Older backups, for the user to delete when no longer needed:\n${backup.older.map((b) => `  ${b}`).join('\n')}`);
  }
  // Before the panel stops, as it is slow. Its start would bring a conversation back whose transcript still exists.
  for (const p of plans) if (!(await removeCodex(p))) return stopWith('Nothing else was changed.');

  const before = running ? (await apiGet(home, '/api/sessions')).map((s) => s.sessionId) : [];
  const dist = path.dirname(path.dirname(fs.realpathSync(main)));
  const kept = path.join(home, 'dist-before-rebuild');
  const putBack = () => {
    if (!args.rebuild || !fs.existsSync(kept)) return;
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
  /** Keeps dist/ and builds; false when the build fails, with the previous dist/ back in its place. */
  const build = () => {
    // One that is already there comes from an interrupted run: then it is the good build and dist/ may be half built.
    if (fs.existsSync(kept)) console.log('Using the build kept by an earlier, interrupted run as the previous one.');
    else {
      fs.rmSync(`${kept}.tmp`, { recursive: true, force: true });
      fs.cpSync(dist, `${kept}.tmp`, { recursive: true, preserveTimestamps: true });
      fs.renameSync(`${kept}.tmp`, kept);
    }
    try {
      execSync('npm run build', { cwd: checkoutOf(main), encoding: 'utf8', stdio: 'pipe', maxBuffer: 1 << 26 });
      return true;
    } catch (e) {
      console.error(`${e.stdout ?? ''}${e.stderr ?? ''}`.slice(-3000));
      putBack();
      dropKept();
      return false;
    }
  };

  let started;
  const start = async (file) => {
    if (service) execFileSync('systemctl', ['--user', 'start', SERVICE]);
    else started = startDetached(file);
    await waitForPanel(home);
  };
  const stop = async (now = processOnPort(port)) => {
    try {
      if (started) endStarted(started);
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
    for (const { name } of plans) {
      const left = cleanupPlan(name);
      // While the panel holds conversations of a run, its folder stays: it has the ids that the next clean-up needs.
      if (!needsRestart(left) && left.paths.length && !(await removePaths(name))) process.exitCode = 1;
    }
  };
  const ofRuns = (id) => plans.some((p) => p.sessions.has(id));

  /** Puts the previous build back and starts it. */
  const rollBack = async (message) => {
    console.error(message);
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
  };

  try {
    let target = running;
    for (;;) {
      if (args.rebuild && !build()) return stopWith('The build failed. The previous dist/ was put back; the panel was not restarted.');
      if (!running) break;
      // Again, as the build took a while; and as the last thing before the stop.
      target = processOnPort(port);
      if (await isFree(0)) break;
      // Not with the new dist/ in place: the running server would serve the new page and the new hooks.
      putBack();
      dropKept();
      if (!(await isFree(deadline))) return stopWith('The panel was not restarted. No conversation was deleted from it.');
    }
    if (running && !(await stop(target))) {
      putBack();
      dropKept();
      return stopWith(`The panel did not stop (PID ${running.pid}). No conversation was deleted.`);
    }
  } catch (e) {
    if (await isPortFree(port)) return rollBack(`The panel ended before the restart: ${e.message}`);
    putBack();
    dropKept();
    return stopWith(`The panel was not restarted: ${e.message}`);
  }
  let sessions;
  let lost;
  let pid;
  try {
    // All of it before the start, for the same reason as above.
    cleanStopped(plans);
    await sweep();
    await start(main);
    // Watched for a while: a build can also fail in its background work. And conversations that are being answered have
    // nothing stored yet, so the panel finds them only some seconds after a start.
    for (const end = Date.now() + 20_000; Date.now() < end; await sleep(1000)) {
      sessions = await apiGet(home, '/api/sessions');
      await sweep();
    }
    const listed = new Set(sessions.map((s) => s.sessionId));
    lost = before.filter((id) => !listed.has(id) && !ofRuns(id));
    pid = processOnPort(port)?.pid;
    if (!pid || pid === running?.pid) throw new Error('no new process listens');
  } catch (e) {
    return rollBack(`The panel did not start, or ended soon after: ${e.message}`);
  }
  const back = sessions.filter((s) => ofRuns(s.sessionId) || plans.some((p) => isInside(s.cwd ?? '', p.root)));
  console.log(`Running: PID ${pid}, ${sessions.length} conversations, ${lost.length} lost${plans.length ? `, ${back.length} of the runs still listed` : ''}`);
  if (lost.length) console.log(`Lost: ${lost.join(', ')}`);
  if (args.rebuild && lost.length) {
    // Under another name: the next update must not take it for the copy of an interrupted run.
    const previous = path.join(home, 'dist-previous');
    fs.rmSync(previous, { recursive: true, force: true });
    fs.renameSync(kept, previous);
    console.log(`The previous dist/ is kept in ${previous}; delete it when it is no longer needed.`);
  } else if (args.rebuild) dropKept();
  if (lost.length || back.length) process.exitCode = 1;
});
