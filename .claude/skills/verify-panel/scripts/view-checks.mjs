// Read-only checks of the conversations a panel shows. Used on the data copy and on the live panel.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { CLAUDE_HOME, CODEX_HOME, openSession, readJson, readSidebar, sleep } from './panel.mjs';

const key = (p) => (process.platform === 'win32' ? path.normalize(p).toLowerCase() : path.normalize(p));
const kind = (p) => {
  const st = fs.statSync(p, { throwIfNoEntry: false });
  return st?.isDirectory() ? 'dir' : st ? 'file' : null;
};
export const short = (id) => id.slice(0, 8);

/** Session id -> transcript file, for every Claude and Codex conversation on this computer. */
function transcripts() {
  const found = new Map();
  const walk = (dir, depth) => {
    for (const e of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
      const p = path.join(dir, e.name);
      if (e.isDirectory() && depth > 0) walk(p, depth - 1);
      else if (e.name.endsWith('.jsonl')) found.set(e.name.replace(/^rollout-.{19}-/, '').slice(0, -'.jsonl'.length), p);
    }
  };
  walk(path.join(CLAUDE_HOME, 'projects'), 1);
  walk(path.join(CODEX_HOME, 'sessions'), 3);
  return found;
}

async function startFolder(file) {
  const lines = readline.createInterface({ input: fs.createReadStream(file) });
  try {
    for await (const line of lines) {
      try {
        const r = JSON.parse(line);
        const cwd = r.cwd ?? (r.type === 'session_meta' ? r.payload?.cwd : undefined);
        if (cwd) return cwd;
      } catch {
        /* an unfinished line */
      }
    }
  } finally {
    lines.close();
  }
  return undefined;
}

/**
 * Where a conversation that started in `start` belongs, worked out here from git's own files and the worktree records
 * instead of the panel's code. Undefined when nothing on disk tells.
 */
export function expectedRoot(start, records) {
  if (!path.isAbsolute(start) || /^[\\/]{2}/.test(start)) return undefined;
  const parents = [];
  for (let d = path.resolve(start); ; d = path.dirname(d)) {
    parents.push(d);
    if (path.dirname(d) === d) break;
  }
  for (const d of parents) {
    const git = path.join(d, '.git');
    if (kind(git) === 'dir') return d;
    const repo = kind(git) === 'file' && /^gitdir:\s*(.+?)[\\/]\.git[\\/]worktrees[\\/]/m.exec(fs.readFileSync(git, 'utf8'))?.[1];
    if (repo) return path.normalize(repo);
  }
  for (const d of parents) {
    const repo = kind(d) === null && records.find((r) => key(r.folder) === key(d))?.repo;
    if (repo && kind(repo) === 'dir') return repo;
  }
  return kind(start) === 'dir' ? path.resolve(start) : undefined;
}

/** Sidebar against API, and every conversation's project against its start folder. Returns the sidebar. */
export async function checkGrouping(panel, home, report, { names = false } = {}) {
  let sidebar;
  let api;
  let rootOf;
  let differ;
  // The user's own conversations can start or go on between the two reads, so a difference must last.
  for (let i = 0; i < 8; i++) {
    if (i) await sleep(1000);
    sidebar = await readSidebar(panel.page);
    api = await panel.get('/api/sessions');
    rootOf = new Map(sidebar.flatMap((g) => g.sessions.map((s) => [s, g.root])));
    const listed = new Set(api.map((s) => s.sessionId));
    differ = [
      ...api.filter((s) => key(rootOf.get(s.sessionId) ?? '-') !== key(s.project?.root ?? s.cwd)).map((s) => s.sessionId),
      ...[...rootOf.keys()].filter((id) => !listed.has(id)),
    ];
    if (!differ.length) break;
  }
  report.check('sidebar shows what the API returns', differ.length === 0, `${api.length} conversations, ${sidebar.length} projects, ${differ.length} differ${differ.length ? `: ${differ.slice(0, 8).map(short).join(', ')}` : ''}`);

  const files = transcripts();
  const records = readJson(path.join(home, 'worktrees.json'), {}).worktrees ?? [];
  const wrong = [];
  let unknown = 0;
  await Promise.all(
    [...rootOf].map(async ([id, root]) => {
      const start = files.has(id) ? await startFolder(files.get(id)) : undefined;
      const expected = start && expectedRoot(start, records);
      if (!expected) unknown++;
      else if (key(expected) !== key(root)) wrong.push(names ? `${short(id)} shown under ${root}, expected ${expected}` : short(id));
    }),
  );
  report.check(
    'conversations are under the project they started in',
    wrong.length === 0,
    `${rootOf.size - unknown - wrong.length} right, ${wrong.length} wrong, ${unknown} cannot be told${wrong.length ? `; wrong: ${wrong.join('; ')}` : ''}`,
  );
  return sidebar;
}

/** Opens one conversation per project plus some with rare content, and checks that the newest turn is on the page. */
export async function checkOpening(panel, sidebar, report, limit = 12) {
  const wanted = new Map();
  const rare = {
    'an old turn': (u) => u.status !== 'open',
    'a recovered turn': (u) => u.origin === 'recovered',
    'an expired thread': (u) => u.threads.some((t) => t.status === 'expired'),
    'a nested thread': (u) => u.threads.some((t) => t.parentThreadId),
    'changed files': (u) => u.files.length > 0,
  };
  const candidates = [...sidebar.map((g) => g.sessions[0]), ...sidebar.flatMap((g) => g.sessions.slice(1)).reverse()];
  for (const id of candidates) {
    const missing = Object.keys(rare).filter((k) => ![...wanted.values()].some((v) => v.has.includes(k)));
    if (wanted.size >= limit && missing.length === 0) break;
    const units = await panel.units(id);
    const has = Object.keys(rare).filter((k) => units.some(rare[k]));
    if (units.length && (wanted.size < limit || has.some((k) => missing.includes(k)))) wanted.set(id, { last: units.at(-1).id, has });
  }
  const failed = [];
  for (const [id, { last }] of wanted) {
    try {
      await openSession(panel.page, id);
      await panel.page.locator(`section[data-unit-id="${last}"]`).waitFor({ timeout: 10_000 });
      const tab = panel.page.locator('[role=tab]').nth(1);
      if (await tab.count()) {
        await tab.click();
        await sleep(150);
        if ((await tab.getAttribute('aria-selected')) !== 'true') failed.push(`${short(id)} (file tab)`);
        await panel.page.locator('[role=tab]').first().click();
      }
    } catch {
      failed.push(short(id));
    }
  }
  const covered = [...new Set([...wanted.values()].flatMap((v) => v.has))];
  report.check('conversations open', failed.length === 0, `${wanted.size - failed.length} of ${wanted.size}; with ${covered.join(', ') || 'none of the rare content'}${failed.length ? `; failed: ${failed.join(', ')}` : ''}`);
}

export function checkProblems(panel, report) {
  if (panel.missingImages.size) report.info('pictures in old replies that are no longer on disk', String(panel.missingImages.size));
  report.check('no browser errors or failed requests', panel.problems.length === 0, [...new Set(panel.problems)].slice(0, 8).join(' | '));
}
