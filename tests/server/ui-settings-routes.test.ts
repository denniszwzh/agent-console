import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildApp } from '../../src/server/app.js';
import { EventBus } from '../../src/server/events.js';
import { UnitStore } from '../../src/server/store.js';
import { UiSettingsStore } from '../../src/server/ui-settings.js';
import type { ServerEvent } from '../../src/shared/types.js';

const TOKEN = 'secret-token';
const PORT = 4317;
const HOST = `127.0.0.1:${PORT}`;
const AUTH = { host: HOST, authorization: `Bearer ${TOKEN}` };
let home: string;
let prev: string | undefined;

beforeEach(() => {
  prev = process.env.AGENT_CONSOLE_HOME;
  home = mkdtempSync(join(tmpdir(), 'ac-ui-settings-'));
  process.env.AGENT_CONSOLE_HOME = home;
});
afterEach(() => {
  vi.restoreAllMocks();
  if (prev === undefined) delete process.env.AGENT_CONSOLE_HOME;
  else process.env.AGENT_CONSOLE_HOME = prev;
  rmSync(home, { recursive: true, force: true });
});

function mk(uiSettings?: UiSettingsStore) {
  const bus = new EventBus();
  const events: ServerEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const app = buildApp({ store: new UnitStore(), token: TOKEN, port: PORT, bus, uiSettings });
  return { app, events };
}

const put = (app: ReturnType<typeof mk>['app'], payload: unknown, headers: Record<string, string> = AUTH) =>
  app.inject({ method: 'PUT', url: '/api/ui-settings', headers, payload: payload as object });

describe('ui settings routes', () => {
  it('requires auth', async () => {
    const res = await mk().app.inject({ method: 'GET', url: '/api/ui-settings', headers: { host: HOST } });
    expect(res.statusCode).toBe(401);
  });

  it('returns defaults', async () => {
    const res = await mk().app.inject({ method: 'GET', url: '/api/ui-settings', headers: AUTH });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ revision: 0, projectOrder: [], recentDays: null, recentDaysOptions: [1, 3, 7, 14, 30], theme: 'system', tourSeen: [], tourSkipped: false });
  });

  it('saves a patch and emits the new settings', async () => {
    const { app, events } = mk();
    const res = await put(app, { revision: 0, recentDays: 3 });
    expect(res.statusCode).toBe(200);
    expect(res.json().revision).toBe(1);
    expect(events).toEqual([{ type: 'ui-settings.updated', settings: res.json() }]);
    const get = await app.inject({ method: 'GET', url: '/api/ui-settings', headers: AUTH });
    expect(get.json()).toEqual(res.json());
    expect(existsSync(join(home, 'ui-settings.json'))).toBe(true);
  });

  it('saves day options and emits them', async () => {
    const { app, events } = mk();
    const res = await put(app, { revision: 0, recentDaysOptions: [5] });
    expect(res.statusCode).toBe(200);
    expect(res.json().recentDaysOptions).toEqual([5]);
    expect(events).toEqual([{ type: 'ui-settings.updated', settings: res.json() }]);
  });

  it('rejects an empty day options list', async () => {
    const { app, events } = mk();
    const res = await put(app, { revision: 0, recentDaysOptions: [] });
    expect(res.statusCode).toBe(400);
    expect(events).toEqual([]);
  });

  it('answers 409 with the current settings on a stale revision', async () => {
    const { app, events } = mk();
    await put(app, { revision: 0, recentDays: 3 });
    events.length = 0;
    const res = await put(app, { revision: 0, recentDays: 7 });
    expect(res.statusCode).toBe(409);
    expect(res.json().revision).toBe(1);
    expect(res.json().recentDays).toBe(3);
    expect(events).toEqual([]);
  });

  it('answers 400 on invalid input', async () => {
    const { app, events } = mk();
    expect((await put(app, { revision: 0, recentDays: 0 })).statusCode).toBe(400);
    expect((await put(app, { revision: 0 })).statusCode).toBe(400);
    expect(events).toEqual([]);
    expect(existsSync(join(home, 'ui-settings.json'))).toBe(false);
  });

  it('answers 500 when saving fails', async () => {
    const store = new UiSettingsStore();
    vi.spyOn(store, 'update').mockImplementation(() => {
      throw new Error('disk full');
    });
    const { app, events } = mk(store);
    const res = await put(app, { revision: 0, recentDays: 3 });
    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({ error: 'settings could not be saved' });
    expect(events).toEqual([]);
  });

  it('rejects a foreign Origin on PUT', async () => {
    const { app } = mk();
    const res = await put(app, { revision: 0, recentDays: 3 }, { ...AUTH, origin: 'http://evil.com' });
    expect(res.statusCode).toBe(403);
  });

  it('both entries share one store', async () => {
    const store = new UiSettingsStore();
    const a = mk(store);
    const b = mk(store);
    await put(a.app, { revision: 0, recentDays: 14 });
    const res = await b.app.inject({ method: 'GET', url: '/api/ui-settings', headers: AUTH });
    expect(res.json()).toMatchObject({ revision: 1, recentDays: 14 });
  });
  it('saves the theme and emits it', async () => {
    const { app, events } = mk();
    const res = await put(app, { revision: 0, theme: 'dark' });
    expect(res.statusCode).toBe(200);
    expect(res.json().theme).toBe('dark');
    expect(events).toEqual([{ type: 'ui-settings.updated', settings: res.json() }]);
  });

  it('pin: rejects a theme it does not know and writes nothing', async () => {
    const { app, events } = mk();
    for (const theme of ['blue', 'Dark', null, 1]) expect((await put(app, { revision: 0, theme })).statusCode).toBe(400);
    expect(events).toEqual([]);
    expect(existsSync(join(home, 'ui-settings.json'))).toBe(false);
  });
});
