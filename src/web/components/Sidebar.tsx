import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { ReviewUnit } from '../../shared/types.js';
import { DEFAULT_RECENT_DAYS_OPTIONS, type Theme } from '../../shared/ui-settings.js';
import type { SessionSummary } from '../api.js';
import { groupSessions, readCollapsedGroups, writeCollapsedGroups } from '../grouping.js';
import { formatRelative, formatTime, lastChanged, sessionTitle } from '../labels.js';
import {
  dragShift,
  dragTargetIndex,
  orderGroups,
  presentProjectKeys,
  settleOffset,
  type ProjectMove,
  type Span,
} from '../project-order.js';
import { answeringThreadCount } from '../unit-context.js';
import { Icon } from './Icon.js';
import { useNow } from './Responding.js';
import { Skeleton } from './Skeleton.js';
import { SidebarToolbar } from './SidebarToolbar.js';
import { ThemeSwitch } from './ThemeSwitch.js';
import { WorktreeChip } from './WorktreeChip.js';

interface Props {
  /** All sessions, unfiltered. */
  sessions: SessionSummary[];
  /** The sessions to list (after the recent-days filter); defaults to `sessions`. */
  shownSessions?: SessionSummary[];
  /** Stored project order (project keys); projects not in it come first. */
  projectOrder?: string[];
  /** Recent-days filter; null shows everything. */
  recentDays?: number | null;
  /** The day counts the day menu offers. */
  recentDaysOptions?: readonly number[];
  /** Without it the day menu is not shown. */
  onRecentDaysChange?(days: number | null): void;
  /** Without it the drag handle is not shown. */
  onMoveProject?(move: ProjectMove, presentKeys: string[]): void;
  /** Session ids whose main session is working on a turn right now. */
  responding?: ReadonlySet<string>;
  unitsBySession: Record<string, ReviewUnit[] | undefined>;
  /** Where the first load stands. Until it is `ready`, an empty list is not yet "no replies". Defaults to `ready`. */
  listState?: 'loading' | 'failed' | 'ready';
  selectedSession: string | null;
  onSelect(sessionId: string): void;
  /** Hides the sidebar (collapse when docked, close when shown as a drawer). */
  onHide?(): void;
  /** Rendered as an overlay drawer (portrait / narrow layout, unless pinned). */
  drawer?: boolean;
  /** Compact layout: the sidebar is pinned beside the content instead of being a drawer. */
  pinned?: boolean;
  /** Without it the Pin button is not shown (the wide layout, or a window too narrow to pin in). */
  onPinChange?(pinned: boolean): void;
  /** Opens the settings; without it the Settings button is not shown. */
  onOpenSettings?(): void;
  /** The stored theme; with `onThemeChange`, shows the theme switch at the bottom. */
  theme?: Theme;
  /** Without it the theme switch is not shown. */
  onThemeChange?(theme: Theme): void;
  /** Present on the password-protected entry: shows a Sign out button at the bottom. */
  onSignOut?(): void;
  /** Starts the tour; without it the Tour button is not shown. */
  onStartTour?(): void;
}

/** What the list shows while a group is dragged; `spans` and `keys` are measured when the drag starts. */
interface DragView {
  key: string;
  index: number;
  keys: string[];
  spans: Span[];
  /** Offset of the dragged group, in pixels. */
  dy: number;
  /** The slot it would drop into. */
  target: number;
  /** Released: gliding into its slot before the new order is saved. */
  settling: boolean;
}

const SETTLE_MS = 200;
const LIFT_SCALE = 1.02;
const FLIP_MS = 240;
const EASE = 'cubic-bezier(0.2, 0, 0, 1)';
/** Distance from the sidebar's top or bottom edge where a drag starts scrolling it, and the top speed per frame. */
const EDGE = 48;
const MAX_SCROLL = 18;
/** Pointer travel that turns a press into a drag. */
const MOVE_SLOP = 4;

const reduceMotion = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Inline style for a group while one is being dragged. */
function dragStyle(drag: DragView | null, key: string, still: boolean) {
  if (!drag) return undefined;
  // The lifted group grows a little; it shrinks back while settling into its slot.
  if (key === drag.key) return { transform: `translateY(${drag.dy}px) scale(${drag.settling || still ? 1 : LIFT_SCALE})` };
  const j = drag.keys.indexOf(key);
  const shift = j < 0 ? 0 : dragShift(drag.spans, drag.index, drag.target, j);
  return shift === 0 ? undefined : { transform: `translateY(${shift}px)` };
}

export function Sidebar({
  sessions,
  shownSessions = sessions,
  projectOrder = [],
  recentDays = null,
  recentDaysOptions = DEFAULT_RECENT_DAYS_OPTIONS,
  onRecentDaysChange,
  onMoveProject,
  responding,
  unitsBySession,
  listState = 'ready',
  selectedSession,
  onSelect,
  onHide,
  drawer,
  pinned = false,
  onPinChange,
  onOpenSettings,
  theme = 'system',
  onThemeChange,
  onSignOut,
  onStartTour,
}: Props) {
  const [collapsed, setCollapsed] = useState(readCollapsedGroups);
  // The rows say how long ago each session last changed; half a minute is fine enough for "N min ago".
  const now = useNow(30_000);
  // Units still loading count as replied, so the groups do not reorder while the page loads.
  const hasReplies = (id: string) => {
    const units = unitsBySession[id];
    return units === undefined || units.length > 0;
  };
  // Memoised: a drag re-renders on every pointer move. `hasReplies` reads only `unitsBySession`.
  const allGroups = useMemo(() => groupSessions(sessions, hasReplies), [sessions, unitsBySession]);
  const shownGroups = useMemo(() => groupSessions(shownSessions, hasReplies), [shownSessions, unitsBySession]);
  const groups = useMemo(() => orderGroups(shownGroups, projectOrder), [shownGroups, projectOrder]);
  const presentKeys = useMemo(() => presentProjectKeys(shownGroups, allGroups), [shownGroups, allGroups]);
  const hiddenCount = sessions.length - shownSessions.length;

  const asideRef = useRef<HTMLElement>(null);
  const itemRefs = useRef(new Map<string, HTMLLIElement>());
  const [drag, setDrag] = useState<DragView | null>(null);
  /** The live drag: `cancel` snaps it back, `stop` tears it down without saving (unmount). */
  const dragRef = useRef<{ cancel(): void; stop(): void } | null>(null);

  const toggle = (key: string) => {
    if (dragRef.current) return; // the drag measured the groups; keep their heights until it ends
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      writeCollapsedGroups(next);
      return next;
    });
  };

  const setAll = (next: Set<string>) => {
    if (dragRef.current) return;
    writeCollapsedGroups(next);
    setCollapsed(next);
  };
  const move = (m: ProjectMove) => onMoveProject?.(m, presentKeys);
  // The drag finishes after a timer; it must reach the newest handler and present keys.
  const moveRef = useRef(move);
  moveRef.current = move;

  const skipFlip = useRef(false);
  const lastTops = useRef(new Map<string, number>());
  const lastOrder = useRef<string | null>(null);

  useEffect(() => () => dragRef.current?.stop(), []);

  // The drag measured the groups when it started; if they change under it (a new project, a reorder from another
  // tab), its geometry no longer holds: snap the group back.
  const orderKey = groups.map((g) => g.key).join('\n');
  useEffect(() => {
    if (drag && !drag.settling && drag.keys.join('\n') !== orderKey) dragRef.current?.cancel();
  }, [drag, orderKey]);

  // FLIP: when the order changes (another tab, the remote entry), slide each group from where it was. A finished drag
  // is skipped: its groups already sit in their new places on screen.
  useLayoutEffect(() => {
    const order = groups.map((g) => g.key).join('\n');
    const tops = new Map<string, number>();
    for (const [key, el] of itemRefs.current) tops.set(key, el.offsetTop);
    if (lastOrder.current !== null && order !== lastOrder.current && !skipFlip.current && !drag && !reduceMotion()) {
      for (const [key, el] of itemRefs.current) {
        const before = lastTops.current.get(key);
        const after = tops.get(key)!;
        if (before === undefined || before === after || typeof el.animate !== 'function') continue;
        el.animate([{ transform: `translateY(${before - after}px)` }, { transform: 'none' }], { duration: FLIP_MS, easing: EASE });
      }
    }
    if (!drag) skipFlip.current = false;
    lastOrder.current = order;
    lastTops.current = tops;
  });

  /** Pointer drag on a grip: the whole group lifts, the others slide out of its way, and it settles into the gap. */
  const startDrag = (e: ReactPointerEvent<HTMLElement>, key: string, index: number) => {
    if (e.button !== 0 || dragRef.current) return;
    e.preventDefault();
    const aside = asideRef.current;
    const keys = groups.map((g) => g.key);
    // A FLIP slide still running would skew the measurements and override the drag transform.
    for (const el of itemRefs.current.values()) {
      if (typeof el.getAnimations === 'function') for (const a of el.getAnimations()) a.finish();
    }
    const spans: Span[] = keys.map((k) => {
      const r = itemRefs.current.get(k)?.getBoundingClientRect();
      return { top: r?.top ?? 0, bottom: r?.bottom ?? 0 };
    });
    const grip = e.currentTarget;
    const pointerId = e.pointerId;
    try {
      grip.setPointerCapture(pointerId);
    } catch {
      /* window listeners below still follow the pointer */
    }
    const startY = e.clientY;
    const startScroll = aside?.scrollTop ?? 0;
    // Measured now: the lifted group's transform must not grow the scroll range while it auto-scrolls.
    const maxScroll = aside ? Math.max(0, aside.scrollHeight - aside.clientHeight) : 0;
    const minDy = spans[0].top - spans[index].top;
    const maxDy = spans[spans.length - 1].bottom - spans[index].bottom;
    let lastY = startY;
    let moved = false;
    let frame = 0;
    let timer = 0;
    let dropped = false;

    // Content coordinates: pointer travel plus how far the list scrolled underneath it, kept within the list.
    const offset = () => Math.max(minDy, Math.min(maxDy, lastY - startY + ((aside?.scrollTop ?? 0) - startScroll)));
    const update = () => {
      const dy = offset();
      const target = dragTargetIndex(spans, index, dy);
      setDrag((d) => (d && !d.settling && (d.dy !== dy || d.target !== target) ? { ...d, dy, target } : d));
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      lastY = ev.clientY;
      if (Math.abs(lastY - startY) > MOVE_SLOP) moved = true;
      update();
    };
    // Scroll the sidebar while the pointer rests near its top or bottom edge (only once it moved: a press near the
    // edge must not scroll and reorder by itself).
    const tick = () => {
      if (aside && moved) {
        const r = aside.getBoundingClientRect();
        const reach = lastY < r.top + EDGE ? lastY - (r.top + EDGE) : lastY > r.bottom - EDGE ? lastY - (r.bottom - EDGE) : 0;
        if (reach !== 0) {
          const before = aside.scrollTop;
          const step = Math.max(-MAX_SCROLL, Math.min(MAX_SCROLL, reach / 3));
          aside.scrollTop = Math.max(0, Math.min(maxScroll, before + step));
          if (aside.scrollTop !== before) update();
        }
      }
      frame = requestAnimationFrame(tick);
    };
    const detach = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onBlur);
      grip.removeEventListener('lostpointercapture', onBlur);
      cancelAnimationFrame(frame);
    };
    const drop = (cancelled: boolean) => {
      if (dropped) return;
      dropped = true;
      detach();
      const target = cancelled || !moved ? index : dragTargetIndex(spans, index, offset());
      setDrag((d) => d && { ...d, dy: settleOffset(spans, index, target), target, settling: true });
      const commit = () => {
        dragRef.current = null;
        setDrag(null);
        if (target !== index) {
          skipFlip.current = true;
          moveRef.current({ key, target: keys[target], place: target > index ? 'after' : 'before' });
        }
      };
      if (reduceMotion()) commit();
      else timer = window.setTimeout(commit, SETTLE_MS);
    };
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId === pointerId) drop(false);
    };
    const onCancel = (ev: PointerEvent) => {
      if (ev.pointerId === pointerId) drop(true);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') drop(true);
    };
    // Window lost focus or the pointer capture went away (e.g. released outside the window): no pointerup will come.
    const onBlur = () => drop(true);

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', onBlur);
    grip.addEventListener('lostpointercapture', onBlur);
    frame = requestAnimationFrame(tick);
    dragRef.current = {
      cancel: () => drop(true),
      stop() {
        detach();
        window.clearTimeout(timer);
        dragRef.current = null;
      },
    };
    setDrag({ key, index, keys, spans, dy: 0, target: index, settling: false });
  };

  const still = drag !== null && reduceMotion();

  return (
    <aside ref={asideRef} id="sidebar" className={`sidebar${drawer ? ' sidebar-drawer' : ''}${drag ? ' is-dragging' : ''}`}>
      <div className="sidebar-title">
        <span>Agent Console</span>
        <span className="sidebar-title-actions" data-tour="sidebar-actions">
          {onStartTour && (
            <button type="button" className="btn ghost small sidebar-tour" data-tour="tour-button" aria-label="Tour" title="Take the tour" onClick={onStartTour}>
              <Icon name="compass" size={14} />
              <span className="sidebar-tour-label">Tour</span>
            </button>
          )}
          {onOpenSettings && (
            <button type="button" className="icon-btn sidebar-settings" aria-label="Settings" title="Settings" onClick={onOpenSettings}>
              <Icon name="settings" />
            </button>
          )}
          {onPinChange && (
            <button
              type="button"
              className={`icon-btn sidebar-pin${pinned ? ' is-on' : ''}`}
              aria-label="Pin sidebar"
              aria-pressed={pinned}
              title={pinned ? 'Unpin: show the sidebar over the conversation only when asked for' : 'Pin: keep the sidebar beside the conversation'}
              onClick={() => onPinChange(!pinned)}
            >
              <Icon name="pin" />
            </button>
          )}
          {onHide && (
            <button type="button" className="icon-btn sidebar-hide" aria-label="Hide sidebar" title="Hide sidebar" onClick={onHide}>
              <Icon name="panel-left" />
            </button>
          )}
        </span>
      </div>
      <SidebarToolbar
        recentDays={recentDays}
        options={recentDaysOptions}
        onRecentDaysChange={onRecentDaysChange}
        onCollapseAll={() => setAll(new Set(allGroups.map((g) => g.key)))}
        onExpandAll={() => setAll(new Set())}
      />
      {sessions.length === 0 && listState === 'loading' && <Skeleton kind="sidebar" />}
      {sessions.length === 0 && listState === 'failed' && <p className="sidebar-empty">The conversations could not be loaded.</p>}
      {sessions.length === 0 && listState === 'ready' && (
        <p className="sidebar-empty" data-tour="sessions">
          No replies yet. Talk to Claude Code or Codex in the terminal and the replies show up here.
        </p>
      )}
      {sessions.length > 0 && shownSessions.length === 0 && (
        <div className="sidebar-empty" data-tour="sessions">
          <p>
            No conversations in the last {recentDays} {recentDays === 1 ? 'day' : 'days'}.
          </p>
          {onRecentDaysChange && (
            <button type="button" className="btn ghost small" onClick={() => onRecentDaysChange(null)}>
              Show all
            </button>
          )}
        </div>
      )}
      {/* The tour points at the list, or at the message shown in its place while it is empty. */}
      <ul className={`project-list${drag ? ' is-sorting' : ''}`} data-tour={shownSessions.length > 0 ? 'sessions' : undefined}>
        {groups.map((g, i) => {
          const isOpen = !collapsed.has(g.key);
          const open = g.sessions.reduce((n, s) => n + answeringThreadCount(unitsBySession[s.sessionId]), 0);
          const lifted = drag?.key === g.key;
          return (
            <li
              key={g.key}
              ref={(el) => {
                if (el) itemRefs.current.set(g.key, el);
                else itemRefs.current.delete(g.key);
              }}
              className={`project-group${lifted ? ` is-lifted${drag.settling ? ' is-settling' : ''}` : ''}`}
              style={dragStyle(drag, g.key, still)}
            >
              <div className="project-row">
                {onMoveProject && (
                  <span
                    className="project-grip"
                    aria-hidden="true"
                    title="Drag to reorder"
                    onPointerDown={(e) => startDrag(e, g.key, i)}
                  >
                    <svg viewBox="0 0 10 16" width="10" height="16" focusable="false">
                      {[3, 8, 13].flatMap((y) => [<circle key={`a${y}`} cx="3" cy={y} r="1.3" />, <circle key={`b${y}`} cx="7" cy={y} r="1.3" />])}
                    </svg>
                  </span>
                )}
                <button type="button" className="project-head" aria-expanded={isOpen} title={g.root} onClick={() => toggle(g.key)}>
                  <span className="project-caret">
                    <Icon name="chevron-right" size={14} />
                  </span>
                  <span className="project-name">{g.name}</span>
                  {open > 0 && <span className="open-count">{open} answering</span>}
                </button>
              </div>
              {isOpen && (
                <ul className="session-list">
                  {g.sessions.map((s) => {
                    const sessionOpen = answeringThreadCount(unitsBySession[s.sessionId]);
                    const selected = s.sessionId === selectedSession;
                    const worktree = s.project?.worktree;
                    // The same time the day filter and the switcher go by, so the three never disagree.
                    const changedAt = lastChanged(s);
                    const changed = formatRelative(changedAt, now);
                    return (
                      <li key={s.sessionId} className={`session${selected ? ' selected' : ''}`}>
                        <button
                          type="button"
                          className="session-btn"
                          title={`${sessionTitle(s)}\n${changed ? `Changed ${formatTime(changedAt)}\n` : ''}${s.cwd}\n${s.sessionId}`}
                          aria-current={selected ? 'true' : undefined}
                          onClick={() => onSelect(s.sessionId)}
                        >
                          <span className={`agent-dot agent-${s.agent}`} aria-hidden="true" />
                          <span className="session-name">
                            <span className="session-top">
                              <span className={`session-project${s.titleSource === 'prompt' ? ' untitled' : ''}`}>{sessionTitle(s)}</span>
                              {changed && (
                                <span className="session-time" title={formatTime(changedAt)}>
                                  {changed}
                                </span>
                              )}
                            </span>
                            <span className="session-meta">
                              <span className="session-agent">{s.agent}</span>
                              {worktree && <WorktreeChip name={worktree} />}
                            </span>
                            {/* Badges sit under the name so they never squeeze it. */}
                            {(responding?.has(s.sessionId) || sessionOpen > 0) && (
                              <span className="session-badges">
                                {responding?.has(s.sessionId) && (
                                  <span className="responding-badge" title="Main session is responding">
                                    <span className="responding-dot" aria-hidden="true" />
                                    Responding
                                  </span>
                                )}
                                {sessionOpen > 0 && (
                                  <span className="open-count" title={`${sessionOpen} ${sessionOpen === 1 ? 'thread' : 'threads'} being answered`}>
                                    {sessionOpen} answering
                                  </span>
                                )}
                              </span>
                            )}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </li>
          );
        })}
      </ul>
      {hiddenCount > 0 && shownSessions.length > 0 && (
        <p className="sidebar-hidden-note">
          {hiddenCount} older {hiddenCount === 1 ? 'conversation' : 'conversations'} hidden
        </p>
      )}
      {(onThemeChange || onSignOut) && (
        <div className="sidebar-foot">
          {onThemeChange && <ThemeSwitch theme={theme} onChange={onThemeChange} />}
          {onSignOut && (
            <button type="button" className="btn ghost small" onClick={onSignOut}>
              Sign out
            </button>
          )}
        </div>
      )}
    </aside>
  );
}
