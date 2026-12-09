import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../../src/server/app.js';
import { EventBus } from '../../src/server/events.js';
import { UnitStore } from '../../src/server/store.js';
import { ThreadEngine } from '../../src/server/threads.js';
import type { ReviewUnit } from '../../src/shared/types.js';

const TOKEN = 'secret-token';
const HOST = '127.0.0.1:4317';
const headers = { host: HOST, authorization: `Bearer ${TOKEN}` };
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);

let home: string;
let work: string;
let outside: string;
let prev: string | undefined;
beforeEach(() => {
  prev = process.env.AGENT_CONSOLE_HOME;
  home = mkdtempSync(join(tmpdir(), 'ac-files-'));
  work = mkdtempSync(join(tmpdir(), 'ac-work-'));
  outside = mkdtempSync(join(tmpdir(), 'ac-outside-'));
  mkdirSync(join(work, 'img'), { recursive: true });
  process.env.AGENT_CONSOLE_HOME = home;
});
afterEach(() => {
  if (prev === undefined) delete process.env.AGENT_CONSOLE_HOME;
  else process.env.AGENT_CONSOLE_HOME = prev;
  rmSync(home, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

function setup(over: Partial<ReviewUnit> = {}) {
  const store = new UnitStore();
  const bus = new EventBus();
  const engine = new ThreadEngine(store, bus, {}, 1, { gitStatus: async () => null });
  const unit: ReviewUnit = {
    id: 'unit-1',
    agent: 'claude',
    sessionId: 'main-sess',
    cwd: work,
    createdAt: new Date().toISOString(),
    reply: { id: 'reply-1', kind: 'reply', content: 'See ![diagram](img/ok.png) and ![doc](notes.txt).', blocks: [] },
    files: [],
    threads: [],
    status: 'open',
    warnings: [],
    ...over,
  };
  store.save(unit);
  const events: string[] = [];
  bus.subscribe((e) => events.push(`${e.type}:${e.unitId}`));
  return { app: buildApp({ store, token: TOKEN, port: 4317, bus, engine }), store, events };
}

const imageUrl = (p: string, source = 'reply-1') =>
  `/api/units/unit-1/image?source=${encodeURIComponent(source)}&path=${encodeURIComponent(p)}`;

describe('GET /api/units/:id/image', () => {
  it('image endpoint rejects paths not referenced by the unit', async () => {
    writeFileSync(join(work, 'img', 'ok.png'), PNG);
    writeFileSync(join(work, 'img', 'secret.png'), PNG);
    writeFileSync(join(work, 'notes.txt'), 'text');
    const { app } = setup();
    expect((await app.inject({ method: 'GET', url: imageUrl('img/secret.png'), headers })).statusCode).toBe(404);
    // Referenced, but not an image extension.
    expect((await app.inject({ method: 'GET', url: imageUrl('notes.txt'), headers })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/units/unit-1/image', headers })).statusCode).toBe(404);
    // A path without its source is not served.
    expect((await app.inject({ method: 'GET', url: '/api/units/unit-1/image?path=img%2Fok.png', headers })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/units/nope/image?source=reply-1&path=img%2Fok.png', headers })).statusCode).toBe(404);
    // Referenced image is served, and only with a token.
    const ok = await app.inject({ method: 'GET', url: imageUrl('img/ok.png'), headers });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['content-type']).toBe('image/png');
    expect(ok.headers['x-content-type-options']).toBe('nosniff');
    expect(ok.rawPayload.equals(PNG)).toBe(true);
    expect((await app.inject({ method: 'GET', url: imageUrl('img/ok.png'), headers: { host: HOST } })).statusCode).toBe(401);
  });

  it('serves image files of the unit and images referenced by markdown files and answers', async () => {
    writeFileSync(join(work, 'shot.png'), PNG);
    writeFileSync(join(work, 'img', 'a.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    writeFileSync(join(work, 'img', 'b.gif'), 'GIF89a');
    const { app } = setup({
      files: [
        { id: 'f1', kind: 'file', path: 'shot.png', content: '', blocks: [], image: true, binary: true },
        { id: 'f2', kind: 'file', path: 'doc.md', content: '# Doc\n\n![a](img/a.svg)', blocks: [], language: 'md' },
      ],
      threads: [
        {
          id: 't1', unitId: 'unit-1', parentThreadId: null,
          anchor: { sourceId: 'reply-1', blockId: 'b', quote: 'q', headingPath: [], startLine: 1, endLine: 1 },
          forkFromSessionId: 'main-sess', sessionId: 's1', status: 'awaiting',
          messages: [{ id: 'm1', role: 'assistant', content: 'Look: ![b](img/b.gif)', createdAt: '' }],
        },
      ],
    });
    const png = await app.inject({ method: 'GET', url: imageUrl('shot.png', 'f1'), headers });
    expect(png.statusCode).toBe(200);
    const svg = await app.inject({ method: 'GET', url: imageUrl('img/a.svg', 'f2'), headers });
    expect(svg.statusCode).toBe(200);
    expect(svg.headers['content-type']).toBe('image/svg+xml');
    expect(svg.headers['content-security-policy']).toBe('sandbox');
    expect(svg.headers['x-content-type-options']).toBe('nosniff');
    const gif = await app.inject({ method: 'GET', url: imageUrl('img/b.gif', 'msg:m1'), headers });
    expect(gif.statusCode).toBe(200);
    expect(gif.headers['content-type']).toBe('image/gif');
  });

  it('serves an image the reply links to, but nothing else it links to', async () => {
    writeFileSync(join(work, 'img', 'ok.png'), PNG);
    writeFileSync(join(work, 'notes.txt'), 'text');
    const { app } = setup({
      reply: { id: 'reply-1', kind: 'reply', content: 'Saved [the chart](img/ok.png); see [notes](notes.txt).', blocks: [] },
    });
    const ok = await app.inject({ method: 'GET', url: imageUrl('img/ok.png'), headers });
    expect(ok.statusCode).toBe(200);
    expect(ok.headers['content-type']).toBe('image/png');
    expect((await app.inject({ method: 'GET', url: imageUrl('notes.txt'), headers })).statusCode).toBe(404);
  });

  // Codex writes absolute Windows paths with a leading slash, as in a file URL: /C:/dir/a.png.
  it.skipIf(process.platform !== 'win32')('serves an absolute Windows path written with a leading slash', async () => {
    writeFileSync(join(work, 'img', 'ok.png'), PNG);
    const abs = join(work, 'img', 'ok.png').replace(/\\/g, '/');
    const { app } = setup({
      reply: { id: 'reply-1', kind: 'reply', content: `![a](${abs}) ![b](/${abs})`, blocks: [] },
    });
    expect((await app.inject({ method: 'GET', url: imageUrl(abs), headers })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: imageUrl(`/${abs}`), headers })).statusCode).toBe(200);
  });

  it('resolves images of a Markdown file against the file directory', async () => {
    mkdirSync(join(work, 'docs', 'img'), { recursive: true });
    writeFileSync(join(work, 'docs', 'img', 'flow.png'), PNG);
    const { app } = setup({
      files: [{ id: 'f1', kind: 'file', path: 'docs/spec.md', content: '![flow](img/flow.png)', blocks: [], language: 'md' }],
    });
    const res = await app.inject({ method: 'GET', url: imageUrl('img/flow.png', 'f1'), headers });
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.equals(PNG)).toBe(true);
  });

  it('resolves an image from the work tree root after the session changed folder', async () => {
    mkdirSync(join(work, '.git'));
    mkdirSync(join(work, 'sub'));
    writeFileSync(join(work, 'img', 'ok.png'), PNG);
    const { app } = setup({ cwd: join(work, 'sub') });
    const res = await app.inject({ method: 'GET', url: imageUrl('img/ok.png'), headers });
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.equals(PNG)).toBe(true);
  });

  it('prefers the image under cwd when the work tree root has one too', async () => {
    const GIF = Buffer.from('GIF89a');
    mkdirSync(join(work, '.git'));
    mkdirSync(join(work, 'sub', 'img'), { recursive: true });
    writeFileSync(join(work, 'img', 'ok.png'), PNG);
    writeFileSync(join(work, 'sub', 'img', 'ok.png'), GIF);
    const { app } = setup({ cwd: join(work, 'sub') });
    const res = await app.inject({ method: 'GET', url: imageUrl('img/ok.png'), headers });
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.equals(GIF)).toBe(true);
  });

  it("keeps a Markdown file's images relative to the file, without the fallback", async () => {
    mkdirSync(join(work, '.git'));
    mkdirSync(join(work, 'docs'));
    writeFileSync(join(work, 'img', 'flow.png'), PNG);
    const { app } = setup({
      files: [{ id: 'f1', kind: 'file', path: 'docs/spec.md', content: '![flow](img/flow.png)', blocks: [], language: 'md' }],
    });
    const res = await app.inject({ method: 'GET', url: imageUrl('img/flow.png', 'f1'), headers });
    expect(res.statusCode).toBe(404);
  });

  it('serves a reference only under the source that makes it', async () => {
    writeFileSync(join(work, 'img', 'ok.png'), PNG);
    writeFileSync(join(work, 'img', 'b.gif'), 'GIF89a');
    const { app } = setup({
      files: [{ id: 'f1', kind: 'file', path: 'shot.png', content: '', blocks: [], image: true, binary: true }],
      threads: [
        {
          id: 't1', unitId: 'unit-1', parentThreadId: null,
          anchor: { sourceId: 'reply-1', blockId: 'b', quote: 'q', headingPath: [], startLine: 1, endLine: 1 },
          forkFromSessionId: 'main-sess', sessionId: 's1', status: 'awaiting',
          messages: [{ id: 'm1', role: 'assistant', content: 'Look: ![b](img/b.gif)', createdAt: '' }],
        },
      ],
    });
    // The reply references img/ok.png; the answer and the image file do not.
    expect((await app.inject({ method: 'GET', url: imageUrl('img/ok.png', 'reply-1'), headers })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: imageUrl('img/ok.png', 'msg:m1'), headers })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: imageUrl('img/ok.png', 'f1'), headers })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: imageUrl('img/b.gif', 'reply-1'), headers })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: imageUrl('img/b.gif', 'msg:nope'), headers })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: imageUrl('img/ok.png', 'unknown'), headers })).statusCode).toBe(404);
  });

  it('refuses UNC and URL references even when referenced', async () => {
    const { app } = setup({
      reply: {
        id: 'reply-1', kind: 'reply', blocks: [],
        content: '![a](\\\\evil\\share\\x.png) ![b](//evil/share/y.png) ![c](https://example.com/z.png) ![d](img/missing.png)',
      },
    });
    for (const p of ['\\\\evil\\share\\x.png', '//evil/share/y.png', 'https://example.com/z.png', 'img/missing.png']) {
      expect((await app.inject({ method: 'GET', url: imageUrl(p), headers })).statusCode).toBe(404);
    }
  });
});

describe('POST /api/units/:id/files', () => {
  it('add file rejected on stale unit', async () => {
    writeFileSync(join(work, 'a.md'), '# A');
    const { app, store } = setup({ status: 'stale' });
    const res = await app.inject({ method: 'POST', url: '/api/units/unit-1/files', headers, payload: { path: 'a.md' } });
    expect(res.statusCode).toBe(409);
    expect(store.get('unit-1')!.files).toHaveLength(0);
  });

  it('snapshots a file relative to the unit cwd and appends it', async () => {
    writeFileSync(join(work, 'a.md'), '# A\n\nbody');
    const { app, store, events } = setup();
    const res = await app.inject({ method: 'POST', url: '/api/units/unit-1/files', headers, payload: { path: 'a.md' } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ kind: 'file', path: 'a.md', content: '# A\n\nbody' });
    const files = store.get('unit-1')!.files;
    expect(files).toHaveLength(1);
    expect(files[0].blocks.length).toBe(2);
    expect(events).toContain('unit.updated:unit-1');
  });

  it('rejects missing files, directories and duplicates without adding a tab', async () => {
    writeFileSync(join(work, 'a.md'), '# A');
    const { app, store } = setup();
    const post = (p: string) => app.inject({ method: 'POST', url: '/api/units/unit-1/files', headers, payload: { path: p } });
    expect((await post('missing.md')).statusCode).toBe(400);
    expect((await post('img')).statusCode).toBe(400);
    expect(store.get('unit-1')!.files).toHaveLength(0);
    expect((await post('a.md')).statusCode).toBe(200);
    // Same file, spelled differently.
    expect((await post('./a.md')).statusCode).toBe(409);
    expect((await post(join(work, 'a.md'))).statusCode).toBe(409);
    expect(store.get('unit-1')!.files).toHaveLength(1);
  });

  it('adds files outside the session folder', async () => {
    const elsewhere = join(outside, 'elsewhere.txt');
    writeFileSync(elsewhere, 'x');
    const { app, store } = setup();
    const res = await app.inject({ method: 'POST', url: '/api/units/unit-1/files', headers, payload: { path: elsewhere } });
    expect(res.statusCode).toBe(200);
    expect(store.get('unit-1')!.files).toHaveLength(1);
  });

  it('refuses files in the console data folder, also for a session started there', async () => {
    // AGENT_CONSOLE_HOME is blocked whole, wherever the session started.
    const cwd = join(home, 'w');
    mkdirSync(cwd);
    writeFileSync(join(cwd, 'a.md'), '# A');
    const { app, store } = setup({ cwd });
    const res = await app.inject({ method: 'POST', url: '/api/units/unit-1/files', headers, payload: { path: 'a.md' } });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'This file may hold secrets and is not shown' });
    expect(store.get('unit-1')!.files).toHaveLength(0);
  });

  it('adds an agent settings file by default (relaxed)', async () => {
    mkdirSync(join(work, '.claude'));
    writeFileSync(join(work, '.claude', 'settings.json'), '{}');
    const { app, store } = setup();
    const res = await app.inject({ method: 'POST', url: '/api/units/unit-1/files', headers, payload: { path: '.claude/settings.json' } });
    expect(res.statusCode).toBe(200);
    expect(store.get('unit-1')!.files).toHaveLength(1);
  });

  it('refuses it when config.json sets filePreview to strict', async () => {
    mkdirSync(join(work, '.claude'));
    writeFileSync(join(work, '.claude', 'settings.json'), '{}');
    writeFileSync(join(home, 'config.json'), JSON.stringify({ filePreview: 'strict' }));
    const { app, store } = setup();
    const res = await app.inject({ method: 'POST', url: '/api/units/unit-1/files', headers, payload: { path: '.claude/settings.json' } });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: 'This file may hold secrets and is not shown' });
    expect(store.get('unit-1')!.files).toHaveLength(0);
  });

  it("refuses sensitive files and the console's own data", async () => {
    writeFileSync(join(work, '.env'), 'SECRET=1');
    const data = join(work, 'console-data');
    mkdirSync(data);
    writeFileSync(join(data, 'auth.json'), '{}');
    writeFileSync(join(data, 'token'), 't');
    process.env.AGENT_CONSOLE_HOME = data;
    const { app, store } = setup();
    const post = (p: string) => app.inject({ method: 'POST', url: '/api/units/unit-1/files', headers, payload: { path: p } });
    const msg = 'This file may hold secrets and is not shown';
    for (const p of ['.env', join(data, 'auth.json'), join(data, 'token')]) {
      const res = await post(p);
      expect(res.statusCode).toBe(403);
      expect(res.json().error).toBe(msg);
    }
    expect(store.get('unit-1')!.files).toHaveLength(0);
  });

  it('reports the existing file id on a duplicate', async () => {
    writeFileSync(join(work, 'a.md'), '# A');
    const { app } = setup();
    const post = (p: string) => app.inject({ method: 'POST', url: '/api/units/unit-1/files', headers, payload: { path: p } });
    const first = await post('a.md');
    expect(first.statusCode).toBe(200);
    const second = await post('./a.md');
    expect(second.statusCode).toBe(409);
    expect(second.json()).toEqual({ error: 'file is already part of this review', fileId: first.json().id });
  });

  it('applies the guard to malformed paths', async () => {
    const { app, store } = setup();
    const post = (p: string) => app.inject({ method: 'POST', url: '/api/units/unit-1/files', headers, payload: { path: p } });
    const bad = ['.env::$DATA', '\\\\server\\share\\a', ...(process.platform === 'win32' ? ['C:foo'] : [])];
    for (const p of bad) {
      const res = await post(p);
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('Not a file path');
    }
    expect(store.get('unit-1')!.files).toHaveLength(0);
  });

  it('answers file not found for a junction into the console data folder', async (ctx) => {
    writeFileSync(join(outside, 'x.txt'), 'x');
    writeFileSync(join(home, 'x.txt'), 'x');
    try {
      symlinkSync(outside, join(work, 'link'), 'junction');
      symlinkSync(home, join(work, 'datalink'), 'junction');
    } catch {
      ctx.skip();
      return;
    }
    const { app } = setup();
    const post = (p: string) => app.inject({ method: 'POST', url: '/api/units/unit-1/files', headers, payload: { path: p } });
    expect((await post('link/x.txt')).statusCode).toBe(200);
    const res = await post('datalink/x.txt');
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toBe('file not found');
  });

  it('validates the body and the unit', async () => {
    const { app } = setup();
    expect((await app.inject({ method: 'POST', url: '/api/units/unit-1/files', headers, payload: {} })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/units/unit-1/files', headers, payload: { path: '  ' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'POST', url: '/api/units/nope/files', headers, payload: { path: 'a.md' } })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/units/unit-1/files', headers: { host: HOST }, payload: { path: 'a.md' } })).statusCode).toBe(401);
  });
});

describe('static web UI', () => {
  it('serves index.html from the web root without a token', async () => {
    const webRoot = join(home, 'web');
    mkdirSync(webRoot);
    writeFileSync(join(webRoot, 'index.html'), '<!doctype html><title>Agent Console</title>');
    const app = buildApp({ store: new UnitStore(), token: TOKEN, port: 4317, webRoot });
    const res = await app.inject({ method: 'GET', url: '/', headers: { host: HOST } });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('Agent Console');
    expect(res.headers['content-security-policy']).toContain("default-src 'self'");
    expect(res.headers['content-security-policy']).toMatch(/(^|; )script-src 'self'(;|$)/);
    // The scripted-svg frame may not be navigated to another host (that would let svg script send data out).
    expect(res.headers['content-security-policy']).toMatch(/(^|; )frame-src 'self'(;|$)/);
    expect((await app.inject({ method: 'GET', url: '/', headers: { host: 'evil.com' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/sessions', headers: { host: HOST } })).statusCode).toBe(401);
  });
});
