// Step 1: a trial panel on a copy of the conversations, to see what the build does to existing data.
//
// Usage: node data-copy.mjs [--build <folder with dist/>] [--port 4398] [--check <file.mjs> [--check-only]]
//                           [--browser msedge|chrome] [--names]
//   --build: the version to test (default: this repository). --check: the feature's own check, see SKILL.md.
//   --check-only: skip the general checks, while developing.
//   --names: print folders in failures; keep that output private.
import fs from 'node:fs';
import path from 'node:path';
import { CHECK_ARGS, LIVE_HOME, REPO, Report, TrialPanel, apiGet, openPanel, preflight, runScript, openSession, parseArgs, fail, readJson, readSidebar, requireCheck, runFeatureCheck, skipTour, sleep } from './panel.mjs';
import { Run, removeRun } from './runs.mjs';
import { checkGrouping, checkOpening, checkProblems, short } from './view-checks.mjs';

/** The only things copied. Left out on purpose: token, passwords, sign-in sessions, certificates, addresses and logs. */
export const COPIED = ['units', 'units-index.json', 'ui-settings.json', 'worktrees.json', 'reconcile.json'];
/** Settings that would open the live port or the remote entry. */
const LIVE_ONLY_SETTINGS = ['port', 'remote'];

/**
 * Copies the data files. Times are kept: the index of the conversations is checked against them. A file that `linkTo`
 * already has, unchanged, becomes a second name of that file instead of a second copy.
 */
async function copyFiles(from, to, names, linkTo) {
  fs.mkdirSync(to, { recursive: true, mode: 0o700 });
  const files = [];
  for (const name of names) {
    const src = path.join(from, name);
    if (!fs.existsSync(src)) continue;
    if (!fs.statSync(src).isDirectory()) files.push(name);
    else {
      fs.mkdirSync(path.join(to, name));
      files.push(...fs.readdirSync(src).filter((n) => n.endsWith('.json')).map((n) => path.join(name, n)));
    }
  }
  const total = files.length;
  let copied = 0;
  const copyNext = async () => {
    for (let f = files.pop(); f; f = files.pop()) {
      let now = await fs.promises.stat(path.join(from, f));
      const old = linkTo && (await fs.promises.stat(path.join(linkTo, f)).catch(() => null));
      if (old && old.size === now.size && Math.abs(old.mtimeMs - now.mtimeMs) < 2) {
        await fs.promises.link(path.join(linkTo, f), path.join(to, f));
        continue;
      }
      // The running panel can replace the file meanwhile: content and time must belong together.
      for (let before; !before || before.mtimeMs !== now.mtimeMs || before.size !== now.size; ) {
        before = now;
        await fs.promises.copyFile(path.join(from, f), path.join(to, f));
        now = await fs.promises.stat(path.join(from, f));
      }
      await fs.promises.utimes(path.join(to, f), now.atime, now.mtime);
      copied += now.size;
    }
  };
  await Promise.all(Array.from({ length: 16 }, copyNext));
  return { total, copied };
}

export async function copyData(from, to, port) {
  if (path.resolve(from) === path.resolve(to)) throw new Error('the copy must be another folder');
  await copyFiles(from, to, COPIED);
  const config = readJson(path.join(from, 'config.json'), {});
  for (const k of LIVE_ONLY_SETTINGS) delete config[k];
  fs.writeFileSync(path.join(to, 'config.json'), JSON.stringify({ ...config, port }));
}

/**
 * Backs the conversations and settings of a data folder up, next to it, without token, passwords, sign-in sessions and
 * certificates. Files that did not change since the newest backup share its space; each backup can still be deleted
 * on its own.
 */
export async function backupData(home, now = new Date()) {
  const base = `${path.basename(home)}-backup-`;
  const parent = path.dirname(home);
  const older = fs.readdirSync(parent).filter((n) => n.startsWith(base) && !n.endsWith('.tmp') && fs.existsSync(path.join(parent, n, 'units'))).sort();
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const folder = path.join(parent, base + stamp);
  // Under another name until it is complete, so that a half backup never looks like one.
  let result;
  try {
    result = await copyFiles(home, `${folder}.tmp`, [...COPIED, 'config.json'], older.length ? path.join(parent, older.at(-1)) : undefined);
    fs.renameSync(`${folder}.tmp`, folder);
  } catch (e) {
    fs.rmSync(`${folder}.tmp`, { recursive: true, force: true });
    throw e;
  }
  const unfinished = fs.readdirSync(parent).filter((n) => n.startsWith(base) && n.endsWith('.tmp')).map((n) => path.join(parent, n));
  return { unfinished, folder, older: older.map((n) => path.join(parent, n)), ...result };
}

/** What decides the place of each conversation, and which ones are being answered now. */
async function state(panel) {
  const busy = new Set((await panel.get('/api/activity')).map((a) => a.sessionId));
  return new Map((await panel.get('/api/sessions')).map((s) => [s.sessionId, { busy: busy.has(s.sessionId), transcript: s.lastModified, stored: s.lastActivity }]));
}
const ids = (sidebar) => new Set(sidebar.flatMap((g) => g.sessions));

/**
 * What a restart changed: conversations lost, moved inside their project or to another one, with another time although
 * nobody continued them, and projects in another order. Only conversations that are being answered, or whose transcript
 * went on, are left out, and projects that hold one.
 */
export function restartDifferences(before, stateBefore, after, stateAfter) {
  const known = ids(before);
  const now = ids(after);
  const quiet = new Set([...known].filter((id) => {
    const [a, b] = [stateBefore.get(id), stateAfter.get(id)];
    return a && b && !a.busy && !b.busy && a.transcript === b.transcript;
  }));
  const places = (sidebar) => new Map(sidebar.flatMap((g) => g.sessions.filter((s) => quiet.has(s)).map((s, i) => [s, `${g.root}|${i}`])));
  const [was, is] = [places(before), places(after)];
  const loud = new Set([...before, ...after].filter((g) => g.sessions.some((s) => !quiet.has(s))).map((g) => g.root));
  const projects = (sidebar) => sidebar.map((g) => g.root).filter((r) => !loud.has(r)).join('\n');
  return {
    lost: [...known].filter((id) => !now.has(id)),
    moved: [...was].filter(([id, at]) => is.get(id) !== at).map(([id]) => id),
    retimed: [...quiet].filter((id) => stateBefore.get(id).stored !== stateAfter.get(id).stored),
    projectsMoved: projects(before) !== projects(after),
    compared: quiet.size,
  };
}

/** A conversation that is being answered is found again only some seconds after the start, so a difference must last. */
async function checkRestart(panel, before, stateBefore, report) {
  let d;
  let same;
  for (const end = Date.now() + 15_000; ; await sleep(1000)) {
    d = restartDifferences(before, stateBefore, await readSidebar(panel.page), await state(panel));
    same = !d.lost.length && !d.moved.length && !d.retimed.length && !d.projectsMoved && d.compared > 0;
    if (same || Date.now() > end) break;
  }
  const list = (name, l) => `${l.length} ${name}${l.length ? ` (${l.slice(0, 8).map(short).join(', ')})` : ''}`;
  const detail = [list('lost', d.lost), list('moved', d.moved), list('with another time', d.retimed), `order of projects ${d.projectsMoved ? 'changed' : 'kept'}`, `${d.compared} of ${ids(before).size} compared`];
  report.check('restart: same conversations, projects and order', same, detail.join(', '));
}

/** Settings only the user changes: any difference means that something wrote to the live folder. */
const fingerprint = () => ['config.json', 'ui-settings.json', 'token', 'server.json'].map((f) => {
  const st = fs.statSync(path.join(LIVE_HOME, f), { throwIfNoEntry: false });
  return st ? `${f}:${st.size}:${st.mtimeMs}` : f;
}).join('|');

async function compareWithLive(sidebar, report, names) {
  let live;
  try {
    live = await apiGet(LIVE_HOME, '/api/sessions');
  } catch {
    return report.info('compared with the live panel', 'it is not running');
  }
  const trial = new Map(sidebar.flatMap((g) => g.sessions.map((s) => [s, g.root])));
  const missing = [];
  for (const s of live.filter((l) => !trial.has(l.sessionId))) {
    // The live panel also lists a conversation whose first turn is still running; nothing of it is stored yet.
    const units = await apiGet(LIVE_HOME, `/api/units?session=${encodeURIComponent(s.sessionId)}`);
    if (units.some((u) => Date.parse(u.createdAt) < started)) missing.push(s);
  }
  const moved = live.filter((s) => trial.has(s.sessionId) && s.project && trial.get(s.sessionId).toLowerCase() !== s.project.root.toLowerCase());
  report.check('no conversation of the live panel is missing', missing.length === 0, missing.map((s) => short(s.sessionId)).join(', '));
  report.info(
    'other project than on the live panel now (expected only if this change is about grouping)',
    `${moved.length}${moved.length ? `: ${moved.map((s) => (names ? `${short(s.sessionId)} ${s.project.root} -> ${trial.get(s.sessionId)}` : short(s.sessionId))).join('; ')}` : ''}`,
  );
}

/** Restarts on damaged files: the panel must start and keep every conversation that is not itself damaged. */
async function checkDamage(trial, run, before, several, options, report) {
  await trial.stop();
  const dir = path.join(run.home, 'units');
  if (several.length < 2) return report.info('damaged files', 'not tried: no two conversations with several turns');
  const [[cut, cutUnits], [removed, removedUnits]] = several;
  fs.writeFileSync(path.join(dir, `${cutUnits[0].id}.json`), '{"id":');
  fs.rmSync(path.join(dir, `${removedUnits[0].id}.json`));
  fs.rmSync(path.join(run.home, 'units-index.json'), { force: true });
  fs.writeFileSync(path.join(run.home, 'worktrees.json'), '{');
  await trial.start();
  const panel = await openPanel(run.home, options);
  try {
    const after = ids(await readSidebar(panel.page));
    const lost = [...before].filter((id) => !after.has(id));
    report.check('damaged files: starts, and every conversation is still listed', lost.length === 0, `one turn cut short, one deleted, index deleted, worktree records damaged; ${lost.length} lost`);
    for (const id of [cut, removed]) await openSession(panel.page, id);
    await panel.page.locator('section[data-unit-id]').first().waitFor({ timeout: 10_000 });
    report.check('damaged files: the affected conversations open', true);
    checkProblems(panel, report);
  } catch (e) {
    report.error('damaged files', e);
  } finally {
    await panel.close();
  }
}

/**
 * Asking in a copied conversation would run an agent in the real project folder. Two locks: the browser refuses the
 * request, and the server could not start an agent. The second is tested by looking for the commands, never by asking.
 */
async function checkReadOnly(trial, panel, sidebar, report) {
  report.check('the trial server finds no agent command', !trial.finds('claude') && !trial.finds('codex'));
  let unit;
  for (const id of sidebar.flatMap((g) => g.sessions)) if ((unit = (await panel.units(id)).at(-1))) break;
  const status = await panel.page.evaluate(async (id) => (await fetch(`/api/units/${id}/threads`, { method: 'POST', body: '{}' })).status, unit.id);
  report.check('questions in copied conversations are refused', status === 403 && panel.refused.length === 1);
  panel.refused.length = 0;
  panel.problems.splice(0, panel.problems.length, ...panel.problems.filter((p) => !/\b403\b/.test(p)));
}

let started = 0;

async function main() {
  const args = parseArgs({ build: REPO, port: '4398', ...CHECK_ARGS, browser: 'msedge', names: false });
  if (!fs.existsSync(path.join(LIVE_HOME, 'units'))) fail(`No conversations in ${LIVE_HOME}.`);
  requireCheck(args);
  const checkOnly = args['check-only'];
  await preflight(args);
  const report = new Report('data copy');
  const run = new Run('copy');
  const trial = new TrialPanel({ build: args.build, home: run.home, agents: false });
  const options = { browser: args.browser, saveSettings: true };
  let panel;
  const live = fingerprint();
  try {
    started = Date.now();
    await copyData(LIVE_HOME, run.home, Number(args.port));
    await skipTour(run.home, args.build);
    await trial.start();
    panel = await openPanel(run.home, options);
    await checkReadOnly(trial, panel, await readSidebar(panel.page), report);
    // Before the sidebar is read: a conversation that changes from here on may move.
    const stateBefore = await state(panel);
    const sidebar = checkOnly ? await readSidebar(panel.page) : await checkGrouping(panel, run.home, report, args);
    if (!checkOnly) {
      await compareWithLive(sidebar, report, args.names);
      await checkOpening(panel, sidebar, report);
    }
    await runFeatureCheck(args.check, { page: panel.page, panel, sidebar, report, readSidebar, openSession });
    checkProblems(panel, report);
    if (!checkOnly) {
      const several = [];
      for (const id of ids(sidebar)) {
        const units = await panel.units(id);
        if (units.length > 1) several.push([id, units]);
        if (several.length === 2) break;
      }
      await panel.close();
      await trial.restart();
      panel = await openPanel(run.home, options);
      await checkRestart(panel, sidebar, stateBefore, report);
      checkProblems(panel, report);
      await panel.close();
      await checkDamage(trial, run, ids(sidebar), several, options, report);
    }
  } catch (e) {
    report.error('run finished', e);
  } finally {
    await panel?.close().catch(() => undefined);
    await trial.stop();
    report.check('live settings and token are untouched', fingerprint() === live);
    report.check('the copy is deleted', await removeRun(run.name));
  }
  report.finish('new turns, hooks, answers from a real agent, Codex runs, the remote entry, Claude Desktop, long use.', { checkOnly });
}

if (process.argv[1] && path.basename(process.argv[1]) === 'data-copy.mjs') await runScript(main);
