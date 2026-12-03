import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Anchor, FilePreview } from '../../shared/types.js';
import type { CodexQueueRunner } from '../../agents/codex.js';
import type { EventBus } from '../events.js';
import { resolveUnitImage } from '../images.js';
import { fileLinkScope } from '../link-scope.js';
import { pathKey } from '../paths.js';
import { readFilePreview, resolveLinkedFile, resolveReadableFile } from '../readable-file.js';
import { parseFileHref } from '../../shared/file-links.js';
import { takeSnapshot } from '../snapshot.js';
import type { UnitStore } from '../store.js';
import { realOr } from '../turn-files.js';
import { ConflictError, DuplicateFileError, NotFoundError, ValidationError, type ThreadEngine } from '../threads.js';

/**
 * Answer for 'no-root': neither the session's folder nor its project root can serve as a root (the home
 * folder or above, a drive root, a network or relative path, or inside a blocked place). Worded for all
 * of these, and it names nothing about the requested path, which is never examined.
 */
const NO_ROOT_MESSAGE = "Files can't be opened for this session's folder";

function isAnchor(a: unknown): a is Anchor {
  if (!a || typeof a !== 'object') return false;
  const x = a as Record<string, unknown>;
  return (
    typeof x.sourceId === 'string' &&
    typeof x.blockId === 'string' &&
    typeof x.quote === 'string' &&
    Array.isArray(x.headingPath) &&
    typeof x.startLine === 'number' &&
    typeof x.endLine === 'number'
  );
}

export function registerUnitRoutes(
  app: FastifyInstance,
  deps: { engine: ThreadEngine; store: UnitStore; bus: EventBus; codexQueue: CodexQueueRunner },
): void {
  const { engine, store, bus } = deps;

  const handle = async (reply: FastifyReply, fn: () => unknown) => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof DuplicateFileError) return reply.code(409).send({ error: e.message, fileId: e.fileId });
      if (e instanceof ConflictError) return reply.code(409).send({ error: e.message });
      if (e instanceof NotFoundError) return reply.code(404).send({ error: e.message });
      if (e instanceof ValidationError) return reply.code(400).send({ error: e.message });
      throw e;
    }
  };

  app.post('/api/units/:id/threads', async (req, reply) =>
    handle(reply, () => {
      const { id } = req.params as { id: string };
      const body = (req.body ?? {}) as { anchor?: unknown; question?: unknown; parentThreadId?: unknown };
      if (!isAnchor(body.anchor)) throw new ValidationError('anchor is required');
      if (typeof body.question !== 'string' || !body.question.trim()) throw new ValidationError('question is required');
      if (body.parentThreadId !== undefined && typeof body.parentThreadId !== 'string') {
        throw new ValidationError('parentThreadId must be a string');
      }
      return engine.ask(id, body.anchor, body.question, body.parentThreadId);
    }),
  );

  app.delete('/api/threads/:id', async (req, reply) =>
    handle(reply, () => {
      engine.deleteDraft((req.params as { id: string }).id);
      return reply.code(204).send();
    }),
  );

  app.post('/api/threads/:id/send', async (req, reply) =>
    handle(reply, () => {
      const { id } = req.params as { id: string };
      engine.sendThread(id);
      return reply.code(202).send(engine.getThread(id));
    }),
  );

  app.post('/api/threads/:id/messages', async (req, reply) =>
    handle(reply, () => {
      const { id } = req.params as { id: string };
      const text = ((req.body ?? {}) as { text?: unknown }).text;
      if (typeof text !== 'string' || !text.trim()) throw new ValidationError('text is required');
      engine.followUp(id, text);
      return reply.code(202).send(engine.getThread(id));
    }),
  );

  app.post('/api/threads/:id/retry', async (req, reply) =>
    handle(reply, () => {
      const { id } = req.params as { id: string };
      engine.retry(id);
      return reply.code(202).send(engine.getThread(id));
    }),
  );

  app.post('/api/units/:id/files', async (req, reply) =>
    handle(reply, () => {
      const { id } = req.params as { id: string };
      const filePath = ((req.body ?? {}) as { path?: unknown }).path;
      if (typeof filePath !== 'string' || !filePath.trim()) throw new ValidationError('path is required');
      const unit = store.get(id);
      if (!unit) throw new NotFoundError('unit not found');
      if (unit.status !== 'open') throw new ConflictError(`unit is ${unit.status}`);
      const requested = filePath.trim();
      const result = resolveReadableFile(unit.cwd, unit.cwd, requested);
      if (!result.ok) {
        if (result.reason === 'no-root') return reply.code(403).send({ error: NO_ROOT_MESSAGE });
        if (result.reason === 'outside') return reply.code(403).send({ error: "This file is outside the session's folder" });
        if (result.reason === 'sensitive') return reply.code(403).send({ error: 'This file may hold secrets and is not shown' });
        if (result.reason === 'invalid') return reply.code(400).send({ error: 'Not a file path' });
        return reply.code(400).send({ error: 'file not found' });
      }
      const key = pathKey(result.file);
      const existing = unit.files.find((f) => f.path && pathKey(realOr(path.resolve(unit.cwd, f.path))) === key);
      if (existing) throw new DuplicateFileError(existing.id);
      const source = takeSnapshot(requested, unit.cwd, result.file);
      unit.files.push(source);
      store.save(unit);
      bus.emit({ type: 'unit.updated', unitId: id, sessionId: unit.sessionId });
      return source;
    }),
  );

  app.get('/api/units/:id/image', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { source, path: requested } = req.query as { source?: unknown; path?: unknown };
    const unit = store.get(id);
    const image =
      unit && typeof source === 'string' && typeof requested === 'string' ? resolveUnitImage(unit, source, requested) : null;
    if (!image) return reply.code(404).send({ error: 'not found' });
    return reply
      .header('Content-Type', image.contentType)
      .header('X-Content-Type-Options', 'nosniff')
      // Neutralises scripts in SVG if the image is ever opened directly.
      .header('Content-Security-Policy', 'sandbox')
      .header('Cache-Control', 'no-store')
      .send(fs.createReadStream(image.file));
  });

  // Residual risks accepted for this route: a hard link inside a root is not detected, and the file is
  // reopened by path between the check and the read (TOCTOU). Both need local write access.
  app.get('/api/units/:id/file', async (req, reply) => {
    reply.header('Cache-Control', 'no-store');
    const { id } = req.params as { id: string };
    const { source, href } = req.query as { source?: unknown; href?: unknown };
    const unit = store.get(id);
    const scope = unit && typeof source === 'string' ? fileLinkScope(unit, source) : null;
    if (!unit || !scope || typeof href !== 'string') return reply.code(404).send({ error: 'Not found' });
    if (!scope.hrefs.includes(href)) return reply.code(403).send({ error: 'Not a file link in this source' });
    const parsed = parseFileHref(href);
    if (!parsed) return reply.code(400).send({ error: 'Not a file path' });
    // Only the agent's own text gets the work tree fallback; a Markdown file's links follow CommonMark.
    const resolve = scope.agentText ? resolveLinkedFile : resolveReadableFile;
    const result = resolve(unit.cwd, scope.baseDir, parsed.path);
    if (!result.ok) {
      if (result.reason === 'no-root') return reply.code(403).send({ error: NO_ROOT_MESSAGE });
      if (result.reason === 'outside') return reply.code(403).send({ error: "This file is outside the session's folder" });
      if (result.reason === 'sensitive') return reply.code(403).send({ error: 'This file may hold secrets and is not shown' });
      if (result.reason === 'invalid') return reply.code(400).send({ error: 'Not a file path' });
      return reply.code(404).send({ error: 'File not found or not readable' });
    }
    const data = await readFilePreview(result.file);
    if (!data) return reply.code(404).send({ error: 'File not found or not readable' });
    const ext = path.extname(result.file).slice(1).toLowerCase();
    const preview: FilePreview = {
      path: parsed.path,
      absolutePath: result.file,
      key: pathKey(result.file),
      ...(ext ? { language: ext } : {}),
      content: data.content,
      lineCount: data.lineCount,
      ...(data.truncated ? { truncated: true } : {}),
      ...(data.binary ? { binary: true } : {}),
    };
    return preview;
  });

  app.post('/api/units/:id/integrate', async (req, reply) =>
    handle(reply, () => {
      const { id } = req.params as { id: string };
      if (!store.get(id)) throw new NotFoundError('unit not found');
      engine.integrate(id);
      return reply.code(202).send({ accepted: true });
    }),
  );
}
