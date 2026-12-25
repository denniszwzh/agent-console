import { useContext, useEffect, useRef, useState } from 'react';
import { canContinueThread } from '../../shared/continuation.js';
import type { Thread } from '../../shared/types.js';
import { OpenFileLinkContext } from '../file-link-context.js';
import { THREAD_STATUS_LABELS, firstLine } from '../labels.js';
import { isPendingId } from '../pending.js';
import { fire, useReveal, useUnit } from '../unit-context.js';
import { BlockView } from './BlockView.js';
import { Composer } from './Composer.js';
import { Icon } from './Icon.js';
import { Markdown } from './Markdown.js';

interface Props {
  thread: Thread;
  /** Text of the block the thread hangs from; the quote is only repeated when it differs. */
  blockText?: string;
}

export function StatusPill({ status }: { status: Thread['status'] }) {
  return <span className={`status-pill status-${status}`}>{THREAD_STATUS_LABELS[status]}</span>;
}

export function ThreadView({ thread, blockText }: Props) {
  const { unit, readOnly, actions, imageUrl } = useUnit();
  const openFileLink = useContext(OpenFileLinkContext);
  // History (earlier turns) starts folded, except a question just asked or still answering there; the active turn
  // starts open.
  const [open, setOpen] = useState(
    readOnly ? canContinueThread(unit, thread) && (thread.status === 'answering' || thread.status === 'draft') : thread.status !== 'expired',
  );
  // Only an expand the reader just made animates; first render and notification jumps appear instantly.
  const [revealed, setRevealed] = useState(false);
  const [composing, setComposing] = useState(false);
  const composingRef = useRef(false);
  composingRef.current = composing;
  // A follow-up whose sending failed, put back in the reopened composer.
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const question = thread.messages.find((m) => m.role === 'user')?.content ?? '';
  const { status } = thread;
  const summary = firstLine(question, 80);
  // An expired turn is history, but a thread with its own fork session can still go on there (and so can a child
  // forked from another thread's session). An expired thread without a session has nothing left to do.
  const live = canContinueThread(unit, thread) && !(status === 'expired' && !thread.sessionId);

  // A notification for this thread (or one under it) was clicked: unfold so it can be shown.
  const reveal = useReveal();
  const revealSeq = reveal?.threadIds.has(thread.id) ? reveal.seq : null;
  useEffect(() => {
    if (revealSeq === null) return;
    setOpen(true);
    setRevealed(false);
  }, [revealSeq]);

  return (
    <section className={`thread status-${status}`} aria-label="Thread" data-thread-id={thread.id} data-tour={readOnly ? undefined : 'thread'}>
      <header className="thread-head">
        <button
          type="button"
          className="thread-toggle"
          aria-expanded={open}
          onClick={() => {
            const next = !open;
            setOpen(next);
            setRevealed(next);
          }}
        >
          <Icon name={open ? 'chevron-down' : 'chevron-right'} />
          <StatusPill status={status} />
          {summary && <span className="thread-summary">{summary}</span>}
          <span className="thread-count">
            {thread.messages.length} {thread.messages.length === 1 ? 'message' : 'messages'}
          </span>
        </button>
        {/* In the head, not under the answer: it stays put while the answer streams in, and works when folded. */}
        {live && status === 'answering' && (
          <button
            type="button"
            className="btn small stop-btn"
            title="Stop this answer now"
            // The question has no server id until it reaches the server; that takes a moment.
            disabled={isPendingId(thread.id)}
            onClick={() => fire(actions.stop(thread.id))}
          >
            <Icon name="stop" />
            Stop
          </button>
        )}
      </header>
      {open && (
        <div className={`thread-body${revealed ? ' thread-reveal' : ''}`}>
          {thread.anchor.quote !== blockText && <blockquote className="thread-quote">{thread.anchor.quote}</blockquote>}
          {thread.messages.map((m) =>
            m.role === 'user' ? (
              <div key={m.id} className="msg msg-user" data-message-id={m.id}>
                <span className="you-label">You</span>
                <div className="msg-user-text">{m.content}</div>
              </div>
            ) : (
              <div key={m.id} className="msg msg-assistant" data-message-id={m.id}>
                {m.blocks?.length ? (
                  m.blocks.map((b) => <BlockView key={b.id} block={b} sourceId={`msg:${m.id}`} parentThreadId={thread.id} />)
                ) : (
                  <Markdown
                    content={m.content}
                    imageUrl={(p) => imageUrl(`msg:${m.id}`, p)}
                    onFileLink={
                      openFileLink
                        ? (href, ref) => openFileLink({ unitId: unit.id, sourceId: `msg:${m.id}`, href, ref })
                        : undefined
                    }
                  />
                )}
              </div>
            ),
          )}
          {status === 'answering' && <div className="thread-busy">Answering…</div>}
          {status === 'error' && <div className="thread-error">Failed: {thread.error ?? 'unknown error'}</div>}
          {status === 'stopped' && <div className="thread-stopped">You stopped this answer.</div>}
          {live && (
            <div className="thread-actions">
              {status === 'draft' && (
                <>
                  <button type="button" className="btn primary" onClick={() => fire(actions.sendThread(thread.id))}>
                    Send
                  </button>
                  <button type="button" className="btn ghost" onClick={() => fire(actions.deleteThread(thread.id))}>
                    Delete
                  </button>
                </>
              )}
              {(status === 'error' || status === 'stopped') && (
                <button type="button" className="btn" onClick={() => fire(actions.retry(thread.id))}>
                  Retry
                </button>
              )}
              {(status === 'awaiting' || ((status === 'stopped' || status === 'expired') && thread.sessionId)) && !composing && (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setDraft(undefined);
                    setComposing(true);
                  }}
                >
                  Follow up
                </button>
              )}
              {!readOnly && status === 'stopped' && !unit.threads.some((t) => t.parentThreadId === thread.id) && (
                <button type="button" className="btn ghost" onClick={() => fire(actions.deleteThread(thread.id))}>
                  Delete
                </button>
              )}
            </div>
          )}
          {live && composing && (
            <Composer
              key={draft ?? ''}
              initialText={draft}
              placeholder="Follow up in this thread…"
              submitLabel="Send"
              onSubmit={(text) => {
                // The follow-up shows up at once; the composer comes back with it only if sending fails.
                setComposing(false);
                setDraft(undefined);
                actions.followUp(thread.id, text).catch(() => {
                  // Never overwrite another follow-up the user has started typing meanwhile.
                  if (composingRef.current) return;
                  setDraft(text);
                  setComposing(true);
                });
              }}
              onCancel={() => setComposing(false)}
            />
          )}
        </div>
      )}
    </section>
  );
}
