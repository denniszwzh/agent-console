// Applies the theme this browser used last, before the first paint, so the page does not flash in the other theme.
// A file of its own because the server's Content-Security-Policy allows no inline script. The panel takes over once
// it runs (src/web/theme.ts writes the same key).
(function () {
  try {
    var theme = localStorage.getItem('agent-console.theme');
    if (theme === 'light' || theme === 'dark') {
      document.documentElement.setAttribute('data-theme', theme);
      // What the browser draws itself (the canvas, scrollbars, form controls) follows too, before the stylesheet is in.
      document.documentElement.style.colorScheme = theme;
    }
  } catch (e) {
    // Storage unavailable: the page follows the system theme.
  }
})();
