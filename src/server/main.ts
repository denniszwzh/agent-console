import crypto from 'node:crypto';
import fs from 'node:fs';
import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { createClaudeAdapter } from '../agents/claude.js';
import { createCodexAdapter } from '../agents/codex.js';
import { ActivityTracker } from './activity.js';
import { UiSettingsStore } from './ui-settings.js';
import type { AgentKind } from '../shared/types.js';
import { buildApp, type AppDeps } from './app.js';
import { EventBus } from './events.js';
import { ensureLauncher } from './hook-launcher.js';
import { NodeWatch } from './node-status.js';
import { runStartupRecovery } from './reconcile/startup.js';
import { SessionQueue } from './session-queue.js';
import { SessionMetaService, defaultSessionMetaOptions } from './session-meta.js';
import { usePathOnlyForPrograms } from './program-lookup.js';
import { UnitStore } from './store.js';
import { ProjectResolver } from './project.js';
import { WorktreeRegistry } from './worktree-registry.js';
import { ThreadEngine } from './threads.js';
import { ensureToken, readConfigFile, writeServerInfo } from './paths.js';
import { resolveFilePreviewMode } from './readable-file.js';
import { RemoteAuth } from './remote/auth.js';
import { authFilePath } from './remote/password.js';
import { remoteUrls, resolveRemoteConfig } from './remote/config.js';
import { loadOrCreateCert, type TlsMaterial } from './remote/tls.js';

function describe(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function listenFailure(e: unknown, bindHost: string, port: number): string {
  if ((e as NodeJS.ErrnoException)?.code === 'EADDRINUSE') return `port ${port} is already in use`;
  const host = isIP(bindHost) === 6 ? `[${bindHost}]` : bindHost;
  return `cannot listen on ${host}:${port}: ${describe(e)}`;
}

/** Starts the external entry when enabled; never throws. Returns the app (for close) or null with the reason logged. */
export async function startRemote(
  deps: Omit<AppDeps, 'remote' | 'token'> & { rawConfig: unknown },
  log: (s: string) => void = console.log,
): Promise<{ app: FastifyInstance; auth: RemoteAuth } | null> {
  const off = (reason: string): null => {
    log(`Remote access is off: ${reason}`);
    return null;
  };
  const { rawConfig, ...shared } = deps;
  let auth: RemoteAuth | null = null;
  let app: FastifyInstance | null = null;
  try {
    const resolved = resolveRemoteConfig(rawConfig);
    if (resolved.status === 'disabled') return null;
    if (resolved.status === 'invalid') return off(resolved.reason);
    const config = resolved.config;
    if (config.port === deps.port) return off('remote.port must differ from port');

    auth = new RemoteAuth({ sessionDays: config.sessionDays });
    if (!auth.hasPassword()) {
      auth.close();
      if (fs.existsSync(authFilePath())) {
        return off('auth.json is unreadable or malformed; run "agent-console set-password" again');
      }
      return off('no password is set; run `agent-console set-password` first');
    }

    let tls: TlsMaterial;
    try {
      tls = await loadOrCreateCert(config);
    } catch (e) {
      auth.close();
      return off(describe(e));
    }
    log(`Remote access certificate: ${tls.certPath} (SHA-256 ${tls.fingerprint256})`);
    if (tls.regenerated) log('A new self-signed certificate was created; browsers that connect remotely must trust it again.');

    const remoteAuth = auth;
    app = buildApp({
      ...shared,
      // Never consulted by the external entry (it accepts only session cookies); random so it can match nothing.
      token: crypto.randomBytes(32).toString('hex'),
      remote: { config, auth: remoteAuth },
      https: { cert: tls.cert, key: tls.key },
    });
    app.addHook('onClose', async () => remoteAuth.close());
    try {
      await app.listen({ host: config.bindHost, port: config.port });
    } catch (e) {
      await app.close().catch(() => undefined);
      auth.close();
      return off(listenFailure(e, config.bindHost, config.port));
    }
    for (const url of remoteUrls(config)) log(`Remote access: ${url}`);
    return { app, auth };
  } catch (e) {
    // Anything unexpected still leaves the local entry running.
    await app?.close().catch(() => undefined);
    auth?.close();
    return off(describe(e));
  }
}

/** Starts the server; returns the local entry's app. */
export async function start(opts: { showToken?: boolean; startsAtLogin?: () => boolean } = {}): Promise<FastifyInstance> {
  usePathOnlyForPrograms(); // First: before anything can start another program.
  const { config, error: configError } = readConfigFile();
  if (configError) console.warn(configError);
  const preview = resolveFilePreviewMode(config.filePreview);
  if (preview.warning) console.warn(preview.warning);
  const token = ensureToken();
  const store = new UnitStore();
  const bus = new EventBus();
  const projects = new ProjectResolver(new WorktreeRegistry());
  const engine = new ThreadEngine(store, bus, { claude: createClaudeAdapter(), codex: createCodexAdapter() }, config.concurrency, {
    runTimeoutMs: config.runTimeoutMs,
    repoOfDeletedWorktree: (cwd) => projects.repoOfDeletedWorktree(cwd),
  });
  const sessionMeta = new SessionMetaService(defaultSessionMetaOptions());
  const activity = new ActivityTracker(bus);
  const uiSettings = new UiSettingsStore();
  const nodeWatch = new NodeWatch({ bus, startsAtLogin: opts.startsAtLogin });
  // Both entries share every service; only the local one serves hooks.
  const queue = new SessionQueue();
  const shared = { store, port: config.port, bus, engine, sessionMeta, activity, uiSettings, queue, projects, nodeWatch };
  const app = buildApp({ ...shared, token });
  app.addHook('onClose', async () => nodeWatch.stop());
  // Turns that end after this moment belong to the live Stop hook; earlier ones are reconcile's.
  const startedAtMs = Date.now();
  await app.listen({ host: '127.0.0.1', port: config.port });
  writeServerInfo(config.port);
  nodeWatch.start();
  // Only after listening: a second start that finds the port taken must not rewrite the running panel's launcher.
  const launcher = ensureLauncher();
  if (launcher.status === 'failed') console.warn(`Hook launcher was not updated: ${launcher.reason}`);
  else if (launcher.status === 'updated' && launcher.was && launcher.was !== launcher.node) {
    console.log(`Hook launcher now uses ${launcher.node} (was ${launcher.was})`);
  }
  // Known worktrees are remembered at every start, before any of them is deleted.
  projects.learn(store.folders());
  const locate = (agent: AgentKind, sessionId: string, known?: string) => sessionMeta.transcriptFor(agent, sessionId, known);
  // Background: turns missed while the server was down, responding state and missing prompts.
  const metaOpts = defaultSessionMetaOptions();
  void runStartupRecovery({ store, bus, queue, activity, forks: engine, locate, claudeHome: metaOpts.claudeHome, codexHome: metaOpts.codexHome, startedAtMs })
    .catch((e: unknown) => console.warn(`[startup] recovery failed: ${(e as Error).message}`))
    .then(() => projects.learn(store.folders())); // Recovered turns may have run in worktrees not known yet.
  console.log(
    opts.showToken === false
      ? `Agent Console running at http://127.0.0.1:${config.port}/ (run agent-console to open it signed in)`
      : `Agent Console running at http://127.0.0.1:${config.port}/auth?token=${token}`,
  );
  await startRemote({ ...shared, rawConfig: config.remote });
  return app;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  start().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
