import type { Anchor, FilePreview, NodeStatus, PreviewPage, ReviewUnit, ServerEvent, SessionActivity, SessionSummary, Source, Thread } from '../shared/types.js';
import type { UiSettings, UiSettingsPatch } from '../shared/ui-settings.js';
import { browserHubDeps, subscribeShared } from './event-hub.js';

export type { ServerEvent, SessionActivity, SessionSummary };


export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Seconds until a locked-out sign-in may be tried again (429 from /auth/login). */
    readonly retryAfterSec?: number,
    /** The parsed JSON error body, when there was one. */
    readonly data?: Record<string, unknown>,
  ) {
    super(message);
  }
}

// Auth is the HttpOnly ac_token cookie set by /auth; same-origin fetches send it.
async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method,
    credentials: 'same-origin',
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    let retryAfterSec: number | undefined;
    let data: Record<string, unknown> | undefined;
    try {
      const body: unknown = await res.json();
      if (body && typeof body === 'object' && !Array.isArray(body)) {
        data = body as Record<string, unknown>;
        if (typeof data.error === 'string') message = data.error;
        if (typeof data.retryAfterSec === 'number') retryAfterSec = data.retryAfterSec;
      }
    } catch {
      /* keep the status text */
    }
    throw new ApiError(message, res.status, retryAfterSec, data);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const enc = encodeURIComponent;

/** How the entry authenticates: the local entry uses a URL token, the external entry a password sign-in. */
export type AuthMode = { mode: 'token' } | { mode: 'password'; signedIn: boolean; username?: string };

export const api = {
  authMode: () => request<AuthMode>('GET', '/auth/mode'),
  login: (username: string, password: string) => request<void>('POST', '/auth/login', { username, password }),
  logout: () => request<void>('POST', '/auth/logout'),
  sessions: () => request<SessionSummary[]>('GET', '/api/sessions'),
  activity: () => request<SessionActivity[]>('GET', '/api/activity'),
  units: (sessionId: string) => request<ReviewUnit[]>('GET', `/api/units?session=${enc(sessionId)}`),
  addThread: (unitId: string, anchor: Anchor, question: string, parentThreadId?: string) =>
    request<Thread>('POST', `/api/units/${enc(unitId)}/threads`, { anchor, question, parentThreadId }),
  deleteThread: (threadId: string) => request<void>('DELETE', `/api/threads/${enc(threadId)}`),
  sendThread: (threadId: string) => request<Thread>('POST', `/api/threads/${enc(threadId)}/send`),
  followUp: (threadId: string, text: string) => request<Thread>('POST', `/api/threads/${enc(threadId)}/messages`, { text }),
  retry: (threadId: string) => request<Thread>('POST', `/api/threads/${enc(threadId)}/retry`),
  stopThread: (threadId: string) => request<Thread>('POST', `/api/threads/${enc(threadId)}/stop`),
  addFile: (unitId: string, path: string) => request<Source>('POST', `/api/units/${enc(unitId)}/files`, { path }),
  /** A linked file around the link's line; `page` asks for another window of it instead. */
  filePreview: (unitId: string, sourceId: string, href: string, page?: PreviewPage) =>
    request<FilePreview>(
      'GET',
      `/api/units/${enc(unitId)}/file?source=${enc(sourceId)}&href=${enc(href)}${
        !page ? '' : 'from' in page ? `&from=${page.from}` : `&until=${page.until}`
      }`,
    ),
  nodeStatus: () => request<NodeStatus>('GET', '/api/node-status'),
  uiSettings: () => request<UiSettings>('GET', '/api/ui-settings'),
  /** A stale `revision` rejects with an ApiError of status 409 whose `data` is the server's current settings. */
  saveUiSettings: (patch: UiSettingsPatch) => request<UiSettings>('PUT', '/api/ui-settings', patch),
};

/** URL of a local image referenced by one source (reply, file id, or 'msg:<messageId>') of a unit. */
export function imageUrl(unitId: string, sourceId: string, path: string): string {
  return `/api/units/${enc(unitId)}/image?source=${enc(sourceId)}&path=${enc(path)}`;
}

/**
 * Subscribe to server events. All tabs share one connection (see event-hub); it reconnects on its own.
 * Returns an unsubscribe function.
 */
export function subscribeEvents(onEvent: (e: ServerEvent) => void, onOpen?: () => void, onClosed?: () => void): () => void {
  return subscribeShared(onEvent, onOpen, browserHubDeps(), onClosed);
}
