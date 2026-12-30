import crypto from 'node:crypto';
import fs from 'node:fs';
import type { ServerResponse } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import type { UnitStore } from './store.js';
import { EventBus } from './events.js';
import { ProjectResolver } from './project.js';
import { WorktreeRegistry } from './worktree-registry.js';
import { ActivityTracker } from './activity.js';
import { registerHookRoutes, type TurnScanner } from './routes/hooks.js';
import { registerUnitRoutes } from './routes/units.js';
import { registerUiSettingsRoutes } from './routes/ui-settings.js';
import { UiSettingsStore } from './ui-settings.js';
import { registerNodeStatusRoutes, type NodeWatch } from './node-status.js';
import type { ThreadEngine } from './threads.js';
import type { SessionQueue } from './session-queue.js';
import { readConfig } from './paths.js';
import { resolveFilePreviewMode } from './readable-file.js';
import { SessionMetaService, defaultSessionMetaOptions } from './session-meta.js';
import { allowedHosts, allowedOrigins, type RemoteConfig } from './remote/config.js';
import { MAX_PASSWORD_LENGTH } from './remote/password.js';
import type { AuthCheck, RemoteAuth } from './remote/auth.js';
import type { Config, SessionSummary } from '../shared/types.js';
import { registerSvgFrameRoute } from './svg-frame.js';

/** Implemented by the thread engine so ingestion can skip sessions it forked itself. */
export interface ForkRegistry {
  isForkSession(sessionId: string): boolean;
  /** Aborts the in-flight fork runs of threads that just expired with their turn. */
  abortThreadRuns?(threadIds: string[]): void;
}

export interface AppDeps {
  store: UnitStore;
  token: string;
  port: number;
  forks?: ForkRegistry;
  bus?: EventBus;
  /** Sidebar settings shared by both entries; defaults to a store on the data directory. */
  uiSettings?: UiSettingsStore;
  /** Says whether the server's Node.js was moved; absent means it is never reported as moved. */
  nodeWatch?: NodeWatch;
  /** "Main session is working on a turn" state; defaults to a fresh tracker on the bus. */
  activity?: ActivityTracker;
  /** End-of-turn file scan used by Stop ingestion; defaults to the real git / modification-time scan. */
  scanFiles?: TurnScanner;
  /** Per-session queue shared by Stop ingestion and other unit writers; defaults to one inside the hook routes. */
  queue?: SessionQueue;
  engine?: ThreadEngine;
  config?: Config;
  /** Reads session names and times from agent transcripts; defaults to the real ~/.claude and ~/.codex. */
  sessionMeta?: SessionMetaService;
  /** Finds the project of a session's folders; defaults to one with the records in the data directory. */
  projects?: ProjectResolver;
  /** Directory of the built web UI; defaults to <package>/dist/web. */
  webRoot?: string;
  /** Present only for the external entry; absent means the local entry (unchanged behaviour). */
  remote?: { config: RemoteConfig; auth: RemoteAuth };
  /** PEM certificate and key; the server speaks HTTPS (HTTP/1.1) when set. */
  https?: { cert: string; key: string };
  /** Event-stream heartbeat interval in ms (default 25 s); the external entry also re-checks the session on each beat. */
  heartbeatMs?: number;
}

export const COOKIE_NAME = 'ac_token';
/** Session cookie of the external entry; `__Host-` makes the browser require Secure, Path=/ and no Domain. */
export const SESSION_COOKIE = '__Host-ac_session';

const LOGIN_FAILED = 'Wrong username or password';
const INVALID_REQUEST = 'Invalid request';
const REVOKED_EVENT = `data: ${JSON.stringify({ type: 'auth.revoked' })}\n\n`;

function sessionCookie(id: string, maxAgeSec: number): string {
  return `${SESSION_COOKIE}=${id}; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}`;
}

// Resolves to <package>/dist/web from both src/server and dist/server.
const DEFAULT_WEB_ROOT = fileURLToPath(new URL('../../dist/web/', import.meta.url));

const WEB_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  // Frames, and every later navigation inside them, stay on this server: the scripted-svg frame
  // (/svg-frame) must not be pointed at another host to carry data out.
  "frame-src 'self'",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    if (part.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}

/**
 * Sessions responding before their first reply, then sessions with replies (newest reply first), each
 * with its name and times from the agent's transcript. The order ignores transcript changes on purpose:
 * the sidebar would otherwise reshuffle while sessions respond. The quick switcher sorts on its own.
 */
function listSessions(store: UnitStore, activity: ActivityTracker, meta: SessionMetaService, projects: ProjectResolver): SessionSummary[] {
  const replied = store.listSessions();
  const known = new Set(replied.map((s) => s.sessionId));
  const fresh: SessionSummary[] = activity
    .list()
    .filter((a) => !known.has(a.sessionId))
    .map((a) => ({ sessionId: a.sessionId, agent: a.agent, cwd: a.cwd, lastActivity: a.since }));
  const sessions = [...fresh, ...replied].map((s) => {
    const transcript = store.transcriptPathFor(s.sessionId) ?? activity.transcriptPathFor(s.sessionId);
    const { startCwd, ...described } = meta.describe(s.agent, s.sessionId, transcript);
    const project = projects.sessionProjectOf(startCwd, s.cwd);
    return {
      ...s,
      ...described,
      ...(project ? { project } : {}),
    };
  });
  projects.save();
  return sessions;
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const { store, token, port, remote } = deps;
  const bus = deps.bus ?? new EventBus();
  const uiSettings = deps.uiSettings ?? new UiSettingsStore();
  const ownsActivity = deps.activity === undefined;
  const activity = deps.activity ?? new ActivityTracker(bus);
  const projects = deps.projects ?? new ProjectResolver(new WorktreeRegistry());
  const sessionMeta = deps.sessionMeta ?? new SessionMetaService(defaultSessionMetaOptions());
  // Routes and hooks do not depend on the server type, so the HTTPS instance is typed like the HTTP one.
  const app = deps.https ? (Fastify({ https: deps.https }) as unknown as FastifyInstance) : Fastify();
  const sseClients = new Set<ServerResponse>();

  const hosts = remote ? allowedHosts(remote.config) : new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
  const origins = remote ? allowedOrigins(remote.config) : new Set([`http://127.0.0.1:${port}`, `http://localhost:${port}`]);

  // External entry: the session key each authenticated request was checked against, and the
  // key of every open event stream, so a revoked session's streams can be found and closed.
  const requestKeys = new WeakMap<FastifyRequest, string>();
  const streamKeys = new Map<ServerResponse, { key: string; close: () => void }>();

  /** Checks the external entry's session cookie; re-issues the cookie on the reply when the store asks for it. */
  const checkSession = (req: FastifyRequest, reply: FastifyReply, r: NonNullable<AppDeps['remote']>): AuthCheck => {
    const id = readCookie(req.headers.cookie, SESSION_COOKIE);
    let res: AuthCheck;
    try {
      res = r.auth.check(id);
    } catch (e) {
      req.log.error(e);
      return { ok: false };
    }
    if (res.ok && res.refresh && id !== null) reply.header('Set-Cookie', sessionCookie(id, r.config.sessionDays * 86_400));
    return res;
  };

  const isAuthorized = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (remote) {
      // Only the session cookie counts here: the local token (Bearer or ac_token) is never accepted.
      const res = checkSession(req, reply, remote);
      if (res.ok) requestKeys.set(req, res.key);
      return res.ok;
    }
    const auth = req.headers.authorization;
    if (auth && auth.startsWith('Bearer ') && safeEqual(auth.slice(7), token)) return true;
    const cookie = readCookie(req.headers.cookie, COOKIE_NAME);
    return cookie !== null && safeEqual(cookie, token);
  };

  // Host/Origin gate: applies to every route, including /auth and unmatched paths.
  app.addHook('onRequest', async (req, reply) => {
    const host = remote ? req.headers.host?.toLowerCase() : req.headers.host;
    if (!host || !hosts.has(host)) return reply.code(403).send({ error: 'forbidden host' });
    const origin = remote ? req.headers.origin?.toLowerCase() : req.headers.origin;
    if (origin !== undefined && !origins.has(origin)) return reply.code(403).send({ error: 'forbidden origin' });
  });

  let stopRevocations: (() => void) | null = null;
  if (remote) {
    const { auth, config } = remote;
    const maxAgeSec = config.sessionDays * 86_400;

    // A signed-out session must not keep receiving events: tell its streams, then end them.
    stopRevocations = auth.onRevoke((keys) => {
      for (const [raw, s] of [...streamKeys]) {
        if (keys !== 'all' && !keys.includes(s.key)) continue;
        s.close();
        raw.end(REVOKED_EVENT);
      }
    });

    app.get('/auth/mode', async (req, reply) => {
      const res = checkSession(req, reply, remote);
      return res.ok ? { mode: 'password', signedIn: true, username: res.username } : { mode: 'password', signedIn: false };
    });

    app.post('/auth/login', {
      // Unparseable or non-JSON bodies (FST_ERR_CTP_*) get the same 400 as a badly shaped one.
      // They never reach login(), so they are not counted as failed sign-ins.
      errorHandler: (err, _req, reply) => {
        if (typeof err.code === 'string' && err.code.startsWith('FST_ERR_CTP_')) {
          return reply.code(400).send({ error: INVALID_REQUEST });
        }
        throw err;
      },
    }, async (req, reply) => {
      const body = req.body as { username?: unknown; password?: unknown } | null | undefined;
      if (typeof body !== 'object' || body === null || typeof body.username !== 'string' || typeof body.password !== 'string') {
        return reply.code(400).send({ error: INVALID_REQUEST });
      }
      // Oversized input is rejected before any scrypt run and is not counted as a failed sign-in.
      if (body.username.length > 256 || body.password.length > MAX_PASSWORD_LENGTH) {
        return reply.code(400).send({ error: INVALID_REQUEST });
      }
      const ua = req.headers['user-agent'];
      const res = await auth.login(body.username, body.password, { ip: req.ip, userAgent: typeof ua === 'string' ? ua : '' });
      if (res.ok) {
        reply.header('Set-Cookie', sessionCookie(res.id, maxAgeSec));
        return reply.code(204).send();
      }
      if (res.reason === 'locked') {
        const minutes = Math.ceil(res.retryAfterSec / 60);
        const unit = minutes === 1 ? 'minute' : 'minutes';
        reply.header('Retry-After', String(res.retryAfterSec));
        return reply.code(429).send({ error: `Too many failed sign-ins. Try again in ${minutes} ${unit}.`, retryAfterSec: res.retryAfterSec });
      }
      return reply.code(401).send({ error: LOGIN_FAILED });
    });

    app.post('/auth/logout', async (req, reply) => {
      const id = readCookie(req.headers.cookie, SESSION_COOKIE);
      // Unknown or malformed ids are a no-op; a failed write throws (500) and leaves the cookie in place.
      if (id !== null) auth.logout(id);
      reply.header('Set-Cookie', sessionCookie('', 0));
      return reply.code(204).send();
    });
  } else {
    app.get('/auth/mode', async () => ({ mode: 'token' }));

    app.get('/auth', async (req, reply) => {
      const t = (req.query as { token?: unknown }).token;
      if (typeof t !== 'string' || !safeEqual(t, token)) return reply.code(401).send({ error: 'invalid token' });
      reply.header('Set-Cookie', `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/`);
      return reply.redirect('/', 302);
    });
  }

  // Every API route lives inside this encapsulated plugin, so the auth hook is
  // attached to the routes themselves rather than matched against the raw URL.
  app.register(async (api) => {
    api.addHook('onRequest', async (req, reply) => {
      if (!isAuthorized(req, reply)) return reply.code(401).send({ error: 'unauthorized' });
    });

    api.get('/api/events', (req, reply) => {
      let key: string | undefined;
      if (remote) {
        // Defence in depth: re-check the session just before the stream is registered.
        const res = checkSession(req, reply, remote);
        if (!res.ok || res.key !== requestKeys.get(req)) {
          reply.code(401).send({ error: 'unauthorized' });
          return;
        }
        key = res.key;
      }
      reply.hijack();
      const raw = reply.raw;
      const setCookie = reply.getHeader('set-cookie');
      raw.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive',
        // A session cookie re-issued by the auth check; hijacking bypasses Fastify's own headers.
        ...(setCookie !== undefined ? { 'Set-Cookie': setCookie } : {}),
      });
      raw.write(': connected\n\n');
      sseClients.add(raw);
      const unsubscribe = bus.subscribe((e) => {
        raw.write(`data: ${JSON.stringify(e)}\n\n`);
      });
      const sessionId = remote ? readCookie(req.headers.cookie, SESSION_COOKIE) : null;
      const heartbeat = setInterval(() => {
        if (remote) {
          // An expired session must not keep its stream; end it like a revocation does.
          let valid = false;
          try {
            valid = remote.auth.peek(sessionId);
          } catch (e) {
            req.log.error(e);
          }
          if (!valid) {
            cleanup();
            raw.end(REVOKED_EVENT);
            return;
          }
        }
        raw.write(': ping\n\n');
      }, deps.heartbeatMs ?? 25_000);
      heartbeat.unref();
      const cleanup = () => {
        clearInterval(heartbeat);
        unsubscribe();
        sseClients.delete(raw);
        streamKeys.delete(raw);
      };
      if (key !== undefined) streamKeys.set(raw, { key, close: cleanup });
      raw.on('error', cleanup);
      req.raw.on('close', cleanup);
    });

    api.get('/api/sessions', async () => listSessions(store, activity, sessionMeta, projects));

    api.get('/api/activity', async () => activity.list());

    registerUiSettingsRoutes(api, { settings: uiSettings, bus });
    registerNodeStatusRoutes(api, () => deps.nodeWatch?.status() ?? { moved: false, startsAtLogin: false });

    api.get('/api/units', async (req, reply) => {
      const session = (req.query as { session?: unknown }).session;
      if (typeof session !== 'string' || !session) return reply.code(400).send({ error: 'session query required' });
      return store.listBySession(session);
    });

    api.get('/api/units/:id', async (req, reply) => {
      const { id } = req.params as { id: string };
      try {
        const unit = store.get(id);
        if (!unit) return reply.code(404).send({ error: 'not found' });
        return unit;
      } catch (e) {
        req.log.error(e);
        return reply.code(500).send({ error: 'unit unreadable' });
      }
    });

    const config = deps.config ?? readConfig();
    // Hooks come only from local agents.
    if (!remote) {
      registerHookRoutes(api, { store, bus, config, forks: deps.forks ?? deps.engine, activity, projects, scanFiles: deps.scanFiles, queue: deps.queue });
    }
    // Both entries read the same config, so they share one file preview mode.
    const filePreview = resolveFilePreviewMode(config.filePreview).mode;
    if (deps.engine) registerUnitRoutes(api, { engine: deps.engine, store, bus, filePreview });
  });

  // Public like the built UI: it holds no data (see svg-frame.ts).
  registerSvgFrameRoute(app);

  // The built UI is public (it holds no data); every /api call still needs the token.
  const webRoot = deps.webRoot ?? DEFAULT_WEB_ROOT;
  if (fs.existsSync(path.join(webRoot, 'index.html'))) {
    app.register(fastifyStatic, {
      root: webRoot,
      index: 'index.html',
      // Defence in depth: the page may only load from this server (plus data: images).
      setHeaders: (reply) => {
        reply.header('Content-Security-Policy', WEB_CSP);
      },
    });
  }

  app.addHook('onClose', async () => {
    // The local entry closes its tracker as it always has; the external entry closes only one it created,
    // because an injected tracker is shared with the local entry.
    if (ownsActivity || !remote) activity.close();
    stopRevocations?.();
    for (const s of sseClients) s.destroy();
  });
  return app;
}
