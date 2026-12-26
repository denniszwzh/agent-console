import { randomUUID } from 'node:crypto';
import type { AgentAdapter, AgentEvent } from '../agents/adapter.js';
import { splitBlocks } from '../shared/blocks.js';
import { canAskUnder, canContinueThread, forksFromThread } from '../shared/continuation.js';
import type { AgentKind, Anchor, Message, ReviewUnit, Thread } from '../shared/types.js';
import type { EventBus } from './events.js';
import { changedPaths, defaultGitStatus, defaultStat, fingerprint, type Fingerprints, type GitStatusProbe, type StatFn } from './postcheck.js';
import { isGone } from './project.js';
import { afterInterruptPrompt, afterStopPrompt, FOLDER_GONE_NOTE, folderGonePrompt, questionPrompt } from './prompts.js';
import type { UnitStore } from './store.js';

export class ConflictError extends Error {}

/** The file is already part of the review; carries the id of the existing tab. */
export class DuplicateFileError extends ConflictError {
  constructor(readonly fileId: string) {
    super('file is already part of this review');
  }
}
export class NotFoundError extends Error {}
export class ValidationError extends Error {}

export interface ThreadEngineOptions {
  /** Post-check probe seam; defaults to real git (`rev-parse --show-toplevel` + `status --porcelain -z`). */
  gitStatus?: GitStatusProbe;
  /** Stat seam for change fingerprints; returns null when the file is missing. */
  statPath?: StatFn;
  /** Upper bound for one fork run; defaults to 10 minutes. */
  runTimeoutMs?: number;
  /** Where to run when a turn's folder was a worktree that is gone (ProjectResolver.repoOfDeletedWorktree). */
  repoOfDeletedWorktree?: (cwd: string) => string | null | undefined;
}

interface RunFolder {
  cwd: string;
  folderGone?: boolean;
}

/** One run of a thread; gets the run's number. */
type Job = (run: number) => Promise<void>;

const DEFAULT_RUN_TIMEOUT_MS = 600_000;
/** Abort reasons for a fork run. */
const TIMEOUT = Symbol('timeout');
const EXPIRED = Symbol('expired');
const STOPPED = Symbol('stopped');

function formatMinutes(ms: number): string {
  return String(Number((ms / 60_000).toFixed(2)));
}

export class ThreadEngine {
  private forkSessions = new Set<string>();
  private threadUnit = new Map<string, string>();
  private concurrency: number;
  private active = 0;
  private waiting: (() => void)[] = [];
  private inflight = new Set<Promise<void>>();
  /** threadId -> abort controller of its in-flight run. */
  private runs = new Map<string, AbortController>();
  /**
   * threadId -> number of its latest run. A queued or unwinding run whose number is no longer the latest (the
   * thread was stopped, then maybe sent again) must not start, write to the thread, or judge how it ended.
   */
  private runSeq = new Map<string, number>();
  private runTimeoutMs: number;

  constructor(
    private store: UnitStore,
    private bus: EventBus,
    private adapters: Partial<Record<AgentKind, AgentAdapter>>,
    concurrency: number,
    private opts: ThreadEngineOptions = {},
  ) {
    this.concurrency =
      typeof concurrency === 'number' && Number.isFinite(concurrency) ? Math.max(1, Math.floor(concurrency)) : 3;
    const t = opts.runTimeoutMs;
    this.runTimeoutMs = typeof t === 'number' && Number.isFinite(t) && t > 0 ? t : DEFAULT_RUN_TIMEOUT_MS;
    // From the store's index: only units with a cut-off run are read.
    for (const entry of store.threadIndex()) {
      for (const id of entry.threadIds) this.threadUnit.set(id, entry.unitId);
      for (const sid of entry.forkSessionIds) this.forkSessions.add(sid);
      if (!entry.interrupted) continue;
      const u = store.readForList(entry.unitId);
      if (!u) continue;
      let dirty = false;
      for (const t of u.threads) {
        // Runs do not survive a restart; unstick threads that were mid-run, on expired turns too.
        if (t.status === 'answering') {
          t.status = 'error';
          t.error = 'Interrupted by server restart';
          dirty = true;
        }
      }
      if (dirty) this.persist(u);
    }
  }

  isForkSession(sessionId: string): boolean {
    return this.forkSessions.has(sessionId);
  }

  /**
   * Aborts the in-flight runs of threads that expired with their turn. A thread still answering in its own fork
   * session is not among them and keeps running.
   */
  abortThreadRuns(threadIds: string[]): void {
    for (const id of threadIds) this.runs.get(id)?.abort(EXPIRED);
  }

  /** Resolves once every queued or running branch has finished. */
  async whenIdle(): Promise<void> {
    while (this.inflight.size) await Promise.all([...this.inflight]);
  }

  getThread(threadId: string): Thread {
    return this.locate(threadId).thread;
  }

  // ---- actions -------------------------------------------------------------

  /**
   * Creates an unsent thread; `ask` sends it at once. On an expired turn only a child under an answer of a thread
   * with its own session can be made: it forks from that session, never from the main one.
   */
  addDraft(unitId: string, anchor: Anchor, question: string, parentThreadId?: string): Thread {
    const unit = this.loadUnit(unitId);
    if (!parentThreadId) this.assertOpen(unit);
    let forkFrom = unit.sessionId;
    if (parentThreadId) {
      const parent = unit.threads.find((t) => t.id === parentThreadId);
      if (!parent) throw new NotFoundError('parent thread not found');
      if (!canAskUnder(unit, parent)) this.assertOpen(unit);
      if (!parent.sessionId) throw new ConflictError('parent thread has no session yet');
      if (unit.status !== 'open' && !this.isAnswerOf(parent, anchor)) this.assertOpen(unit);
      forkFrom = parent.sessionId;
    }
    const thread: Thread = {
      id: randomUUID(),
      unitId,
      parentThreadId: parentThreadId ?? null,
      anchor,
      forkFromSessionId: forkFrom,
      sessionId: null,
      status: 'draft',
      messages: [this.userMessage(question)],
    };
    unit.threads.push(thread);
    this.threadUnit.set(thread.id, unitId);
    this.persist(unit);
    return thread;
  }

  /**
   * Deletes an unsent thread, or a stopped one that no other thread hangs from. On an expired turn only a child
   * draft made after it expired can go: nothing else expires it.
   */
  deleteThread(threadId: string): void {
    const { unit, thread } = this.locate(threadId);
    if (!(thread.status === 'draft' && forksFromThread(unit, thread))) this.assertOpen(unit);
    if (thread.status !== 'draft' && thread.status !== 'stopped') {
      throw new ConflictError('only unsent or stopped threads can be deleted');
    }
    if (unit.threads.some((t) => t.parentThreadId === threadId)) throw new ConflictError('other threads hang from this thread');
    unit.threads = unit.threads.filter((t) => t.id !== threadId);
    this.threadUnit.delete(threadId);
    this.persist(unit);
  }

  /** Creates a thread and sends it at once: its fork starts answering right away. */
  ask(unitId: string, anchor: Anchor, question: string, parentThreadId?: string): Thread {
    if (parentThreadId) this.assertParentIdle(this.loadUnit(unitId), parentThreadId);
    const thread = this.addDraft(unitId, anchor, question, parentThreadId);
    this.sendThread(thread.id);
    return this.getThread(thread.id);
  }

  /** Sends one unsent thread (a draft left from before questions were sent at once). */
  sendThread(threadId: string): void {
    const { unit, thread } = this.locate(threadId);
    this.assertContinuable(unit, thread);
    if (thread.status !== 'draft') throw new ConflictError('only unsent threads can be sent');
    if (thread.parentThreadId) this.assertParentIdle(unit, thread.parentThreadId);
    thread.status = 'answering';
    this.persist(unit);
    const prompt = questionPrompt(thread.anchor, this.sourceLabel(unit, thread.anchor), thread.messages[0].content);
    this.enqueue(threadId, (run) => this.runAnswer(threadId, run, prompt, true));
  }

  /** Resumes the thread's own fork session, also once its turn expired. */
  followUp(threadId: string, text: string): void {
    const { unit, thread } = this.locate(threadId);
    this.assertContinuable(unit, thread);
    if (!thread.sessionId) throw new ConflictError('thread has no session yet');
    if (thread.status === 'draft' || thread.status === 'answering') throw new ConflictError('thread is busy');
    const prompt =
      thread.status === 'stopped' ? afterStopPrompt(text) : thread.status === 'expired' ? afterInterruptPrompt(text) : text;
    thread.messages.push(this.userMessage(text));
    thread.status = 'answering';
    delete thread.error;
    this.persist(unit);
    this.enqueue(threadId, (run) => this.runAnswer(threadId, run, prompt, false));
  }

  retry(threadId: string): void {
    const { unit, thread } = this.locate(threadId);
    this.assertContinuable(unit, thread);
    if (thread.status !== 'error' && thread.status !== 'stopped') {
      throw new ConflictError('only failed or stopped threads can be retried');
    }
    const users = thread.messages.filter((m) => m.role === 'user');
    const last = users[users.length - 1];
    if (!last) throw new ConflictError('thread has no user message');
    const prompt =
      users.length === 1 ? questionPrompt(thread.anchor, this.sourceLabel(unit, thread.anchor), last.content) : last.content;
    const fork = !thread.sessionId;
    thread.status = 'answering';
    delete thread.error;
    this.persist(unit);
    this.enqueue(threadId, (run) => this.runAnswer(threadId, run, prompt, fork));
  }

  /**
   * Stops an answering thread at once: its CLI is killed (or its queued run dropped) and whatever answer arrived
   * so far is kept. The thread can then be followed up, retried or deleted.
   */
  stop(threadId: string): Thread {
    const { unit, thread } = this.locate(threadId);
    this.assertContinuable(unit, thread);
    if (thread.status !== 'answering') throw new ConflictError('only an answering thread can be stopped');
    thread.status = 'stopped';
    delete thread.error;
    this.persist(unit);
    // Retires the current run, whether it is running (aborted below) or still waiting for a slot.
    this.nextRun(threadId);
    this.runs.get(threadId)?.abort(STOPPED);
    return thread;
  }

  // ---- internals -----------------------------------------------------------

  /** Forking a parent's session while it is still writing would branch from a half-written turn. */
  private assertParentIdle(unit: ReviewUnit, parentThreadId: string): void {
    if (unit.threads.find((t) => t.id === parentThreadId)?.status === 'answering') throw new ConflictError('parent thread is busy');
  }

  private userMessage(content: string): Message {
    return { id: randomUUID(), role: 'user', content, createdAt: new Date().toISOString() };
  }

  private sourceLabel(unit: ReviewUnit, anchor: Anchor): string {
    if (anchor.sourceId === unit.reply.id) return 'agent reply';
    if (anchor.sourceId.startsWith('msg:')) return 'earlier answer in this review thread';
    const file = unit.files.find((f) => f.id === anchor.sourceId);
    if (file) return `file ${file.path ?? ''}`;
    return 'agent reply';
  }

  private loadUnit(unitId: string): ReviewUnit {
    const unit = this.store.get(unitId);
    if (!unit) throw new NotFoundError('unit not found');
    return unit;
  }

  private assertOpen(unit: ReviewUnit): void {
    if (unit.status !== 'open') throw new ConflictError(`unit is ${unit.status}`);
  }

  /** An expired turn's thread can only go on in its own session, or in a fork of another thread's. */
  private assertContinuable(unit: ReviewUnit, thread: Thread): void {
    if (!canContinueThread(unit, thread)) this.assertOpen(unit);
  }

  /** The anchor lies in one of the thread's answers. */
  private isAnswerOf(thread: Thread, anchor: Anchor): boolean {
    return thread.messages.some((m) => m.role === 'assistant' && anchor.sourceId === `msg:${m.id}`);
  }

  private locate(threadId: string): { unit: ReviewUnit; thread: Thread } {
    const unitId = this.threadUnit.get(threadId);
    if (!unitId) throw new NotFoundError('thread not found');
    const unit = this.loadUnit(unitId);
    const thread = unit.threads.find((t) => t.id === threadId);
    if (!thread) throw new NotFoundError('thread not found');
    return { unit, thread };
  }

  private persist(unit: ReviewUnit): void {
    this.store.save(unit);
    this.bus.emit({ type: 'unit.updated', unitId: unit.id, sessionId: unit.sessionId });
  }

  /** Load-modify-save of one thread; silently ignored if it has vanished. */
  private mutate(threadId: string, fn: (t: Thread, u: ReviewUnit) => void): void {
    const unitId = this.threadUnit.get(threadId);
    if (!unitId) return;
    const unit = this.store.get(unitId);
    const thread = unit?.threads.find((t) => t.id === threadId);
    if (!unit || !thread) return;
    fn(thread, unit);
    this.persist(unit);
  }

  private nextRun(threadId: string): number {
    const run = (this.runSeq.get(threadId) ?? 0) + 1;
    this.runSeq.set(threadId, run);
    return run;
  }

  private isCurrentRun(threadId: string, run: number): boolean {
    return this.runSeq.get(threadId) === run;
  }

  private enqueue(threadId: string, job: Job): Promise<void> {
    const run = this.nextRun(threadId);
    const p: Promise<void> = this.withSlot(() => job(run))
      .catch((e) => {
        if (this.isCurrentRun(threadId, run)) this.fail(threadId, (e as Error).message);
      })
      .catch((e) => console.error(`[threads] run bookkeeping failed for ${threadId}: ${(e as Error).message}`))
      .finally(() => this.inflight.delete(p));
    this.inflight.add(p);
    return p;
  }

  private async withSlot(job: () => Promise<void>): Promise<void> {
    if (this.active >= this.concurrency) await new Promise<void>((r) => this.waiting.push(r));
    else this.active++;
    try {
      await job();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.active--;
    }
  }

  /** Status-changing mutation of a running thread; skipped once it was stopped or expired. */
  private mutateStatus(threadId: string, fn: (t: Thread, u: ReviewUnit) => void): void {
    this.mutate(threadId, (t, u) => {
      if (t.status !== 'answering') return;
      fn(t, u);
    });
  }

  private fail(threadId: string, message: string): void {
    this.mutateStatus(threadId, (t) => {
      t.status = 'error';
      t.error = message;
    });
  }

  /**
   * The folder a run starts in: the turn's own, or the main repository of a worktree that is gone. Starting an agent in
   * a missing folder fails with the same ENOENT as a missing program.
   */
  private runFolder(cwd: string): RunFolder {
    const instead = this.opts.repoOfDeletedWorktree?.(cwd);
    if (instead) return { cwd: instead, folderGone: true };
    if (instead === null || isGone(cwd)) throw new Error(`The folder of this conversation no longer exists: ${cwd}`);
    return { cwd };
  }

  /** Runs the adapter bracketed by git-status checks, feeding events to the handler. */
  private async runAgent(
    threadId: string,
    run: number,
    prompt: string,
    fork: boolean,
    { cwd, folderGone }: RunFolder,
    onEvent: (e: AgentEvent) => void,
  ): Promise<void> {
    const { unit, thread } = this.locate(threadId);
    // The thread may have expired or been stopped while this job waited for a slot.
    if (thread.status !== 'answering' || !this.isCurrentRun(threadId, run)) return;
    // Once the turn expired, the main session holds later turns: only a thread's own session may be resumed or forked.
    if (fork && !canContinueThread(unit, thread)) throw new Error('The turn expired before this question got its own session');
    const adapter = this.adapters[unit.agent];
    if (!adapter) throw new Error(`No adapter for agent '${unit.agent}' yet`);
    const parentSessionId = fork ? thread.forkFromSessionId : (thread.sessionId as string);
    const sent = folderGone ? folderGonePrompt(prompt) : prompt;
    const ctl = new AbortController();
    this.runs.set(threadId, ctl);
    const timer = setTimeout(() => ctl.abort(TIMEOUT), this.runTimeoutMs);
    // Settles only on abort, so a hung adapter (one that ignores its signal) cannot hold the slot.
    const aborted = new Promise<never>((_, reject) => {
      ctl.signal.addEventListener('abort', () => reject(ctl.signal.reason), { once: true });
    });
    aborted.catch(() => {});
    const before = await this.snapshot(cwd);
    try {
      const it = adapter.run({ parentSessionId, fork, prompt: sent, cwd, folderGone }, ctl.signal)[Symbol.asyncIterator]();
      try {
        for (;;) {
          const next = it.next();
          next.catch(() => {});
          const r = await Promise.race([next, aborted]);
          // An event that was already waiting when the run was aborted must not land after the abort.
          if (ctl.signal.aborted) throw ctl.signal.reason;
          if (r.done) break;
          onEvent(r.value);
        }
      } catch (e) {
        if (!ctl.signal.aborted) throw e;
        // Do not wait for the generator: a hung one would never finish its cleanup.
        it.return?.(undefined)?.catch(() => {});
        if (ctl.signal.reason === TIMEOUT) throw new Error(`Timed out after ${formatMinutes(this.runTimeoutMs)} min`);
      }
    } finally {
      clearTimeout(timer);
      if (this.runs.get(threadId) === ctl) this.runs.delete(threadId);
      const after = await this.snapshot(cwd);
      if (before !== null && after !== null) {
        const paths = changedPaths(before, after);
        if (paths.length) {
          this.mutate(threadId, (_t, u) => {
            u.warnings.push({ at: new Date().toISOString(), threadId, paths });
          });
        }
      }
    }
  }

  private async snapshot(cwd: string): Promise<Fingerprints | null> {
    try {
      const probe = await (this.opts.gitStatus ?? defaultGitStatus)(cwd);
      return probe === null ? null : fingerprint(probe, this.opts.statPath ?? defaultStat);
    } catch {
      return null;
    }
  }

  private async runAnswer(threadId: string, run: number, prompt: string, fork: boolean): Promise<void> {
    const texts: string[] = [];
    let messageId: string | null = null;
    let finished = false;
    const { unit, thread } = this.locate(threadId);
    const folder = this.runFolder(unit.cwd);
    const addNote = folder.folderGone && !thread.messages.some((m) => m.role === 'assistant' && m.content.startsWith(FOLDER_GONE_NOTE));
    const setContent = (text: string) => {
      const content = addNote ? `${FOLDER_GONE_NOTE}\n\n${text}` : text;
      this.mutate(threadId, (t) => {
        let m = messageId ? t.messages.find((x) => x.id === messageId) : undefined;
        if (!m) {
          m = { id: randomUUID(), role: 'assistant', content: '', createdAt: new Date().toISOString() };
          messageId = m.id;
          t.messages.push(m);
        }
        m.content = content;
        m.blocks = splitBlocks(content, 'markdown');
      });
    };
    await this.runAgent(threadId, run, prompt, fork, folder, (ev) => {
      // A stopped run that is still unwinding must not write into a newer run's thread.
      if (finished || !this.isCurrentRun(threadId, run)) return;
      if (ev.type === 'session') {
        this.forkSessions.add(ev.sessionId);
        this.mutate(threadId, (t) => {
          t.sessionId = ev.sessionId;
        });
      } else if (ev.type === 'text') {
        texts.push(ev.text);
        setContent(texts.join('\n\n'));
      } else if (ev.type === 'done') {
        finished = true;
        setContent(ev.finalText);
        this.mutateStatus(threadId, (t) => {
          t.status = 'awaiting';
        });
      } else if (ev.type === 'error') {
        finished = true;
        this.fail(threadId, ev.message);
      }
    });
    if (!finished && this.isCurrentRun(threadId, run) && this.getThread(threadId).status === 'answering') {
      this.fail(threadId, 'Agent ended without a final answer');
    }
  }
}
