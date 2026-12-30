import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { NodeStatus, ReviewUnit, Thread } from '../shared/types.js';
import { isUiSettings } from '../shared/ui-settings.js';
import { ApiError, api, subscribeEvents, type AuthMode, type SessionActivity, type SessionSummary } from './api.js';
import { ConversationView } from './components/ConversationView.js';
import { Icon } from './components/Icon.js';
import { Login } from './components/Login.js';
import { NodeMovedNotice } from './components/NodeMovedNotice.js';
import { Notifications } from './components/Notifications.js';
import { RespondingBanner, useNow } from './components/Responding.js';
import { SessionSwitcher, useHoldSwitcher } from './components/SessionSwitcher.js';
import { Skeleton } from './components/Skeleton.js';
import { SettingsDialog } from './components/SettingsDialog.js';
import { ShortcutsDialog } from './components/ShortcutsDialog.js';
import { Sidebar } from './components/Sidebar.js';
import { Tour } from './components/Tour.js';
import { SidebarResizer } from './components/SidebarResizer.js';
import { sessionTitle } from './labels.js';
import { filterRecent } from './session-filter.js';
import { isShortcutsKey } from './shortcuts.js';
import { useUiSettings } from './ui-settings.js';
import { applyTheme, readCachedTheme } from './theme.js';
import { answeringThreadCount } from './unit-context.js';
import { useSidebarLayout } from './layout.js';
import { useReadingWidth } from './reading-width.js';
import { sidebarWidthOr, sidebarWidthStyle, useSidebarWidth } from './sidebar-width.js';
import { applyPending, optimisticThread, pendingKey, upsertThread, userMessage, type PendingOp } from './pending.js';
import { ErrorsContext } from './components/DialogErrors.js';
import { detectCompletions, mergeSeen, stackCompletions, stackErrors, unshown, type Completion, type ErrorNote, type FocusTarget } from './notifications.js';
import type { UnitActions } from './unit-context.js';
import { loadViewState, saveViewState } from './view-state.js';
import { isTextField } from './reading-width.js';
import { TOUR_STEPS, autoParts, replaySteps, targetVisible, type TourPartId, type TourStep } from './tour.js';
import { useIdleStart } from './tour-trigger.js';

// Read `api` at call time so a module mock that replaces the whole object still applies.
const UI_SETTINGS_CLIENT = { get: () => api.uiSettings(), put: (p: Parameters<typeof api.saveUiSettings>[0]) => api.saveUiSettings(p) };

// Coalesces bursts of SSE events (streamed answers emit many) into one refetch.
const REFRESH_DELAY_MS = 150;

/** The new list, reusing the previous object for every unit that did not change (so its turn is not re-rendered). */
function keepUnchanged(prev: ReviewUnit[] | undefined, next: ReviewUnit[]): ReviewUnit[] {
  if (!prev) return next;
  const old = new Map(prev.map((u) => [u.id, u]));
  return next.map((u) => {
    const p = old.get(u.id);
    return p && JSON.stringify(p) === JSON.stringify(u) ? p : u;
  });
}

export function App() {
  const [sessions, setSessions] = useState<SessionSummary[]>([]);
  const [units, setUnits] = useState<Record<string, ReviewUnit[] | undefined>>({});
  // Changes the user just made that the server has not confirmed yet; shown at once (see pending.ts).
  const [pending, setPending] = useState<PendingOp[]>([]);
  const unitsRef = useRef(units);
  unitsRef.current = units;
  const [activity, setActivity] = useState<SessionActivity[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [errors, setErrors] = useState<ErrorNote[]>([]);
  const [unauthorized, setUnauthorized] = useState(false);
  // How this entry authenticates; null until known (or when the server does not say).
  const [authMode, setAuthMode] = useState<AuthMode | null>(null);
  const [nodeStatus, setNodeStatus] = useState<NodeStatus | null>(null);
  const [loaded, setLoaded] = useState(false);
  // The first load failed: say so and offer Retry instead of a skeleton that never ends.
  const [loadFailed, setLoadFailed] = useState(false);
  // Finished replies and thread answers waiting to be looked at, oldest first.
  const [notes, setNotes] = useState<Completion[]>([]);
  // Where the conversation should go after a notification was clicked.
  const [focus, setFocus] = useState<(FocusTarget & { sessionId: string }) | null>(null);
  // The last units applied per session, to tell what finished since (state updaters must stay pure).
  const unitsSeen = useRef(new Map<string, ReviewUnit[]>());
  // Replies and answers already notified, so none comes back once dismissed or cleared.
  const notified = useRef(new Set<string>());
  // Set once the first full load is in: from then on a session not seen before is new, so its replies are news.
  const primed = useRef(false);
  const focusSeq = useRef(0);
  // Where the page was before a reload; the anchor is used once, for that session's first showing.
  const [restored] = useState(loadViewState);
  const [initialAnchor, setInitialAnchor] = useState(restored.anchor);
  const layout = useSidebarLayout();
  const reading = useReadingWidth(layout.compact);
  const sidebarWidth = useSidebarWidth();
  const appRef = useRef<HTMLDivElement>(null);
  // One chosen width for the sidebar beside the content and for the drawer; until one is chosen, each has its default.
  const sidebarRem = sidebarWidthOr(sidebarWidth.width, layout.overlay);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  // The tour on screen: its steps, and whether it started on its own (only then does Skip turn it off for good).
  const [tour, setTour] = useState<{ steps: TourStep[]; auto: boolean } | null>(null);
  // Alt+S must not open the switcher over the settings, the shortcut list or the tour.
  const switcher = useHoldSwitcher(settingsOpen || shortcutsOpen || tour !== null);
  // Signed out (or the token was revoked): the settings must not reopen after signing back in.
  useEffect(() => {
    if (!unauthorized) return;
    setSettingsOpen(false);
    setShortcutsOpen(false);
    setTour(null);
  }, [unauthorized]);
  // "?" lists the shortcuts. Not on the sign-in screens, and not while another dialog (the settings, the switcher,
  // a full-screen diagram, the list itself) is open: that dialog owns the keyboard.
  useEffect(() => {
    if (unauthorized) return;
    const onKey = (e: KeyboardEvent) => {
      if (!isShortcutsKey(e) || document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      setShortcutsOpen(true);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [unauthorized]);
  // Request counters so a slow, older response never overwrites a newer one.
  const seq = useRef(new Map<string, number>());

  // The entry's mode is learned once and kept: a failed lookup must not forget a known mode.
  const modeRef = useRef<AuthMode | null>(null);
  // A lookup that has not answered yet is not a failure: "can't reach" shows only after one failed.
  const [modeLookupFailed, setModeLookupFailed] = useState(false);
  const [modeLookupBusy, setModeLookupBusy] = useState(false);
  const fetchMode = useCallback(async () => {
    setModeLookupBusy(true);
    try {
      const m = await api.authMode();
      modeRef.current = m;
      setAuthMode(m);
      setModeLookupFailed(false);
    } catch {
      // Keep what we knew (possibly nothing).
      setModeLookupFailed(true);
    } finally {
      setModeLookupBusy(false);
    }
  }, []);

  // Not signed in (401, sign-out, or the server revoked the session): drop everything that was loaded and show
  // the sign-in form (password entry), the "open the printed URL" message (token entry), or, when the mode
  // is not known, a retry prompt.
  const markUnauthorized = useCallback(async () => {
    setSessions([]);
    setUnits({});
    setPending([]);
    setActivity([]);
    setSelected(null);
    setLoaded(false);
    setLoadFailed(false);
    setErrors([]);
    setNotes([]);
    setFocus(null);
    setNodeStatus(null);
    // A read still on its way belongs to the old sign-in.
    seq.current.set('node-status', (seq.current.get('node-status') ?? 0) + 1);
    // The next sign-in starts like a fresh page: what finished meanwhile is part of the first load, not news.
    unitsSeen.current.clear();
    notified.current.clear();
    primed.current = false;
    setUnauthorized(true);
    if (!modeRef.current) await fetchMode();
  }, [fetchMode]);

  // One card per message: a refresh that keeps failing while the server is down raises a count instead of piling up.
  const pushError = useCallback((e: unknown) => {
    const message = e instanceof Error ? e.message : String(e);
    setErrors((prev) => stackErrors(prev, message));
  }, []);

  const reportError = useCallback(
    (e: unknown) => {
      if (e instanceof ApiError && e.status === 401) void markUnauthorized();
      else pushError(e);
    },
    [markUnauthorized, pushError],
  );

  // What theme-init.js painted the page with. The settings start from it, so the page does not flip while they load.
  const [initialTheme] = useState(readCachedTheme);
  const ui = useUiSettings(UI_SETTINGS_CLIENT, reportError, initialTheme);
  // Stable callbacks: the effect below must not restart when the settings value changes.
  const { reload: reloadUi, receive: receiveUi } = ui;
  // The page's theme follows the settings: the remembered one at first, then the server's, and a pick at once.
  useEffect(() => applyTheme(ui.settings.theme), [ui.settings.theme]);
  const now = useNow(60_000);

  // Learn the entry's mode up front: the Sign out button exists only on the password entry.
  useEffect(() => {
    void fetchMode();
  }, [fetchMode]);

  const signOut = useCallback(async () => {
    try {
      await api.logout();
    } catch (e) {
      pushError(e);
      return;
    }
    await markUnauthorized();
  }, [markUnauthorized, pushError]);

  const latest = useCallback(<T,>(key: string, load: () => Promise<T>, apply: (v: T) => void) => {
    const n = (seq.current.get(key) ?? 0) + 1;
    seq.current.set(key, n);
    return load().then((v) => {
      if (seq.current.get(key) === n) apply(v);
      return v;
    });
  }, []);

  const loadUnits = useCallback(
    (sessionId: string) =>
      latest(`units:${sessionId}`, () => api.units(sessionId), (list) => {
        const seen = unitsSeen.current.get(sessionId) ?? (primed.current ? [] : undefined);
        const finished = unshown(detectCompletions(seen, list), notified.current);
        unitsSeen.current.set(sessionId, mergeSeen(seen, list));
        if (finished.length) setNotes((prev) => stackCompletions(prev, finished));
        setUnits((prev) => ({ ...prev, [sessionId]: keepUnchanged(prev[sessionId], list) }));
      }),
    [latest],
  );

  const loadSessions = useCallback(() => latest('sessions', api.sessions, setSessions), [latest]);
  const loadActivity = useCallback(() => latest('activity', api.activity, setActivity), [latest]);

  // Only feeds the notice: a failed read keeps what is shown and is not reported.
  const loadNodeStatus = useCallback(() => {
    latest('node-status', async () => api.nodeStatus(), setNodeStatus).catch(() => {});
  }, [latest]);

  const loadAll = useCallback(async () => {
    setLoadFailed(false);
    try {
      const [list] = await Promise.all([loadSessions(), loadActivity()]);
      await Promise.all(list.map((s) => loadUnits(s.sessionId)));
      primed.current = true;
      setLoaded(true);
      // The mode lookup at startup may have failed; the API answering is a good moment to try again.
      if (!modeRef.current) void fetchMode();
    } catch (e) {
      reportError(e);
      if (!(e instanceof ApiError && e.status === 401)) setLoadFailed(true);
    }
  }, [loadSessions, loadActivity, loadUnits, reportError, fetchMode]);

  // While signed out nothing is loaded and no event stream is held (its lock passes to a tab that is signed in);
  // signing in flips `unauthorized` back and this effect loads the panel and subscribes afresh.
  useEffect(() => {
    if (unauthorized) return;
    void loadAll();
    // Forced: nothing is queued yet, and after a sign-in the server's revisions may have restarted.
    void reloadUi(true);
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const schedule = (key: string, run: () => Promise<unknown>) => {
      if (timers.has(key)) return;
      timers.set(
        key,
        setTimeout(() => {
          timers.delete(key);
          run().catch(reportError);
        }, REFRESH_DELAY_MS),
      );
    };
    let connectedBefore = false;
    const unsubscribe = subscribeEvents(
      (e) => {
        if (e.type === 'auth.revoked') {
          void markUnauthorized();
          return;
        }
        if (e.type === 'ui-settings.updated') {
          if (isUiSettings(e.settings)) receiveUi(e.settings);
          return;
        }
        if (e.type === 'node-status.updated') {
          // The event is newer than any read still on its way.
          seq.current.set('node-status', (seq.current.get('node-status') ?? 0) + 1);
          setNodeStatus(e.status);
          return;
        }
        if (e.type === 'activity.updated') {
          schedule('activity', loadActivity);
          // Names and last-change times come with the session list.
          schedule('sessions', loadSessions);
          return;
        }
        schedule('sessions', loadSessions);
        schedule(`units:${e.sessionId}`, () => loadUnits(e.sessionId));
        // Nothing open yet: show the session that just replied.
        if (e.type === 'unit.created' && !e.recovered) setSelected((cur) => cur ?? e.sessionId);
      },
      () => {
        // Read on every connection, the first one included: a change made before it was open sent us no event.
        loadNodeStatus();
        // Events may have been missed while disconnected: resync everything.
        if (connectedBefore) {
          void loadAll();
          void reloadUi(true);
        }
        connectedBefore = true;
      },
      // The stream ended for good. Signed out only if the API says so (401); any other failure is just an error.
      () => {
        api.sessions().catch(reportError);
      },
    );
    return () => {
      unsubscribe();
      timers.forEach(clearTimeout);
    };
  }, [unauthorized, loadAll, loadSessions, loadActivity, loadUnits, reportError, markUnauthorized, reloadUi, receiveUi, loadNodeStatus]);

  // A session that is responding before its first reply has no units yet: list it too, on top.
  const sidebarSessions = useMemo(() => {
    const known = new Set(sessions.map((s) => s.sessionId));
    const fresh: SessionSummary[] = activity
      .filter((a) => !known.has(a.sessionId))
      .map((a) => ({ sessionId: a.sessionId, agent: a.agent, cwd: a.cwd, lastActivity: a.since }));
    return fresh.length ? [...fresh, ...sessions] : sessions;
  }, [sessions, activity]);

  // Reopen the session from before the reload; otherwise (once everything is loaded) the most recent one.
  useEffect(() => {
    if (selected) return;
    if (restored.session && sidebarSessions.some((s) => s.sessionId === restored.session)) {
      setSelected(restored.session);
      return;
    }
    if ((loaded || !restored.session) && sessions.length > 0) setSelected(sessions[0].sessionId);
  }, [sessions, sidebarSessions, selected, loaded, restored.session]);

  // What is shown: the loaded units with the user's unconfirmed changes on top.
  const shownUnits = useMemo(() => {
    if (pending.length === 0) return units;
    const out = { ...units };
    for (const sessionId of new Set(pending.map((op) => op.sessionId))) {
      const list = units[sessionId];
      if (list) out[sessionId] = applyPending(list, pending.filter((op) => op.sessionId === sessionId));
    }
    return out;
  }, [units, pending]);

  const respondingIds = useMemo(() => new Set(activity.map((a) => a.sessionId)), [activity]);
  // Sessions that stay listed whatever the recent-days filter says.
  const shownSessions = useMemo(() => {
    const keep = new Set(respondingIds);
    if (selected) keep.add(selected);
    for (const s of sidebarSessions) if (answeringThreadCount(shownUnits[s.sessionId]) > 0) keep.add(s.sessionId);
    return filterRecent(sidebarSessions, ui.settings.recentDays, now, keep);
  }, [sidebarSessions, ui.settings.recentDays, now, respondingIds, selected, shownUnits]);
  const selectedActivity = selected ? activity.find((a) => a.sessionId === selected) : undefined;
  const selectedUnits = selected ? shownUnits[selected] : undefined;
  const selectedSummary = selected ? sidebarSessions.find((s) => s.sessionId === selected) : undefined;

  // ---- Tour ----
  // Parts started on their own during this page load: never again until a reload, even when saving them failed.
  const autoShown = useRef(new Set<TourPartId>());
  // Whether the sidebar was showing when the tour began; it is put back that way at the end.
  const sidebarBefore = useRef(false);
  const latestUnit = selectedUnits?.[selectedUnits.length - 1];
  const tourAvailable = (part: TourPartId): boolean => {
    if (part === 'basics') return loaded;
    if (part === 'reading') return targetVisible('reply');
    // Not while a first question is still being answered: only once one answer is there to read.
    return targetVisible('thread-bar') && (latestUnit?.threads.some((t) => t.status === 'awaiting') ?? false);
  };
  const tourStored = ui.settings.tourSeen !== undefined;
  const pendingParts = () =>
    autoParts([...(ui.settings.tourSeen ?? []), ...autoShown.current], ui.settings.tourSkipped, tourAvailable);
  const beginTour = (steps: TourStep[], auto: boolean) => {
    sidebarBefore.current = layout.open;
    setTour({ steps, auto });
  };
  useIdleStart(
    tourStored && !ui.settings.tourSkipped && loaded && !unauthorized && tour === null && !settingsOpen && !shortcutsOpen && !switcher.open,
    () =>
      pendingParts().length > 0 &&
      // Not over another dialog (a full-screen diagram), while typing, or while the user waits for an answer.
      document.querySelector('[role="dialog"]') === null &&
      !isTextField(document.activeElement) &&
      selectedActivity === undefined &&
      !(selectedUnits ?? []).some((u) => u.threads.some((t) => t.status === 'answering')),
    () => {
      const parts = pendingParts();
      if (parts.length === 0) return;
      for (const part of parts) autoShown.current.add(part);
      beginTour(parts.flatMap((part) => [...TOUR_STEPS[part]]), true);
    },
  );
  const onTourStep = (step: TourStep) => {
    // A part counts as seen once its first step showed, however the tour ends.
    if (step.part && tourStored && !ui.settings.tourSeen?.includes(step.part)) ui.change({ kind: 'tour', seen: [step.part], skipped: false });
    // The sidebar is shown for the steps that point into it; a drawer is put away for the others.
    if (step.needsSidebar) {
      if (!layout.open) layout.peek(true);
    } else if (layout.overlay && layout.open) layout.peek(false);
  };
  const onTourClose = (how: 'done' | 'skip' | 'close') => {
    const ended = tour;
    setTour(null);
    if (layout.open !== sidebarBefore.current) layout.peek(sidebarBefore.current);
    if (how === 'skip' && ended?.auto && tourStored) ui.change({ kind: 'tour', seen: [], skipped: true });
  };
  const startTour = () => beginTour(replaySteps(tourAvailable), false);

  // One actions object per unit for the page's lifetime, so unchanged turns are not re-rendered.
  const actionsCache = useRef(new Map<string, UnitActions>());
  const actionsFor = useCallback(
    (unit: ReviewUnit): UnitActions => {
      const cached = actionsCache.current.get(unit.id);
      if (cached) return cached;
      const unitId = unit.id;
      const sessionId = unit.sessionId;
      const run = async (call: () => Promise<unknown>) => {
        try {
          await call();
        } catch (e) {
          reportError(e);
          loadUnits(sessionId).catch(() => {});
          throw e;
        }
        await loadUnits(sessionId).catch(reportError);
      };
      // Shows `op` at once; once the server confirms, its copy of the thread takes over and the units reload in
      // the background. On failure the change is withdrawn, reported, and the promise rejects.
      // threadId -> the send, retry or follow-up request of that thread still on its way to the server.
      const sending = new Map<string, Promise<unknown>>();
      const optimistic = async (op: PendingOp, call: () => Promise<Thread>) => {
        setPending((prev) => [...prev, op]);
        let thread: Thread;
        try {
          const request = call();
          if (op.kind !== 'ask') {
            const tracked = request.catch(() => {});
            sending.set(op.threadId, tracked);
            void tracked.finally(() => {
              if (sending.get(op.threadId) === tracked) sending.delete(op.threadId);
            });
          }
          thread = await request;
        } catch (e) {
          setPending((prev) => prev.filter((p) => p.key !== op.key));
          reportError(e);
          loadUnits(sessionId).catch(() => {});
          throw e;
        }
        setUnits((prev) => {
          const list = prev[sessionId];
          return list ? { ...prev, [sessionId]: upsertThread(list, thread) } : prev;
        });
        setPending((prev) => prev.filter((p) => p.key !== op.key));
        loadUnits(sessionId).catch(reportError);
      };
      const current = () => unitsRef.current[sessionId]?.find((u) => u.id === unitId) ?? unit;
      const threadNow = (id: string) => current().threads.find((t) => t.id === id);
      const actions: UnitActions = {
        addThread: (anchor, question, parentThreadId) => {
          const u = current();
          const thread = optimisticThread(u, anchor, question, parentThreadId);
          const op: PendingOp = { kind: 'ask', key: thread.id, sessionId, unitId, thread, knownIds: new Set(u.threads.map((t) => t.id)) };
          return optimistic(op, () => api.addThread(unitId, anchor, question, parentThreadId));
        },
        deleteThread: (id) => run(() => api.deleteThread(id)),
        sendThread: (id) =>
          optimistic({ kind: 'answering', key: pendingKey(), sessionId, threadId: id }, () => api.sendThread(id)),
        followUp: (id, text) => {
          const baseCount = threadNow(id)?.messages.length ?? 0;
          const op: PendingOp = { kind: 'followUp', key: pendingKey(), sessionId, threadId: id, message: userMessage(text), baseCount };
          return optimistic(op, () => api.followUp(id, text));
        },
        retry: (id) => optimistic({ kind: 'answering', key: pendingKey(), sessionId, threadId: id }, () => api.retry(id)),
        stop: (id) =>
          run(async () => {
            // Stop shows while a send is still on its way; the server can stop the run only once it has it.
            const inFlight = sending.get(id);
            if (inFlight) await inFlight;
            // Show the stop at once; the reload that follows brings the rest.
            const thread = await api.stopThread(id);
            setUnits((prev) => {
              const list = prev[sessionId];
              return list ? { ...prev, [sessionId]: upsertThread(list, thread) } : prev;
            });
          }),
        addFile: (path) => run(() => api.addFile(unitId, path)),
        openInReview: async (path) => {
          let id = '';
          await run(async () => {
            try {
              id = (await api.addFile(unitId, path)).id;
            } catch (e) {
              // Already part of this review: the server names the existing source.
              const fileId = e instanceof ApiError && e.status === 409 ? e.data?.fileId : undefined;
              if (typeof fileId !== 'string') throw e;
              id = fileId;
            }
          });
          return id;
        },
      };
      actionsCache.current.set(unitId, actions);
      return actions;
    },
    [loadUnits, reportError],
  );

  const markSignedIn = async () => {
    await fetchMode();
    setUnauthorized(false);
  };

  const selectSession = (session: string) => {
    setSelected(session);
    setInitialAnchor(null);
    // A notification's place is only for the click that asked for it.
    setFocus(null);
    saveViewState({ session, anchor: null });
  };

  const openNote = (item: Completion) => {
    setNotes((prev) => prev.filter((n) => n.key !== item.key));
    if (item.sessionId !== selected) selectSession(item.sessionId);
    focusSeq.current += 1;
    setFocus({ sessionId: item.sessionId, unitId: item.unitId, threadId: item.threadId, seq: focusSeq.current });
    if (layout.overlay) layout.hide();
  };

  const titleOf = (sessionId: string) => {
    const s = sidebarSessions.find((x) => x.sessionId === sessionId);
    return s ? sessionTitle(s) : sessionId.slice(0, 8);
  };

  if (unauthorized) {
    if (authMode?.mode === 'password') return <Login onSignedIn={() => void markSignedIn()} />;
    if (authMode === null) {
      // Still looking up: show nothing rather than a false "can't reach".
      if (!modeLookupFailed) return <div className="gate" aria-busy="true" />;
      return (
        <div className="gate">
          <h1>Can't reach Agent Console.</h1>
          <p>The server did not answer.</p>
          <button type="button" className="btn" disabled={modeLookupBusy} onClick={() => void fetchMode()}>
            {modeLookupBusy ? 'Retrying…' : 'Retry'}
          </button>
        </div>
      );
    }
    return (
      <div className="gate">
        <h1>Not signed in</h1>
        <p>Open the panel with the URL Agent Console printed in the terminal when it started (the one with /auth?token=…).</p>
      </div>
    );
  }

  const navToggle = layout.open ? null : (
    <button type="button" className="icon-btn nav-toggle" aria-label="Show sidebar" title="Show sidebar" onClick={layout.show}>
      <Icon name="menu" />
    </button>
  );

  // A session is shown once its replies are loaded, or right away when it is responding before its first one.
  const respondingOnly = selectedActivity !== undefined && !sessions.some((s) => s.sessionId === selected);
  const showConversation = selected !== null && (selectedUnits !== undefined || respondingOnly);

  return (
    <ErrorsContext.Provider value={errors}>
      <div
        ref={appRef}
        className={`app ${layout.compact ? 'layout-compact' : 'layout-wide'}${layout.open ? ` sidebar-open ${layout.docked ? 'sidebar-docked' : 'sidebar-overlay'}` : ''}`}
        style={layout.open ? sidebarWidthStyle(sidebarRem) : undefined}
      >
        {layout.open && (
          <Sidebar
            sessions={sidebarSessions}
            shownSessions={shownSessions}
            projectOrder={ui.settings.projectOrder}
            recentDays={ui.settings.recentDays}
            recentDaysOptions={ui.settings.recentDaysOptions}
            onRecentDaysChange={(days) => ui.change({ kind: 'recentDays', days })}
            onMoveProject={(move, presentKeys) => ui.change({ kind: 'move', move, presentKeys })}
            responding={respondingIds}
            unitsBySession={shownUnits}
            listState={loaded ? 'ready' : loadFailed ? 'failed' : 'loading'}
            selectedSession={selected}
            drawer={layout.overlay}
            pinned={layout.pinned}
            onPinChange={layout.canPin ? layout.setPinned : undefined}
            onHide={layout.hide}
            theme={ui.settings.theme}
            onThemeChange={(theme) => ui.change({ kind: 'theme', theme })}
            onSignOut={authMode?.mode === 'password' ? () => void signOut() : undefined}
            onOpenSettings={() => setSettingsOpen(true)}
            onStartTour={startTour}
            onSelect={(session) => {
              selectSession(session);
              // In the drawer, picking a session returns the full screen to the content.
              if (layout.overlay) layout.hide();
            }}
          />
        )}
        {layout.open && (
          <SidebarResizer targetRef={appRef} width={sidebarRem} overlay={layout.overlay} onChange={sidebarWidth.setWidth} onReset={sidebarWidth.reset} />
        )}
        {layout.overlay && layout.open && <div className="drawer-backdrop" aria-hidden="true" onClick={layout.hide} />}
        {switcher.open && (
          <SessionSwitcher
            sessions={shownSessions}
            emptyText={
              sidebarSessions.length > 0 && shownSessions.length === 0
                ? `No conversations in the last ${ui.settings.recentDays} day(s).`
                : undefined
            }
            unitsBySession={shownUnits}
            activity={activity}
            selectedSession={selected}
            onSelect={(session) => {
              selectSession(session);
              switcher.close();
              if (layout.overlay) layout.hide();
            }}
          />
        )}
        {settingsOpen && (
          <SettingsDialog
            recentDaysOptions={ui.settings.recentDaysOptions}
            onAddDays={(days) => ui.change({ kind: 'dayOptions', op: 'add', days })}
            onRemoveDays={(days) => ui.change({ kind: 'dayOptions', op: 'remove', days })}
            onReset={() => ui.change({ kind: 'dayOptions', op: 'reset' })}
            onClose={() => setSettingsOpen(false)}
          />
        )}
        {shortcutsOpen && <ShortcutsDialog onClose={() => setShortcutsOpen(false)} onStartTour={startTour} />}
        {tour && <Tour steps={tour.steps} onStep={onTourStep} onClose={onTourClose} />}
        <Notifications
          items={notes}
          titleOf={titleOf}
          onOpen={openNote}
          onDismiss={(key) => setNotes((prev) => prev.filter((n) => n.key !== key))}
          onClear={() => setNotes([])}
          errors={errors}
          onDismissError={(message) => setErrors((prev) => prev.filter((e) => e.message !== message))}
        />
        <div className="main">
          <NodeMovedNotice status={nodeStatus} />
          {showConversation ? (
            <ConversationView
              key={selected}
              session={selectedSummary}
              units={selectedUnits ?? []}
              actionsFor={actionsFor}
              navToggle={navToggle}
              responding={selectedActivity}
              initialAnchor={selected === restored.session ? initialAnchor : null}
              onAnchorChange={(anchor) => saveViewState({ session: selected, anchor })}
              focus={focus?.sessionId === selected ? focus : null}
              readingWidth={reading.width}
              onReadingWidthChange={reading.setWidth}
              onShowShortcuts={() => setShortcutsOpen(true)}
            />
          ) : (
            <>
              {navToggle && <div className="tabs">{navToggle}</div>}
              {selectedActivity && <RespondingBanner activity={selectedActivity} />}
              {loadFailed && !loaded ? (
                <div className="placeholder">
                  <p>Could not load the conversations.</p>
                  <button type="button" className="btn" onClick={() => void loadAll()}>
                    Retry
                  </button>
                </div>
              ) : !loaded || selected ? (
                <Skeleton kind="conversation" />
              ) : (
                <div className="placeholder">Select a conversation in the sidebar to start reviewing.</div>
              )}
            </>
          )}
        </div>
      </div>
    </ErrorsContext.Provider>
  );
}
