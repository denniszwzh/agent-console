import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { AgentKind, Config, ReviewUnit, Source } from '../../shared/types.js';
import { isSafeId } from '../../shared/ids.js';
import { splitBlocks } from '../../shared/blocks.js';
import { findChangedFilesClaude } from '../transcript.js';
import { findChangedFilesCodex } from '../rollout.js';
import { takeSnapshot } from '../snapshot.js';
import type { EventBus } from '../events.js';
import type { UnitStore } from '../store.js';
import type { ForkRegistry } from '../app.js';
import type { ProjectResolver } from '../project.js';
import { pathKey } from '../paths.js';
import { acceptableTranscriptPath, type ActivityTracker } from '../activity.js';
import { MAX_SCAN_FILES, scanTurnFiles, type TurnScan } from '../turn-files.js';
import { promptsInWindow, readUserPrompts } from '../turn-prompts.js';
import { promptsBetween, readTurnSpans, windowStart } from '../turn-bounds.js';
import { SessionQueue } from '../session-queue.js';
import { announceSuperseded, supersedeOpenUnits } from '../supersede.js';

export type TurnScanner = (cwd: string, sinceMs: number) => Promise<TurnScan | null>;

/** Same-file key for a path as recorded by the agent or found by the scan (junctions/subst resolved). */
function fileKey(p: string, cwd: string): string {
  const abs = path.resolve(cwd, p);
  try {
    return pathKey(fs.realpathSync.native(abs));
  } catch {
    return pathKey(abs);
  }
}

/** Shown relative to the session folder when inside it (like most agent-recorded paths). */
function displayPath(abs: string, cwd: string): string {
  const rel = path.relative(cwd, abs);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : abs;
}

interface StopBody {
  session_id?: unknown;
  transcript_path?: unknown;
  cwd?: unknown;
  last_assistant_message?: unknown;
}

export function registerHookRoutes(
  app: FastifyInstance,
  deps: {
    store: UnitStore;
    bus: EventBus;
    config: Config;
    forks?: ForkRegistry;
    activity?: ActivityTracker;
    /** Remembers the repository of the worktree a session works in, for when that folder is deleted. */
    projects?: ProjectResolver;
    /** End-of-turn scan for files the agent wrote outside its edit tools; defaults to scanTurnFiles. */
    scanFiles?: TurnScanner;
    /** Per-session job queue shared with other writers of units; defaults to a private one. */
    queue?: SessionQueue;
  },
): void {
  const { store, bus, config, forks, activity, projects } = deps;
  const scanFiles = deps.scanFiles ?? scanTurnFiles;

  // Stops of one session are ingested in arrival order: the scan is awaited, and a slow Stop must
  // not save its unit after (and stale) the unit of a later turn.
  const queue = deps.queue ?? new SessionQueue();
  const inOrder = <T>(sessionId: string, fn: () => Promise<T>): Promise<T> => queue.run(sessionId, fn);

  /**
   * Adds the prompts that led to a reply, read from the agent's transcript; leaves it unset when unreadable. The
   * previous reply bounds them, taken when this runs: startup recovery may have added units before this one since
   * the Stop arrived. So does the end of the transcript's turn before this one, when a missed Stop left that turn
   * without a unit (read only when more than one prompt is in the window).
   */
  const fillPrompts = async (agent: AgentKind, unitId: string, transcriptPath: string) => {
    const all = await readUserPrompts(agent, transcriptPath);
    if (all === null) return;
    const first = store.get(unitId);
    if (!first || first.prompts !== undefined) return;
    const several = promptsBetween(all, store.createdAtBefore(first.sessionId, first.createdAt, unitId), first.createdAt).length > 1;
    const spans = several ? await readTurnSpans(agent, transcriptPath, first.sessionId) : null;
    // Synchronous from here: thread runs save the same unit, and their changes must not be lost.
    const unit = store.get(unitId);
    if (!unit || unit.prompts !== undefined) return;
    const previous = store.createdAtBefore(unit.sessionId, unit.createdAt, unitId);
    const after = windowStart(all, previous, unit.createdAt, spans);
    const { prompts, omitted } = promptsInWindow(all, after, unit.createdAt);
    unit.prompts = prompts;
    if (omitted > 0) unit.promptsOmitted = omitted;
    store.save(unit);
    bus.emit({ type: 'unit.updated', unitId, sessionId: unit.sessionId });
  };

  /**
   * Shared Stop ingestion: validates the body, snapshots changed files (the agent's own edit records,
   * plus the end-of-turn scan when the turn's start is known), stales earlier open units.
   */
  const ingestStop = async (
    agent: AgentKind,
    findFiles: (transcriptPath: string, sessionId: string) => string[],
    body: StopBody,
    reply: FastifyReply,
  ) => {
    const sessionId = body.session_id;
    const cwd = body.cwd;
    if (typeof sessionId !== 'string' || !sessionId || typeof cwd !== 'string' || !cwd) {
      return reply.code(400).send({ error: 'session_id and cwd are required' });
    }
    if (!isSafeId(sessionId)) return reply.code(400).send({ error: 'invalid session_id' });
    if (forks?.isForkSession(sessionId)) return { ignored: true };
    projects?.refresh(cwd);

    const transcriptPath = typeof body.transcript_path === 'string' ? body.transcript_path : '';
    const message = typeof body.last_assistant_message === 'string' ? body.last_assistant_message : '';
    // Taken on arrival: the turn this Stop ends, and its time, must not drift while the scan runs.
    const createdAt = new Date().toISOString();
    const since = activity?.startedAt(sessionId);

    return inOrder(sessionId, async () => {
      const replySource: Source = {
        id: randomUUID(),
        kind: 'reply',
        content: message,
        blocks: splitBlocks(message, 'markdown'),
      };
      const files = transcriptPath ? findFiles(transcriptPath, sessionId).map((p) => takeSnapshot(p, cwd)) : [];
      // The scan needs the turn's start, which only the prompt hook records.
      const scan = since === undefined ? null : await scanFiles(cwd, since);
      let scanNotice: ReviewUnit['scanNotice'];
      if (scan) {
        const known = new Set(files.map((f) => fileKey(f.path ?? '', cwd)));
        // Hits are newest first, so the cap keeps the most recent changes.
        const fresh = scan.hits.filter((h) => !known.has(fileKey(h.path, cwd)));
        const added = fresh.slice(0, MAX_SCAN_FILES).sort((a, b) => a.path.localeCompare(b.path));
        for (const h of added) files.push({ ...takeSnapshot(displayPath(h.path, cwd), cwd), detectedBy: scan.method });
        const omitted = fresh.length - added.length;
        if (omitted > 0 || scan.incomplete) scanNotice = { omitted, incomplete: scan.incomplete };
      }

      const unit: ReviewUnit = {
        id: randomUUID(),
        agent,
        sessionId,
        cwd,
        createdAt,
        reply: replySource,
        files,
        threads: [],
        status: 'open',
        warnings: [],
        ...(scanNotice ? { scanNotice } : {}),
        ...(acceptableTranscriptPath(transcriptPath) ? { transcriptPath } : {}),
      };

      // Supersede earlier open units of this session before the new one exists.
      // Answers stay readable as they were; only unsent and unfinished threads end.
      const staled = supersedeOpenUnits(store, sessionId);
      store.save(unit);
      // Only the turn this Stop ends: a prompt sent while the scan ran has started a newer one.
      if (activity && activity.startedAt(sessionId) === since) activity.end(sessionId);

      announceSuperseded(staled, bus, forks);
      bus.emit({ type: 'unit.created', unitId: unit.id, sessionId });
      // Reading the transcript can take a while: the reply is already shown, and the hook is not kept waiting.
      if (unit.transcriptPath) {
        const file = unit.transcriptPath;
        inOrder(sessionId, () => fillPrompts(agent, unit.id, file)).catch((e: unknown) =>
          console.warn(`[hooks] could not read prompts for ${unit.id}: ${(e as Error).message}`),
        );
      }
      return { unitId: unit.id };
    });
  };

  app.post('/api/hooks/claude/stop', async (req, reply) =>
    ingestStop('claude', findChangedFilesClaude, (req.body ?? {}) as StopBody, reply),
  );

  app.post('/api/hooks/codex/stop', async (req, reply) =>
    ingestStop('codex', (rollout) => findChangedFilesCodex(rollout), (req.body ?? {}) as StopBody, reply),
  );

  // Called by the UserPromptSubmit hook on every prompt: says whether to block it (hardGate), and,
  // unless the prompt is blocked, marks the session as working on a turn until its Stop arrives.
  // Codex prompts are never blocked; these two hooks only drive the "responding" status.
  app.post('/api/hooks/codex/prompt', async (req, reply) => {
    const body = (req.body ?? {}) as { session_id?: unknown; cwd?: unknown; transcript_path?: unknown; prompt?: unknown; turn_id?: unknown };
    const sessionId = body.session_id;
    if (!isSafeId(sessionId)) return reply.code(400).send({ error: 'invalid session_id' });
    if (forks?.isForkSession(sessionId)) return { ignored: true };
    if (typeof body.cwd === 'string') projects?.refresh(body.cwd);
    activity?.start({
      sessionId,
      agent: 'codex',
      cwd: typeof body.cwd === 'string' ? body.cwd : undefined,
      transcriptPath: typeof body.transcript_path === 'string' ? body.transcript_path : undefined,
      prompt: typeof body.prompt === 'string' ? body.prompt : undefined,
      turnId: typeof body.turn_id === 'string' ? body.turn_id : undefined,
    });
    return { ok: true };
  });

  app.post('/api/hooks/codex/interrupt', async (req, reply) => {
    const body = (req.body ?? {}) as { session_id?: unknown; turn_id?: unknown };
    const sessionId = body.session_id;
    if (!isSafeId(sessionId)) return reply.code(400).send({ error: 'invalid session_id' });
    activity?.end(sessionId, typeof body.turn_id === 'string' ? body.turn_id : undefined);
    return { ok: true };
  });

  app.get('/api/hooks/claude/prompt', async (req, reply) => {
    const q = req.query as { session?: unknown; cwd?: unknown; transcript?: unknown; prompt?: unknown };
    const session = q.session;
    if (typeof session !== 'string' || !session) return reply.code(400).send({ error: 'session query required' });
    const startTurn = () => {
      if (!activity || !isSafeId(session) || forks?.isForkSession(session)) return;
      if (typeof q.cwd === 'string') projects?.refresh(q.cwd);
      activity.start({
        sessionId: session,
        agent: 'claude',
        cwd: typeof q.cwd === 'string' ? q.cwd : undefined,
        transcriptPath: typeof q.transcript === 'string' ? q.transcript : undefined,
        prompt: typeof q.prompt === 'string' ? q.prompt : undefined,
      });
    };

    if (config.hardGate) {
      const latestOpen = store
        .listBySession(session)
        .filter((u) => u.status === 'open')
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      const n = latestOpen ? latestOpen.threads.filter((t) => t.status === 'answering').length : 0;
      if (n > 0) {
        return {
          action: 'block',
          reason: `Agent Console: ${n} review thread(s) still being answered. Wait for them before continuing.`,
        };
      }
    }
    startTurn();
    return { action: 'none' };
  });
}
