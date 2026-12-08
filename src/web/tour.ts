/**
 * The first-run tour: three parts, each started on its own once the part of the panel it explains is on screen.
 * Steps point at elements marked with `data-tour="<target>"`; a step whose target is missing shows centred.
 */

export type TourPartId = 'basics' | 'reading' | 'threads';

/** Every part, in the order they are played. */
export const TOUR_PARTS: readonly TourPartId[] = Object.freeze(['basics', 'reading', 'threads'] as const);

export interface TourStep {
  /** null only for the closing step of a replay. */
  part: TourPartId | null;
  /** The `data-tour` value of the element to point at; null shows the card centred. */
  target: string | null;
  /** The step points into the sidebar: the drawer must be open while it shows. */
  needsSidebar: boolean;
  title: string;
  body: string;
}

/** How long the user must leave the panel alone before a part starts on its own. */
export const TOUR_IDLE_MS = 3000;
/** How often the conditions for starting a part are checked again. */
export const TOUR_POLL_MS = 1000;

const step = (part: TourPartId, target: string | null, needsSidebar: boolean, title: string, body: string): TourStep => ({
  part,
  target,
  needsSidebar,
  title,
  body,
});

export const TOUR_STEPS: Readonly<Record<TourPartId, readonly TourStep[]>> = {
  basics: [
    step(
      'basics',
      null,
      false,
      'Welcome to Agent Console',
      'Each time Claude Code or Codex finishes a turn, its reply shows up here. Ask about any passage: the question is answered in a read-only fork, so the main conversation is never touched.',
    ),
    step(
      'basics',
      'sessions',
      true,
      'Conversations',
      'Conversations are grouped by project; one that is responding is marked. Drag a project by its handle to reorder. No conversations yet? Talk to Claude Code or Codex in the terminal and the replies appear here.',
    ),
    step('basics', 'toolbar', true, 'Filter and fold', 'Show only the conversations of the last few days, and collapse or expand every project at once.'),
    step(
      'basics',
      'sidebar-actions',
      true,
      'Settings and layout',
      'Open the settings, pin the sidebar or hide it. The theme switch is at the bottom of the sidebar.',
    ),
    step(
      'basics',
      'tour-button',
      true,
      'Replay any time',
      'Press Tour to see this again. Once you have a conversation, and later a thread, the tour explains those too.',
    ),
  ],
  reading: [
    step(
      'reading',
      'conversation-head',
      false,
      'This conversation',
      'The title, the agent and the worktree of the conversation. The keyboard button (or ?) lists the shortcuts.',
    ),
    step(
      'reading',
      'tabs',
      false,
      'Reply and files',
      'The reply stream and the files changed this turn, each in its own tab. While the turn is open, + adds another file to review.',
    ),
    step(
      'reading',
      'reply',
      false,
      'Ask about any passage',
      'Point at a paragraph and press Ask beside it, or select some text and press Ask. The question is answered in a read-only fork.',
    ),
  ],
  threads: [
    step('threads', 'thread-bar', false, 'Threads of this turn', 'Threads are counted by state; click a count to jump to the first such thread.'),
    step('threads', 'thread', false, 'A thread', 'Open a thread to read the answer and ask a follow-up; a failed one can be retried.'),
  ],
};

/**
 * The parts to start on their own: the first part not seen yet and every unseen part right after it, as long as each
 * is available. Nothing while progress is unknown (`seen` undefined) or after a skip.
 */
export function autoParts(
  seen: readonly string[] | undefined,
  skipped: boolean | undefined,
  available: (part: TourPartId) => boolean,
): TourPartId[] {
  if (seen === undefined || skipped) return [];
  const out: TourPartId[] = [];
  for (const part of TOUR_PARTS) {
    if (seen.includes(part)) continue;
    if (!available(part)) break;
    out.push(part);
  }
  return out;
}

/** The steps for the Tour button: every available part in order, then a closing step naming what comes later. */
export function replaySteps(available: (part: TourPartId) => boolean): TourStep[] {
  const parts = TOUR_PARTS.filter(available);
  const later: string[] = [];
  if (!available('reading')) later.push('Open a conversation to see how replies and questions work.');
  if (!available('threads')) later.push('Ask a question about a passage to see threads.');
  const closing: TourStep = {
    part: null,
    target: null,
    needsSidebar: false,
    title: "That's the tour",
    body: later.length > 0 ? later.join(' ') : 'Press Tour in the sidebar any time to see it again.',
  };
  return [...parts.flatMap((p) => TOUR_STEPS[p]), closing];
}

/**
 * The element marked as `target`, if any. A reply can be taller than the window, so `reply` points at its first
 * block: one paragraph and its Ask button.
 */
export function findTarget(target: string, root: ParentNode = document): Element | null {
  const el = root.querySelector(`[data-tour="${target}"]`);
  return target === 'reply' ? (el?.querySelector('.block') ?? el) : el;
}

/** Whether the target is on the page and rendered (a hidden ancestor leaves it without client rects). */
export function targetVisible(target: string, root: ParentNode = document): boolean {
  const el = findTarget(target, root);
  return el !== null && el.getClientRects().length > 0;
}
