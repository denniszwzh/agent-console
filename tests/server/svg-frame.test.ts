import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { buildApp } from '../../src/server/app.js';
import { SVG_FRAME_HTML } from '../../src/server/svg-frame.js';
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

  it('keeps the host gate', async () => {
    const res = await mk().inject({ method: 'GET', url: '/svg-frame', headers: { host: 'evil.com' } });
    expect(res.statusCode).toBe(403);
  });
});
