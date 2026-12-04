// Starts Agent Console against a throwaway data directory filled with demo sessions, so UI changes can be
// checked by eye. Only use it with a disposable directory: the script wipes and rewrites <home>/units.
// Usage: node scripts/demo-panel.mjs [--home <dir>] [--port <n>] [--slow <ms>] [--finish]
//   Defaults: home = <os.tmpdir()>/agent-console-demo, port = 4427, slow = 0.
//   --slow <ms>: delay every /api/ request by this many milliseconds (0 to 10000), so the loading skeletons can be seen.
//   --finish: start no server; mark one thread of unit-a3 answered and one failed, to look at the notification and
//     error cards. Run it while the demo panel runs in another process. --finish must use the same --home as the
//     running panel, and accepts no --port or --slow.
// Run "npm run build" first; the server is started from dist/.
// Review-surface states seeded on purpose: an expired thread (unit-a1), a nested thread plus a plain-text file whose
// change was only detected by mtime (unit-a3), and a conclusion-run error banner (unit-b1).
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const MARKER = '.demo-panel';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// Remember the real data directory override before anything changes the environment.
const envHome = process.env.AGENT_CONSOLE_HOME;

function fail(message) {
  console.error(message);
  process.exit(1);
}

function parseArgs(argv) {
  const out = { home: path.join(os.tmpdir(), 'agent-console-demo'), port: 4427, slow: 0, finish: false, portGiven: false, slowGiven: false };
  const usage = 'Usage: node scripts/demo-panel.mjs [--home <dir>] [--port <n>] [--slow <ms>] [--finish]';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--home' && argv[i + 1]) out.home = argv[++i];
    else if (argv[i] === '--port' && argv[i + 1]) {
      out.port = Number(argv[++i]);
      out.portGiven = true;
    } else if (argv[i] === '--slow' && argv[i + 1]) {
      out.slow = Number(argv[++i]);
      out.slowGiven = true;
    } else if (argv[i] === '--finish') out.finish = true;
    else fail(`Unknown or incomplete argument: ${argv[i]}\n${usage}`);
  }
  if (out.finish && (out.portGiven || out.slowGiven)) fail('--finish starts no server: use it with --home only.');
  if (!Number.isInteger(out.port) || out.port < 1 || out.port > 65535) fail('Invalid --port.');
  if (!Number.isInteger(out.slow) || out.slow < 0 || out.slow > 10000) fail('Invalid --slow.');
  return out;
}

function canonical(p) {
  let r;
  try {
    r = fs.realpathSync(path.resolve(p));
  } catch {
    r = path.resolve(p);
  }
  return process.platform === 'win32' ? r.toLowerCase() : r;
}

// Step 1: argument parsing and the two guards. Nothing is written before both pass.
const { home: homeArg, port, slow, finish } = parseArgs(process.argv.slice(2));
const home = path.resolve(homeArg);

const realHomes = [path.join(os.homedir(), '.agent-console')];
if (envHome) realHomes.push(envHome);
// The home may not be a real data directory or lie inside one (an empty subfolder would otherwise be seeded).
function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
if (realHomes.some((r) => isInside(canonical(r), canonical(home)))) fail('Refusing to seed the real data directory.');

if (fs.existsSync(home) && fs.readdirSync(home).length > 0 && !fs.existsSync(path.join(home, MARKER))) {
  fail('Refusing to reuse a directory this script did not create.');
}

// Step 2: the server build must exist.
if (!fs.existsSync(path.join(repo, 'dist/server/main.js'))) fail('Run "npm run build" first.');

// Step 3: marker, fresh units directory, config.
const { splitBlocks } = await import(pathToFileURL(path.join(repo, 'dist/shared/blocks.js')).href);

// --finish: edit the units of the demo panel that is already running, then stop. Runs after the guards and before the
// units directory is wiped. It must not use anything declared below (msg, ago, reply, file, thread).
if (finish) {
  const f = path.join(home, 'units', 'unit-a3.json');
  if (!fs.existsSync(path.join(home, MARKER)) || !fs.existsSync(f)) fail('Start the demo panel first (node scripts/demo-panel.mjs).');
  const u = JSON.parse(fs.readFileSync(f, 'utf8'));
  const t = u.threads[1];
  const draft = u.threads.find((x) => x.status === 'draft');
  if (t.status !== 'answering' || !draft) fail('Already finished: restart the demo panel first.');
  t.status = 'awaiting';
  const content = 'The first one. The other two only made it hard to see.';
  t.messages.push({ id: `${t.id}-m1`, role: 'assistant', content, createdAt: new Date().toISOString(), blocks: splitBlocks(content, 'markdown') });
  draft.status = 'error';
  draft.error = 'the fork exited with code 1 (rate limited)';
  fs.writeFileSync(f, JSON.stringify(u));
  console.log('Marked one thread answered and one failed in unit-a3. The panel shows them after its next reload of that conversation (any action in it, such as adding a file).');
  process.exit(0);
}

fs.mkdirSync(home, { recursive: true });
fs.writeFileSync(path.join(home, MARKER), 'Created by scripts/demo-panel.mjs. Safe to delete.\n');
const unitsDir = path.join(home, 'units');
fs.rmSync(unitsDir, { recursive: true, force: true });
fs.mkdirSync(unitsDir, { recursive: true });
fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port }));

const now = Date.now();
const ago = (min) => new Date(now - min * 60_000).toISOString();
const reply = (id, content) => ({ id, kind: 'reply', content, blocks: splitBlocks(content, 'markdown') });
const file = (id, p, content, language, extra = {}) => ({
  id,
  kind: 'file',
  path: p,
  content,
  language,
  blocks: splitBlocks(content, language === 'md' ? 'markdown' : 'text'),
  ...extra,
});
const msg = (id, role, content, min) => ({
  id,
  role,
  content,
  createdAt: ago(min),
  ...(role === 'assistant' ? { blocks: splitBlocks(content, 'markdown') } : {}),
});

let tn = 0;
function thread(unit, source, blockIndex, status, messages, extra = {}) {
  const b = source.blocks[Math.min(blockIndex, source.blocks.length - 1)];
  // An explicit id does not advance the counter, so the auto-numbered ids of the other threads stay put.
  const id = extra.id ?? `th-${++tn}`;
  return {
    id,
    unitId: unit,
    parentThreadId: extra.parentThreadId ?? null,
    anchor: { sourceId: source.id, blockId: b.id, quote: extra.quote ?? b.text, headingPath: b.headingPath, startLine: b.startLine, endLine: b.endLine },
    forkFromSessionId: 'fork-src',
    sessionId: `fork-${id}`,
    status,
    messages: messages.map((m, i) => msg(`${id}-m${i}`, m[0], m[1], 30 - i)),
    conclusion: extra.conclusion ?? null,
    noConclusion: false,
    ...(extra.error ? { error: extra.error } : {}),
  };
}

const RICH = `## Root cause

The preview tab resolved every link against the **session folder**, so a link written inside a git worktree pointed at a file that does not exist there. The lookup in \`src/server/link-scope.ts\` gave up with \`no-root\` instead of trying the worktree root.

Three things were wrong at once:

1. The resolver never asked git for the worktree root.
2. A missing file was reported as "outside the project", which hid the real cause.
3. The error text was only logged on the server, so the panel showed an empty tab.

### What changed

| File | Change | Risk |
| --- | --- | --- |
| \`src/server/link-scope.ts\` | Fall back to the worktree root | Low |
| \`src/server/readable-file.ts\` | Keep the sensitive-path block list | Medium |
| \`tests/server/link-scope.test.ts\` | 14 new cases, Windows paths included | None |

\`\`\`ts
export function resolveLink(href: string, scope: LinkScope): Resolved {
  const direct = path.resolve(scope.cwd, href);
  if (fs.existsSync(direct)) return { ok: true, path: direct };
  // Not in the session folder: try the worktree root before giving up.
  const root = scope.worktreeRoot ?? scope.projectRoot;
  return root ? { ok: true, path: path.resolve(root, href) } : { ok: false, reason: 'no-root' };
}
\`\`\`

> Sensitive files stay blocked: anything under \`.ssh\`, \`AppData\`, or a dot-folder in the home directory is refused before the file is opened.

### Flow

\`\`\`mermaid
flowchart LR
  A[Link clicked] --> B{In session folder?}
  B -- yes --> C[Open preview]
  B -- no --> D{Worktree root known?}
  D -- yes --> C
  D -- no --> E[Show reason]
\`\`\`

### Verification

- 1263 tests pass (\`npm test\`), 14 of them new.
- Checked in the browser on Windows with a path that contains spaces and CJK characters.
- Not checked: macOS case-insensitive volumes. See [link-scope.ts](src/server/link-scope.ts:42).

Next step: redeploy the server on port 4317 so the fix is live.`;

const CODE = `import fs from 'node:fs';
import path from 'node:path';

export interface LinkScope {
  cwd: string;
  projectRoot?: string;
  worktreeRoot?: string;
}

export function resolveLink(href: string, scope: LinkScope) {
  const direct = path.resolve(scope.cwd, href);
  if (fs.existsSync(direct)) return { ok: true as const, path: direct };
  const root = scope.worktreeRoot ?? scope.projectRoot;
  return root ? { ok: true as const, path: path.resolve(root, href) } : { ok: false as const, reason: 'no-root' };
}
`;

const NOTES = `# Release notes

## Fixed

- File links inside a git worktree now open the right file.
- The preview tab shows why a file could not be opened.

## Known limits

Files larger than 1 MB are cut off.`;

const units = [];
const A = 'sess-claude-a';
const cwdA = repo;

// Session A, turn 1: expired.
{
  const r = reply('reply', `I looked at the three failing tests. All of them build a path with a hard-coded \`/\` separator, which is why they only fail on Windows.\n\nI have not changed anything yet. Should I switch them to \`path.join\`?`);
  const expired = thread('unit-a1', r, 1, 'expired', [['user', 'Which of the three tests fails first?'], ['assistant', 'The one in `link-scope.test.ts`, line 12.']], { id: 'th-expired' });
  units.push({ id: 'unit-a1', agent: 'claude', sessionId: A, cwd: cwdA, createdAt: ago(190), reply: r, files: [], threads: [expired], status: 'stale', delivered: false, warnings: [], prompts: [{ text: 'Why do the link-scope tests fail on Windows only?', at: ago(195) }] });
}
// Session A, turn 2: submitted with conclusions.
{
  const r = reply('reply', `## Plan\n\nSwitch the three tests to \`path.join\` and add a Windows drive-letter case.\n\n- Keep the POSIX cases as they are.\n- Add one UNC path case.\n\nThis touches tests only; no behaviour changes.`);
  const u = 'unit-a2';
  const t1 = thread(u, r, 1, 'resolved', [['user', 'Does path.join normalise mixed separators on Windows?'], ['assistant', 'Yes. On Windows `path.join` turns `/` into `\\\\` and collapses repeated separators.']], { conclusion: 'path.join normalises mixed separators; no extra handling needed.' });
  const t2 = thread(u, r, 3, 'resolved', [['user', 'Is a UNC case worth it?'], ['assistant', 'It is cheap and it is the case that broke last time.']], { conclusion: 'Keep the UNC path case.' });
  units.push({ id: u, agent: 'claude', sessionId: A, cwd: cwdA, createdAt: ago(120), reply: r, files: [], threads: [t1, t2], status: 'submitted', delivered: true, conclusionsPath: path.join(home, 'conclusions', 'unit-a2.md'), warnings: [], prompts: [{ text: 'Yes, switch them. Also add a Windows drive-letter case.', at: ago(125) }] });
}
// Session A, turn 3: open, rich reply, threads in every state, two files.
{
  const r = reply('reply', RICH);
  const f1 = file('f1', 'src/server/link-scope.ts', CODE, 'ts');
  const f2 = file('f2', 'docs/release-notes.md', NOTES, 'md', { detectedBy: 'git' });
  const TODO = `\n\nShip the link-scope fix\nRedeploy on port 4317\n\nCheck macOS case-insensitive volumes\n\n\nAsk about the Windows UNC case\nWrite the release notes\n\n\n`;
  const f3 = file('f3', 'notes/todo.txt', TODO, undefined, { detectedBy: 'mtime' });
  const u = 'unit-a3';
  const threads = [
    thread(u, r, 1, 'awaiting', [
      ['user', 'Why did it report no-root rather than not-found?'],
      ['assistant', 'Because the resolver checked the **scope** before it checked the file.\n\n1. `scope.projectRoot` was undefined for worktree sessions.\n2. The function returned early.\n\n```ts\nif (!scope.projectRoot) return { ok: false, reason: \'no-root\' };\n```\n\nSo the file was never looked at.'],
      ['user', 'Could the same early return hide other errors?'],
      ['assistant', 'Only one more: a permission error on the project root would also be reported as `no-root`.'],
    ]),
    thread(u, r, 3, 'awaiting', [['user', 'Which of these three was the actual bug?'], ['assistant', 'The first one. The other two only made it hard to see.']]),
    thread(u, r, 6, 'draft', [['user', 'What breaks if the block list is removed?']], { quote: 'Keep the sensitive-path block list' }),
    thread(u, r, 8, 'error', [['user', 'Is AppData blocked on macOS too?']], { error: 'the fork exited with code 1 (rate limited)' }),
    thread(u, r, 12, 'awaiting', [['user', 'Why not check macOS?'], ['assistant', 'No macOS machine was available in this session.']]),
  ];
  // A thread on a block of the first thread's first answer; appended last so threads[1] keeps its place.
  const answer = threads[0].messages[1];
  threads.push(thread(u, { id: `msg:${answer.id}`, blocks: answer.blocks }, 1, 'awaiting', [['user', 'Which of the two steps should I fix first?'], ['assistant', 'The early return: it is the one that hides the file.']], { id: 'th-nested', parentThreadId: threads[0].id }));
  units.push({ id: u, agent: 'claude', sessionId: A, cwd: cwdA, createdAt: ago(12), reply: r, files: [f1, f2, f3], threads, status: 'open', delivered: false, warnings: [{ at: ago(5), threadId: 'th-3', paths: ['src/server/link-scope.ts'] }], scanNotice: { omitted: 4, incomplete: false }, prompts: [{ text: 'The preview tab is empty when I click a file link from a worktree session. Find out why and fix it.\nKeep the sensitive file block.', at: ago(40) }, { text: 'Also tell me what you did not verify.', at: ago(38) }] });
}

// Session B (codex), same project, main checkout.
{
  const B = 'sess-codex-b';
  const cwdB = path.resolve(repo, '..', '..', '..');
  const r = reply('reply', `Added the sidebar toolbar with **Collapse all** and **Expand all**.\n\nThe buttons live in \`SidebarToolbar.tsx\`. State is saved to \`ui-settings.json\` so every tab stays in sync.\n\n- 362 web tests pass.\n- Light and dark themes checked.`);
  const u = 'unit-b1';
  const t = thread(u, r, 1, 'awaiting', [['user', 'Why server-side storage rather than localStorage?'], ['assistant', 'So the remote entry and the local entry show the same order.']]);
  units.push({ id: u, agent: 'codex', sessionId: B, cwd: cwdB, createdAt: ago(55), reply: r, files: [], threads: [t], status: 'open', delivered: false, integrationError: 'the conclusion run for 1 thread timed out', warnings: [], prompts: [{ text: 'Add collapse/expand all buttons to the sidebar.', at: ago(70) }] });
}

// Other projects, to fill the sidebar.
const others = [
  ['sess-c', 'claude', 'storefront-checkout', 300, 'stale', 'Refactor the cart totals so tax is computed once.'],
  ['sess-d', 'codex', 'storefront-checkout', 900, 'submitted', 'Why is the coupon applied twice on retry?'],
  ['sess-e', 'claude', 'data-pipeline', 1500, 'stale', 'Summarise what the nightly ETL job does and where it can fail.'],
  ['sess-f', 'claude', 'data-pipeline', 2900, 'stale', 'Add retries with backoff to the S3 upload step.'],
  ['sess-g', 'codex', 'infra-terraform-modules-for-the-shared-platform-team', 4400, 'stale', 'Explain the difference between the two VPC modules.'],
  ['sess-h', 'claude', 'notes', 9000, 'stale', 'Draft the migration checklist.'],
];
for (const [sid, agent, proj, min, status, prompt] of others) {
  const cwd = path.join(home, 'projects', proj);
  fs.mkdirSync(cwd, { recursive: true });
  const r = reply('reply', `Done. ${prompt}\n\nThe change is small and covered by the existing tests.`);
  units.push({ id: `unit-${sid}`, agent, sessionId: sid, cwd, createdAt: ago(min), reply: r, files: [], threads: [], status, delivered: status === 'submitted', warnings: [], prompts: [{ text: prompt, at: ago(min + 5) }] });
}

for (const u of units) fs.writeFileSync(path.join(unitsDir, `${u.id}.json`), JSON.stringify(u));

// Step 4: start the server (it does not open a browser) against the demo directory.
process.env.AGENT_CONSOLE_HOME = home;
if (slow > 0) {
  // Demo only: lets the loading skeletons be seen. Fastify handles requests through the http server's "request" event.
  const emit = http.Server.prototype.emit;
  http.Server.prototype.emit = function (name, ...args) {
    if (name === 'request' && typeof args[0]?.url === 'string' && args[0].url.startsWith('/api/')) {
      setTimeout(() => emit.call(this, name, ...args), slow);
      return true;
    }
    return emit.call(this, name, ...args);
  };
}
const { start } = await import(pathToFileURL(path.join(repo, 'dist/server/main.js')).href);
await start();

// Step 5: the server turns "answering" into "awaiting" at startup, so put one thread back to show the busy state.
{
  const f = path.join(unitsDir, 'unit-a3.json');
  const u = JSON.parse(fs.readFileSync(f, 'utf8'));
  u.threads[1].status = 'answering';
  u.threads[1].messages = u.threads[1].messages.slice(0, 1);
  fs.writeFileSync(f, JSON.stringify(u));
}
