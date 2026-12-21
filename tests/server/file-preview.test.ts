import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../../src/server/app.js';
import { EventBus } from '../../src/server/events.js';
import { pathKey } from '../../src/server/paths.js';
import { UnitStore } from '../../src/server/store.js';
import { ThreadEngine } from '../../src/server/threads.js';
import type { FilePreview, ReviewUnit } from '../../src/shared/types.js';

const TOKEN = 'secret-token';
const HOST = '127.0.0.1:4317';
const headers = { host: HOST, authorization: `Bearer ${TOKEN}` };

let home: string;
let parent: string;
let work: string;
let outside: string;
let prev: string | undefined;
beforeEach(() => {
  prev = process.env.AGENT_CONSOLE_HOME;
  home = mkdtempSync(join(tmpdir(), 'ac-fp-home-'));
  process.env.AGENT_CONSOLE_HOME = home;
  // The work folder must not live under AGENT_CONSOLE_HOME (the guard blocks that folder).
  parent = mkdtempSync(join(tmpdir(), 'ac-fp-parent-'));
  work = join(parent, 'work');
  outside = mkdtempSync(join(tmpdir(), 'ac-fp-out-'));
  mkdirSync(join(work, 'src'), { recursive: true });
  mkdirSync(join(work, 'docs'));
  writeFileSync(join(work, 'src', 'a.ts'), 'one\ntwo\nthree\n');
  writeFileSync(join(work, 'src', 'c.ts'), 'not linked\n');
  writeFileSync(join(work, 'docs', 'b.md'), '# B\n');
  writeFileSync(join(work, '.env'), 'KEY=1\n');
  writeFileSync(join(parent, 'x.txt'), 'x');
  writeFileSync(join(outside, 'x.txt'), 'x');
});
afterEach(() => {
  if (prev === undefined) delete process.env.AGENT_CONSOLE_HOME;
  else process.env.AGENT_CONSOLE_HOME = prev;
  for (const d of [home, parent, outside]) rmSync(d, { recursive: true, force: true });
});

function replyFor(cwd = work) {
  return [
    `See [a](src/a.ts:2), [abs](<${join(cwd, 'src', 'a.ts')}>), [ref][r], [env](.env), [out](../x.txt), [j](link/x.txt), [site](https://x.dev).`,
    '',
    '[r]: docs/b.md',
  ].join('\n');
}

function setup(over: Partial<ReviewUnit> = {}, extra: ReviewUnit[] = []) {
  const store = new UnitStore();
  const bus = new EventBus();
  const engine = new ThreadEngine(store, bus, {}, 1, { gitStatus: async () => null });
  const unit: ReviewUnit = {
    id: 'unit-1',
    agent: 'claude',
    sessionId: 'main-sess',
    cwd: work,
    createdAt: new Date().toISOString(),
    reply: { id: 'reply-1', kind: 'reply', content: replyFor(), blocks: [] },
    files: [],
    threads: [],
    status: 'open',
    warnings: [],
    ...over,
  };
  store.save(unit);
  for (const u of extra) store.save(u);
  return buildApp({ store, token: TOKEN, port: 4317, bus, engine });
}

const url = (href: string, source = 'reply-1', id = 'unit-1') =>
  `/api/units/${id}/file?source=${encodeURIComponent(source)}&href=${encodeURIComponent(href)}`;

describe('GET /api/units/:id/file', () => {
  it('serves a linked file with its real path', async () => {
    const app = setup();
    const res = await app.inject({ method: 'GET', url: url('src/a.ts:2'), headers });
    expect(res.statusCode).toBe(200);
    const body = res.json() as FilePreview;
    expect(body.content).toBe('one\ntwo\nthree\n');
    expect(body.lineCount).toBe(3);
    expect(body.path).toBe('src/a.ts');
    expect(body.language).toBe('ts');
    expect(body.absolutePath).toBe(realpathSync.native(join(work, 'src', 'a.ts')));
    expect(body.key).toBe(pathKey(body.absolutePath));
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('serves an absolute link', async () => {
    const app = setup();
    const rel = (await app.inject({ method: 'GET', url: url('src/a.ts:2'), headers })).json() as FilePreview;
    const res = await app.inject({ method: 'GET', url: url(join(work, 'src', 'a.ts')), headers });
    expect(res.statusCode).toBe(200);
    expect((res.json() as FilePreview).key).toBe(rel.key);
  });

  it('accepts reference-style links', async () => {
    const app = setup();
    const res = await app.inject({ method: 'GET', url: url('docs/b.md'), headers });
    expect(res.statusCode).toBe(200);
  });

  it('refuses a path the source does not link', async () => {
    const app = setup();
    const res = await app.inject({ method: 'GET', url: url('src/c.ts'), headers });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'Not a file link in this source' });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('refuses sensitive links and serves links outside the session folder', async () => {
    const app = setup();
    const env = await app.inject({ method: 'GET', url: url('.env'), headers });
    expect(env.statusCode).toBe(403);
    expect(env.json()).toEqual({ error: 'This file may hold secrets and is not shown' });
    const out = await app.inject({ method: 'GET', url: url('../x.txt'), headers });
    expect(out.statusCode).toBe(200);
    expect((out.json() as FilePreview).content).toBe('x');
  });

  describe('filePreview mode', () => {
    const settings = () => {
      mkdirSync(join(work, '.claude'));
      writeFileSync(join(work, '.claude', 'settings.json'), '{}');
      return setup({ reply: { id: 'reply-1', kind: 'reply', content: 'See [s](.claude/settings.json).', blocks: [] } });
    };

    it('serves an agent settings file by default (relaxed)', async () => {
      const res = await settings().inject({ method: 'GET', url: url('.claude/settings.json'), headers });
      expect(res.statusCode).toBe(200);
      expect((res.json() as FilePreview).content).toBe('{}');
    });

    it('refuses it when config.json cannot be parsed', async () => {
      writeFileSync(join(home, 'config.json'), '{"filePreview": "relaxed",}');
      const res = await settings().inject({ method: 'GET', url: url('.claude/settings.json'), headers });
      expect(res.statusCode).toBe(403);
    });

    it('refuses it when config.json sets filePreview to strict', async () => {
      writeFileSync(join(home, 'config.json'), JSON.stringify({ filePreview: 'strict' }));
      const res = await settings().inject({ method: 'GET', url: url('.claude/settings.json'), headers });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: 'This file may hold secrets and is not shown' });
    });
  });

  it('refuses links into the console data folder, also for a session started there', async () => {
    // AGENT_CONSOLE_HOME is blocked whole, wherever the session started.
    const cwd = join(home, 'w');
    mkdirSync(cwd);
    writeFileSync(join(cwd, 'a.ts'), 'x');
    const app = setup({ cwd, reply: { id: 'reply-1', kind: 'reply', content: 'See [a](a.ts).', blocks: [] } });
    const res = await app.inject({ method: 'GET', url: url('a.ts'), headers });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'This file may hold secrets and is not shown' });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('refuses a msg: source that points at a user message', async () => {
    const app = setup({
      threads: [
        {
          id: 't1', unitId: 'unit-1', parentThreadId: null,
          anchor: { sourceId: 'reply-1', blockId: 'b', quote: 'q', headingPath: [], startLine: 1, endLine: 1 },
          forkFromSessionId: 'main-sess', sessionId: 's1', status: 'awaiting',
          messages: [{ id: 'u1', role: 'user', content: 'See [x](src/a.ts)', createdAt: '' }],
        },
      ],
    });
    const res = await app.inject({ method: 'GET', url: url('src/a.ts', 'msg:u1'), headers });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'Not found' });
  });

  it('404s an unknown unit or source', async () => {
    const app = setup();
    const a = await app.inject({ method: 'GET', url: url('src/a.ts:2', 'reply-1', 'nope'), headers });
    expect(a.statusCode).toBe(404);
    expect(a.json()).toEqual({ error: 'Not found' });
    const b = await app.inject({ method: 'GET', url: url('src/a.ts:2', 'nope'), headers });
    expect(b.statusCode).toBe(404);
  });

  it('missing linked file is 404 with the shared message', async () => {
    const app = setup();
    rmSync(join(work, 'src', 'a.ts'));
    const res = await app.inject({ method: 'GET', url: url('src/a.ts:2'), headers });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: 'File not found or not readable' });
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('a missing file and a junction into a blocked folder answer identically', async (ctx) => {
    writeFileSync(join(home, 'x.txt'), 'x');
    try {
      symlinkSync(home, join(work, 'link'), 'junction');
    } catch {
      ctx.skip();
      return;
    }
    const app = setup();
    rmSync(join(work, 'src', 'a.ts'));
    const missing = await app.inject({ method: 'GET', url: url('src/a.ts:2'), headers });
    const escaped = await app.inject({ method: 'GET', url: url('link/x.txt'), headers });
    expect(escaped.statusCode).toBe(missing.statusCode);
    expect(escaped.body).toBe(missing.body);
  });

  it('answers resolve against the unit cwd and markdown file tabs against the file folder', async () => {
    const app = setup({
      files: [{ id: 'f1', kind: 'file', path: 'docs/b.md', content: 'See [y](../src/a.ts).', blocks: [], language: 'md' }],
      threads: [
        {
          id: 't1', unitId: 'unit-1', parentThreadId: null,
          anchor: { sourceId: 'reply-1', blockId: 'b', quote: 'q', headingPath: [], startLine: 1, endLine: 1 },
          forkFromSessionId: 'main-sess', sessionId: 's1', status: 'awaiting',
          messages: [{ id: 'm1', role: 'assistant', content: 'See [x](src/a.ts)', createdAt: '' }],
        },
      ],
    });
    const msg = await app.inject({ method: 'GET', url: url('src/a.ts', 'msg:m1'), headers });
    expect(msg.statusCode).toBe(200);
    const md = await app.inject({ method: 'GET', url: url('../src/a.ts', 'f1'), headers });
    expect(md.statusCode).toBe(200);
  });

  it('an older turn resolves against its own cwd', async () => {
    const work2 = mkdtempSync(join(tmpdir(), 'ac-fp-work2-'));
    try {
      mkdirSync(join(work2, 'src'));
      writeFileSync(join(work2, 'src', 'a.ts'), 'other\n');
      const unit2: ReviewUnit = {
        id: 'unit-2', agent: 'claude', sessionId: 's2', cwd: work2, createdAt: new Date().toISOString(),
        reply: { id: 'reply-2', kind: 'reply', content: 'See [a](src/a.ts:2).', blocks: [] },
        files: [], threads: [], status: 'open', warnings: [],
      };
      const app = setup({}, [unit2]);
      const one = await app.inject({ method: 'GET', url: url('src/a.ts:2'), headers });
      const two = await app.inject({ method: 'GET', url: url('src/a.ts:2', 'reply-2', 'unit-2'), headers });
      expect((one.json() as FilePreview).content).toBe('one\ntwo\nthree\n');
      expect((two.json() as FilePreview).content).toBe('other\n');
    } finally {
      rmSync(work2, { recursive: true, force: true });
    }
  });

  it('resolves a link from the work tree root after the session changed folder', async () => {
    // The session ran `cd src/deep`; its links stay relative to the work tree root.
    mkdirSync(join(work, '.git'));
    const cwd = join(work, 'src', 'deep');
    mkdirSync(cwd);
    const app = setup({ cwd, reply: { id: 'reply-1', kind: 'reply', content: 'See [a](src/a.ts:2).', blocks: [] } });
    const res = await app.inject({ method: 'GET', url: url('src/a.ts:2'), headers });
    expect(res.statusCode).toBe(200);
    const body = res.json() as FilePreview;
    expect(body.content).toBe('one\ntwo\nthree\n');
    expect(body.absolutePath).toBe(realpathSync.native(join(work, 'src', 'a.ts')));
  });

  it("keeps a Markdown file's links relative to the file, without the fallback", async () => {
    mkdirSync(join(work, '.git'));
    const cwd = join(work, 'src', 'deep');
    mkdirSync(cwd);
    // docs/b.md links src/a.ts, which means docs/src/a.ts; work/src/a.ts must not stand in for it.
    const app = setup({
      cwd,
      files: [{ id: 'f1', kind: 'file', path: '../../docs/b.md', content: 'See [a](src/a.ts).', blocks: [], language: 'md' }],
    });
    const res = await app.inject({ method: 'GET', url: url('src/a.ts', 'f1'), headers });
    expect(res.statusCode).toBe(404);
  });

  describe('large files (issue #45)', () => {
    const logLine = (n: number) => ('line ' + n).padEnd(255, 'x');
    const logReply = 'See [build log](large-preview.log:7533), [past](large-preview.log:9000) and [log](large-preview.log).';
    const lines = (body: FilePreview) => body.content.replace(/\n$/, '').split('\n');
    beforeEach(() => {
      writeFileSync(join(work, 'large-preview.log'), Array.from({ length: 8000 }, (_, i) => logLine(i + 1)).join('\n') + '\n');
    });
    const logApp = () => setup({ reply: { id: 'reply-1', kind: 'reply', content: logReply, blocks: [] } });

    it('serves the lines around a linked line beyond the first 1 MiB with their numbers', async () => {
      const res = await logApp().inject({ method: 'GET', url: url('large-preview.log:7533'), headers });
      expect(res.statusCode).toBe(200);
      const body = res.json() as FilePreview;
      expect(body.startLine).toBeGreaterThan(1);
      expect(lines(body)[7533 - body.startLine]).toBe(logLine(7533));
      expect(body.missedLine).toBeUndefined();
      expect(body.totalLines).toBe(8000);
    });

    it('reports a line past the end of the file', async () => {
      const body = (await logApp().inject({ method: 'GET', url: url('large-preview.log:9000'), headers })).json() as FilePreview;
      expect(body.missedLine).toEqual({ line: 9000, reason: 'past-end' });
      expect(body.totalLines).toBe(8000);
      expect(lines(body).at(-1)).toBe(logLine(8000));
    });

    it('opens a link without a line at the start and pages with from and until', async () => {
      const app = logApp();
      const head = (await app.inject({ method: 'GET', url: url('large-preview.log'), headers })).json() as FilePreview;
      expect(head).toMatchObject({ startLine: 1, lineCount: 4096, truncated: true });
      const next = (await app.inject({ method: 'GET', url: `${url('large-preview.log')}&from=4097`, headers })).json() as FilePreview;
      expect(next.startLine).toBe(4097);
      expect(lines(next)[0]).toBe(logLine(4097));
      expect(next.truncated).toBeUndefined();
      const back = (await app.inject({ method: 'GET', url: `${url('large-preview.log')}&until=4096`, headers })).json() as FilePreview;
      expect(back.startLine + back.lineCount - 1).toBe(4096);
    });

    it('rejects a bad line range', async () => {
      const app = logApp();
      for (const q of ['from=0', 'from=-1', 'until=1.5', 'from=x', 'from=1&until=2', 'until=99999999999999999']) {
        const res = await app.inject({ method: 'GET', url: `${url('large-preview.log')}&${q}`, headers });
        expect(res.statusCode, q).toBe(400);
      }
    });

    it('still refuses an unlinked file when paging', async () => {
      const res = await logApp().inject({ method: 'GET', url: `${url('src/c.ts')}&from=2`, headers });
      expect(res.statusCode).toBe(403);
    });
  });

  it('works for units that are no longer open', async () => {
    const app = setup({ status: 'stale' });
    const res = await app.inject({ method: 'GET', url: url('src/a.ts:2'), headers });
    expect(res.statusCode).toBe(200);
  });

  it('needs auth', async () => {
    const app = setup();
    const res = await app.inject({ method: 'GET', url: url('src/a.ts:2'), headers: { host: HOST } });
    expect(res.statusCode).toBe(401);
  });
});
