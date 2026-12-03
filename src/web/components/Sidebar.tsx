import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { ReviewUnit } from '../../shared/types.js';
import type { SessionSummary } from '../api.js';
import { groupSessions, readCollapsedGroups, writeCollapsedGroups } from '../grouping.js';
import { formatTime, sessionTitle } from '../labels.js';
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
import { SidebarToolbar } from './SidebarToolbar.js';

interface Props {
  /** All sessions, unfiltered. */
  sessions: SessionSummary[];
  /** The sessions to list (after the recent-days filter); defaults to `sessions`. */
  shownSessions?: SessionSummary[];
  /** Stored project order (project keys); projects not in it come first. */
  projectOrder?: string[];
  /** Recent-days filter; null shows everything. */
  recentDays?: number | null;
  /** Without it the day menu is not shown. */
  onRecentDaysChange?(days: number | null): void;
  /** Without it the drag handle and the arrow buttons are not shown. */
  onMoveProject?(move: ProjectMove, presentKeys: string[]): void;
  /** Session ids whose main session is working on a turn right now. */
  responding?: ReadonlySet<string>;
  unitsBySession: Record<string, ReviewUnit[] | undefined>;
  selectedSession: string | null;
  onSelect(sessionId: string): void;
  /** Hides the sidebar (collapse when docked, close when shown as a drawer). */
  onHide?(): void;
  /** Rendered as an overlay drawer (portrait / narrow layout). */
  drawer?: boolean;
  /** Present on the password-protected entry: shows a Sign out button at the bottom. */
  onSignOut?(): void;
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

const reduceMotion = () => typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Inline style for a group while one is being dragged. */
function dragStyle(drag: DragView | null, key: string) {
  if (!drag) return undefined;
  // The lifted group grows a little; it shrinks back while settling into its slot.
  if (key === drag.key) return { transform: `translateY(${drag.dy}px) scale(${drag.settling || reduceMotion() ? 1 : LIFT_SCALE})` };
  const j = drag.keys.indexOf(key);
  const shift = j < 0 ? 0 : dragShift(drag.spans, drag.index, drag.target, j);
  return shift === 0 ? undefined : { transform: `translateY(${shift}px)` };
}

export function Sidebar({
  sessions,
  shownSessions = sessions,
  projectOrder = [],
  recentDays = null,
  onRecentDaysChange,
  onMoveProject,
  responding,
  unitsBySession,
  selectedSession,
  onSelect,
  onHide,
  drawer,
  onSignOut,
}: Props) {
  const [collapsed, setCollapsed] = useState(readCollapsedGroups);
  // Units still loading count as replied, so the groups do not reorder while the page loads.
  const hasReplies = (id: string) => {
    const units = unitsBySession[id];
    return units === undefined || units.length > 0;
  };
  const allGroups = groupSessions(sessions, hasReplies);
  const shownGroups = groupSessions(shownSessions, hasReplies);
  const groups = orderGroups(shownGroups, projectOrder);
  const presentKeys = presentProjectKeys(shownGroups, allGroups);
  const hiddenCount = sessions.length - shownSessions.length;

  const toggle = (key: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      writeCollapsedGroups(next);
      return next;
    });
  };

  const setAll = (next: Set<string>) => {
    writeCollapsedGroups(next);
    setCollapsed(next);
  };
  const move = (m: ProjectMove) => onMoveProject?.(m, presentKeys);
  // The drag finishes after a timer; it must reach the newest handler and present keys.
  const moveRef = useRef(move);
  moveRef.current = move;

  const asideRef = useRef<HTMLElement>(null);
  const itemRefs = useRef(new Map<string, HTMLLIElement>());
  const [drag, setDrag] = useState<DragView | null>(null);
  const dragRef = useRef<{ stop(): void } | null>(null);
  const skipFlip = useRef(false);
  const lastTops = useRef(new Map<string, number>());
  const lastOrder = useRef<string | null>(null);

  useEffect(() => () => dragRef.current?.stop(), []);

  // FLIP: when the order changes (arrow buttons, another tab), slide each group from where it was. A finished drag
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
    let lastY = startY;
    let frame = 0;
    let timer = 0;
    let dropped = false;

    // Content coordinates: pointer travel plus how far the list scrolled underneath it.
    const offset = () => lastY - startY + ((aside?.scrollTop ?? 0) - startScroll);
    const update = () => {
      const dy = offset();
      const target = dragTargetIndex(spans, index, dy);
      setDrag((d) => (d && !d.settling && (d.dy !== dy || d.target !== target) ? { ...d, dy, target } : d));
    };
    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== pointerId) return;
      lastY = ev.clientY;
      update();
    };
    // Scroll the sidebar while the pointer rests near its top or bottom edge.
    const tick = () => {
      if (aside) {
        const r = aside.getBoundingClientRect();
        const reach = lastY < r.top + EDGE ? lastY - (r.top + EDGE) : lastY > r.bottom - EDGE ? lastY - (r.bottom - EDGE) : 0;
        if (reach !== 0) {
          const before = aside.scrollTop;
          aside.scrollTop += Math.max(-MAX_SCROLL, Math.min(MAX_SCROLL, reach / 3));
          if (aside.scrollTop !== before) update();
        }
      }
      frame = requestAnimationFrame(tick);
    };
    const detach = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      cancelAnimationFrame(frame);
    };
    const drop = (cancelled: boolean) => {
      if (dropped) return;
      dropped = true;
      detach();
      const target = cancelled ? index : dragTargetIndex(spans, index, offset());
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

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    frame = requestAnimationFrame(tick);
    dragRef.current = {
      stop() {
        detach();
        window.clearTimeout(timer);
        dragRef.current = null;
      },
    };
    setDrag({ key, index, keys, spans, dy: 0, target: index, settling: false });
  };

  return (
    <aside ref={asideRef} className={`sidebar${drawer ? ' sidebar-drawer' : ''}${drag ? ' is-dragging' : ''}`}>
      <div className="sidebar-title">
        <span>Agent Console</span>
        {onHide && (
          <button type="button" className="btn ghost small sidebar-hide" aria-label="Hide sidebar" title="Hide sidebar" onClick={onHide}>
            «
          </button>
        )}
      </div>
      <SidebarToolbar
        recentDays={recentDays}
        onRecentDaysChange={onRecentDaysChange}
        onCollapseAll={() => setAll(new Set(allGroups.map((g) => g.key)))}
        onExpandAll={() => setAll(new Set())}
      />
      {sessions.length === 0 && (
        <p className="sidebar-empty">No replies yet. Talk to Claude Code or Codex in the terminal and the replies show up here.</p>
      )}
      {sessions.length > 0 && shownSessions.length === 0 && (
        <div className="sidebar-empty">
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
      <ul className={`project-list${drag ? ' is-sorting' : ''}`}>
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
              style={dragStyle(drag, g.key)}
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
                  <svg className="project-caret" viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false">
                    <path d="m9 6 6 6-6 6" />
                  </svg>
                  <span className="project-name">{g.name}</span>
                  {open > 0 && <span className="open-count">{open} answering</span>}
                </button>
                {onMoveProject && (
                  <span className="project-moves">
                    <button
                      type="button"
                      className="project-move"
                      aria-label={`Move ${g.name} up`}
                      title="Move up"
                      disabled={i === 0}
                      onClick={() => move({ key: g.key, target: groups[i - 1].key, place: 'swap' })}
                    >
                      <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false">
                        <path d="m6 15 6-6 6 6" />
                      </svg>
                    </button>
                    <button
                      type="button"
                      className="project-move"
                      aria-label={`Move ${g.name} down`}
                      title="Move down"
                      disabled={i === groups.length - 1}
                      onClick={() => move({ key: g.key, target: groups[i + 1].key, place: 'swap' })}
                    >
                      <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" focusable="false">
                        <path d="m6 9 6 6 6-6" />
                      </svg>
                    </button>
                  </span>
                )}
              </div>
              {isOpen && (
                <ul className="session-list">
                  {g.sessions.map((s) => {
                    const sessionOpen = answeringThreadCount(unitsBySession[s.sessionId]);
                    const selected = s.sessionId === selectedSession;
                    const worktree = s.project?.worktree;
                    return (
                      <li key={s.sessionId} className={`session${selected ? ' selected' : ''}`}>
                        <button
                          type="button"
                          className="session-btn"
                          title={`${sessionTitle(s)}\n${s.cwd}\n${s.sessionId}`}
                          aria-current={selected ? 'true' : undefined}
                          onClick={() => onSelect(s.sessionId)}
                        >
                          <span className={`agent-dot agent-${s.agent}`} aria-hidden="true" />
                          <span className="session-name">
                            <span className={`session-project${s.titleSource === 'prompt' ? ' untitled' : ''}`}>{sessionTitle(s)}</span>
                            {worktree && <span className="session-meta session-worktree">worktree: {worktree}</span>}
                            <span className="session-meta">
                              {s.agent} · {formatTime(s.lastActivity)}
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
      {onSignOut && (
        <div className="sidebar-foot">
          <button type="button" className="btn ghost small" onClick={onSignOut}>
            Sign out
          </button>
        </div>
      )}
    </aside>
  );
}
