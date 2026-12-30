// Shared by the scripts of this skill: find, start and stop panels, sign a browser in, and print results.
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
export const LIVE_HOME = process.env.AGENT_CONSOLE_HOME || path.join(os.homedir(), '.agent-console');
/** What results of the live panel are labelled with; another AGENT_CONSOLE_HOME makes another panel "live". */
export const LIVE_NAME = process.env.AGENT_CONSOLE_HOME ? 'panel of AGENT_CONSOLE_HOME' : 'live panel';
export const CLAUDE_HOME = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
export const CODEX_HOME = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

/** Reads `--name value` and `--flag` arguments; `spec` maps each name to its default (a boolean default makes it a flag). */
export function parseArgs(spec, argv = process.argv.slice(2)) {
  const out = { ...spec };
  for (let i = 0; i < argv.length; i++) {
    const name = argv[i].replace(/^--/, '');
    const known = argv[i].startsWith('--') && Object.hasOwn(spec, name);
    if (known && typeof spec[name] === 'boolean') out[name] = true;
    else if (known && argv[i + 1] !== undefined) out[name] = argv[++i];
    else fail(`Unknown or incomplete argument: ${argv[i]}\nArguments: ${Object.keys(spec).map((k) => `--${k}`).join(' ')}`);
  }
  return out;
}

class UsageError extends Error {}

/** Throws, so that the caller's clean-up still runs. */
export function fail(message) {
  throw new UsageError(message);
}

/** Runs a script: a wrong call or missing tool prints one line and ends with 2, anything unexpected with 1. */
export async function runScript(main) {
  try {
    await main();
  } catch (e) {
    console.error(e instanceof UsageError ? e.message : e);
    process.exitCode = e instanceof UsageError ? 2 : 1;
  }
}

/** Collects results. Every line names the place it was measured, so a report cannot mix up trial and live results. */
export class Report {
  failed = 0;

  checks = 0;

  /** Checks that ran out of time: a slow computer and a broken feature look the same there, so they get their own word. */
  timedOut = 0;

  #started = Date.now();

  constructor(place) {
    this.place = place;
  }

  check(name, ok, detail = '') {
    this.checks++;
    if (!ok) this.failed++;
    this.#print(ok ? 'PASS' : 'FAIL', name, detail);
    return ok;
  }

  /** A check that ended with an exception. */
  error(name, e) {
    const message = String(e.message).slice(0, 400);
    if (e.name !== 'TimeoutError' && !/Timeout \d+ms|within \d+ seconds/.test(message)) return this.check(name, false, message);
    this.timedOut++;
    this.#print('TIME', name, message);
    return false;
  }

  info(name, detail = '') {
    this.#print('INFO', name, detail);
  }

  #print(kind, name, detail) {
    const seconds = `${Math.round((Date.now() - this.#started) / 1000)}s`.padStart(4);
    console.log(`${kind} ${seconds} [${this.place}] ${name}${detail === '' ? '' : `: ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`}`);
  }

  /** Prints the verdict and what this step cannot show, and sets the exit code. */
  finish(notShown, { checkOnly = false } = {}) {
    const verdict = [this.failed && `${this.failed} FAILED`, this.timedOut && `${this.timedOut} TIMED OUT`].filter(Boolean).join(', ');
    console.log(`\n[${this.place}] ${verdict || 'all checks passed'}`);
    if (this.timedOut) console.log('Timed out is no result: run it again with nothing else running. When it times out again, treat it as failed.');
    if (checkOnly) console.log('Only the given check ran. The final verification needs the general checks too: run it once more without --check-only.');
    console.log(`Not shown by this step: ${notShown}`);
    process.exitCode = this.failed ? 1 : this.timedOut ? 3 : 0;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Panels
// ---------------------------------------------------------------------------------------------------------------

export const portOf = (home) => readJson(path.join(home, 'config.json'), {}).port ?? 4317;
export const urlOf = (home) => `http://127.0.0.1:${portOf(home)}`;

/** Environment of a process that no agent session started. */
export function cleanEnv(extra = {}) {
  const kept = Object.entries(process.env).filter(([k]) => !/^(ORCA|CLAUDE|AGENT_CONSOLE)/i.test(k) || /^CLAUDE_CONFIG_DIR$/i.test(k));
  return { ...Object.fromEntries(kept), ...extra };
}

/** A request to a panel's API, signed in from its data folder: a GET, or a POST with `body`. Errors never hold the token. */
export async function apiCall(home, route, body) {
  const method = body ? 'POST' : 'GET';
  const token = fs.readFileSync(path.join(home, 'token'), 'utf8').trim();
  let res;
  try {
    const headers = { Authorization: `Bearer ${token}`, ...(body && { 'Content-Type': 'application/json' }) };
    res = await fetch(urlOf(home) + route, { method, headers, body: body && JSON.stringify(body) });
  } catch {
    throw new Error(`the panel does not answer: ${method} ${route}`);
  }
  if (!res.ok) throw new Error(`${res.status} ${method} ${route}`);
  return res.json();
}

export const apiGet = (home, route) => apiCall(home, route);

/** Waits until a panel accepts the token of its data folder. */
export async function waitForPanel(home, tries = 120) {
  for (let i = 0; i < tries; i++) {
    try {
      return await apiGet(home, '/api/activity');
    } catch {
      await sleep(250);
    }
  }
  throw new Error(`no panel answered on ${urlOf(home)} within ${tries / 4} seconds`);
}

/** Creates `file` with the id of this process, which fails when it exists, and keeps the file's time fresh while the process runs. */
export function holdFile(file) {
  fs.writeFileSync(file, String(process.pid), { flag: 'wx' });
  setInterval(() => {
    try {
      fs.utimesSync(file, new Date(), new Date());
    } catch {
      /* removed: the run has been cleaned up */
    }
  }, 15_000).unref();
}

/** The other process that holds `file`, or 0. A stale time means that its id now belongs to some other program. */
export function holderOf(file) {
  const pid = readJson(file, 0);
  if (!pid || pid === process.pid || Date.now() - fs.statSync(file).mtimeMs > 10 * 60_000) return 0;
  try {
    process.kill(pid, 0);
    return pid;
  } catch (e) {
    return e.code === 'EPERM' ? pid : 0;
  }
}

export async function isPortFree(port) {
  try {
    await fetch(`http://127.0.0.1:${port}/`);
    return false;
  } catch {
    return true;
  }
}

/**
 * A trial panel of the build in `build`, on the data folder `home`. It ends with this script.
 * With `agents: false` the server finds no `claude` or `codex` command, so no question can reach a real conversation,
 * whoever asks it. `env` replaces the whole environment, for a trial with home folders of its own (isolated.mjs).
 */
export class TrialPanel {
  constructor({ build, home, agents, env }) {
    Object.assign(this, { build: path.resolve(build), home, agents, ownEnv: env });
    if (path.resolve(home) === path.resolve(LIVE_HOME)) fail('A trial panel must not use the live data folder.');
  }

  get main() {
    return path.join(this.build, 'dist', 'cli', 'main.js');
  }

  get env() {
    if (this.ownEnv) return this.ownEnv;
    const env = cleanEnv({ AGENT_CONSOLE_HOME: this.home });
    if (this.agents) return env;
    for (const k of Object.keys(env)) if (/^path$/i.test(k)) delete env[k];
    return { ...env, PATH: path.join(this.home, 'no-commands') };
  }

  /** Whether the server could start this command. */
  finds(command) {
    return spawnSync(command, ['--version'], { cwd: this.home, env: this.env, stdio: 'ignore', windowsHide: true }).error?.code !== 'ENOENT';
  }

  async start() {
    if (!(await isPortFree(portOf(this.home)))) fail(`Port ${portOf(this.home)} is in use; pass another --port.`);
    const log = fs.openSync(path.join(this.home, 'trial.log'), 'a');
    this.child = spawn(process.execPath, [this.main, '--no-open'], { cwd: this.home, env: this.env, stdio: ['ignore', log, log], windowsHide: true });
    fs.closeSync(log);
    const ended = new Promise((_, reject) => {
      this.child.once('exit', (code) => reject(new Error(`the trial panel ended with ${code} while starting`)));
    });
    await Promise.race([waitForPanel(this.home), ended]);
    ended.catch(() => {});
  }

  async stop() {
    if (!this.child || this.child.exitCode !== null || this.child.signalCode !== null) return;
    const gone = new Promise((resolve) => this.child.once('exit', resolve));
    this.child.kill();
    await gone;
  }

  async restart() {
    await this.stop();
    await this.start();
  }
}

/** Everything a trial needs, checked before anything is created. */
export async function preflight({ build, port, needsBrowser = true }) {
  if (!fs.existsSync(path.join(path.resolve(build), 'dist', 'cli', 'main.js'))) fail(`No build in ${path.resolve(build)}: run "npm run build" there first.`);
  if (!Number.isInteger(Number(port)) || Number(port) < 1 || Number(port) > 65535) fail('Invalid --port.');
  if (!(await isPortFree(port))) fail(`Port ${port} is in use; pass another --port.`);
  if (needsBrowser) loadChromium();
}

/** Switches the first-run tour off in a trial's data folder: it would cover the page. */
export async function skipTour(home, build) {
  const file = path.join(home, 'ui-settings.json');
  const { DEFAULT_UI_SETTINGS } = await import(pathToFileURL(path.join(path.resolve(build), 'dist', 'shared', 'ui-settings.js')).href);
  fs.writeFileSync(file, JSON.stringify({ ...DEFAULT_UI_SETTINGS, ...readJson(file, {}), tourSkipped: true }));
}

/** The process listening on a local port: { pid, command }, or null. */
export function processOnPort(port) {
  try {
    if (process.platform === 'win32') {
      const script =
        `$c = Get-NetTCPConnection -State Listen -LocalPort ${Number(port)} -ErrorAction Stop | Select-Object -First 1; ` +
        '$p = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)"; ' +
        '@{ pid = $p.ProcessId; command = $p.CommandLine } | ConvertTo-Json -Compress';
      return JSON.parse(execFileSync('powershell.exe', ['-NoProfile', '-Command', script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }));
    }
    const pid = Number(execFileSync('lsof', ['-t', `-iTCP:${Number(port)}`, '-sTCP:LISTEN'], { encoding: 'utf8' }).split('\n')[0]);
    return { pid, command: execFileSync('ps', ['-o', 'args=', '-p', String(pid)], { encoding: 'utf8' }).trim() };
  } catch {
    return null;
  }
}

/** The main.js a panel's command line runs; the installed `agent-console` command is a link to it on Linux and macOS. */
export function mainOf(command) {
  const main = /"([^"]*[\\/]dist[\\/]cli[\\/]main\.js)"/.exec(command)?.[1] ?? /(\S*[\\/]dist[\\/]cli[\\/]main\.js)/.exec(command)?.[1];
  const link = /(\S+\/agent-console)(?:\s|$)/.exec(command)?.[1];
  return main ?? (link && fs.existsSync(link) ? fs.realpathSync(link) : undefined);
}

/** The checkout a main.js belongs to; a global `npm install -g .` is a link to it. */
export const checkoutOf = (main) => path.resolve(fs.realpathSync(main), '..', '..', '..');

// ---------------------------------------------------------------------------------------------------------------
// Browser
// ---------------------------------------------------------------------------------------------------------------

function loadChromium() {
  const tries = [path.join(REPO, 'package.json'), ...(process.env.PLAYWRIGHT_DIR ? [path.join(process.env.PLAYWRIGHT_DIR, 'package.json')] : [])];
  for (const from of tries) {
    try {
      return createRequire(from)('playwright-core').chromium;
    } catch {
      /* try the next place */
    }
  }
  return fail('playwright-core is missing: run "npm install --no-save playwright-core", or set PLAYWRIGHT_DIR to a folder whose node_modules has it.');
}

/**
 * Opens a panel signed in, in a throw-away browser profile.
 *
 * Signing in: the token goes from its file straight into the documented /auth request, before any page exists. It is
 * never printed, and that request's errors are replaced, as they would hold the address.
 *
 * Writes: a request that changes something is refused unless it is about a conversation in `sessions`. Sidebar settings
 * are saved only with `saveSettings`; otherwise the page gets its answer from here and the server never sees them.
 */
export async function openPanel(home, { browser: channel = 'msedge', sessions = new Set(), saveSettings = false } = {}) {
  const url = urlOf(home);
  const browser = await loadChromium().launch({ channel, headless: true });
  const context = await browser.newContext({ viewport: { width: 1500, height: 950 }, locale: 'en-US' });
  let signedIn = false;
  try {
    const token = fs.readFileSync(path.join(home, 'token'), 'utf8').trim();
    signedIn = (await context.request.get(`${url}/auth`, { params: { token }, maxRedirects: 0 })).status() < 400;
  } catch {
    /* reported below, without the address */
  }
  if (!signedIn) {
    await browser.close();
    throw new Error('sign-in failed');
  }

  const page = await context.newPage();
  const problems = [];
  const refused = [];
  /** Pictures an old reply links to that are no longer on disk: a property of the data, not of the build. */
  const missingImages = new Set();
  const isImage = (address) => /\/api\/units\/[^/]+\/image/.test(address);
  page.on('console', (m) => {
    if (isImage(m.location().url) && m.text().includes('404')) return;
    if (m.type() === 'error' || m.type() === 'warning') problems.push(`console ${m.type()}: ${m.text().slice(0, 200)}`);
  });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message.slice(0, 200)}`));
  page.on('requestfailed', (r) => problems.push(`request failed: ${r.method()} ${new URL(r.url()).pathname}`));
  page.on('response', (r) => {
    if (r.status() === 404 && isImage(r.url())) missingImages.add(r.url());
    else if (r.status() >= 400) problems.push(`${r.status()} ${r.request().method()} ${new URL(r.url()).pathname}`);
  });

  const get = async (route) => {
    const r = await context.request.get(url + route);
    if (!r.ok()) throw new Error(`${r.status()} GET ${route}`);
    return r.json();
  };
  const units = (sessionId) => get(`/api/units?session=${encodeURIComponent(sessionId)}`);
  const allowed = async (pathname) => {
    const [, kind, id] = /^\/api\/(units|threads)\/([^/]+)/.exec(pathname) ?? [];
    for (const s of id ? sessions : []) {
      if ((await units(s)).some((u) => (kind === 'units' ? u.id === id : u.threads.some((t) => t.id === id)))) return true;
    }
    return false;
  };
  /** A direct API call that changes something, under the same rule as the page's own. */
  const send = async (method, route, data) => {
    if (!(await allowed(route))) throw new Error(`refused: ${method} is allowed only in this run's own conversations`);
    return (await context.request.fetch(url + route, { method, data })).status();
  };

  let settings;
  // On the context, so that a second page a check opens is covered too.
  await context.route('**/api/**', async (route) => {
    const req = route.request();
    const { pathname } = new URL(req.url());
    if (req.method() === 'GET' && pathname === '/api/ui-settings' && !saveSettings) {
      settings ??= { ...(await get('/api/ui-settings')), tourSkipped: true };
      return route.fulfill({ json: settings });
    }
    if (req.method() === 'GET') return route.continue();
    if (pathname === '/api/ui-settings') {
      if (saveSettings) return route.continue();
      settings = { ...settings, ...req.postDataJSON(), revision: settings.revision + 1 };
      return route.fulfill({ json: settings });
    }
    if (await allowed(pathname)) return route.continue();
    refused.push(`${req.method()} ${pathname}`);
    return route.fulfill({ status: 403, json: { error: 'verify-panel: this conversation is read-only' } });
  });

  await page.goto(`${url}/`);
  return { page, url, problems, refused, missingImages, get, units, send, close: () => browser.close() };
}

/** Every project the sidebar shows, in order, after "All time" and "Expand all": [{ name, root, sessions: [id] }]. */
export async function readSidebar(page) {
  const period = page.getByLabel('Show conversations from');
  await period.waitFor({ timeout: 60_000 });
  // The page shows "All time" until its saved settings arrive. Choosing it before that does nothing, and the saved
  // filter then hides older conversations: wait until the page shows what is saved.
  const saved = await page.evaluate(async () => (await (await fetch('/api/ui-settings')).json()).recentDays);
  for (let i = 0; i < 80 && (await period.inputValue()) !== String(saved ?? 'all'); i++) await sleep(125);
  if ((await period.inputValue()) !== String(saved ?? 'all')) throw new Error('the page did not apply its saved period filter within 10 seconds');
  await period.selectOption('all');
  await page.locator('.session-btn').first().waitFor({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Expand all' }).click();
  await sleep(400);
  return page.$$eval('.project-group', (groups) =>
    groups.map((g) => ({
      name: g.querySelector('.project-name')?.textContent ?? '',
      root: g.querySelector('.project-head')?.getAttribute('title') ?? '',
      sessions: [...g.querySelectorAll('.session-btn')].map((b) => b.title.split('\n').at(-1)),
    })),
  );
}

export async function openSession(page, sessionId) {
  await page.locator(`.session-btn[title$="${sessionId}"]`).click();
  await page.locator(`.session.selected .session-btn[title$="${sessionId}"]`).waitFor();
}

/** The two arguments about the feature's own check, shared by the steps. */
export const CHECK_ARGS = { check: '', 'check-only': false };

export function requireCheck(args) {
  if (args.check && !fs.existsSync(args.check)) fail(`No such check: ${args.check}`);
  if (args['check-only'] && !args.check) fail('--check-only needs --check <file.mjs>.');
}

/** Runs the feature's own check, if one was given: a module whose default export gets the open panel and the report. */
export async function runFeatureCheck(file, context) {
  if (!file) return context.report.info('feature check', 'none given (--check <file.mjs>); only the general checks ran');
  const before = context.report.checks;
  try {
    await (await import(pathToFileURL(path.resolve(file)).href)).default(context);
    if (context.report.checks === before) context.report.check('feature check', false, 'it checked nothing');
  } catch (e) {
    context.report.error('feature check finished', e);
  }
}
