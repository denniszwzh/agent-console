// Regenerates the README's screenshots and the demo animation in docs/images/.
// It starts Agent Console against a throwaway data directory filled with made-up sessions, drives the panel in a
// headless browser and writes the pictures. Nothing of your own sessions is read: the Claude and Codex homes point at
// empty throwaway folders, and the "claude" command a thread would run is replaced by a canned answer.
//
// Usage:
//   npm run build
//   npm install --no-save playwright-core gifenc pngjs
//   node scripts/readme-media.mjs [--serve] [--port <n>] [--browser <channel>] [--frames <dir>]
//     --serve: seed and start the panel only, and print its address (to look at the demo data by hand).
//       The address signs the browser in to the throwaway panel; its data directory is printed too.
//     --port <n>: port of the throwaway panel (default 4437).
//     --browser <channel>: an installed browser to drive: msedge (default) or chrome.
//     --frames <dir>: also write every frame of the animation as a PNG there, to check it step by step.
import childProcess from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(repo, 'docs', 'images');

function fail(message) {
  console.error(message);
  process.exit(1);
}

function parseArgs(argv) {
  const out = { serve: false, port: 4437, browser: 'msedge', frames: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--serve') out.serve = true;
    else if (argv[i] === '--port' && argv[i + 1]) out.port = Number(argv[++i]);
    else if (argv[i] === '--browser' && argv[i + 1]) out.browser = argv[++i];
    else if (argv[i] === '--frames' && argv[i + 1]) out.frames = path.resolve(argv[++i]);
    else fail(`Unknown or incomplete argument: ${argv[i]}`);
  }
  if (!Number.isInteger(out.port) || out.port < 1 || out.port > 65535) fail('Invalid --port.');
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (!fs.existsSync(path.join(repo, 'dist/server/main.js'))) fail('Run "npm run build" first.');

// ---------------------------------------------------------------------------------------------------------------
// Demo data
// ---------------------------------------------------------------------------------------------------------------

/** The animation's four questions, and the canned answer the stand-in for "claude" gives to each. */
const STORY = {
  ask: {
    passage: 'a retried request subtracted the discount twice',
    question: 'Could a client timeout cause the same double discount?',
    answer: 'Yes, and it is the most likely way to hit it. To the client a timeout looks like a failed request, so it retries, but the server had already applied the coupon.',
  },
  followUp: {
    question: 'And a double click on the Pay button?',
    answer: 'Also covered. Both clicks send the same cart and coupon, so they produce the same key and the second one gets the stored result.',
  },
  nested: {
    passage: 'they produce the same key',
    question: 'How long is a stored result kept?',
    answer: 'For 24 hours. After that the same key counts as a new purchase.',
  },
  file: {
    name: 'applyCoupon.ts',
    passage: 'A retry: reuse the first result.',
    question: 'Is this safe when two requests arrive at the same time?',
    answer: 'Not fully. Both requests can miss the stored result and apply the coupon. `results.put` has to be a put-if-absent to close that gap.',
  },
};

const REPLY = `## Root cause

The checkout retry handler called \`applyCoupon\` a second time **without an idempotency key**, so a retried request subtracted the discount twice.

Two things made it hard to see:

1. The first attempt succeeded on the server but looked like a failure to the client.
2. The total is recomputed from the cart, so the second discount looked like a normal line item.

### How a request is handled now

\`\`\`mermaid
flowchart LR
  A[Checkout request] --> B{Key seen before?}
  B -- no --> C[Apply coupon]
  C --> D[Store result under key]
  B -- yes --> E[Return stored result]
\`\`\`

### What changed

| File | Change | Risk |
| --- | --- | --- |
| \`src/checkout/applyCoupon.ts\` | Take an idempotency key and store the result | Low |
| \`src/checkout/retry.ts\` | Pass the same key on every attempt | Low |
| \`tests/checkout/applyCoupon.test.ts\` | 6 new cases, a retried request included | None |

\`\`\`ts
export async function applyCoupon(cart: Cart, code: string, key: string) {
  const stored = await results.get(key);
  if (stored) return stored; // A retry: reuse the first result.
  const totals = subtract(cart.totals, await discountFor(cart, code));
  await results.put(key, totals);
  return totals;
}
\`\`\`

### Verification

- 212 tests pass (\`npm test\`), 6 of them new.
- Replayed the three orders from the bug report: each now gets the discount once.
- Not checked: coupons that expire between two attempts. See [applyCoupon.ts](src/checkout/applyCoupon.ts:18).`;

const SOURCE = `import { results } from './results.js';
import { discountFor, subtract } from './totals.js';
import type { Cart, Totals } from './types.js';

/** One key per purchase attempt: every retry passes the same one. */
export function idempotencyKey(cart: Cart, code: string): string {
  return \`\${cart.id}:\${code.toUpperCase()}\`;
}

export async function applyCoupon(cart: Cart, code: string, key: string) {
  const stored = await results.get(key);
  if (stored) return stored; // A retry: reuse the first result.
  const totals = subtract(cart.totals, await discountFor(cart, code));
  await results.put(key, totals);
  return totals;
}
`;

const TEST = `import { expect, test } from 'vitest';
import { applyCoupon, idempotencyKey } from '../../src/checkout/applyCoupon.js';
import { cartWith } from './fixtures.js';

test('a retried request gets the discount once', async () => {
  const cart = cartWith({ subtotal: 80, coupon: 'SPRING10' });
  const key = idempotencyKey(cart, 'SPRING10');
  const first = await applyCoupon(cart, 'SPRING10', key);
  const second = await applyCoupon(cart, 'SPRING10', key);
  expect(second).toEqual(first);
  expect(second.total).toBe(72);
});
`;

const NOTES = `# Changelog

## Fixed

- A coupon is no longer applied twice when checkout is retried.

## Internal

- \`applyCoupon\` takes an idempotency key. Callers build it with \`idempotencyKey(cart, code)\`.
`;

/** Writes the data directory, the empty agent homes and the made-up sessions. Returns what the capture needs. */
async function seed(home, port) {
  const { splitBlocks } = await import(pathToFileURL(path.join(repo, 'dist/shared/blocks.js')).href);
  const { DEFAULT_UI_SETTINGS } = await import(pathToFileURL(path.join(repo, 'dist/shared/ui-settings.js')).href);

  const unitsDir = path.join(home, 'units');
  const claudeHome = path.join(home, 'claude-home');
  const codexHome = path.join(home, 'codex-home');
  fs.mkdirSync(unitsDir, { recursive: true });
  fs.mkdirSync(path.join(claudeHome, 'projects', 'demo'), { recursive: true });
  fs.mkdirSync(codexHome, { recursive: true });

  const token = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(path.join(home, 'token'), token);
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port }));
  // The tour would cover the panel, and the theme follows the browser so one server serves both.
  fs.writeFileSync(path.join(home, 'ui-settings.json'), JSON.stringify({ ...DEFAULT_UI_SETTINGS, theme: 'system', tourSeen: ['basics', 'reply', 'threads'], tourSkipped: true }));

  const now = Date.now();
  const ago = (min) => new Date(now - min * 60_000).toISOString();
  const reply = (content) => ({ id: 'reply', kind: 'reply', content, blocks: splitBlocks(content, 'markdown') });
  const file = (id, p, content, language, extra = {}) => ({
    id,
    kind: 'file',
    path: p,
    content,
    language,
    blocks: splitBlocks(content, language === 'md' ? 'markdown' : 'text'),
    ...extra,
  });
  // Made-up folders: the panel shows these paths, and nothing has to exist there (see stubClaude).
  const project = (name) => (process.platform === 'win32' ? `C:\\work\\${name}` : `/work/${name}`);

  const units = [];
  const titles = [];
  const shop = project('acme-shop');

  // The session the pictures show: an earlier turn, then the open one with its changed files.
  const MAIN = 'demo-claude-coupon';
  titles.push(['claude', MAIN, 'Fix coupon applied twice on retry', 6]);
  {
    const r = reply('I can reproduce it. Three orders from last week show the `SPRING10` discount twice, and all three have a retried checkout request in the log.\n\nI have not changed anything yet. Shall I fix it in `applyCoupon`?');
    units.push({ id: 'unit-main-1', agent: 'claude', sessionId: MAIN, cwd: shop, createdAt: ago(48), reply: r, files: [], threads: [], status: 'stale', warnings: [], prompts: [{ text: 'Customers report that a coupon is sometimes applied twice. Find out why.', at: ago(55) }] });
  }
  {
    const r = reply(REPLY);
    const files = [
      file('f1', 'src/checkout/applyCoupon.ts', SOURCE, 'ts'),
      file('f2', 'tests/checkout/applyCoupon.test.ts', TEST, 'ts'),
      file('f3', 'CHANGELOG.md', NOTES, 'md', { detectedBy: 'git' }),
    ];
    units.push({ id: 'unit-main-2', agent: 'claude', sessionId: MAIN, cwd: shop, createdAt: ago(6), reply: r, files, threads: [], status: 'open', warnings: [], prompts: [{ text: 'Yes, fix it. Tell me what you could not verify.', at: ago(21) }] });
  }

  // Other sessions, to fill the sidebar.
  const others = [
    ['demo-codex-upload', 'codex', shop, 95, 'open', 'Add retries to the invoice upload', 'Add retries with backoff to the invoice upload.'],
    ['demo-claude-etl', 'claude', project('data-pipeline'), 260, 'open', 'Where the nightly ETL job can fail', 'Summarise what the nightly ETL job does and where it can fail.'],
    ['demo-codex-dedupe', 'codex', project('data-pipeline'), 1500, 'open', 'Speed up the dedupe step', 'The dedupe step takes 40 minutes. Find the slow part.'],
    ['demo-claude-guide', 'claude', project('docs-site'), 2900, 'open', 'Draft the v2 migration guide', 'Draft the migration guide for v2.'],
    ['demo-claude-vpc', 'claude', project('infra'), 4400, 'open', 'Compare the two VPC modules', 'Explain the difference between the two VPC modules.'],
  ];
  for (const [sid, agent, cwd, min, status, title, prompt] of others) {
    titles.push([agent, sid, title, min]);
    units.push({ id: `unit-${sid}`, agent, sessionId: sid, cwd, createdAt: ago(min), reply: reply(`Done: ${prompt}\n\nThe change is small and covered by the existing tests.`), files: [], threads: [], status, warnings: [], prompts: [{ text: prompt, at: ago(min + 5) }] });
  }
  for (const u of units) fs.writeFileSync(path.join(unitsDir, `${u.id}.json`), JSON.stringify(u));

  // Session names, the way the agents record them: a title record in a Claude transcript, a line in the Codex index.
  for (const [agent, sid, title, min] of titles) {
    if (agent === 'claude') {
      fs.writeFileSync(path.join(claudeHome, 'projects', 'demo', `${sid}.jsonl`), `${JSON.stringify({ type: 'custom-title', customTitle: title, sessionId: sid, timestamp: ago(min) })}\n`);
    } else {
      const day = path.join(codexHome, 'sessions', '2026', '01', '01');
      fs.mkdirSync(day, { recursive: true });
      fs.writeFileSync(path.join(day, `rollout-2026-01-01T00-00-00-${sid}.jsonl`), `${JSON.stringify({ timestamp: ago(min), type: 'session_meta', payload: { id: sid, timestamp: ago(min), source: 'cli' } })}\n`);
      fs.appendFileSync(path.join(codexHome, 'session_index.jsonl'), `${JSON.stringify({ id: sid, thread_name: title })}\n`);
    }
  }

  return { token, claudeHome, codexHome, mainSession: MAIN };
}

// ---------------------------------------------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------------------------------------------

/** A thread would run the real "claude" command. Run a stand-in that prints a canned answer after a pause. */
function stubClaude(cwd) {
  // The prompt arrives on stdin; the answer is the one whose question appears last in it.
  const stub = `
    const out = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
    let prompt = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (d) => (prompt += d));
    out({ type: 'system', subtype: 'init', session_id: 'demo-fork' });
    setTimeout(() => {
      const answers = JSON.parse(process.env.README_MEDIA_ANSWERS);
      const best = answers.map(([q, a]) => [prompt.lastIndexOf(q), a]).sort((x, y) => y[0] - x[0])[0];
      const text = best[1];
      out({ type: 'assistant', session_id: 'demo-fork', message: { content: [{ type: 'text', text }] } });
      out({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: 'demo-fork' });
      process.exit(0);
    }, 1500);
  `;
  // The panel asks for the version before each question.
  const version = `console.log('2.1.356 (Claude Code)')`;
  process.env.README_MEDIA_ANSWERS = JSON.stringify(Object.values(STORY).map((s) => [s.question, s.answer]));
  const spawn = childProcess.spawn;
  childProcess.spawn = (command, argv, options) => {
    if (command !== 'claude') return spawn(command, argv, options);
    return spawn(process.execPath, ['-e', argv.includes('--version') ? version : stub], { ...options, cwd });
  };
  syncBuiltinESMExports();
}

if (args.serve) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-console-readme-'));
  const seeded = await seed(home, args.port);
  process.env.AGENT_CONSOLE_HOME = home;
  process.env.CLAUDE_CONFIG_DIR = seeded.claudeHome;
  process.env.CODEX_HOME = seeded.codexHome;
  stubClaude(home);
  const { start } = await import(pathToFileURL(path.join(repo, 'dist/server/main.js')).href);
  await start({ showToken: false });
  console.log(`Demo panel: http://127.0.0.1:${args.port}/auth?token=${seeded.token}`);
  console.log(`Data directory (delete it afterwards): ${home}`);
} else {
  // One fresh panel per theme, so both animations start from the same state (an answered thread cannot be deleted).
  const { capture } = await import('./readme-media-capture.mjs');
  for (const theme of ['light', 'dark']) {
    const panel = await startPanel(args.port);
    try {
      await capture({ ...panel, theme, outDir, browser: args.browser, story: STORY, require: createRequire(import.meta.url), framesDir: args.frames });
    } finally {
      await panel.stop();
    }
  }
}

/** Runs this script with --serve in a child process and waits until its panel is up. */
function startPanel(port) {
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(process.execPath, [fileURLToPath(import.meta.url), '--serve', '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] });
    const exited = new Promise((done) => child.on('exit', done));
    let text = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (d) => {
      text += d;
      const panel = /^Demo panel: (\S+)\/auth\?token=(\S+)$/m.exec(text);
      const dir = /^Data directory \(delete it afterwards\): (.+)$/m.exec(text);
      if (!panel || !dir) return;
      resolve({
        base: panel[1],
        token: panel[2],
        stop: async () => {
          child.kill();
          await exited;
          fs.rmSync(dir[1].trim(), { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
        },
      });
    });
    child.on('exit', (code) => reject(new Error(`The demo panel stopped early (exit code ${code}).`)));
  });
}
