import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { carriedByAncestor, integrationState } from '../../shared/gate.js';
import type { ReviewUnit, Thread } from '../../shared/types.js';
import { firstLine } from '../labels.js';
import { threadsInReadingOrder } from '../thread-order.js';
import { fire, useUnit } from '../unit-context.js';
import { Callout } from './Callout.js';
import { CopyButton } from './CopyButton.js';
import { Icon } from './Icon.js';

/** One concluded thread in the read-only list shown after the conclusions were handed back. */
function ConclusionItem({ thread }: { thread: Thread }) {
  const question = thread.messages.find((m) => m.role === 'user')?.content ?? '';
  const text = thread.noConclusion || thread.conclusion === null ? null : thread.conclusion;
  return (
    <li className="conclusion-item">
      <div className="conclusion-question">
        <span>{firstLine(question, 90)}</span>
      </div>
      <div className="conclusion-text">
        <span className={text === null ? 'muted' : undefined}>{text ?? '(no conclusion)'}</span>
      </div>
    </li>
  );
}

/** What happens after submission depends on the agent. */
function DeliveryNotice({ unit }: { unit: ReviewUnit }) {
  if (unit.agent === 'claude') return <ClaudeDelivery unit={unit} />;
  return <CodexDelivery unit={unit} />;
}

/** Claude gets the bundle via the prompt hook; the file path is the fallback for /clear'ed or closed sessions. */
function ClaudeDelivery({ unit }: { unit: ReviewUnit }) {
  return (
    <div className="delivery">
      <span>
        {unit.delivered
          ? 'The conclusions were passed to the main session.'
          : 'They are added to the main session with your next message in the terminal (for example "apply the review conclusions").'}
      </span>
      {unit.conclusionsPath && (
        <>
          <span>If you ran /clear or closed the session, copy the conclusions file path and ask Claude to read and apply it:</span>
          <code>{unit.conclusionsPath}</code>
          <CopyButton text={unit.conclusionsPath} />
        </>
      )}
    </div>
  );
}

/** Codex has no prompt hook: the instruction is queued when possible and can always be copied. */
function CodexDelivery({ unit }: { unit: ReviewUnit }) {
  const instruction = unit.delivery?.instruction;
  // Submitted, but the queue attempt (up to ~10 s) has not reported back yet.
  if (!instruction) return <div className="delivery muted">Queueing in Codex…</div>;
  return (
    <div className="delivery">
      <span>{unit.delivery?.queued ? 'Queued. If the next turn does not pick it up, paste the instruction below into Codex.' : 'Paste this into Codex to apply the conclusions:'}</span>
      <code>{instruction}</code>
      <CopyButton text={instruction} />
    </div>
  );
}

/** Publishes the bar's height as --bar-h on the page root, so the notification stack can sit just above the bar. */
function useBarHeight(ref: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement;
    const write = () => root.style.setProperty('--bar-h', `${el.offsetHeight}px`);
    write();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(write);
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      root.style.removeProperty('--bar-h');
    };
  }, [ref]);
}

const CHIPS = [
  { key: 'answered', statuses: ['awaiting', 'resolved'] },
  { key: 'answering', statuses: ['answering'] },
  { key: 'draft', statuses: ['draft'] },
  { key: 'error', statuses: ['error'] },
] as const;

/** Why integrating cannot start yet (the button was pressed too early). */
function tooEarlyReason(answering: number): string {
  if (answering > 0) return `Wait for ${answering} ${answering === 1 ? 'thread' : 'threads'} still being answered.`;
  return 'Ask at least one question and wait for its answer first.';
}

/**
 * The single action of a turn under review: conclude every answered thread and hand them back.
 * `onShowThread` is called with the id of the thread a state chip leads to.
 */
export function ConclusionBar({ onShowThread }: { onShowThread?(threadId: string): void }) {
  const { unit, actions } = useUnit();
  const barRef = useRef<HTMLElement>(null);
  useBarHeight(barRef);
  const [expanded, setExpanded] = useState(false);
  const state = integrationState(unit);
  const integrating = unit.integrating === true;
  const submitted = unit.status === 'submitted';
  // Children are folded into their nearest concluded ancestor, as in the bundle.
  const concluded = unit.threads.filter((t) => t.status === 'resolved' && !carriedByAncestor(unit.threads, t));

  // Set when the button was pressed while integrating was not possible; cleared once it is.
  const [asked, setAsked] = useState(false);
  if (asked && state.canIntegrate) setAsked(false);

  const showChips = unit.status === 'open' && !integrating;
  const ordered = showChips ? threadsInReadingOrder(unit) : [];
  const chips = CHIPS.map((chip) => {
    const threads = ordered.filter((t) => (chip.statuses as readonly string[]).includes(t.status));
    return { key: chip.key, count: threads.length, first: threads[0] };
  }).filter((chip) => chip.count > 0);

  return (
    <footer ref={barRef} className="conclusion-bar">
      {submitted && expanded && (
        <ol className="conclusion-list">
          {concluded.length === 0 && <li className="muted">No conclusions.</li>}
          {concluded.map((t) => (
            <ConclusionItem key={t.id} thread={t} />
          ))}
        </ol>
      )}
      <div className="bar-row">
        {submitted ? (
          <button type="button" className="btn ghost" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
            <Icon name={expanded ? 'chevron-down' : 'chevron-right'} />
            View conclusions ({concluded.length})
          </button>
        ) : integrating ? (
          <span className="bar-status" role="status">
            Integrating conclusions… ({state.concluded}/{state.total})
          </span>
        ) : (
          <div className="bar-chips">
            {chips.map((chip) => (
              <button key={chip.key} type="button" className={`bar-chip bar-chip-${chip.key}`} onClick={() => onShowThread?.(chip.first.id)}>
                {chip.key === 'answering' && <span className="responding-dot" aria-hidden="true" />}
                {chip.count} {chip.key}
              </button>
            ))}
          </div>
        )}
        <span className="spacer" />
        {/* Mounted (empty) whenever the button is shown, so a screen reader announces the text when it is filled in. */}
        {!submitted && !integrating && (
          <span className="bar-reason" role="status">
            {asked ? tooEarlyReason(state.answering) : ''}
          </span>
        )}
        {!submitted && (
          <button
            type="button"
            className="btn primary"
            disabled={integrating}
            title="Write a one-line conclusion for each answered thread and pass them to the main session with your next message"
            onClick={() => {
              if (!state.canIntegrate) setAsked(true);
              else fire(actions.integrate());
            }}
          >
            {integrating ? 'Integrating…' : 'Integrate conclusions'}
          </button>
        )}
      </div>
      {!submitted && !integrating && unit.integrationError && (
        <Callout tone="danger" role="alert">
          Integration did not finish: {unit.integrationError}. Press Integrate conclusions again; conclusions already written are kept.
        </Callout>
      )}
      {submitted && <DeliveryNotice unit={unit} />}
    </footer>
  );
}
