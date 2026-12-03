import { useCallback, useMemo, useRef, useState } from 'react';
import { DEFAULT_UI_SETTINGS, isUiSettings, type UiSettings, type UiSettingsPatch } from '../shared/ui-settings.js';
import { ApiError } from './api.js';
import { applyMove, type ProjectMove } from './project-order.js';

/** A change the user made, kept as an intent so it can be replayed on top of newer server settings. */
export type UiIntent =
  | { kind: 'recentDays'; days: number | null }
  | { kind: 'move'; move: ProjectMove; presentKeys: string[] };

/** The answers are validated with `isUiSettings` before use. */
export interface UiSettingsClient {
  get(): Promise<unknown>;
  put(patch: UiSettingsPatch): Promise<unknown>;
}

/** Apply an intent to settings; the revision is left unchanged. */
export function applyIntent(settings: UiSettings, intent: UiIntent): UiSettings {
  if (intent.kind === 'recentDays') return { ...settings, recentDays: intent.days };
  return { ...settings, projectOrder: applyMove(settings.projectOrder, intent.presentKeys, intent.move) };
}

/** The PUT body for an intent based on `base`: only the field the intent touches, plus base's revision. */
function patchFor(base: UiSettings, intent: UiIntent): UiSettingsPatch {
  const next = applyIntent(base, intent);
  return intent.kind === 'recentDays'
    ? { revision: base.revision, recentDays: next.recentDays }
    : { revision: base.revision, projectOrder: next.projectOrder };
}

/** A 409 whose body is the server's current settings. */
function isConflict(e: unknown): e is ApiError & { data: UiSettings } {
  return e instanceof ApiError && e.status === 409 && isUiSettings(e.data);
}

export interface UiSettingsSync {
  /** The confirmed settings with every queued change applied on top. */
  settings: UiSettings;
  /** Show a change at once and save it; changes are sent one at a time, in order. */
  change(intent: UiIntent): void;
  /**
   * Settings pushed by the server (an event); taken only when newer than the confirmed ones. While a PUT is in
   * flight they are held back until it settles (see `useUiSettings`).
   */
  receive(s: UiSettings): void;
  /**
   * Fetch the settings. Without `force` they are taken only when newer than the confirmed ones; with `force` they
   * replace them (reconnect, error recovery, or the file was deleted and the revision restarted). Never rejects: a
   * failed request is reported through `onError` once and the settings stay as they are; a malformed answer is
   * ignored with a warning. While a PUT is in flight the answer is held back until it settles.
   */
  reload(force?: boolean): Promise<void>;
}

/** Server settings that arrived while a PUT was in flight; `force` when a forced reload is among them. */
interface Deferred {
  settings: UiSettings;
  force: boolean;
}

/**
 * Keeps the sidebar settings in sync with the server. All state lives in refs and is driven by promise chains,
 * so StrictMode's double effects cannot start anything twice. The hook loads nothing by itself: call `reload`.
 *
 * While a PUT is in flight, settings from events and reloads are held back: the server emits its event (and may
 * answer a GET) after the write but before the PUT answer, so taking them at once would apply the in-flight intent
 * twice, which undoes a swap on screen. Once the PUT settles its answer is taken first, then the held-back value.
 */
export function useUiSettings(client: UiSettingsClient, onError: (e: unknown) => void): UiSettingsSync {
  const clientRef = useRef(client);
  clientRef.current = client;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const confirmedRef = useRef<UiSettings>({
    ...DEFAULT_UI_SETTINGS,
    projectOrder: [],
    recentDaysOptions: [...DEFAULT_UI_SETTINGS.recentDaysOptions],
  });
  const queueRef = useRef<UiIntent[]>([]);
  const sendingRef = useRef(false);
  const deferredRef = useRef<Deferred | null>(null);
  const [version, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);

  /** Newer wins: take `s` only when its revision is above the confirmed one. */
  const confirm = useCallback(
    (s: UiSettings) => {
      if (s.revision <= confirmedRef.current.revision) return;
      confirmedRef.current = s;
      bump();
    },
    [bump],
  );

  /** Take `s` whatever its revision (it is authoritative). */
  const replace = useCallback(
    (s: UiSettings) => {
      confirmedRef.current = s;
      bump();
    },
    [bump],
  );

  /** Take server settings now, or hold them back while a PUT is in flight (the newest one is kept). */
  const take = useCallback(
    (s: UiSettings, force: boolean) => {
      if (!sendingRef.current) {
        if (force) replace(s);
        else confirm(s);
        return;
      }
      const held = deferredRef.current;
      if (force) deferredRef.current = { settings: s, force: true };
      else if (!held) deferredRef.current = { settings: s, force: false };
      else if (s.revision > held.settings.revision) deferredRef.current = { settings: s, force: held.force };
    },
    [confirm, replace],
  );

  /**
   * Take what was held back while a PUT was in flight; call it after the PUT's answer was taken. After a PUT that
   * succeeded even a forced value only wins when newer: a lower revision is a read from before that write.
   */
  const takeDeferred = useCallback(
    (putSucceeded: boolean) => {
      const held = deferredRef.current;
      deferredRef.current = null;
      if (!held) return;
      if (held.force && !putSucceeded) replace(held.settings);
      else confirm(held.settings);
    },
    [confirm, replace],
  );

  /** GET the settings and take them (newer-wins, or unconditionally with `force`); rejects when the GET fails. */
  const fetchSettings = useCallback(
    async (force: boolean) => {
      const answer = await clientRef.current.get();
      if (!isUiSettings(answer)) {
        console.warn('[ui-settings] ignoring a malformed settings answer');
        return;
      }
      take(answer, force);
    },
    [take],
  );

  const reload = useCallback(
    async (force = false) => {
      try {
        await fetchSettings(force);
      } catch (e) {
        onErrorRef.current(e);
      }
    },
    [fetchSettings],
  );

  const send = useCallback(async () => {
    while (queueRef.current.length > 0) {
      const intent = queueRef.current[0];
      try {
        let answer: unknown;
        try {
          answer = await clientRef.current.put(patchFor(confirmedRef.current, intent));
        } catch (e) {
          if (!isConflict(e)) throw e;
          // Someone else saved first: replay the intent once on top of the server's settings. The 409 body is
          // authoritative, even with a lower revision (the server restarted its revisions).
          const server = e.data;
          replace(server);
          try {
            answer = await clientRef.current.put(patchFor(server, intent));
          } catch (again) {
            if (isConflict(again)) throw new Error('Settings changed elsewhere; reloaded.');
            throw again;
          }
        }
        if (!isUiSettings(answer)) throw new Error('The server sent malformed settings');
        confirm(answer);
        queueRef.current = queueRef.current.slice(1);
        takeDeferred(true);
        bump();
      } catch (e) {
        // Later intents were computed against state that no longer holds: drop them all and resync.
        queueRef.current = [];
        sendingRef.current = false;
        takeDeferred(false);
        bump();
        onErrorRef.current(e);
        fetchSettings(true).catch(() => {
          /* this failure was already reported above */
        });
        return;
      }
    }
    sendingRef.current = false;
  }, [bump, confirm, replace, takeDeferred, fetchSettings]);

  const change = useCallback(
    (intent: UiIntent) => {
      queueRef.current = [...queueRef.current, intent];
      bump();
      if (sendingRef.current) return;
      sendingRef.current = true;
      void send();
    },
    [bump, send],
  );

  const receive = useCallback((s: UiSettings) => take(s, false), [take]);

  // `version` changes whenever the refs behind the shown settings do.
  const settings = useMemo(
    () => queueRef.current.reduce(applyIntent, confirmedRef.current),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [version],
  );

  return { settings, change, receive, reload };
}
