import type { AgentKind } from '../shared/types.js';
import type { EventBus } from './events.js';
import type { UnitStore } from './store.js';
import { promptsInWindow, readUserPrompts, type PromptReader } from './turn-prompts.js';
import { promptsBetween, readTurnSpans, windowStart, type TurnSpanReader } from './turn-bounds.js';

export type TranscriptLocator = (agent: AgentKind, sessionId: string, knownPath?: string) => string | undefined;

/**
 * Adds the user's prompts to replies saved before prompts were recorded (or whose transcript could not
 * be read at the time). Runs in the background, one session at a time, newest replies first; each
 * transcript is read once per session.
 */
export class PromptBackfill {
  constructor(
    private readonly store: UnitStore,
    private readonly bus: EventBus,
    private readonly locate: TranscriptLocator,
    private readonly read: PromptReader = readUserPrompts,
    private readonly readSpans: TurnSpanReader = readTurnSpans,
  ) {}

  /** Fills every unit that has no prompts yet; returns how many units were updated. */
  async runOnce(): Promise<number> {
    let updated = 0;
    for (const session of this.store.listSessions()) {
      // Yield first so even skipped sessions give live requests a turn.
      await new Promise((resolve) => setImmediate(resolve));
      if (!this.store.needsPrompts(session.sessionId)) continue;
      const units = this.store.listBySession(session.sessionId);
      const file = this.locate(session.agent, session.sessionId, this.store.transcriptPathFor(session.sessionId));
      const all = file ? await this.read(session.agent, file) : [];
      // Unreadable for now (not missing): try again on the next run.
      if (all !== null) {
        // A window holding more than one prompt may reach into a turn whose Stop never arrived: its end bounds it.
        const several = units.some(
          (u, i) => u.prompts === undefined && promptsBetween(all, i === 0 ? undefined : units[i - 1].createdAt, u.createdAt).length > 1,
        );
        const spans = several && file ? await this.readSpans(session.agent, file, session.sessionId) : null;
        // Synchronous from here: thread runs save these units too, and their changes must not be lost.
        units.forEach((u, i) => {
          const fresh = this.store.get(u.id);
          if (!fresh || fresh.prompts !== undefined) return;
          const after = windowStart(all, i === 0 ? undefined : units[i - 1].createdAt, fresh.createdAt, spans);
          const { prompts, omitted } = promptsInWindow(all, after, fresh.createdAt);
          fresh.prompts = prompts;
          if (omitted > 0) fresh.promptsOmitted = omitted;
          this.store.save(fresh);
          this.bus.emit({ type: 'unit.updated', unitId: fresh.id, sessionId: fresh.sessionId });
          updated++;
        });
      }
    }
    return updated;
  }

  /** Runs once in the background; failures are logged, never thrown. */
  start(): void {
    this.runOnce().catch((e: unknown) => console.warn(`[backfill] prompt backfill stopped: ${(e as Error).message}`));
  }
}
