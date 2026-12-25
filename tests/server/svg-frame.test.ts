import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { buildApp } from '../../src/server/app.js';
import { SVG_FRAME_HTML } from '../../src/server/svg-frame.js';
import { FRAME_NAV_MESSAGE } from '../../src/shared/nav-message.js';
import { UnitStore } from '../../src/server/store.js';

const HOST = '127.0.0.1:4317';
let home: string;
let prev: string | undefined;

beforeEach(() => {
  prev = process.env.AGENT_CONSOLE_HOME;
  home = mkdtempSync(join(tmpdir(), 'ac-svgframe-'));
  process.env.AGENT_CONSOLE_HOME = home;
});
afterEach(() => {
  if (prev === undefined) delete process.env.AGENT_CONSOLE_HOME;
  else process.env.AGENT_CONSOLE_HOME = prev;
  rmSync(home, { recursive: true, force: true });
});

const mk = () => buildApp({ store: new UnitStore(), token: 't', port: 4317 });

describe('/svg-frame (isolated frame for scripted svg)', () => {
  it('is served without a token, as HTML, under a sandboxing CSP with no network access', async () => {
    const res = await mk().inject({ method: 'GET', url: '/svg-frame', headers: { host: HOST } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/html/);
    const csp = String(res.headers['content-security-policy']);
    const directives = csp.split(';').map((d) => d.trim());
    // Scripts run, but in an opaque origin: no cookies, no same-origin API access.
    expect(directives).toContain('sandbox allow-scripts');
    expect(csp).not.toContain('allow-same-origin');
    expect(directives).toContain("default-src 'none'");
    expect(directives).toContain("connect-src 'none'");
    expect(directives).toContain("form-action 'none'");
    expect(directives).toContain("frame-ancestors 'self'");
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('only takes markup from its parent window, once', async () => {
    const res = await mk().inject({ method: 'GET', url: '/svg-frame', headers: { host: HOST } });
    expect(res.body).toContain("addEventListener('message'");
    expect(res.body).toContain('e.source !== parent');
  });

  it('runs the posted svg and its script, takes one message only, and only from its parent', () => {
    // Top level, so the window is its own parent.
    const dom = new JSDOM(SVG_FRAME_HTML, { runScripts: 'dangerously' });
    const { window } = dom;
    const post = (data: unknown, source: unknown = window) =>
      window.dispatchEvent(new window.MessageEvent('message', { data, source: source as Window }));
    post('<svg xmlns="http://www.w3.org/2000/svg"><g id="evil"/></svg>', {});
    expect(window.document.getElementById('evil')).toBeNull();
    post(
      '<svg xmlns="http://www.w3.org/2000/svg"><g id="plots"/><script><![CDATA[' +
        'document.getElementById("plots").setAttribute("data-drawn", "yes");' +
        ']]></script></svg>',
    );
    expect(window.document.getElementById('plots')?.getAttribute('data-drawn')).toBe('yes');
    post('<svg xmlns="http://www.w3.org/2000/svg"><g id="second"/></svg>');
    expect(window.document.getElementById('second')).toBeNull();
    window.close();
  });

  /** The frame at top level (its own parent), with the messages it posts collected. */
  function frame() {
    const dom = new JSDOM(SVG_FRAME_HTML, { runScripts: 'dangerously' });
    const { window } = dom;
    const posted: unknown[] = [];
    window.addEventListener('message', (e) => {
      if (typeof e.data !== 'string') posted.push(e.data);
    });
    const settle = () => new Promise((r) => setTimeout(r, 0));
    return { window, posted, settle };
  }

  it('forwards the side buttons to the panel instead of navigating', async () => {
    const { window, posted, settle } = frame();
    const down = new window.MouseEvent('mousedown', { button: 4, cancelable: true });
    window.document.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    const up = new window.MouseEvent('mouseup', { button: 3, cancelable: true });
    window.document.dispatchEvent(up);
    expect(up.defaultPrevented).toBe(true);
    const left = new window.MouseEvent('mouseup', { button: 0, cancelable: true });
    window.document.dispatchEvent(left);
    expect(left.defaultPrevented).toBe(false);
    await settle();
    expect(posted).toEqual([{ type: FRAME_NAV_MESSAGE, direction: 'back' }]);
    window.close();
  });

  it('forwards Alt+arrow and Cmd+bracket keys, swallowing repeats', async () => {
    const { window, posted, settle } = frame();
    const key = (init: Record<string, unknown>) => {
      const e = new window.KeyboardEvent('keydown', { cancelable: true, ...init });
      window.document.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(key({ altKey: true, key: 'ArrowRight' })).toBe(true);
    expect(key({ metaKey: true, code: 'BracketLeft', key: '[' })).toBe(true);
    expect(key({ altKey: true, key: 'ArrowLeft', repeat: true })).toBe(true);
    expect(key({ key: 'ArrowLeft' })).toBe(false);
    expect(key({ altKey: true, ctrlKey: true, key: 'ArrowLeft' })).toBe(false);
    await settle();
    expect(posted).toEqual([
      { type: FRAME_NAV_MESSAGE, direction: 'forward' },
      { type: FRAME_NAV_MESSAGE, direction: 'back' },
    ]);
    window.close();
  });

  it('keeps the host gate', async () => {
    const res = await mk().inject({ method: 'GET', url: '/svg-frame', headers: { host: 'evil.com' } });
    expect(res.statusCode).toBe(403);
  });
});
