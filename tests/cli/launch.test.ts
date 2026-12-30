import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AutostartEnv } from '../../src/cli/autostart.js';
import { startsAtLogin } from '../../src/cli/launch.js';
import { launch, OPEN_BROWSER_TIMEOUT_MS, openBrowser } from '../../src/cli/main.js';
import { buildApp } from '../../src/server/app.js';
import { ensureToken, writeServerInfo } from '../../src/server/paths.js';
import { UnitStore } from '../../src/server/store.js';

let home: string;
let prev: string | undefined;
beforeEach(() => {
  prev = process.env.AGENT_CONSOLE_HOME;
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-launch-'));
  process.env.AGENT_CONSOLE_HOME = home;
});
afterEach(() => {
  if (prev === undefined) delete process.env.AGENT_CONSOLE_HOME;
  else process.env.AGENT_CONSOLE_HOME = prev;
  fs.rmSync(home, { recursive: true, force: true });
});

const inUse = () => Promise.reject(Object.assign(new Error('listen EADDRINUSE: address already in use 127.0.0.1:4317'), { code: 'EADDRINUSE' }));

function deps(over: Partial<Parameters<typeof launch>[0]> = {}) {
  return {
    start: vi.fn(async () => {}),
    probe: vi.fn(async () => false),
    openBrowser: vi.fn(),
    error: vi.fn(),
    log: vi.fn(),
    ...over,
  };
}

const freePort = () =>
  new Promise<number>((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address() as net.AddressInfo;
      s.close(() => resolve(port));
    });
  });

describe('launch (final review item 12)', () => {
  it('starts the server and opens the browser', async () => {
    const d = deps();
    expect(await launch(d)).toBeNull();
    expect(d.openBrowser).toHaveBeenCalledWith(expect.stringMatching(/^http:\/\/127\.0\.0\.1:4317\/auth\?token=/));
  });

  it('port in use by a live Agent Console: opens the browser on it and exits 0', async () => {
    writeServerInfo(4400);
    const d = deps({ start: vi.fn(inUse), probe: vi.fn(async () => true) });
    expect(await launch(d)).toBe(0);
    expect(d.openBrowser).toHaveBeenCalledWith(`http://127.0.0.1:4400/auth?token=${ensureToken()}`);
    expect(d.log).toHaveBeenCalledWith(expect.stringContaining('already running'));
  });

  it('port in use by a live Agent Console: waits for the browser opener before returning', async () => {
    // The CLI exits right after launch() returns, and on Windows that kills the opener's child process.
    writeServerInfo(4400);
    let finish!: () => void;
    const opened = new Promise<void>((resolve) => (finish = resolve));
    const d = deps({ start: vi.fn(inUse), probe: vi.fn(async () => true), openBrowser: vi.fn(() => opened) });
    let returned = false;
    const done = launch(d).then((code) => {
      returned = true;
      return code;
    });
    await new Promise((r) => setTimeout(r, 20));
    expect(d.openBrowser).toHaveBeenCalled();
    expect(returned).toBe(false);
    finish();
    expect(await done).toBe(0);
  });

  it('open: false does not open the browser and starts without the token', async () => {
    const d = deps();
    expect(await launch({ ...d, open: false })).toBeNull();
    expect(d.openBrowser).not.toHaveBeenCalled();
    expect(d.start).toHaveBeenCalledWith({ showToken: false, startsAtLogin: expect.any(Function) });
    expect(d.log.mock.calls.map((c) => String(c[0])).join('\n')).not.toContain('token=');
  });

  it('open: false with a live Agent Console on the port does not open the browser', async () => {
    writeServerInfo(4400);
    const d = deps({ start: vi.fn(inUse), probe: vi.fn(async () => true) });
    expect(await launch({ ...d, open: false })).toBe(0);
    expect(d.openBrowser).not.toHaveBeenCalled();
    expect(d.log.mock.calls.map((c) => String(c[0])).join('\n')).not.toContain('token=');
  });

  it('port in use by something else: prints a clear EADDRINUSE message and exits 1', async () => {
    const d = deps({ start: vi.fn(inUse) });
    expect(await launch(d)).toBe(1);
    expect(d.openBrowser).not.toHaveBeenCalled();
    const msg = d.error.mock.calls.map((c) => String(c[0])).join('\n');
    expect(msg).toContain('EADDRINUSE');
    expect(msg).toContain('4317');
    expect(msg).toContain('config.json');
  });

  it('rethrows other start errors', async () => {
    await expect(launch(deps({ start: vi.fn(async () => Promise.reject(new Error('boom'))) }))).rejects.toThrow('boom');
  });

  it('the default probe recognises a real running Agent Console via server.json and the token', async () => {
    const port = await freePort();
    const token = ensureToken();
    const app = buildApp({ store: new UnitStore(), token, port });
    await app.listen({ host: '127.0.0.1', port });
    try {
      writeServerInfo(port);
      const d = deps({ start: vi.fn(inUse) });
      delete (d as Partial<typeof d>).probe;
      expect(await launch(d)).toBe(0);
      expect(d.openBrowser).toHaveBeenCalledWith(`http://127.0.0.1:${port}/auth?token=${token}`);
    } finally {
      await app.close();
    }
  });

  it('the default probe waits for a busy Agent Console instead of calling the port taken by something else', async () => {
    // A server that has just started can take seconds to answer while it reads the transcripts.
    const token = ensureToken();
    const srv = http.createServer((req, res) => {
      if (req.url !== '/api/activity' || req.headers.authorization !== `Bearer ${token}`) return; // never answers
      setTimeout(() => {
        res.setHeader('Content-Type', 'application/json');
        res.end('[]');
      }, 2_500);
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    try {
      writeServerInfo((srv.address() as net.AddressInfo).port);
      const d = deps({ start: vi.fn(inUse) });
      delete (d as Partial<typeof d>).probe;
      expect(await launch(d)).toBe(0);
      expect(d.error).not.toHaveBeenCalled();
      expect(d.openBrowser).toHaveBeenCalledOnce();
    } finally {
      srv.closeAllConnections();
      await new Promise((r) => srv.close(r));
    }
  }, 10_000);
});

describe('startsAtLogin', () => {
  const env = (platform: AutostartEnv['platform']): AutostartEnv => ({
    platform,
    nodePath: 'node',
    mainJs: 'main.js',
    startupDir: path.join(home, 'startup'),
    systemdUserDir: path.join(home, 'systemd'),
    serviceEnv: { PATH: '' },
    exec: () => Promise.reject(new Error('no program is started for this')),
  });
  const write = (dir: string, name: string) => {
    fs.mkdirSync(path.join(home, dir), { recursive: true });
    fs.writeFileSync(path.join(home, dir, name), '');
  };

  it.each([
    ['windows', 'startup', 'Agent Console.lnk'],
    ['linux', 'systemd', 'agent-console.service'],
  ] as const)('%s: true only when the start-at-login file exists', (platform, dir, name) => {
    expect(startsAtLogin(env(platform))).toBe(false);
    write(dir, name);
    expect(startsAtLogin(env(platform))).toBe(true);
  });

  it('wsl: always false', () => {
    write('startup', 'Agent Console.lnk');
    write('systemd', 'agent-console.service');
    expect(startsAtLogin(env('wsl'))).toBe(false);
  });
});

describe('openBrowser', () => {
  type Exec = NonNullable<Parameters<typeof openBrowser>[1]>;

  it('resolves only once the opener command has finished', async () => {
    let callback!: () => void;
    const exec = vi.fn(((_cmd: string, _args: string[], cb: () => void) => {
      callback = cb;
    }) as Exec);
    let resolved = false;
    const p = openBrowser('http://127.0.0.1:4317/', exec).then(() => (resolved = true));
    await new Promise((r) => setTimeout(r, 20));
    expect(exec).toHaveBeenCalledTimes(1);
    expect(resolved).toBe(false);
    callback();
    await p;
    expect(resolved).toBe(true);
  });

  it('passes the URL to the platform opener', async () => {
    const exec = vi.fn(((_cmd: string, _args: string[], cb: () => void) => cb()) as Exec);
    await openBrowser('http://127.0.0.1:4317/x', exec);
    const [cmd, args] = exec.mock.calls[0];
    expect(args[args.length - 1]).toBe('http://127.0.0.1:4317/x');
    if (process.platform === 'win32') expect([cmd, ...args]).toEqual(['cmd', '/c', 'start', '', 'http://127.0.0.1:4317/x']);
  });

  it('resolves (best effort) when the opener fails or throws', async () => {
    await expect(openBrowser('http://x/', vi.fn(((_c: string, _a: string[], cb: (e: Error) => void) => cb(new Error('nope'))) as Exec))).resolves.toBeUndefined();
    await expect(
      openBrowser(
        'http://x/',
        vi.fn((() => {
          throw new Error('spawn failed');
        }) as Exec),
      ),
    ).resolves.toBeUndefined();
  });

  it('does not wait forever for an opener that never returns', async () => {
    vi.useFakeTimers();
    try {
      const p = openBrowser('http://x/', vi.fn((() => {}) as Exec));
      await vi.advanceTimersByTimeAsync(OPEN_BROWSER_TIMEOUT_MS);
      await expect(p).resolves.toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});
