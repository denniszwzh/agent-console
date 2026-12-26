import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { buildApp } from '../../src/server/app.js';
import { EventBus } from '../../src/server/events.js';
import { UnitStore } from '../../src/server/store.js';
import { ActivityTracker } from '../../src/server/activity.js';
import { pathKey } from '../../src/server/paths.js';
import { SessionMetaService, type SessionMeta } from '../../src/server/session-meta.js';

const TOKEN = 'secret-token';
const PORT = 4317;
const HOST = `127.0.0.1:${PORT}`;
let home: string;
let prev: string | undefined;

beforeEach(() => {
  prev = process.env.AGENT_CONSOLE_HOME;
  home = mkdtempSync(join(tmpdir(), 'ac-app-'));
  process.env.AGENT_CONSOLE_HOME = home;
});
afterEach(() => {
  if (prev === undefined) delete process.env.AGENT_CONSOLE_HOME;
  else process.env.AGENT_CONSOLE_HOME = prev;
  rmSync(home, { recursive: true, force: true });
});

const mk = () => buildApp({ store: new UnitStore(), token: TOKEN, port: PORT });

describe('app auth and host checks', () => {
  it('rejects api without token', async () => {
    const res = await mk().inject({ method: 'GET', url: '/api/sessions', headers: { host: HOST } });
    expect(res.statusCode).toBe(401);
  });

  it('accepts a bearer token and rejects a wrong one', async () => {
    const app = mk();
    const ok = await app.inject({ method: 'GET', url: '/api/sessions', headers: { host: HOST, authorization: `Bearer ${TOKEN}` } });
    expect(ok.statusCode).toBe(200);
    const bad = await app.inject({ method: 'GET', url: '/api/sessions', headers: { host: HOST, authorization: 'Bearer nope' } });
    expect(bad.statusCode).toBe(401);
  });

  it('rejects foreign Host', async () => {
    const res = await mk().inject({ method: 'GET', url: '/api/sessions', headers: { host: 'evil.com', authorization: `Bearer ${TOKEN}` } });
    expect(res.statusCode).toBe(403);
  });

  it('rejects foreign Origin on POST', async () => {
    const res = await mk().inject({
      method: 'POST',
      url: '/api/hooks/claude/stop',
      headers: { host: HOST, origin: 'http://evil.com', authorization: `Bearer ${TOKEN}` },
      payload: {},
    });
    expect(res.statusCode).toBe(403);
  });

  it('auth sets cookie and cookie authorizes', async () => {
    const app = mk();
    const bad = await app.inject({ method: 'GET', url: '/auth?token=wrong', headers: { host: HOST } });
    expect(bad.statusCode).toBe(401);
    const res = await app.inject({ method: 'GET', url: `/auth?token=${TOKEN}`, headers: { host: HOST } });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toBe('/');
    const setCookie = String(res.headers['set-cookie']);
    expect(setCookie).toContain('ac_token=');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Strict');
    expect(setCookie).toContain('Path=/');
    const next = await app.inject({ method: 'GET', url: '/api/sessions', headers: { host: HOST, cookie: `ac_token=${TOKEN}` } });
    expect(next.statusCode).toBe(200);
  });

  it('local auth/mode answers token', async () => {
    const app = mk();
    const res = await app.inject({ method: 'GET', url: '/auth/mode', headers: { host: HOST } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ mode: 'token' });
    const foreign = await app.inject({ method: 'GET', url: '/auth/mode', headers: { host: 'evil.com' } });
    expect(foreign.statusCode).toBe(403);
    const login = await app.inject({ method: 'POST', url: '/auth/login', headers: { host: HOST }, payload: { username: 'a', password: 'b' } });
    expect(login.statusCode).toBe(404);
  });

  it('returns 404 for a missing unit and 500 for a corrupt one', async () => {
    const app = mk();
    const h = { host: HOST, authorization: `Bearer ${TOKEN}` };
    expect((await app.inject({ method: 'GET', url: '/api/units/nope', headers: h })).statusCode).toBe(404);
    mkdirSync(join(home, 'units'), { recursive: true });
    writeFileSync(join(home, 'units', 'bad.json'), '{oops');
    expect((await app.inject({ method: 'GET', url: '/api/units/bad', headers: h })).statusCode).toBe(500);
  });

  it('GET /api/units/..%2Foutside cannot read outside the units directory', async () => {
    const app = mk();
    const h = { host: HOST, authorization: `Bearer ${TOKEN}` };
    writeFileSync(join(home, 'outside.json'), JSON.stringify({ id: 'outside', sessionId: 's' }));
    expect((await app.inject({ method: 'GET', url: '/api/units/..%2Foutside', headers: h })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/units/..%5Coutside', headers: h })).statusCode).toBe(404);
  });

  it('cannot bypass auth with a percent-encoded path', async () => {
    const app = mk();
    const get = await app.inject({ method: 'GET', url: '/%61pi/sessions', headers: { host: HOST } });
    expect(get.statusCode).toBe(401);
    const post = await app.inject({ method: 'POST', url: '/%61pi/hooks/claude/stop', headers: { host: HOST }, payload: {} });
    expect(post.statusCode).toBe(401);
    const unit = await app.inject({ method: 'GET', url: '/%61pi/units/x', headers: { host: HOST } });
    expect(unit.statusCode).toBe(401);
    const ok = await app.inject({ method: 'GET', url: '/%61pi/sessions', headers: { host: HOST, authorization: `Bearer ${TOKEN}` } });
    expect(ok.statusCode).toBe(200);
  });

  it('enforces Host and Origin on /auth and on unknown paths', async () => {
    const app = mk();
    const a = await app.inject({ method: 'GET', url: `/auth?token=${TOKEN}`, headers: { host: 'evil.com' } });
    expect(a.statusCode).toBe(403);
    const b = await app.inject({ method: 'GET', url: `/auth?token=${TOKEN}`, headers: { host: HOST, origin: 'http://evil.com' } });
    expect(b.statusCode).toBe(403);
    const c = await app.inject({ method: 'GET', url: '/nope', headers: { host: 'evil.com' } });
    expect(c.statusCode).toBe(403);
  });

  it('handles Origin variants', async () => {
    const app = mk();
    const h = { host: HOST, authorization: `Bearer ${TOKEN}` };
    expect((await app.inject({ method: 'GET', url: '/api/sessions', headers: { ...h, origin: 'null' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/sessions', headers: { ...h, origin: `http://localhost:${PORT}` } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/sessions', headers: { host: `localhost:${PORT}`, authorization: `Bearer ${TOKEN}` } })).statusCode).toBe(200);
  });

  it('handles cookie edge cases', async () => {
    const app = mk();
    const get = (cookie: string) => app.inject({ method: 'GET', url: '/api/sessions', headers: { host: HOST, cookie } });
    expect((await get('ac_token=wrong')).statusCode).toBe(401);
    expect((await get(`other=1; ac_token=${TOKEN}; x=y`)).statusCode).toBe(200);
    expect((await get('ac_token=%E0%A4%A')).statusCode).toBe(401);
    expect((await get('ac_token')).statusCode).toBe(401);
  });
});

async function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

describe('SSE', () => {
  it('streams bus events and unsubscribes on disconnect', async () => {
    const port = await freePort();
    const bus = new EventBus();
    const app = buildApp({ store: new UnitStore(), token: TOKEN, port, bus });
    await app.listen({ host: '127.0.0.1', port });
    try {
      const req = http.get({
        host: '127.0.0.1', port, path: '/api/events',
        headers: { host: `127.0.0.1:${port}`, authorization: `Bearer ${TOKEN}` },
      });
      const res = await new Promise<http.IncomingMessage>((resolve) => req.on('response', resolve));
      expect(res.headers['content-type']).toContain('text/event-stream');
      expect(bus.subscriberCount()).toBe(1);
      const received = new Promise<string>((resolve) => {
        let buf = '';
        res.on('data', (c) => {
          buf += c.toString();
          if (buf.includes('data: ')) resolve(buf);
        });
      });
      bus.emit({ type: 'unit.created', unitId: 'u1', sessionId: 's1' });
      expect(await received).toContain('data: {"type":"unit.created","unitId":"u1","sessionId":"s1"}');
      req.destroy();
      for (let i = 0; i < 50 && bus.subscriberCount() > 0; i++) await new Promise((r) => setTimeout(r, 20));
      expect(bus.subscriberCount()).toBe(0);
    } finally {
      await app.close();
    }
  });
});

describe('GET /api/sessions with transcript meta', () => {
  const headers = { host: HOST, authorization: `Bearer ${TOKEN}` };
  const unit = (id: string, sessionId: string, createdAt: string, transcriptPath?: string) => ({
    id,
    agent: 'claude' as const,
    sessionId,
    cwd: 'C:\work',
    createdAt,
    reply: { id: 'r', kind: 'reply' as const, content: 'hi', blocks: [] },
    files: [],
    threads: [],
    status: 'open' as const,
    warnings: [],
    ...(transcriptPath ? { transcriptPath } : {}),
  });
  const fakeMeta = (result: SessionMeta) => {
    const calls: unknown[][] = [];
    const svc = { describe: (...args: unknown[]) => (calls.push(args), result) } as unknown as SessionMetaService;
    return { svc, calls };
  };

  it('merges transcript meta into the session list', async () => {
    const store = new UnitStore();
    store.save(unit('u1', 's1', '2026-11-16T01:00:00.000Z', 'C:\t\s1.jsonl'));
    const meta = { title: '名稱', titleSource: 'agent' as const, createdAt: '2026-11-15T00:00:00.000Z', lastModified: '2026-11-16T00:00:00.000Z' };
    const { svc, calls } = fakeMeta(meta);
    const res = await buildApp({ store, token: TOKEN, port: PORT, sessionMeta: svc }).inject({ method: 'GET', url: '/api/sessions', headers });
    expect(res.json()).toEqual([{ sessionId: 's1', agent: 'claude', cwd: 'C:\work', lastActivity: '2026-11-16T01:00:00.000Z', ...meta }]);
    expect(calls).toEqual([['claude', 's1', 'C:\t\s1.jsonl']]);
  });

  it('lists sessions without transcript meta', async () => {
    const store = new UnitStore();
    store.save(unit('u1', 's1', '2026-11-16T01:00:00.000Z'));
    const res = await buildApp({ store, token: TOKEN, port: PORT, sessionMeta: fakeMeta({}).svc }).inject({ method: 'GET', url: '/api/sessions', headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([{ sessionId: 's1', agent: 'claude', cwd: 'C:\work', lastActivity: '2026-11-16T01:00:00.000Z' }]);
  });

  it('lists a responding session that has no reply yet', async () => {
    const bus = new EventBus();
    const activity = new ActivityTracker(bus);
    try {
      activity.start({ sessionId: 's9', agent: 'codex', cwd: 'C:/w' });
      const { svc, calls } = fakeMeta({});
      const res = await buildApp({ store: new UnitStore(), token: TOKEN, port: PORT, bus, activity, sessionMeta: svc }).inject({
        method: 'GET',
        url: '/api/sessions',
        headers,
      });
      // 'C:/w' is absolute on Windows only, so the project is compared separately.
      expect(res.json()).toMatchObject([{ sessionId: 's9', agent: 'codex', cwd: 'C:/w', lastActivity: activity.list()[0].since }]);
      expect(calls).toEqual([['codex', 's9', undefined]]);
    } finally {
      activity.close();
    }
  });

  it('adds the project to each session', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ac-proj-'));
    try {
      mkdirSync(join(dir, '.git'));
      mkdirSync(join(dir, 'src'));
      const store = new UnitStore();
      store.save({ ...unit('u1', 's1', '2026-11-16T01:00:00.000Z'), cwd: join(dir, 'src') });
      const res = await buildApp({ store, token: TOKEN, port: PORT, sessionMeta: fakeMeta({}).svc }).inject({ method: 'GET', url: '/api/sessions', headers });
      expect(res.json()[0].project).toEqual({ key: pathKey(dir), root: dir });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  describe('project of a session that changed folders', () => {
    let dir: string;
    let repo: string;
    let other: string;
    beforeEach(() => {
      dir = mkdtempSync(join(tmpdir(), 'ac-start-'));
      repo = join(dir, 'repo');
      other = join(dir, 'other');
      mkdirSync(join(repo, '.git', 'worktrees', 'feat'), { recursive: true });
      mkdirSync(join(other, '.git'), { recursive: true });
    });
    afterEach(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    const folder = (name: string) => {
      mkdirSync(join(dir, name));
      return join(dir, name);
    };
    const linkedWorktree = (name: string) => {
      const wt = folder(name);
      writeFileSync(join(wt, '.git'), `gitdir: ${join(repo, '.git', 'worktrees', 'feat')}\n`);
      return wt;
    };
    const claudeStart = (cwd: string) => JSON.stringify({ type: 'attachment', cwd }) + '\n';
    const codexStart = (cwd: string) => JSON.stringify({ type: 'session_meta', payload: { id: 's1', cwd } }) + '\n';

    /** The listed session, read by the real transcript reader from `transcript` (none when undefined). */
    async function listed(newestCwd: string, transcript?: string, agent: 'claude' | 'codex' = 'claude') {
      const file = join(dir, 's1.jsonl');
      if (transcript !== undefined) writeFileSync(file, transcript);
      const store = new UnitStore();
      store.save({ ...unit('u1', 's1', '2026-11-16T01:00:00.000Z', file), agent, cwd: newestCwd });
      const sessionMeta = new SessionMetaService({ claudeHome: join(dir, 'claude'), codexHome: join(dir, 'codex') });
      const res = await buildApp({ store, token: TOKEN, port: PORT, sessionMeta }).inject({ method: 'GET', url: '/api/sessions', headers });
      return res.json()[0];
    }

    it('stays with the start folder when the last turn ended in a folder outside git', async () => {
      const scratch = folder('scratch');
      const s = await listed(scratch, claudeStart(repo) + claudeStart(scratch));
      expect(s.project).toEqual({ key: pathKey(repo), root: repo });
      // Links and file paths rely on the folder of the newest turn.
      expect(s.cwd).toBe(scratch);
      expect(s).not.toHaveProperty('startCwd');
    });

    it('stays with the start folder after a cd into another repository', async () => {
      expect((await listed(other, claudeStart(repo))).project).toEqual({ key: pathKey(repo), root: repo });
    });

    it('keeps the main repository and the name of the linked worktree it started in', async () => {
      const wt = linkedWorktree('wt');
      expect((await listed(folder('scratch'), claudeStart(wt))).project).toEqual({ key: pathKey(repo), root: repo, worktree: 'wt' });
    });

    it('names a worktree of the same project entered later', async () => {
      const wt = linkedWorktree('wt');
      expect((await listed(wt, claudeStart(repo))).project).toEqual({ key: pathKey(repo), root: repo, worktree: 'wt' });
    });

    it('uses the newest folder without a transcript or a usable start folder', async () => {
      const want = { key: pathKey(other), root: other };
      expect((await listed(other)).project).toEqual(want);
      expect((await listed(other, JSON.stringify({ type: 'ai-title', aiTitle: 't' }) + '\n')).project).toEqual(want);
      expect((await listed(other, claudeStart('relative'))).project).toEqual(want);
    });

    it('uses the newest folder when the start folder was deleted and its project is unknown', async () => {
      const want = { key: pathKey(other), root: other };
      expect((await listed(other, claudeStart(join(dir, 'gone-worktree')))).project).toEqual(want);
      // Claude Code's own worktrees sit under their repository, which is still known.
      const gone = join(repo, '.claude', 'worktrees', 'abc');
      expect((await listed(other, claudeStart(gone))).project).toEqual({ key: pathKey(repo), root: repo, worktree: 'abc' });
    });

    it('stays with its start project after its worktree was deleted and the server restarted', async () => {
      const wt = linkedWorktree('wt');
      const scratch = folder('scratch');
      await listed(scratch, claudeStart(wt) + claudeStart(scratch));
      rmSync(wt, { recursive: true });
      // Another buildApp reads the records from disk, as a restarted server does.
      expect((await listed(scratch, claudeStart(wt))).project).toEqual({ key: pathKey(repo), root: repo, worktree: 'wt' });
    });

    it('writes the worktree records once, not at every listing', async () => {
      const wt = linkedWorktree('wt');
      await listed(wt, claudeStart(wt));
      const file = join(home, 'worktrees.json');
      utimesSync(file, 1000, 1000);
      await listed(wt, claudeStart(wt));
      expect(statSync(file).mtimeMs).toBe(1_000_000);
    });

    it('takes the start folder of a Codex session from session_meta', async () => {
      const turn = JSON.stringify({ type: 'turn_context', payload: { cwd: other } }) + '\n';
      expect((await listed(other, codexStart(repo) + turn, 'codex')).project).toEqual({ key: pathKey(repo), root: repo });
    });
  });

  it('keeps reply order, with responding sessions that have no reply on top', async () => {
    const bus = new EventBus();
    const activity = new ActivityTracker(bus);
    try {
      const store = new UnitStore();
      store.save(unit('u1', 'old-reply', '2026-11-16T01:00:00.000Z'));
      store.save(unit('u2', 'new-reply', '2026-11-16T02:00:00.000Z'));
      activity.start({ sessionId: 'fresh', agent: 'claude', cwd: 'C:/w' });
      // A later transcript change must not move a session up: the sidebar would reshuffle under the pointer.
      const svc = {
        describe: (_a: string, id: string) => (id === 'old-reply' ? { lastModified: '2026-11-16T03:00:00.000Z' } : {}),
      } as unknown as SessionMetaService;
      const res = await buildApp({ store, token: TOKEN, port: PORT, bus, activity, sessionMeta: svc }).inject({ method: 'GET', url: '/api/sessions', headers });
      expect(res.json().map((s: { sessionId: string }) => s.sessionId)).toEqual(['fresh', 'new-reply', 'old-reply']);
    } finally {
      activity.close();
    }
  });
});
