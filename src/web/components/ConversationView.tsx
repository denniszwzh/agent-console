import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react';
import type { ReviewUnit, SessionActivity, SessionSummary } from '../../shared/types.js';
import { isLocalImageFile } from '../../shared/images.js';
import { api, imageUrl } from '../api.js';
import { OpenFileLinkContext } from '../file-link-context.js';
import { basename, sessionTitle } from '../labels.js';
import { latestFollowUp, threadChain, type FocusTarget } from '../notifications.js';
import { removeTab, renameTab, startHistory, step, visit, type FilePlace, type NavEntry, type NavHistory } from '../nav-history.js';
import { isMacPlatform, mouseNav, navKey, useNavInput, type NavDirection } from '../nav-input.js';
import { isPreviewId, previewLabel, usePreviewTabs, type LoadPreview, type PreviewTab } from '../preview-tabs.js';
import { narrower, readingWidthStyle, rootRemPx, wider, widthShortcut, type ReadingWidth } from '../reading-width.js';
import { anchorTop, nearBottom, topAnchor, type StreamAnchor } from '../scroll.js';
import { askedFileIds, orderTabs, sourceStats, type OrderItem } from '../tab-order.js';
import { RevealContext, UnitProvider, rootSourceId, type Reveal, type UnitActions } from '../unit-context.js';
import { ThreadBar } from './ThreadBar.js';
import { FilePreviewView } from './FilePreview.js';
import { Icon } from './Icon.js';
import { ReadingWidthHandles } from './ReadingWidthHandles.js';
import { RespondingBanner } from './Responding.js';
import { AddFileButton, SourceTabs, type TabSpec } from './SourceTabs.js';
import { SourceView } from './SourceView.js';
import { TurnView } from './TurnView.js';
import { WorktreeChip } from './WorktreeChip.js';

/** Turns rendered at first, and added each time the reader nears the top. */
const PAGE = 30;
/** Earlier turns are loaded once the view is this close to the top. */
const LOAD_MORE_PX = 200;
/** The reading position is reported at most this often. */
const ANCHOR_THROTTLE_MS = 300;
const STREAM = 'stream';
/** Frames to wait for a notification's target to appear (threads unfold one level per render). */
const FOCUS_TRIES = 30;
/** How long the target of a notification stays highlighted. */
const FLASH_MS = 2000;
/** A file tab's restored position is let go once its content has not changed height for this long. */
const FILE_HOLD_MS = 5000;

interface TempTab {
  id: string;
  unitId: string;
  sourceId: string;
  turnNumber: number;
  /** Kept by itself at a new turn (a file asked about); dropped at the next one unless the reader opened it. */
  auto?: boolean;
}

/** A place to go to: a clicked notification (the focus prop) or a thread-bar chip. */
interface Jump {
  unitId: string;
  threadId?: string;
  /** Show the thread from its top rather than its newest follow-up. */
  threadTop?: boolean;
  seq: number;
}

interface Props {
  session: SessionSummary | undefined;
  /** The session's replies, oldest first. */
  units: ReviewUnit[];
  actionsFor(unit: ReviewUnit): UnitActions;
  navToggle?: ReactNode;
  /** Set while the main session is working on a new turn. */
  responding?: SessionActivity;
  /** Where to open the conversation (after a reload); the bottom when absent or gone. */
  initialAnchor?: StreamAnchor | null;
  /** The reading position (null at the bottom), reported while the conversation tab is shown. */
  onAnchorChange?(anchor: StreamAnchor | null): void;
  /** A clicked notification: show this turn, or this thread unfolded. */
  focus?: FocusTarget | null;
  /** The reading column's maximum width for the current layout (rem; null = full width). */
  readingWidth?: ReadingWidth;
  onReadingWidthChange?(width: ReadingWidth): void;
  /** Opens the keyboard shortcut list; the header shows its button only when this is given. */
  onShowShortcuts?(): void;
  /** Loads a linked file for its preview tab (injectable for tests). */
  loadPreview?: LoadPreview;
}

const tabId = (unitId: string, sourceId: string) => `${unitId}:${sourceId}`;

/** A question typed on a file tab and not sent yet, focused or not: leaving the tab would lose it (its pane is unmounted). */
function typingOnFileTab(): boolean {
  return [...document.querySelectorAll<HTMLTextAreaElement | HTMLInputElement>('.file-pane textarea, .file-pane input')].some((el) => el.value.trim() !== '');
}

/** What a loaded preview shows: which part of the file, and Markdown as a document or (for a linked line) as lines. */
function previewView({ data, target }: PreviewTab): string {
  const markdown = data?.language === 'md' || data?.language === 'markdown';
  return `${data?.startLine ?? 1}${markdown && target.line === undefined ? ' document' : ''}`;
}

/** The badge counts of one tab. */
function badges(unit: ReviewUnit, sourceId: string): Pick<TabSpec, 'answered' | 'answering'> {
  const { answered, answering } = sourceStats(unit, sourceId);
  return { answered, answering };
}

/**
 * A whole session as one conversation, like the terminal: every turn's prompts and reply, oldest
 * first, opened at the bottom. Only the newest turn can be reviewed while it is open; its files are
 * tabs, and files of earlier turns open as temporary tabs.
 */
export function ConversationView({ session, units, actionsFor, navToggle, responding, initialAnchor, onAnchorChange, focus, readingWidth = null, onReadingWidthChange, onShowShortcuts, loadPreview = api.filePreview }: Props) {
  const latest = units[units.length - 1] as ReviewUnit | undefined;
  const [active, setActive] = useState(STREAM);
  const [temps, setTemps] = useState<TempTab[]>([]);
  const [firstIndex, setFirstIndex] = useState(() => {
    const base = Math.max(0, units.length - PAGE);
    const at = initialAnchor ? units.findIndex((u) => u.id === initialAnchor.unitId) : -1;
    return at >= 0 ? Math.min(base, at) : base;
  });
  const [newTurn, setNewTurn] = useState(false);
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const [jump, setJump] = useState<Jump | null>(null);
  /** Only grows, so every request (even to the same place) is a new one. */
  const jumpSeq = useRef(0);

  const streamRef = useRef<HTMLDivElement>(null);
  const newTurnRef = useRef<HTMLButtonElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  /** Kept in place while content grows (images, diagrams), until the reader scrolls. */
  const pinned = useRef<'bottom' | StreamAnchor | null>(null);
  /** A clicked notification's target, held at `viewTop` px below the view's top while `anchor` is the pin. */
  const focusPin = useRef<{ anchor: StreamAnchor; target: HTMLElement; viewTop: number } | null>(null);
  /** Whether the view was at the bottom before the latest change; decides whether a new turn is followed. */
  const atBottom = useRef(true);
  /** scrollTop we set ourselves, so its scroll event is not taken as the reader's. */
  const expectedTop = useRef<number | null>(null);
  const loading = useRef<{ height: number; top: number } | null>(null);
  /** The conversation's position while a file tab is shown. */
  const savedTop = useRef(0);
  const lastId = useRef(latest?.id);
  const awaitingFile = useRef<number | null>(null);
  const anchorTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const firstRef = useRef(firstIndex);
  firstRef.current = firstIndex;
  const reportRef = useRef(onAnchorChange);
  reportRef.current = onAnchorChange;
  /** Where back and forward lead (mouse side buttons, Alt+Left / Alt+Right). */
  const navRef = useRef<NavHistory>(startHistory(STREAM));
  /** The tabs shown at the last render, so back and forward skip places whose tab is gone. */
  const tabIdsRef = useRef<ReadonlySet<string>>(new Set([STREAM]));
  const filePaneRef = useRef<HTMLDivElement>(null);
  /** The file tab on screen, once its content is (null on the conversation tab and while a preview loads). */
  const shownFile = useRef<{ tab: string; view?: string } | null>(null);
  /** Where the reader last was in each file tab, for a click on the tab. */
  const filePlaces = useRef(new Map<string, FilePlace>());
  /** The position a file tab is being returned to, until its content is as tall as it was or the reader scrolls. */
  const fileHold = useRef<FilePlace | null>(null);
  /** The preview tabs of the last render. */
  const previewsRef = useRef<PreviewTab[]>([]);

  const setScroll = useCallback((top: number) => {
    const el = streamRef.current;
    if (!el) return;
    el.scrollTop = top;
    expectedTop.current = el.scrollTop;
    atBottom.current = nearBottom(el);
  }, []);

  const applyPin = useCallback(() => {
    const el = streamRef.current;
    const p = pinned.current;
    if (!el || !p) return;
    const fp = focusPin.current;
    if (fp && fp.anchor === p && fp.target.isConnected) {
      // Keep the notification's target where it was put, even when its own turn grows around it.
      const drift = fp.target.getBoundingClientRect().top - el.getBoundingClientRect().top - fp.viewTop;
      setScroll(el.scrollTop + drift);
      return;
    }
    const top = p === 'bottom' ? null : anchorTop(el, p);
    if (top === null) pinned.current = 'bottom';
    setScroll(top ?? el.scrollHeight);
  }, [setScroll]);

  const report = useCallback(() => {
    anchorTimer.current = null;
    const el = streamRef.current;
    if (!el || activeRef.current !== STREAM) return;
    reportRef.current?.(nearBottom(el) ? null : topAnchor(el));
  }, []);

  const loadMore = useCallback(() => {
    const el = streamRef.current;
    if (!el || loading.current || firstRef.current === 0) return;
    loading.current = { height: el.scrollHeight, top: el.scrollTop };
    setFirstIndex((f) => Math.max(0, f - PAGE));
  }, []);

  // Open at the remembered place, else at the bottom.
  useLayoutEffect(() => {
    pinned.current = initialAnchor && units.some((u) => u.id === initialAnchor.unitId) ? initialAnchor : 'bottom';
    applyPin();
    // Mount only: later anchors are the reader's own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Earlier turns were added above: keep the reader's text where it was.
  useLayoutEffect(() => {
    const el = streamRef.current;
    const before = loading.current;
    if (!el || !before) return;
    loading.current = null;
    if (pinned.current) applyPin();
    else setScroll(before.top + (el.scrollHeight - before.height));
  }, [firstIndex, applyPin, setScroll]);

  // Too few turns to scroll: load earlier ones right away.
  useLayoutEffect(() => {
    const el = streamRef.current;
    if (el && active === STREAM && firstIndex > 0 && el.scrollHeight <= el.clientHeight) loadMore();
  });

  // A new turn arrived.
  useLayoutEffect(() => {
    const previous = lastId.current;
    if (latest?.id === previous) return;
    lastId.current = latest?.id;
    const cur = activeRef.current;
    const prevIndex = previous ? units.findIndex((u) => u.id === previous) : -1;
    if (previous && prevIndex >= 0) {
      const turnNumber = prevIndex + 1;
      const kept: TempTab[] = [];
      // The file tab being read belonged to the previous turn: keep it open as that turn's tab.
      if (cur !== STREAM && !isPreviewId(cur) && cur.startsWith(`${previous}:`)) kept.push({ id: cur, unitId: previous, sourceId: cur.slice(previous.length + 1), turnNumber });
      // So do the files asked about in it, until the turn after next unless the reader opens them.
      for (const sourceId of askedFileIds(units[prevIndex])) kept.push({ id: tabId(previous, sourceId), unitId: previous, sourceId, turnNumber, auto: true });
      setTemps((t) => {
        const left = t.filter((x) => !x.auto || x.id === cur);
        return [...left, ...kept.filter((k, i) => !left.some((x) => x.id === k.id) && kept.findIndex((y) => y.id === k.id) === i)];
      });
    }
    if (pinned.current === 'bottom' || atBottom.current) {
      pinned.current = 'bottom';
      if (cur === STREAM) applyPin();
    } else {
      setNewTurn(true);
    }
  }, [latest?.id, units, applyPin]);

  // Content grew (a diagram rendered, an image loaded) or the view changed height (a notice above it): stay where
  // the view was put.
  useEffect(() => {
    const content = contentRef.current;
    if (!content || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (activeRef.current !== STREAM) return;
      // Like a terminal: a reader sitting at the bottom keeps seeing what is added below.
      if (!pinned.current && atBottom.current) pinned.current = 'bottom';
      applyPin();
    });
    ro.observe(content);
    if (streamRef.current) ro.observe(streamRef.current);
    return () => ro.disconnect();
  }, [applyPin]);

  // A reload must not lose the last moments of scrolling.
  useEffect(() => {
    const flush = () => {
      if (anchorTimer.current) {
        clearTimeout(anchorTimer.current);
        report();
      }
    };
    window.addEventListener('pagehide', flush);
    return () => {
      window.removeEventListener('pagehide', flush);
      // Switching sessions: the next session's state is written by the selection itself.
      if (anchorTimer.current) clearTimeout(anchorTimer.current);
    };
  }, [report]);

  /** The reader's position in the file tab on screen; a return still under way counts as arrived. */
  const filePlace = useCallback((): FilePlace | undefined => {
    const pane = filePaneRef.current;
    const shown = shownFile.current;
    if (!pane || !shown || shown.tab !== activeRef.current) return undefined;
    return fileHold.current ?? { top: pane.scrollTop, height: pane.scrollHeight, view: shown.view };
  }, []);

  /** Puts the file tab on screen at the position it is being returned to. */
  const applyFileHold = useCallback(() => {
    const pane = filePaneRef.current;
    const hold = fileHold.current;
    if (!pane || !hold) return;
    // A preview still loading, or showing the file another way now.
    if (!shownFile.current || shownFile.current.view !== hold.view) {
      fileHold.current = null;
      return;
    }
    pane.scrollTop = hold.top;
    if (Math.abs(pane.scrollHeight - hold.height) <= 1) fileHold.current = null;
  }, []);

  const releaseFile = () => {
    fileHold.current = null;
  };

  /** Switches tabs, remembering the position in the one being left; a file tab opens at `place`, else as if new. */
  const select = useCallback((id: string, place?: FilePlace) => {
    const el = streamRef.current;
    if (activeRef.current === STREAM && id !== STREAM && el) savedTop.current = el.scrollTop;
    const left = filePlace();
    if (left) filePlaces.current.set(activeRef.current, left);
    fileHold.current = place ?? null;
    if (activeRef.current === id) {
      // Already on screen, content and all: no switch will apply it, and there is nothing to wait for.
      applyFileHold();
      fileHold.current = null;
    }
    // Set now, not on the next render, so callers (the preview-tab merge) see the switch at once.
    activeRef.current = id;
    setActive(id);
    // A turn tab the reader opened stays until they close it.
    setTemps((t) => (t.some((x) => x.id === id && x.auto) ? t.map((x) => (x.id === id ? { ...x, auto: undefined } : x)) : t));
  }, [filePlace, applyFileHold]);

  /** The place being shown, as a history entry: the tab and the reading position. */
  const here = useCallback((): NavEntry => {
    const tab = activeRef.current;
    const el = streamRef.current;
    if (tab !== STREAM) return { tab, file: filePlace() };
    if (!el) return { tab };
    return { tab, anchor: nearBottom(el) ? null : topAnchor(el) };
  }, [filePlace]);

  /** Goes to a tab as a step back and forward can retrace; a jump within the conversation is one too. */
  const go = useCallback(
    (id: string, opts?: { jump?: boolean }) => {
      navRef.current = visit(navRef.current, here(), { tab: id }, { ...opts, streamTab: STREAM });
      // The tab already shown stays where it is, and a jump goes to its own target.
      select(id, opts?.jump || id === activeRef.current ? undefined : filePlaces.current.get(id));
    },
    [here, select],
  );

  /** A preview folded into another tab of the same file: the same place under the other tab's id. */
  const onMerge = useCallback(
    (from: string, to: string) => {
      navRef.current = renameTab(navRef.current, from, to);
      // A link to a line leads there, not to where the reader was before.
      if (previewsRef.current.find((p) => p.id === from)?.target.line !== undefined) {
        filePlaces.current.delete(to);
        if (activeRef.current === to) fileHold.current = null;
      }
      if (activeRef.current === from) select(to, filePlaces.current.get(to));
    },
    [select],
  );

  const { previews, open: openFileLink, update: updatePreview, remove: removePreview, page: pagePreview } = usePreviewTabs(loadPreview, go, onMerge);
  previewsRef.current = previews;
  /**
   * A file "Add to review" put in a unit's review: its tab is selected once it shows up. `units` is
   * the list seen when it was set; the first newer list decides (shown, or given up).
   */
  const [pendingTab, setPendingTab] = useState<{ unitId: string; sourceId: string; units: ReviewUnit[] } | null>(null);

  // After "add file", switch to the new tab once it arrives.
  const fileCount = latest?.files.length ?? 0;
  useEffect(() => {
    if (!latest || awaitingFile.current === null || fileCount <= awaitingFile.current) return;
    awaitingFile.current = null;
    go(tabId(latest.id, latest.files[fileCount - 1].id));
  }, [fileCount, latest, go]);

  const onScroll = () => {
    const el = streamRef.current;
    if (!el || activeRef.current !== STREAM) return;
    const ours = expectedTop.current !== null && el.scrollTop === expectedTop.current;
    expectedTop.current = null;
    atBottom.current = nearBottom(el);
    if (atBottom.current) setNewTurn(false);
    if (el.scrollTop < LOAD_MORE_PX && firstRef.current > 0) loadMore();
    if (!ours && !anchorTimer.current) anchorTimer.current = setTimeout(report, ANCHOR_THROTTLE_MS);
  };

  /** The reader took over (wheel, touch, keys, scrollbar): stop holding the view in place. */
  const release = () => {
    pinned.current = null;
  };

  /** Before the reading width changes: keep the text at the top of the view there while it reflows. */
  const holdPlace = useCallback(() => {
    const el = streamRef.current;
    if (!el) return;
    if (nearBottom(el)) {
      pinned.current = 'bottom';
      return;
    }
    const anchor = topAnchor(el);
    if (!anchor) return;
    pinned.current = anchor;
    // A turn and an offset drift inside a long reply as its lines rewrap: hold the innermost element
    // crossing the view's top edge in place instead, the way a notification's target is held.
    const top = el.getBoundingClientRect().top;
    let target: HTMLElement | null = null;
    let targetTop = 0;
    for (let parent: HTMLElement | null = contentRef.current; parent; ) {
      let next: HTMLElement | null = null;
      for (const child of parent.children) {
        // Not into diagrams (SVG): an HTML box is held.
        if (!(child instanceof HTMLElement)) continue;
        // A sticky turn head always sits at the view's top edge: holding it would hold nothing.
        if (child.classList.contains('turn-head')) continue;
        const box = child.getBoundingClientRect();
        if (box.bottom <= top) continue;
        if (box.top <= top) {
          // Crosses the edge: look inside it.
          next = child;
        } else if (!getComputedStyle(child).display.startsWith('inline')) {
          // The edge falls in the gap above this block: hold the block. (Inline code or a link further
          // down a paragraph is not held; the paragraph crossing the edge already is.)
          target = child;
          targetTop = box.top;
        }
        if (next) {
          target = next;
          targetTop = box.top;
        }
        break;
      }
      parent = next;
    }
    focusPin.current = target ? { anchor, target, viewTop: targetTop - top } : null;
  }, []);

  // A new width is on screen: put the held place back now rather than waiting for the resize observer,
  // so a quick second key press does not measure the view before it was corrected.
  const firstWidth = useRef(true);
  useLayoutEffect(() => {
    if (firstWidth.current) {
      firstWidth.current = false;
      return;
    }
    if (pinned.current && activeRef.current === STREAM) applyPin();
  }, [readingWidth, applyPin]);

  // Alt+[ / Alt+] / Alt+0 change the reading width. Registered on window, so it runs after the
  // stream's own key handler (which releases the pin) and the pin set here stays.
  const widthRef = useRef(readingWidth);
  widthRef.current = readingWidth;
  const widthChangeRef = useRef(onReadingWidthChange);
  widthChangeRef.current = onReadingWidthChange;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const change = widthChangeRef.current;
      const el = streamRef.current;
      if (!change || !el || e.defaultPrevented || activeRef.current !== STREAM) return;
      const shortcut = widthShortcut(e);
      if (!shortcut) return;
      e.preventDefault();
      const available = el.clientWidth / rootRemPx();
      const current = widthRef.current;
      const next = shortcut === 'full' ? null : shortcut === 'narrower' ? narrower(current, available) : wider(current, available);
      if (next === current) return;
      holdPlace();
      change(next);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [holdPlace]);

  const toBottom = () => {
    pinned.current = 'bottom';
    setNewTurn(false);
    applyPin();
  };

  // Back on the conversation tab: return to where it was.
  const prevActive = useRef(active);
  useLayoutEffect(() => {
    if (prevActive.current !== STREAM && active === STREAM) {
      if (pinned.current) applyPin();
      else setScroll(savedTop.current);
    }
    prevActive.current = active;
  }, [active, applyPin, setScroll]);

  // Back on a file tab: return to where it was, also while its diagrams and images are still coming in.
  useLayoutEffect(() => {
    applyFileHold();
    const content = filePaneRef.current?.firstElementChild;
    if (!fileHold.current || !content || typeof ResizeObserver === 'undefined') return;
    let timer = setTimeout(releaseFile, FILE_HOLD_MS);
    const ro = new ResizeObserver(() => {
      applyFileHold();
      clearTimeout(timer);
      timer = setTimeout(releaseFile, FILE_HOLD_MS);
    });
    ro.observe(content);
    return () => {
      ro.disconnect();
      clearTimeout(timer);
    };
  }, [active, applyFileHold]);

  // Read through a ref so onOpenFile stays the same function and unchanged turns skip re-rendering.
  const unitsRef = useRef(units);
  unitsRef.current = units;

  const openTab = useCallback(
    (unitId: string, sourceId: string, opts?: { jump?: boolean }) => {
      const id = tabId(unitId, sourceId);
      if (unitId !== lastId.current) {
        const turnNumber = unitsRef.current.findIndex((u) => u.id === unitId) + 1;
        setTemps((t) => (t.some((x) => x.id === id) ? t : [...t, { id, unitId, sourceId, turnNumber }]));
      }
      go(id, opts);
    },
    [go],
  );
  const onOpenFile = useCallback((unitId: string, sourceId: string) => openTab(unitId, sourceId), [openTab]);

  // A notification was clicked: it is a jump like the thread bar's chips.
  const focusSeq = focus?.seq;
  useEffect(() => {
    if (focus) setJump({ unitId: focus.unitId, threadId: focus.threadId, seq: ++jumpSeq.current });
    // Only a new notification click is a request; later renders must not repeat it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusSeq]);

  // Open the place a jump points to, unfold the thread, and scroll it into view.
  const jumpSeqNow = jump?.seq;
  useEffect(() => {
    if (!jump) return;
    const list = unitsRef.current;
    const index = list.findIndex((u) => u.id === jump.unitId);
    if (index < 0) return;
    const unit = list[index];
    const thread = jump.threadId ? unit.threads.find((t) => t.id === jump.threadId) : undefined;
    const root = thread ? rootSourceId(unit, thread) : unit.reply.id;
    if (root === unit.reply.id) go(STREAM, { jump: true });
    else openTab(unit.id, root, { jump: true });
    if (index === list.length - 1) setNewTurn(false);
    if (index < firstRef.current) setFirstIndex(index);
    if (thread) setReveal({ threadIds: new Set(threadChain(unit, thread.id)), seq: jump.seq });

    // After follow-ups, the newest exchange is what finished: show its question, with the answer flashed.
    const followUp = thread && !jump.threadTop ? latestFollowUp(thread) : null;
    const byData = (selector: string, key: 'threadId' | 'unitId' | 'messageId', value: string) =>
      [...document.querySelectorAll<HTMLElement>(selector)].find((e) => e.dataset[key] === value);
    const find = () => {
      if (!thread) return byData('.conversation section[data-unit-id]', 'unitId', unit.id);
      const section = byData('.conversation [data-thread-id]', 'threadId', thread.id);
      if (!section || !followUp) return section;
      // Only this thread's own messages, not those of threads nested in its answers.
      const own = (id: string) => [...section.querySelectorAll<HTMLElement>('[data-message-id]')].find((e) => e.dataset.messageId === id && e.closest('[data-thread-id]') === section);
      return own(followUp.questionId);
    };
    const flashOf = (target: HTMLElement) => {
      if (!followUp?.answerId) return target;
      const section = target.closest<HTMLElement>('[data-thread-id]');
      return [...(section?.querySelectorAll<HTMLElement>('[data-message-id]') ?? [])].find((e) => e.dataset.messageId === followUp.answerId) ?? target;
    };
    let tries = 0;
    let frame = 0;
    let flashTimer: ReturnType<typeof setTimeout> | undefined;
    let flashed: HTMLElement | undefined;
    const attempt = () => {
      const target = find();
      if (!target || target.closest('[hidden]')) {
        if (++tries < FOCUS_TRIES) frame = requestAnimationFrame(attempt);
        else setReveal(null);
        return;
      }
      // Unfolding is done: threads mounted later (collapsed and reopened by the reader) start as usual.
      setReveal(null);
      // Top-aligned: answers are often taller than the view, and the question should show first.
      target.scrollIntoView({ block: 'start' });
      const el = streamRef.current;
      if (el && !el.hidden) {
        // Hold this text in place while content above it is still rendering, until the reader scrolls.
        atBottom.current = nearBottom(el);
        const anchor = topAnchor(el);
        if (anchor) {
          pinned.current = anchor;
          focusPin.current = { anchor, target, viewTop: target.getBoundingClientRect().top - el.getBoundingClientRect().top };
        }
      }
      const flash = flashOf(target);
      flashed = flash;
      flash.classList.add('flash-target');
      flashTimer = setTimeout(() => flash.classList.remove('flash-target'), FLASH_MS);
      // Keyboard and screen-reader users land where the view went: on the thread's own head button, or on the turn.
      if (thread) {
        target.closest<HTMLElement>('[data-thread-id]')?.querySelector<HTMLElement>(':scope > .thread-head .thread-toggle')?.focus({ preventScroll: true });
      } else {
        // A turn is not focusable by itself, and must not stay so: every later click on its text would focus it.
        target.tabIndex = -1;
        target.addEventListener('blur', () => target.removeAttribute('tabindex'), { once: true });
        target.focus({ preventScroll: true });
      }
    };
    frame = requestAnimationFrame(attempt);
    return () => {
      cancelAnimationFrame(frame);
      if (flashTimer) clearTimeout(flashTimer);
      flashed?.classList.remove('flash-target');
    };
    // Only a new request moves the view; later renders must not.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [jumpSeqNow]);

  const close = (id: string) => {
    if (isPreviewId(id)) removePreview(id);
    else setTemps((t) => t.filter((x) => x.id !== id));
    let h = removeTab(navRef.current, id);
    if (activeRef.current === id) {
      // Back on the conversation: the nearest place on it before this one, so the places ahead stay.
      let i = h.index;
      while (i >= 0 && h.entries[i].tab !== STREAM) i--;
      h = i >= 0 ? { ...h, index: i } : visit(h, h.entries[h.index], { tab: STREAM }, { streamTab: STREAM });
      select(STREAM);
    }
    navRef.current = h;
    filePlaces.current.delete(id);
  };

  /** Back or forward: to the place before or after this one, skipping tabs closed since. */
  const navigate = useCallback(
    (dir: NavDirection) => {
      if (typingOnFileTab()) return;
      const res = step(navRef.current, here(), dir === 'back' ? -1 : 1, (t) => tabIdsRef.current.has(t));
      if (!res) return;
      navRef.current = res.history;
      // A jump still looking for its target would move the view after this.
      setJump(null);
      const { entry } = res;
      if (entry.tab !== STREAM) {
        select(entry.tab, entry.file);
        return;
      }
      if (entry.anchor !== undefined) {
        pinned.current = entry.anchor ?? 'bottom';
        focusPin.current = null;
      }
      // The switch back puts the pin (or the saved position) in place.
      if (activeRef.current !== STREAM) select(STREAM);
      else if (pinned.current) applyPin();
      // Moved without the reader scrolling: still remember the place for a reload (read once it is shown).
      if (!anchorTimer.current) anchorTimer.current = setTimeout(report, ANCHOR_THROTTLE_MS);
    },
    [here, select, applyPin, report],
  );
  useNavInput(navigate);

  const byId = useMemo(() => new Map(units.map((u) => [u.id, u])), [units]);
  const pinnedTab: TabSpec = { id: STREAM, label: 'Conversation', ...(latest ? badges(latest, latest.reply.id) : {}) };
  const items: (TabSpec & OrderItem)[] = [];
  for (const f of latest?.files ?? []) {
    const stats = sourceStats(latest!, f.id);
    items.push({ id: tabId(latest!.id, f.id), label: basename(f.path ?? 'file'), title: f.path, ...badges(latest!, f.id), guess: f.detectedBy === 'mtime', group: 'latest', lastAsked: stats.lastAsked });
  }
  for (const t of temps) {
    if (t.unitId === latest?.id) continue;
    const unit = byId.get(t.unitId);
    const f = unit?.files.find((x) => x.id === t.sourceId);
    if (!unit || !f) continue;
    const name = basename(f.path ?? 'file');
    items.push({ id: t.id, label: `${name} (turn ${t.turnNumber})`, title: f.path, ...badges(unit, f.id), closable: true, closeLabel: `Close ${name}`, group: 'temp', lastAsked: sourceStats(unit, f.id).lastAsked });
  }
  for (const p of previews) {
    const label = previewLabel(p);
    items.push({ id: p.id, label, title: p.data?.absolutePath ?? p.target.path, closable: true, closeLabel: `Close ${label}`, group: 'preview', lastAsked: null });
  }
  const tabs: TabSpec[] = orderTabs(items);
  tabIdsRef.current = new Set([STREAM, ...tabs.map((t) => t.id)]);

  // The preview or file shown in the file pane, if one of their tabs is active.
  const activePreview = isPreviewId(active) ? previews.find((p) => p.id === active) : undefined;
  let file: { unit: ReviewUnit; sourceId: string } | null = null;
  // A new turn just arrived: the effect above is about to keep the file being read as a tab of the turn before.
  // Taking its pane away until then would lose the reader's place.
  const keeping = !!lastId.current && latest?.id !== lastId.current && active.startsWith(`${lastId.current}:`);
  if (active !== STREAM && !isPreviewId(active) && (keeping || items.some((t) => t.id === active))) {
    const sep = active.indexOf(':');
    const unit = byId.get(active.slice(0, sep));
    if (unit) file = { unit, sourceId: active.slice(sep + 1) };
  }
  const showingStream = file === null && !activePreview;
  shownFile.current = file ? { tab: active } : activePreview?.data ? { tab: active, view: previewView(activePreview) } : null;
  // The notification stack sits just above the thread bar, which is where the New reply button is: while the
  // button is shown, the stack is lifted over it (styles.css reads --stack-lift next to --bar-h).
  useLayoutEffect(() => {
    const button = newTurnRef.current;
    if (!newTurn || !showingStream || !button) return;
    const root = document.documentElement;
    root.style.setProperty('--stack-lift', `calc(${button.offsetHeight}px + 0.5rem)`);
    return () => {
      root.style.removeProperty('--stack-lift');
    };
  }, [newTurn, showingStream]);
  const fileSource = file ? file.unit.files.find((f) => f.id === file!.sourceId) : undefined;

  // After "Add to review", show the file's review tab once the refreshed unit lists it.
  const pendingId = pendingTab ? tabId(pendingTab.unitId, pendingTab.sourceId) : null;
  const pendingListed = !!pendingTab && !!byId.get(pendingTab.unitId)?.files.some((f) => f.id === pendingTab.sourceId);
  useEffect(() => {
    if (!pendingTab || !pendingId) return;
    if (!pendingListed) {
      // Refreshing after the add failed and a later update still lacks the file: give up rather than
      // switch tabs on some unrelated later update.
      if (units !== pendingTab.units) setPendingTab(null);
      return;
    }
    setPendingTab(null);
    // A newer turn arrived meanwhile: the file is part of an earlier turn's review now.
    if (pendingTab.unitId !== latest?.id) openTab(pendingTab.unitId, pendingTab.sourceId);
    else go(pendingId);
  }, [pendingTab, pendingId, pendingListed, units, latest?.id, openTab, go]);

  const canReview = latest?.status === 'open';
  const addToReview = (p: PreviewTab, unit: ReviewUnit, path: string) => {
    updatePreview(p.id, { adding: true });
    actionsFor(unit)
      .openInReview(path)
      .then(
        (sourceId) => {
          updatePreview(p.id, { adding: false, reviewedIn: unit.id });
          // The latest list (refreshed already, unless that refresh failed).
          setPendingTab({ unitId: unit.id, sourceId, units: unitsRef.current });
        },
        // Already reported by the action.
        () => updatePreview(p.id, { adding: false }),
      );
  };
  const previewData = activePreview?.data;
  const review =
    activePreview && previewData && latest && canReview
      ? {
          label: activePreview.reviewedIn === latest.id ? ('Open in review' as const) : ('Add to review' as const),
          onClick: () => addToReview(activePreview, latest, previewData.absolutePath),
          busy: activePreview.adding,
        }
      : undefined;

  const agent = session?.agent ?? latest?.agent ?? responding?.agent ?? 'claude';
  const cwd = session?.cwd ?? latest?.cwd ?? responding?.cwd ?? '';
  const worktree = session?.project?.worktree;
  const folder = basename(session?.project?.root ?? cwd);
  const title = session ? sessionTitle(session) : basename(cwd) || cwd;
  const shown = units.slice(firstIndex);

  // One pane per tab, so a tab never starts at the position of the one before it.
  // Going back or forward is not scrolling: letting go then would record a place the content had not grown back to.
  const filePane = {
    ref: filePaneRef,
    className: 'file-pane',
    onWheel: releaseFile,
    onTouchStart: releaseFile,
    onKeyDown: (e: ReactKeyboardEvent) => {
      if (!['Alt', 'Meta', 'Control', 'Shift'].includes(e.key) && !navKey(e.nativeEvent, isMacPlatform())) releaseFile();
    },
    onMouseDown: (e: ReactMouseEvent) => {
      if (!mouseNav(e.button)) releaseFile();
    },
  };

  return (
    <RevealContext.Provider value={reveal}>
      <OpenFileLinkContext.Provider value={openFileLink}>
        <div className="conversation">
          <header className="conversation-head" data-tour="conversation-head" title={[title, folder === title ? '' : folder, cwd].filter(Boolean).join('\n')}>
            <span className="conversation-title">{title}</span>
            <span className={`agent-badge agent-${agent}`}>{agent}</span>
            {worktree && <WorktreeChip name={worktree} />}
            {onShowShortcuts && (
              <button type="button" className="icon-btn shortcuts-btn" aria-label="Keyboard shortcuts" title="Keyboard shortcuts (?)" onClick={onShowShortcuts}>
                <Icon name="keyboard" />
              </button>
            )}
          </header>
          <SourceTabs
            pinned={pinnedTab}
            tabs={tabs}
            activeId={showingStream ? STREAM : active}
            onSelect={go}
            onClose={close}
            leading={navToggle}
            trailing={
              latest?.status === 'open' ? (
                <UnitProvider unit={latest} actions={actionsFor(latest)}>
                  <AddFileButton
                    onAdding={() => {
                      awaitingFile.current = latest.files.length;
                    }}
                  />
                </UnitProvider>
              ) : null
            }
          />
          <div className="stream-frame" hidden={!showingStream} style={readingWidthStyle(readingWidth)}>
            <div
              className="stream"
              ref={streamRef}
              hidden={!showingStream}
              onScroll={onScroll}
              onWheel={release}
              onTouchStart={release}
              onKeyDown={release}
              onMouseDown={release}
            >
              <div className="stream-content" ref={contentRef}>
                {firstIndex > 0 ? (
                  <button type="button" className="btn ghost stream-start" onClick={loadMore}>
                    Load earlier turns
                  </button>
                ) : (
                  units.length > 0 && <div className="stream-start">Conversation started {new Date(units[0].createdAt).toLocaleString('en-US', { dateStyle: 'medium', timeStyle: 'short', hour12: false })}</div>
                )}
                {shown.map((u, i) => (
                  <TurnView
                    key={u.id}
                    unit={u}
                    actions={actionsFor(u)}
                    latest={firstIndex + i === units.length - 1}
                    turnNumber={firstIndex + i + 1}
                    onOpenFile={onOpenFile}
                  />
                ))}
                {units.length === 0 && responding?.prompt && (
                  <div className="turn-prompts">
                    <div className="turn-prompt">
                      <span className="you-label turn-prompt-who">You</span>
                      <div className="turn-prompt-text">{responding.prompt}</div>
                    </div>
                  </div>
                )}
                {responding && <RespondingBanner activity={responding} />}
              </div>
              {newTurn && (
                <button ref={newTurnRef} type="button" className="btn primary new-turn" onClick={toBottom}>
                  <Icon name="arrow-down" />
                  New reply
                </button>
              )}
            </div>
            {onReadingWidthChange && <ReadingWidthHandles streamRef={streamRef} width={readingWidth} onAdjustStart={holdPlace} onChange={onReadingWidthChange} onReaderScroll={release} />}
          </div>
          {file && fileSource && (
            <div {...filePane} key={active}>
              <UnitProvider unit={file.unit} actions={actionsFor(file.unit)}>
                <SourceView key={fileSource.id} source={fileSource} />
              </UnitProvider>
            </div>
          )}
          {activePreview && (
            <div {...filePane} key={active}>
              <FilePreviewView
                key={activePreview.id}
                preview={activePreview.data}
                error={activePreview.error}
                target={activePreview.target}
                review={review}
                // A link the agent wrote to an image file: the image endpoint serves it for the same source.
                imageSrc={isLocalImageFile(activePreview.href) ? imageUrl(activePreview.unitId, activePreview.sourceId, activePreview.href) : undefined}
                onPage={(p) => pagePreview(activePreview.id, p)}
                paging={activePreview.paging !== undefined}
                pageError={activePreview.pageError}
              />
            </div>
          )}
          {latest?.status === 'open' && (
            <UnitProvider unit={latest} actions={actionsFor(latest)}>
              <ThreadBar key={latest.id} onShowThread={(threadId) => setJump({ unitId: latest.id, threadId, threadTop: true, seq: ++jumpSeq.current })} />
            </UnitProvider>
          )}
        </div>
      </OpenFileLinkContext.Provider>
    </RevealContext.Provider>
  );
}
