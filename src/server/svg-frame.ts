import type { FastifyInstance } from 'fastify';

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
export const SVG_FRAME_HTML = `<!doctype html>
<html><head><meta charset="utf-8"><title>SVG</title>
<style>html,body{margin:0;background:#fff;overflow:hidden}svg{display:block;width:100%;height:auto}</style>
</head>
<body><script>
(function () {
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
