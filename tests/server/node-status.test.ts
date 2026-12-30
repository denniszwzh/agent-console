import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/server/app.js';
import { EventBus } from '../../src/server/events.js';
import { start } from '../../src/server/main.js';
import { NodeWatch } from '../../src/server/node-status.js';
import { UnitStore } from '../../src/server/store.js';
import type { ServerEvent } from '../../src/shared/types.js';

// The real adapter needs the built guard script; no agent runs here.
vi.mock('../../src/agents/claude.js', () => ({ createClaudeAdapter: () => ({}) }));

const NODE = '/opt/node/bin/node';
const LINK = '/opt/link/node';

let home: string;
let prev: string | undefined;
let app: FastifyInstance | undefined;
beforeEach(() => {
  prev = process.env.AGENT_CONSOLE_HOME;
  home = fs.mkdtempSync(path.join(tmpdir(), 'ac-node-status-'));
  process.env.AGENT_CONSOLE_HOME = home;
});
afterEach(async () => {
  await app?.close();
  app = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  if (prev === undefined) delete process.env.AGENT_CONSOLE_HOME;
  else process.env.AGENT_CONSOLE_HOME = prev;
  fs.rmSync(home, { recursive: true, force: true });
});

const fail = (code: string) => Object.assign(new Error(code), { code });

/** A watch over made-up files: `files[name]` is the error code its stat fails with, or absent when it is there. */
function watch(o: { locations?: string[]; startsAtLogin?: () => boolean; intervalMs?: number } = {}) {
  const files: Record<string, string | undefined> = {};
  const bus = new EventBus();
  const events: ServerEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const stat = vi.fn(async (file: string) => {
    const code = files[file];
    if (code) throw fail(code);
    return {};
  });
  const w = new NodeWatch({ bus, locations: [NODE], stat, ...o });
  return { w, files, events, stat };
}

const moved = (startsAtLogin = false): ServerEvent => ({ type: 'node-status.updated', status: { moved: true, startsAtLogin } });
const back: ServerEvent = { type: 'node-status.updated', status: { moved: false, startsAtLogin: false } };

describe('NodeWatch', () => {
  it('starts as not moved and stays silent while the file is there', async () => {
    const { w, events } = watch();
    expect(w.status()).toEqual({ moved: false, startsAtLogin: false });
    await w.check();
    await w.check();
    expect(events).toEqual([]);
  });

  it.each(['ENOENT', 'ENOTDIR'])('says moved after two checks in a row found nothing (%s), once', async (code) => {
    const { w, files, events } = watch();
    files[NODE] = code;
    await w.check();
    expect(w.status().moved).toBe(false);
    await w.check();
    expect(w.status().moved).toBe(true);
    await w.check();
    expect(events).toEqual([moved()]);
  });

  it('counts again when the file came back in between', async () => {
    const { w, files, events } = watch();
    for (const code of ['ENOENT', undefined, 'ENOENT']) {
      files[NODE] = code;
      await w.check();
    }
    expect(w.status().moved).toBe(false);
    expect(events).toEqual([]);
  });

  it('does not say moved while another location is still there', async () => {
    const { w, files, events } = watch({ locations: [NODE, LINK] });
    files[NODE] = 'ENOENT';
    await w.check();
    await w.check();
    expect(events).toEqual([]);
    files[LINK] = 'ENOENT';
    await w.check();
    await w.check();
    expect(events).toEqual([moved()]);
  });

  it('keeps the present state when it cannot be told', async () => {
    const { w, files, events } = watch();
    files[NODE] = 'EACCES';
    await w.check();
    await w.check();
    expect(w.status().moved).toBe(false);
    files[NODE] = 'ENOENT';
    await w.check();
    files[NODE] = 'EACCES';
    await w.check();
    expect(w.status().moved).toBe(false);
    files[NODE] = 'ENOENT';
    await w.check();
    expect(w.status().moved).toBe(true);
    files[NODE] = 'EACCES';
    await w.check();
    expect(w.status().moved).toBe(true);
    expect(events).toEqual([moved()]);
  });

  it('takes the notice back at the next check after the file returns', async () => {
    const { w, files, events } = watch({ startsAtLogin: () => true });
    files[NODE] = 'ENOENT';
    await w.check();
    await w.check();
    delete files[NODE];
    await w.check();
    await w.check();
    expect(w.status()).toEqual({ moved: false, startsAtLogin: false });
    expect(events).toEqual([moved(true), back]);
  });

  it('asks about start at login only when moved becomes true', async () => {
    const startsAtLogin = vi.fn(() => true);
    const { w, files } = watch({ startsAtLogin });
    await w.check();
    files[NODE] = 'ENOENT';
    await w.check();
    expect(startsAtLogin).not.toHaveBeenCalled();
    await w.check();
    await w.check();
    expect(startsAtLogin).toHaveBeenCalledOnce();
    expect(w.status()).toEqual({ moved: true, startsAtLogin: true });
  });

  it('counts a start-at-login question that throws as no', async () => {
    const { w, files, events } = watch({
      startsAtLogin: () => {
        throw new Error('no');
      },
    });
    files[NODE] = 'ENOENT';
    await w.check();
    await w.check();
    expect(events).toEqual([moved(false)]);
  });

  it('checks every 30 seconds after start() and no more after stop()', async () => {
    vi.useFakeTimers();
    const { w, stat } = watch();
    w.start();
    w.start();
    await vi.advanceTimersByTimeAsync(29_999);
    expect(stat).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(stat).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(stat).toHaveBeenCalledTimes(2);
    w.stop();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(stat).toHaveBeenCalledTimes(2);
  });

  it('ignores a check that was still waiting for the disk when it was stopped', async () => {
    let gone!: () => void;
    const stat = vi.fn(() => new Promise<unknown>((_, reject) => (gone = () => reject(fail('ENOENT')))));
    const startsAtLogin = vi.fn(() => true);
    const bus = new EventBus();
    const events: ServerEvent[] = [];
    bus.subscribe((e) => events.push(e));
    const w = new NodeWatch({ bus, locations: [NODE], stat, startsAtLogin });
    const first = w.check();
    gone();
    await first;
    const second = w.check(); // The second miss, which would say moved.
    w.stop();
    gone();
    await second;
    expect(w.status()).toEqual({ moved: false, startsAtLogin: false });
    expect(startsAtLogin).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });

  it('does not start a check while the last one has not returned', async () => {
    vi.useFakeTimers();
    let answer!: () => void;
    const stat = vi.fn(() => new Promise<unknown>((resolve) => (answer = () => resolve({}))));
    const w = new NodeWatch({ bus: new EventBus(), locations: [NODE], stat, intervalMs: 10 });
    w.start();
    await vi.advanceTimersByTimeAsync(50);
    expect(stat).toHaveBeenCalledTimes(1);
    answer();
    await vi.advanceTimersByTimeAsync(10);
    expect(stat).toHaveBeenCalledTimes(2);
    w.stop();
  });
});

describe('GET /api/node-status', () => {
  const PORT = 4317;
  const HOST = `127.0.0.1:${PORT}`;
  const get = (a: FastifyInstance, auth = true) =>
    a.inject({ method: 'GET', url: '/api/node-status', headers: { host: HOST, ...(auth ? { authorization: 'Bearer secret' } : {}) } });
  const build = (nodeWatch?: NodeWatch) =>
    (app = buildApp({ store: new UnitStore(), token: 'secret', port: PORT, webRoot: path.join(home, 'no-web'), nodeWatch }));

  it('needs a sign-in', async () => {
    expect((await get(build(watch().w), false)).statusCode).toBe(401);
  });

  it('answers the state and nothing else', async () => {
    const { w, files } = watch({ startsAtLogin: () => true });
    const a = build(w);
    files[NODE] = 'ENOENT';
    await w.check();
    await w.check();
    expect((await get(a)).json()).toStrictEqual({ moved: true, startsAtLogin: true });
  });

  it('answers "not moved" without a watch', async () => {
    expect((await get(build())).json()).toStrictEqual({ moved: false, startsAtLogin: false });
  });
});

describe('server start and the Node.js watch', () => {
  it('starts one watch with the given question and stops it on close', async () => {
    fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ port: 0 })); // Any free port.
    vi.stubEnv('CLAUDE_CONFIG_DIR', path.join(home, 'claude'));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const started = vi.spyOn(NodeWatch.prototype, 'start');
    const stopped = vi.spyOn(NodeWatch.prototype, 'stop');
    const startsAtLogin = vi.fn(() => true);
    try {
      const a = await start({ showToken: false, startsAtLogin });
      app = a;
      expect(started).toHaveBeenCalledOnce();
      const w = started.mock.contexts[0] as NodeWatch;
      vi.spyOn(fs.promises, 'stat').mockRejectedValue(fail('ENOENT'));
      await w.check();
      await w.check();
      expect(w.status()).toEqual({ moved: true, startsAtLogin: true });
      expect(stopped).not.toHaveBeenCalled();
      await a.close();
      app = undefined;
      expect(stopped).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
