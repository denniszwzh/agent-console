import type { FastifyInstance } from 'fastify';
import { FRAME_NAV_MESSAGE } from '../shared/nav-message.js';

/**
 * Isolated page for SVG that draws itself with script (Markdown.tsx shows such markup here, since an
 * <img> never runs script). The CSP sandbox without allow-same-origin gives the page an opaque
 * origin: no cookies, no access to the panel or its API. Its own CSP blocks fetches, images, fonts
 * and forms from anywhere else. Navigating the frame itself is not covered by this CSP, but the
 * panel's frame-src 'self' (WEB_CSP in app.ts) refuses any other host, and Markdown.tsx removes a
 * frame that loads a second time. The page holds no data, so it needs no token.
 */
export const SVG_FRAME_CSP = [
  'sandbox allow-scripts',
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data: blob:',
  'font-src data:',
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
].join('; ');

// Takes the first string the parent posts and puts it in the body. innerHTML does not run <script>
// elements, so each is replaced by a fresh copy, which does. (document.write would run them too, but
// document.open/close fires another load event, which the panel takes as the frame navigating away.)
// The mouse's side buttons and the browser's back/forward keys (Alt+Left/Right, Cmd+[ / Cmd+]) pressed over
// the frame would make the browser leave the panel: they are swallowed here and handed to the panel, which
// moves between its own tabs (src/web/nav-input.ts). That message is the only thing the panel takes from it.
export const SVG_FRAME_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>SVG</title>
<style>html,body{margin:0;background:#fff;overflow:hidden}svg{display:block;width:100%;height:auto}</style>
</head>
<body><script>
(function () {
  var NAV = ${JSON.stringify(FRAME_NAV_MESSAGE)};
  function nav(direction) {
    parent.postMessage({ type: NAV, direction: direction }, '*');
  }
  function sideButton(e) {
    return e.button === 3 ? 'back' : e.button === 4 ? 'forward' : null;
  }
  function swallow(e) {
    if (sideButton(e)) e.preventDefault();
  }
  addEventListener('mousedown', swallow, true);
  addEventListener('auxclick', swallow, true);
  addEventListener('mouseup', function (e) {
    var d = sideButton(e);
    if (!d) return;
    e.preventDefault();
    nav(d);
  }, true);
  addEventListener('keydown', function (e) {
    if (e.isComposing || e.ctrlKey || e.shiftKey) return;
    var d = null;
    if (e.altKey && !e.metaKey) d = e.key === 'ArrowLeft' ? 'back' : e.key === 'ArrowRight' ? 'forward' : null;
    else if (e.metaKey && !e.altKey) {
      var k = e.code || e.key;
      d = k === 'BracketLeft' || k === '[' ? 'back' : k === 'BracketRight' || k === ']' ? 'forward' : null;
    }
    if (!d) return;
    e.preventDefault();
    if (!e.repeat) nav(d);
  }, true);
  var done = false;
  addEventListener('message', function (e) {
    if (done || e.source !== parent || typeof e.data !== 'string') return;
    done = true;
    document.body.innerHTML = e.data;
    var scripts = document.body.querySelectorAll('script');
    for (var i = 0; i < scripts.length; i++) {
      var copy = document.createElement('script');
      copy.text = scripts[i].textContent;
      scripts[i].replaceWith(copy);
    }
  });
})();
</script></body></html>
`;

export function registerSvgFrameRoute(app: FastifyInstance): void {
  app.get('/svg-frame', async (_req, reply) =>
    reply
      .header('Content-Type', 'text/html; charset=utf-8')
      .header('Content-Security-Policy', SVG_FRAME_CSP)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'no-store')
      .send(SVG_FRAME_HTML),
  );
}
