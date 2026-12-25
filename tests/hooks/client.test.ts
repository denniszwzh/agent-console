import { execFile, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { callServer, wantsDrawingHints } from '../../src/hooks/client.js';
import { promptOutput, runPromptHook } from '../../src/hooks/claude-prompt.js';
import { panelDrawingContext } from '../../src/shared/drawing.js';

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-hooks-'));
  process.env.AGENT_CONSOLE_HOME = dir;
});
afterEach(() => {
  delete process.env.AGENT_CONSOLE_HOME;
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('callServer', () => {
  it('returns null when server.json is missing', async () => {
    expect(await callServer('GET', '/x')).toBeNull();
  });

  it('returns null when server is down within 2.5s', async () => {
    fs.writeFileSync(path.join(dir, 'token'), 'tok');
    fs.writeFileSync(path.join(dir, 'server.json'), JSON.stringify({ port: 1 }));
    const t0 = Date.now();
    expect(await callServer('POST', '/x', { a: 1 })).toBeNull();
    expect(Date.now() - t0).toBeLessThan(2500);
  });
});

describe('callServer timeout', () => {
  it('waits longer than the default when the caller asks for it', async () => {
    const srv = http.createServer((_req, res) => {
      setTimeout(() => {
        res.setHeader('Content-Type', 'application/json');
        res.end('[1]');
      }, 2_500);
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    fs.writeFileSync(path.join(dir, 'token'), 'tok');
    fs.writeFileSync(path.join(dir, 'server.json'), JSON.stringify({ port: (srv.address() as net.AddressInfo).port }));
    try {
      expect(await callServer('GET', '/x', undefined, 5_000)).toEqual([1]);
    } finally {
      srv.closeAllConnections();
      await new Promise((r) => srv.close(r));
    }
  }, 10_000);
});

describe('hang paths', () => {
  it('callServer returns null when the server accepts but never responds', async () => {
    const sockets: net.Socket[] = [];
    const srv = net.createServer((s) => sockets.push(s));
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    const port = (srv.address() as net.AddressInfo).port;
    fs.writeFileSync(path.join(dir, 'token'), 'tok');
    fs.writeFileSync(path.join(dir, 'server.json'), JSON.stringify({ port }));
    const t0 = Date.now();
    expect(await callServer('GET', '/x')).toBeNull();
    expect(Date.now() - t0).toBeLessThan(2500);
    sockets.forEach((s) => s.destroy());
    srv.close();
  });

  for (const script of ['claude-stop.js', 'claude-prompt.js']) {
    it(`${script} exits 0 silently when stdin never closes`, async () => {
      const t0 = Date.now();
      const child = spawn('node', [path.resolve('dist/hooks', script)], {
        env: { ...process.env, AGENT_CONSOLE_HOME: dir },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let out = '';
      child.stdout.on('data', (d) => (out += d));
      const code = await new Promise<number | null>((r) => child.on('close', r));
      expect(code).toBe(0);
      expect(out).toBe('');
      expect(Date.now() - t0).toBeLessThan(4000);
    }, 8000);
  }
});

describe('hook scripts', () => {
  const dist = path.resolve('dist/hooks');
  for (const script of ['claude-stop.js', 'claude-prompt.js']) {
    it(`${script} exits 0 silently with AGENT_CONSOLE_FORK=1`, () => {
      const out = execFileSync('node', [path.join(dist, script)], {
        input: '{"session_id":"s","cwd":"."}',
        env: { ...process.env, AGENT_CONSOLE_FORK: '1', AGENT_CONSOLE_HOME: dir },
        encoding: 'utf8',
      });
      expect(out).toBe('');
    });
  }

  it('promptOutput maps actions', () => {
    expect(JSON.parse(promptOutput({ action: 'block', reason: 'r' }))).toEqual({ decision: 'block', reason: 'r' });
    expect(promptOutput({ action: 'none' })).toBe('');
    expect(promptOutput(null)).toBe('');
    // The server no longer injects anything; an old answer of that shape prints nothing.
    expect(promptOutput({ action: 'inject', text: 'hi' })).toBe('');
  });
});

describe('wantsDrawingHints', () => {
  const configFile = () => path.join(dir, 'config.json');
  const desktop = { CLAUDE_CODE_ENTRYPOINT: 'claude-desktop' };

  it('is on without a config.json and with an unreadable one', () => {
    expect(wantsDrawingHints('claude', desktop)).toBe(true);
    fs.writeFileSync(configFile(), '{ not json');
    expect(wantsDrawingHints('claude', desktop)).toBe(true);
  });

  it('follows config.json drawingHints', () => {
    fs.writeFileSync(configFile(), JSON.stringify({ drawingHints: 'off' }));
    expect(wantsDrawingHints('claude', {})).toBe(false);
    expect(wantsDrawingHints('codex', {})).toBe(false);
    fs.writeFileSync(configFile(), JSON.stringify({ drawingHints: 'skip-claude-desktop' }));
    expect(wantsDrawingHints('claude', desktop)).toBe(false);
    expect(wantsDrawingHints('claude', {})).toBe(true);
    expect(wantsDrawingHints('codex', desktop)).toBe(true);
  });

  it('the prompt script in an Orca chat prints no rules but still reports the prompt', async () => {
    const urls: string[] = [];
    const srv = http.createServer((req, res) => {
      urls.push(req.url ?? '');
      res.setHeader('Content-Type', 'application/json');
      res.end('{"action":"none"}');
    });
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
    fs.writeFileSync(path.join(dir, 'token'), 'tok');
    fs.writeFileSync(path.join(dir, 'server.json'), JSON.stringify({ port: (srv.address() as net.AddressInfo).port }));
    fs.writeFileSync(configFile(), JSON.stringify({ drawingHints: 'skip-claude-desktop' }));
    try {
      const out = await new Promise<string>((resolve, reject) => {
        const child = execFile(
          'node',
          [path.resolve('dist/hooks/claude-prompt.js')],
          { env: { ...process.env, AGENT_CONSOLE_FORK: '', AGENT_CONSOLE_HOME: dir, CLAUDE_CODE_ENTRYPOINT: 'orca' }, encoding: 'utf8' },
          (e, stdout) => (e ? reject(e) : resolve(stdout)),
        );
        child.stdin?.end(JSON.stringify({ session_id: 'orca-1', prompt: 'draw a chart' }));
      });
      expect(out).toBe('');
      expect(urls).toHaveLength(1);
      expect(urls[0]).toContain('/api/hooks/claude/prompt?session=orca-1');
    } finally {
      srv.closeAllConnections();
      await new Promise((r) => srv.close(r));
    }
  }, 10_000);
});

describe('runPromptHook', () => {
  it('asks the prompt endpoint for the session and writes a block answer', async () => {
    const calls: [string, string, unknown][] = [];
    const written: string[] = [];
    const call = async (method: 'GET' | 'POST', url: string, body?: unknown) => {
      calls.push([method, url, body]);
      return { action: 'block', reason: 'wait' };
    };
    await runPromptHook('{"session_id":"sess 1"}', call, async (s) => {
      written.push(s);
    });
    expect(calls).toEqual([['GET', '/api/hooks/claude/prompt?session=sess+1', undefined]]);
    expect(written.map((s) => JSON.parse(s))).toEqual([{ decision: 'block', reason: 'wait' }]);
  });

  it('adds the panel drawing rules as context when the prompt asks for a picture', async () => {
    for (const res of [{ action: 'none' }, null]) {
      const written: string[] = [];
      await runPromptHook(
        JSON.stringify({ session_id: 's', prompt: '請把波段畫給我看' }),
        async () => res,
        async (s) => {
          written.push(s);
        },
      );
      expect(written.map((s) => JSON.parse(s))).toEqual([
        { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: panelDrawingContext() } },
      ]);
    }
  });

  it('a slow server does not cost a drawing prompt its context', async () => {
    const written: string[] = [];
    const started = Date.now();
    await runPromptHook(
      JSON.stringify({ session_id: 's', prompt: 'draw it' }),
      () => new Promise(() => {}), // never answers
      async (s) => {
        written.push(s);
      },
      50,
    );
    expect(Date.now() - started).toBeLessThan(1000);
    expect(JSON.parse(written[0]).hookSpecificOutput.additionalContext).toBe(panelDrawingContext());
  });

  it('adds no drawing context when drawingHints turns it off, and still reports the prompt', async () => {
    const calls: string[] = [];
    const written: string[] = [];
    await runPromptHook(
      JSON.stringify({ session_id: 's', prompt: 'draw it' }),
      async (_m, u) => (calls.push(u), { action: 'none' }),
      async (s) => {
        written.push(s);
      },
      1000,
      () => false,
    );
    expect(calls).toHaveLength(1);
    expect(written).toEqual([]);
  });

  it('reads drawingHints only for a drawing prompt', async () => {
    let asked = 0;
    const hints = () => (asked++, true);
    await runPromptHook(JSON.stringify({ session_id: 's', prompt: 'fix it' }), async () => null, async () => {}, 1000, hints);
    expect(asked).toBe(0);
    await runPromptHook(JSON.stringify({ session_id: 's', prompt: 'draw it' }), async () => null, async () => {}, 1000, hints);
    expect(asked).toBe(1);
  });

  it('a block answer wins over the drawing context', async () => {
    const written: string[] = [];
    await runPromptHook(
      JSON.stringify({ session_id: 's', prompt: 'draw it' }),
      async () => ({ action: 'block', reason: 'wait' }),
      async (s) => {
        written.push(s);
      },
    );
    expect(written.map((s) => JSON.parse(s))).toEqual([{ decision: 'block', reason: 'wait' }]);
  });

  it('writes nothing and posts nothing for a none answer or an old inject answer', async () => {
    for (const res of [{ action: 'none' }, { action: 'inject', text: 'x', unitId: 'u1' }]) {
      const posts: string[] = [];
      const written: string[] = [];
      await runPromptHook(
        '{"session_id":"s"}',
        async (m, u) => (m === 'POST' ? (posts.push(u), {}) : res),
        async (s) => {
          written.push(s);
        },
      );
      expect(posts).toEqual([]);
      expect(written).toEqual([]);
    }
  });
});
