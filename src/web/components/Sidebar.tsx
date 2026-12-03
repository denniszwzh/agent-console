import { useRef, useState, type DragEvent } from 'react';
import type { ReviewUnit } from '../../shared/types.js';
import type { SessionSummary } from '../api.js';
import { groupSessions, readCollapsedGroups, writeCollapsedGroups } from '../grouping.js';
import { formatTime, sessionTitle } from '../labels.js';
import { dropPlace, orderGroups, presentProjectKeys, type ProjectMove } from '../project-order.js';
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
  const dragKey = useRef<string | null>(null);
  const [dropMark, setDropMark] = useState<{ key: string; place: 'before' | 'after' } | null>(null);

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
  const clearDrag = () => {
    dragKey.current = null;
    setDropMark(null);
  };
  const overRow = (e: DragEvent<HTMLDivElement>, key: string) => {
    if (dragKey.current === null) return;
    e.preventDefault(); // without this the browser never fires `drop`
    const place = dropPlace(e.clientY, e.currentTarget.getBoundingClientRect());
    setDropMark((m) => (m?.key === key && m.place === place ? m : { key, place }));
  };

  return (
    <aside className={`sidebar${drawer ? ' sidebar-drawer' : ''}`}>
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
      <ul className="project-list">
        {groups.map((g, i) => {
          const isOpen = !collapsed.has(g.key);
          const open = g.sessions.reduce((n, s) => n + answeringThreadCount(unitsBySession[s.sessionId]), 0);
          return (
            <li key={g.key} className="project-group">
              <div
                className={`project-row${dropMark?.key === g.key ? ` drop-${dropMark.place}` : ''}`}
                onDragEnter={(e) => overRow(e, g.key)}
                onDragOver={(e) => overRow(e, g.key)}
                onDragLeave={(e) => {
                  // Moving onto a child element (grip, buttons) still counts as over this row.
                  if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                  setDropMark((m) => (m?.key === g.key ? null : m));
                }}
                onDrop={(e) => {
                  const key = dragKey.current;
                  if (key === null) return;
                  e.preventDefault();
                  const place = dropPlace(e.clientY, e.currentTarget.getBoundingClientRect());
                  clearDrag();
                  if (key !== g.key) move({ key, target: g.key, place });
                }}
              >
                {onMoveProject && (
                  <span
                    className="project-grip"
                    draggable
                    aria-hidden="true"
                    onDragStart={(e) => {
                      dragKey.current = g.key;
                      e.dataTransfer?.setData('text/plain', g.key); // Firefox needs data to start a drag
                    }}
                    onDragEnd={clearDrag}
                  >
                    ⋮⋮
                  </span>
                )}
                <button type="button" className="project-head" aria-expanded={isOpen} title={g.root} onClick={() => toggle(g.key)}>
                  <span className="project-caret" aria-hidden="true">
                    {isOpen ? '▾' : '▸'}
                  </span>
                  <span className="project-name">{g.name}</span>
                  {open > 0 && <span className="open-count">{open} answering</span>}
                </button>
                {onMoveProject && (
                  <>
                    <button
                      type="button"
                      className="project-move"
                      aria-label={`Move ${g.name} up`}
                      disabled={i === 0}
                      onClick={() => move({ key: g.key, target: groups[i - 1].key, place: 'swap' })}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="project-move"
                      aria-label={`Move ${g.name} down`}
                      disabled={i === groups.length - 1}
                      onClick={() => move({ key: g.key, target: groups[i + 1].key, place: 'swap' })}
                    >
                      ↓
                    </button>
                  </>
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
