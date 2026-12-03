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

export interface UiSettingsSync {
  /** The confirmed settings with every queued change applied on top. */
  settings: UiSettings;
  /** Show a change at once and save it; changes are sent one at a time, in order. */
  change(intent: UiIntent): void;
  /** Settings pushed by the server (an event); taken only when newer than the confirmed ones. */
  receive(s: UiSettings): void;
  /**
   * Fetch the settings. Without `force` they are taken only when newer than the confirmed ones; with `force` they
   * replace them (reconnect, error recovery, or the file was deleted and the revision restarted). Never rejects: a
   * failed request is reported through `onError` once and the settings stay as they are; a malformed answer is
   * ignored with a warning.
   */
  reload(force?: boolean): Promise<void>;
}

/**
 * Keeps the sidebar settings in sync with the server. All state lives in refs and is driven by promise chains,
 * so StrictMode's double effects cannot start anything twice. The hook loads nothing by itself: call `reload`.
 */
export function useUiSettings(client: UiSettingsClient, onError: (e: unknown) => void): UiSettingsSync {
  const clientRef = useRef(client);
  clientRef.current = client;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const confirmedRef = useRef<UiSettings>({ ...DEFAULT_UI_SETTINGS, projectOrder: [] });
  const queueRef = useRef<UiIntent[]>([]);
  const sendingRef = useRef(false);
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

  /** GET the settings and take them (newer-wins, or unconditionally with `force`); rejects when the GET fails. */
  const fetchSettings = useCallback(
    async (force: boolean) => {
      const answer = await clientRef.current.get();
      if (!isUiSettings(answer)) {
        console.warn('[ui-settings] ignoring a malformed settings answer');
        return;
      }
      if (force) {
        confirmedRef.current = answer;
        bump();
      } else {
        confirm(answer);
      }
    },
    [bump, confirm],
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
          if (!(e instanceof ApiError && e.status === 409 && isUiSettings(e.data))) throw e;
          // Someone else saved first: replay the intent once on top of the server's settings.
          const server = e.data;
          confirm(server);
          answer = await clientRef.current.put(patchFor(server, intent));
        }
        if (!isUiSettings(answer)) throw new Error('The server sent malformed settings');
        confirm(answer);
        queueRef.current = queueRef.current.slice(1);
        bump();
      } catch (e) {
        // Later intents were computed against state that no longer holds: drop them all and resync.
        queueRef.current = [];
        sendingRef.current = false;
        bump();
        onErrorRef.current(e);
        fetchSettings(true).catch(() => {
          /* this failure was already reported above */
        });
        return;
      }
    }
    sendingRef.current = false;
  }, [bump, confirm, fetchSettings]);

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

  const receive = useCallback((s: UiSettings) => confirm(s), [confirm]);

  // `version` changes whenever the refs behind the shown settings do.
  const settings = useMemo(
    () => queueRef.current.reduce(applyIntent, confirmedRef.current),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [version],
  );

  return { settings, change, receive, reload };
}
