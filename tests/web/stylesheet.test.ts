import { describe, expect, it } from 'vitest';
import { contrast, darkBlocks, decls, declsInside, readCss, themeTokens, type Decl } from './css.js';

const sheet = decls(readCss('styles.css'));
/** One declaration's value in styles.css: the first rule whose selector is exactly `selector` and that sets `prop`. */
const css = (selector: string, prop: string) => sheet.find((d) => d.selector === selector && d.prop === prop)?.value;

/** The text of one section of styles.css: from its "/* ---- <name> -" header to the next header, or to the end. */
function section(name: string): string {
  const raw = readCss('styles.css');
  const start = raw.indexOf(`/* ---- ${name} -`);
  if (start < 0) throw new Error(`styles.css has no "${name}" section`);
  const next = raw.indexOf('/* ---- ', start + 1);
  return raw.slice(start, next < 0 ? undefined : next);
}
/** The declarations that leave the scales of tokens.css: a font size, radius, layer or transition time written by hand. */
function offScale(list: Decl[]): Decl[] {
  const radius = /^(var\(--radius-(sm|md|lg|pill)\)|0|50%)$/;
  return list.filter((d) => {
    if (d.prop === 'font-size') return !/^var\(--fs-(xs|sm|md|base|lg|xl|2xl|3xl)\)$/.test(d.value) && !/^[\d.]+em$/.test(d.value);
    if (d.prop === 'border-radius') return !d.value.split(/\s+/).every((part) => radius.test(part));
    if (d.prop === 'z-index') return !/^(var\(--z-(sticky|toast|backdrop|drawer|modal|fullscreen)\)|[1-5])$/.test(d.value);
    if (d.prop === 'transition') return d.value !== 'none' && (/\d(ms|s)\b/.test(d.value) || !/var\(--dur-(fast|base|slow)\)/.test(d.value));
    return false;
  });
}

const PAIRS: [fg: string, bg: string][] = [
  ['--muted', '--bg'], ['--muted', '--panel'], ['--muted', '--surface'], ['--muted', '--accent-faint'], ['--muted', '--code-bg'],
  ['--agent-claude-text', '--agent-claude-soft'],
  ['--on-accent', '--accent'], ['--on-accent', '--accent-strong'],
  ['--text', '--bg'], ['--text-soft', '--panel'],
  ['--accent-strong', '--accent-soft'], ['--accent-strong', '--surface'], ['--accent', '--surface'],
  ['--text', '--accent-faint'], ['--text', '--warn-soft'], ['--text', '--danger-soft'], ['--text-soft', '--accent-faint'], ['--text-soft', '--warn-soft'], ['--text-soft', '--danger-soft'], ['--accent-strong', '--accent-faint'],
  ['--danger', '--danger-soft'], ['--warn', '--warn-soft'], ['--ok', '--ok-soft'],
  ['--surface', '--you'], ['--you', '--you-soft'],
  ['--danger', '--surface'], ['--ok', '--surface'],
  ['--text', '--panel'], ['--text-soft', '--surface'],
  ['--text', '--accent-soft'], ['--text-soft', '--accent-soft'],
];

describe('css helpers', () => {
  it('decls reports declarations inside @media with the inner selector', () => {
    const css = '/* c */ .a, .b { color: red; margin: 0\n 1px } @media (min-width: 1px) { .c { top: 0 } }';
    expect(decls(css)).toEqual([
      { selector: '.a, .b', prop: 'color', value: 'red' },
      { selector: '.a, .b', prop: 'margin', value: '0 1px' },
      { selector: '.c', prop: 'top', value: '0' },
    ]);
  });
  it('decls normalises multi-line selectors and ignores comments in values', () => {
    const css = '*,\n*::before {\n  box-sizing: border-box; /* note */\n}';
    expect(decls(css)).toEqual([{ selector: '*, *::before', prop: 'box-sizing', value: 'border-box' }]);
  });
});

describe('colour tokens', () => {
  for (const theme of ['light', 'dark'] as const) {
    it.each(PAIRS)(`${theme}: %s on %s is at least 4.5:1`, (fg, bg) => {
      const t = themeTokens(theme);
      expect(contrast(t[fg]!, t[bg]!)).toBeGreaterThanOrEqual(4.5);
    });
  }
  it('keeps the light muted colour that was chosen in the review', () => {
    expect(themeTokens('light')['--muted']).toBe('#5c616a');
  });
  it('resolves var() references', () => {
    expect(themeTokens('light')['--agent-codex']).toBe(themeTokens('light')['--ok']);
  });
});

describe('themes', () => {
  it('lists the dark values twice and identically: forced by the setting, and from the system unless light is forced', () => {
    const { forced, system } = darkBlocks();
    expect(forced).toHaveLength(28);
    expect(system).toEqual(forced.map((d) => ({ ...d, selector: ":root:not([data-theme='light'])" })));
    expect(forced.find((d) => d.prop === 'color-scheme')?.value).toBe('dark');
  });
  it('pin: keeps light as the base, so a forced light theme needs no block of its own', () => {
    const tokens = decls(readCss('tokens.css'));
    expect(tokens.find((d) => d.selector === ':root' && d.prop === 'color-scheme')?.value).toBe('light');
    expect(readCss('tokens.css')).not.toMatch(/\[data-theme='light'\]\s*\{/);
  });
  it('has no dark rule left that looks at the system only', () => {
    expect(readCss('tokens.css')).not.toMatch(/@media \(prefers-color-scheme: dark\) \{\s*:root \{/);
    expect(readCss('styles.css')).not.toMatch(/@media \(prefers-color-scheme: dark\) \{\s*\.code-block/);
  });
  it('has only rules for the system theme inside the dark media query', () => {
    for (const file of ['tokens.css', 'styles.css'] as const) {
      const inside = declsInside(readCss(file), '@media (prefers-color-scheme: dark)');
      expect(inside.length, file).toBeGreaterThan(0);
      for (const d of inside) {
        for (const selector of d.selector.split(/,(?![^(]*\))/).map((x) => x.trim())) {
          expect(selector.startsWith(":root:not([data-theme='light'])"), `${file}: ${selector}`).toBe(true);
        }
      }
    }
  });
  it('still reads both themes', () => {
    expect(themeTokens('light')['--bg']).toBe('#f4f3ef');
    expect(themeTokens('dark')['--bg']).toBe('#15171a');
    expect(themeTokens('dark')['--radius-md']).toBe('6px');
  });
  it('switches the code colours with the effective theme', () => {
    const forced = ":root[data-theme='dark'] .code-block span[style]";
    expect(css('.code-block span[style]', 'color')).toBe('var(--shiki-light)');
    expect(css(forced, 'color')).toBe('var(--shiki-dark)');
    expect(css(forced, 'font-style')).toBe('var(--shiki-dark-font-style)');
    expect(css(forced, 'font-weight')).toBe('var(--shiki-dark-font-weight)');
    expect(readCss('styles.css')).toMatch(
      /@media \(prefers-color-scheme: dark\) \{\s*:root:not\(\[data-theme='light'\]\) \.code-block span\[style\] \{\s*color: var\(--shiki-dark\);\s*font-style: var\(--shiki-dark-font-style\);\s*font-weight: var\(--shiki-dark-font-weight\);/,
    );
  });
});

describe('styles.css uses the tokens', () => {
  const all = decls(readCss('styles.css'));
  it('declares no custom properties on :root', () => {
    expect(all.filter((d) => d.selector === ':root')).toEqual([]);
  });
  it('puts text on an accent fill with --on-accent', () => {
    for (const sel of ['.btn.primary', '.btn.primary:hover:not(:disabled)', '.ask-selection']) {
      expect(all.find((d) => d.selector === sel && d.prop === 'color')?.value).toBe('var(--on-accent)');
    }
  });
  it('keeps every grouped accent-fill rule on --on-accent too', () => {
    // A grouped rule (e.g. a dark-mode ".btn.primary, .btn.primary:hover:not(:disabled)") is invisible to the exact-selector check above.
    const grouped = all.filter(
      (d) => d.prop === 'color' && d.selector.split(',').some((s) => ['.btn.primary', '.btn.primary:hover:not(:disabled)'].includes(s.trim())),
    );
    expect(grouped.length).toBeGreaterThan(0);
    expect(grouped.filter((d) => d.value !== 'var(--on-accent)')).toEqual([]);
  });
  it('colours the Claude badge text with the readable token', () => {
    expect(all.find((d) => d.selector === '.agent-badge.agent-claude' && d.prop === 'color')?.value).toBe('var(--agent-claude-text)');
  });
});

describe('scale tokens', () => {
  const offScaleOf = (prop: string) => offScale(sheet).filter((d) => d.prop === prop);
  it('sets every font size from the type scale or in em', () => {
    // em sizes are accepted as written, so the 12px floor for them depends on the parent's size and is checked by the
    // browser audit (docs/superpowers/plans/2026-12-04-demo-assets/audit.js), not by this test.
    // That is why .callout code is pinned separately in 'small inline text'.
    expect(offScaleOf('font-size')).toEqual([]);
  });
  it('sets every radius from the radius scale', () => {
    expect(offScaleOf('border-radius')).toEqual([]);
  });
  it('sets every z-index from the layer scale, or 1-5 inside a component', () => {
    expect(offScaleOf('z-index')).toEqual([]);
  });
  it('has dropped the old --radius alias: every radius names its step on the scale', () => {
    expect(readCss('tokens.css')).not.toMatch(/--radius\s*:/);
    expect(readCss('styles.css')).not.toMatch(/var\(--radius\)/);
    expect(themeTokens('light')['--radius']).toBeUndefined();
    expect(themeTokens('light')['--radius-lg']).toBe('10px');
  });
  it('declares .main and .turn-prompt-text once each', () => {
    for (const sel of ['.main', '.turn-prompt-text']) {
      expect(readCss('styles.css').match(new RegExp(`^${sel.replace('.', '\\.')} \\{`, 'gm'))).toHaveLength(1);
    }
  });
  it('keeps the body text at the base size and no smaller size than 12px exists', () => {
    expect(sheet.find((d) => d.selector === 'body' && d.prop === 'font-size')?.value).toBe('var(--fs-base)');
    expect(themeTokens('light')['--fs-xs']).toBe('0.75rem');
  });
});

describe('scrollbars', () => {
  const all = decls(readCss('styles.css'));
  it('uses thin themed scrollbars everywhere', () => {
    expect(all.find((d) => d.selector === '*' && d.prop === 'scrollbar-width')?.value).toBe('thin');
    expect(all.find((d) => d.selector === 'html' && d.prop === 'scrollbar-color')?.value).toBe('var(--border-strong) transparent');
  });
  it('hides the tab strip scrollbar and fades the overflowing edge instead', () => {
    expect(all.find((d) => d.selector === '.tab-list' && d.prop === 'scrollbar-width')?.value).toBe('none');
    for (const edge of ['start', 'end', 'both']) {
      expect(all.some((d) => d.selector === `.tab-list[data-overflow='${edge}']` && d.prop === 'mask-image')).toBe(true);
    }
  });
});

describe('target sizes', () => {
  it('keeps .btn.small at the 24px text-button floor', () => {
    expect(decls(readCss('styles.css')).find((d) => d.selector === '.btn.small' && d.prop === 'min-height')?.value).toBe('1.5rem');
  });
});

describe('small inline text', () => {
  it('keeps inline code in a callout at 12px or more inside its 14px parent', () => {
    // 0.85em of the 14px callout text was 11.9px, under the 12px floor; 0.875em gives 12.25px.
    expect(css('.callout code', 'font-size')).toBe('0.875em');
  });
});

describe('callouts', () => {
  it.each([['info', 'accent-faint'], ['warn', 'warn-soft'], ['danger', 'danger-soft']])('%s sits on its soft colour', (tone, bg) => {
    expect(css(`.callout-${tone}`, 'background')).toBe(`var(--${bg})`);
  });
  it('writes the body in the text colour and the hint in the soft text colour, without opacity', () => {
    expect(css('.callout', 'color')).toBe('var(--text)');
    expect(css('.callout .hint', 'color')).toBe('var(--text-soft)');
    expect(css('.callout .hint', 'opacity')).toBeUndefined();
  });
  it.each([['info', 'accent-strong'], ['warn', 'warn'], ['danger', 'danger']])('colours the %s icon', (tone, c) => {
    expect(css(`.callout-${tone} .callout-icon`, 'color')).toBe(`var(--${c})`);
  });
  it('gives only the notices that sit directly in a turn its gutter, and the responding dot no offset', () => {
    expect(css('.turn > .callout', 'margin-left')).toBe('1.25rem');
    expect(css('.layout-compact .turn > .callout', 'margin-left')).toBe('0.5rem');
    expect(readCss('styles.css')).not.toMatch(/\.turn \.callout|\.banner-responding \.responding-dot/);
  });
  it('has no banner or note rules left', () => {
    expect(readCss('styles.css')).not.toMatch(/\.banner-(danger|scan|stale)|\.banner \.hint|\.banner \{|^\.note/m);
  });
  it('keeps the responding banner in line with the turns inside the stream', () => {
    expect(css('.stream-content > .banner-responding', 'margin')).toBe('0.25rem 1.25rem 0.5rem');
    expect(css('.layout-compact .stream-content > .banner-responding', 'margin')).toBe('0.25rem 0.5rem 0.5rem');
  });
});

describe('motion', () => {
  const raw = readCss('styles.css');
  it('times every transition with a duration token', () => {
    expect(offScale(sheet).filter((d) => d.prop === 'transition')).toEqual([]);
  });
  it('switches all motion off for people who ask for reduced motion', () => {
    const block = raw.match(/@media \(prefers-reduced-motion: reduce\) \{\s*\*,\s*\*::before,\s*\*::after \{([^}]*)\}/)?.[1] ?? '';
    expect(block).toMatch(/animation-duration:\s*0\.01ms !important/);
    expect(block).toMatch(/animation-iteration-count:\s*1 !important/);
    expect(block).toMatch(/transition-duration:\s*0\.01ms !important/);
    expect(block).toMatch(/scroll-behavior:\s*auto !important/);
  });
  it('still shows a static ring on the notification target under reduced motion', () => {
    expect(raw).toMatch(/@media \(prefers-reduced-motion: reduce\) \{[^@]*\.flash-target \{\s*box-shadow: 0 0 0 3px var\(--you\);/);
  });
  it('gives buttons press feedback', () => {
    expect(sheet.find((d) => d.selector === '.btn:active:not(:disabled)' && d.prop === 'transform')?.value).toBe('scale(0.97)');
    expect(sheet.find((d) => d.selector === '.icon-btn:active:not(:disabled)' && d.prop === 'transform')?.value).toBe('scale(0.97)');
  });
});

describe('fonts', () => {
  const t = themeTokens('light');
  it('puts the bundled sans first and keeps the system and CJK fallbacks', () => {
    expect(t['--font-sans']).toMatch(/^'IBM Plex Sans Variable', system-ui,/);
    for (const f of ["'Segoe UI'", "'Microsoft JhengHei UI'", "'PingFang TC'", "'Noto Sans TC'"]) expect(t['--font-sans']).toContain(f);
    expect(t['--font-sans']).toMatch(/sans-serif$/);
  });
  it('puts the bundled mono first and keeps the fallbacks', () => {
    expect(t['--font-mono']).toMatch(/^'JetBrains Mono Variable', 'Cascadia Code',/);
    expect(t['--font-mono']).toMatch(/monospace$/);
  });
  it('shows code without ligatures', () => {
    expect(decls(readCss('styles.css')).find((d) => d.selector === 'body' && d.prop === 'font-variant-ligatures')?.value).toBe('none');
  });
});

describe('conversation header and tab strip', () => {
  it('keeps the agent badge whole on one line and drops the worktree chip on a phone', () => {
    expect(css('.agent-badge', 'flex')).toBe('none');
    expect(css('.agent-badge', 'white-space')).toBe('nowrap');
    expect(readCss('styles.css')).toMatch(/@media \(max-width: 480px\) \{\s*\.conversation-head \.worktree-chip \{\s*display: none;/);
  });
  it('shows the session title on one line, cut with an ellipsis', () => {
    expect(css('.conversation-title', 'font-size')).toBe('var(--fs-base)');
    expect(css('.conversation-title', 'font-weight')).toBe('700');
    expect(css('.conversation-title', 'white-space')).toBe('nowrap');
    expect(css('.conversation-title', 'text-overflow')).toBe('ellipsis');
    expect(css('.conversation-title', 'overflow')).toBe('hidden');
  });
  it('caps the worktree chip at 16rem and cuts the name', () => {
    expect(css('.worktree-chip', 'max-width')).toBe('16rem');
    expect(css('.worktree-chip-name', 'text-overflow')).toBe('ellipsis');
    expect(css('.worktree-chip-name', 'font-family')).toBe('var(--font-mono)');
  });
  it('lets the worktree chip shrink first, down to its floor, while the title keeps a readable minimum', () => {
    expect(css('.worktree-chip', 'flex')).toBe('0 1000 auto');
    expect(css('.worktree-chip', 'min-width')).toBe('4.5rem');
    expect(css('.worktree-chip', 'overflow')).toBe('hidden');
    expect(css('.conversation-title', 'min-width')).toBe('6rem');
    expect(css('.conversation-title', 'flex')).toBe('1 1 auto');
  });
  it('puts Add file at the far right of the tab strip', () => {
    expect(css('.add-file-btn', 'margin-left')).toBe('auto');
    expect(css('.add-file-btn', 'align-self')).toBe('center');
    expect(css('.add-file', 'margin-left')).toBe('auto');
  });
  it('keeps room for the Add file field and its buttons, and lets the tab list give way', () => {
    expect(css('.add-file', 'min-width')).toBe('min(100% - 3.5rem, 20rem)');
    expect(css('.add-file', 'flex')).toBe('1');
    expect(css('.tab-list', 'min-width')).toBe('0');
  });
  it('has no rules left for the old header parts', () => {
    expect(readCss('styles.css')).not.toMatch(/\.conversation-(project|worktree)\b/);
  });
});

describe('turn head', () => {
  it('sticks to the top of the stream above the content', () => {
    expect(css('.turn-head', 'position')).toBe('sticky');
    expect(css('.turn-head', 'top')).toBe('0');
    expect(css('.turn-head', 'z-index')).toBe('var(--z-sticky)');
    expect(css('.turn-head', 'background')).toBe('var(--bg)');
    expect(css('.turn-head', 'border-bottom')).toBe('1px solid var(--border)');
    expect(css('.turn-head', 'min-height')).toBe('var(--turn-head-h)');
    expect(css('.turn-head', 'white-space')).toBe('nowrap');
  });
  it('lets the time give way on a very narrow screen instead of scrolling sideways', () => {
    expect(css('.turn-time', 'min-width')).toBe('0');
    expect(css('.turn-time', 'overflow')).toBe('hidden');
    expect(css('.turn-time', 'text-overflow')).toBe('ellipsis');
    expect(css('.turn-number', 'flex')).toBe('none');
    expect(css('.turn-head > .agent-badge', 'flex')).toBe('none');
    expect(css('.status-pill', 'flex')).toBe('none');
  });
  it('keeps jump targets clear of the head', () => {
    expect(css('.stream', '--turn-head-h')).toBe('2.25rem');
    expect(css('.stream .thread, .stream .msg', 'scroll-margin-top')).toBe('calc(var(--turn-head-h) + 0.75rem)');
    expect(css('.thread, .msg', 'scroll-margin-top')).toBe('0.75rem');
    expect(css('.turn', 'scroll-margin-top')).toBe('0');
  });
  it('keeps the head under the reading-width handles and their label', () => {
    expect(css('.stream', 'isolation')).toBe('isolate');
  });
  it('keeps the New reply button and the selection Ask button above the head', () => {
    expect(css('.new-turn', 'z-index')).toBe('var(--z-sticky)');
    expect(css('.stream .ask-selection', 'z-index')).toBe('var(--z-toast)');
  });
  it.each([['open', 'ok-soft', 'ok'], ['stale', 'warn-soft', 'warn']])('colours the %s state', (state, bg, fg) => {
    expect(css(`.turn-status-${state}`, 'background')).toBe(`var(--${bg})`);
    expect(css(`.turn-status-${state}`, 'color')).toBe(`var(--${fg})`);
  });
  it('marks the active state with a dot in its own colour', () => {
    expect(css('.turn-status-open', 'display')).toBe('inline-flex');
    expect(css('.turn-status-open', 'align-items')).toBe('center');
    expect(css('.turn-status-open::before', 'content')).toBe("''");
    expect(css('.turn-status-open::before', 'border-radius')).toBe('50%');
    expect(css('.turn-status-open::before', 'background')).toBe('currentColor');
  });
  it('has no rule left for the sent state', () => {
    expect(readCss('styles.css')).not.toMatch(/\.turn-status-submitted/);
  });
  it('has no rules left for the old divider, the badge above the reply, or the old state text', () => {
    expect(readCss('styles.css')).not.toMatch(/\.turn-divider|\.turn-reply > \.agent-badge|\.unit-status/);
  });
});

describe('ask entry', () => {
  it('rests faint, shows fully on hover or focus, and stays visible on touch screens', () => {
    expect(css('.ask-btn', 'opacity')).toBe('0.35');
    expect(css('.block:hover > .ask-btn, .ask-btn:focus-visible', 'opacity')).toBe('1');
    expect(readCss('styles.css')).toMatch(/@media \(hover: none\) \{\s*\.ask-btn \{\s*opacity: 0\.7;/);
  });
  it('shows a block that has threads in the accent colour at full strength', () => {
    expect(css('.ask-btn.has-threads', 'opacity')).toBe('1');
    expect(css('.ask-btn.has-threads', 'color')).toBe('var(--accent-strong)');
  });
  it('is at least 28px in both directions', () => {
    expect(css('.ask-btn', 'min-width')).toBe('1.75rem');
    expect(css('.ask-btn', 'height')).toBe('1.75rem');
  });
  it('keeps answer text clear of the button, which is always visible now', () => {
    expect(css('.msg-assistant .block-body', 'padding-right')).toBe('2rem');
    expect(css('.msg-assistant .ask-btn', 'right')).toBe('0');
  });
  it('keeps the answer button inside the thread card in the compact layout too', () => {
    const order = (selector: string) => sheet.findIndex((d) => d.selector === selector && d.prop === 'right');
    expect(css('.layout-compact .msg-assistant .ask-btn', 'right')).toBe('0');
    // Same specificity as ".layout-compact .ask-btn": it must come later to win.
    expect(order('.layout-compact .msg-assistant .ask-btn')).toBeGreaterThan(order('.layout-compact .ask-btn'));
  });
  it('no longer marks a block that has threads with a bar', () => {
    expect(sheet.some((d) => d.selector === '.block.has-threads > .block-body')).toBe(false);
  });
});

describe('threads and colour use', () => {
  it('draws a thread as a neutral card with a state-coloured edge', () => {
    expect(css('.thread', 'background')).toBe('var(--surface)');
    expect(css('.thread', 'border')).toBe('1px solid var(--border)');
    expect(css('.thread', 'border-left')).toBe('3px solid var(--accent)');
    expect(css('.thread.status-error', 'border-left-color')).toBe('var(--danger)');
    expect(css('.thread.status-draft, .thread.status-stopped, .thread.status-expired', 'border-left-color')).toBe('var(--border-strong)');
  });
  it('makes the whole thread head a comfortable target', () => {
    expect(css('.thread-toggle', 'min-height')).toBe('2rem');
  });
  it('shows the question without a frame, in bold', () => {
    expect(css('.msg-user', 'background')).toBeUndefined();
    expect(css('.msg-user', 'border')).toBeUndefined();
    expect(css('.msg-user', 'border-left')).toBeUndefined();
    expect(css('.msg-user-text', 'font-weight')).toBe('600');
  });
  it('tightens the thread in the compact layout', () => {
    expect(css('.layout-compact .thread-body', 'padding')).toBe('0 0.6rem 0.6rem');
  });
  it('shows the prompt as a neutral card with the purple edge and keeps the You tag purple', () => {
    expect(css('.turn-prompt', 'background')).toBe('var(--surface)');
    expect(css('.turn-prompt', 'border')).toBe('1px solid var(--border)');
    expect(css('.turn-prompt', 'border-left')).toBe('3px solid var(--you)');
    expect(css('.you-label', 'background')).toBe('var(--you)');
  });
  it('keeps the answering dot visible on the selected conversation tab, whose background is the accent', () => {
    expect(css(".tab.tab-pinned[aria-selected='true']", 'background')).toBe('var(--accent)');
    expect(css(".tab.tab-pinned[aria-selected='true'] .responding-dot", 'background')).toBe('var(--on-accent)');
  });
  it('keeps amber for real warnings: answered threads and answering counts use the accent', () => {
    for (const sel of ['.status-pill.status-awaiting', '.tab-count']) {
      expect(css(sel, 'background')).toBe('var(--accent-soft)');
      expect(css(sel, 'color')).toBe('var(--accent-strong)');
    }
  });
});

describe('code and file view', () => {
  it('draws a code file as one frame; its blocks have no frame or gap of their own', () => {
    expect(css('.source-file', 'background')).toBe('var(--code-bg)');
    expect(css('.source-file', 'border')).toBe('1px solid var(--border)');
    expect(css('.source-file > .block > .block-body > .code-block, .source-file > .source-gap', 'border')).toBe('0');
    expect(css('.source-file > .block > .block-body > .code-block, .source-file > .source-gap', 'margin')).toBe('0');
    expect(css('.source-file > .block > .block-body > .code-block, .source-file > .source-gap', 'background')).toBe('transparent');
    // Threads and the composer opened under a block keep clear of the frame border (child combinators: fenced code is untouched).
    const inset = '.source-file > .block > .block-threads, .source-file > .block > .composer';
    expect(css(inset, 'margin-left')).toBe('1rem');
    expect(css(inset, 'margin-right')).toBe('1rem');
    expect(css('.code-block', 'position')).toBeUndefined();
    expect(sheet.some((d) => d.selector === '.unit-time')).toBe(false);
    // Fenced code in answers, the composer and "Other threads" sits inside .source-code too: the file rule must not reach it.
    expect(css('.code-frame > .code-block', 'padding-top')).toBe('0');
    expect(css('.code-frame > .code-block', 'padding-bottom')).toBeUndefined();
    expect(css('.code-frame > .code-block', 'padding')).toBeUndefined();
    expect(sheet.some((d) => d.selector === '.source-code .code-block')).toBe(false);
    // Pin: already true before this task.
    expect(css('.source-code .block + .block', 'margin-top')).toBe('0');
  });
  it('keeps the language label beside the copy button, not on top of the code', () => {
    expect(css('.code-lang', 'position')).toBeUndefined();
    expect(css('.code-head', 'min-height')).toBe('1.75rem');
    expect(css('.file-preview-bar .code-lang', 'margin-left')).toBe('auto');
    // Without a language label the copy button itself is pushed to the right end.
    expect(css('.file-preview-bar .copy-btn', 'margin-left')).toBe('auto');
    expect(css('.file-preview-bar .code-lang + .copy-btn', 'margin-left')).toBe('0');
    expect(sheet.some((d) => d.selector === '.source-code .code-lang')).toBe(false);
  });
  it('shows the copy button of a code block on hover or focus, and always on touch screens', () => {
    expect(css('.code-head .copy-btn', 'opacity')).toBe('0');
    // The opacity fade must not drop the icon button's own transitions.
    expect(css('.code-head .copy-btn', 'transition')).toBe(
      'opacity var(--dur-fast) var(--ease-out), background-color var(--dur-fast) var(--ease-out), border-color var(--dur-fast) var(--ease-out), color var(--dur-fast) var(--ease-out)',
    );
    expect(css('.code-frame:hover .copy-btn, .code-head .copy-btn:focus-visible', 'opacity')).toBe('1');
    expect(readCss('styles.css')).toMatch(/@media \(hover: none\) \{\s*\.code-head \.copy-btn \{\s*opacity: 1;/);
  });
  it('shows line numbers at full strength', () => {
    expect(css('.code-block.numbered .ln', 'color')).toBe('var(--muted)');
    expect(css('.code-block.numbered .ln', 'opacity')).toBeUndefined();
  });
});

describe('thread bar', () => {
  it('stays pinned under the conversation', () => {
    expect(css('.thread-bar', 'position')).toBe('sticky');
    expect(css('.thread-bar', 'bottom')).toBe('0');
    expect(css('.thread-bar', 'z-index')).toBe('var(--z-sticky)');
    expect(css('.layout-compact .thread-bar', 'padding')).toBe('0.5rem 0.75rem');
  });
  it('makes each state chip a 24px target in its state colour', () => {
    expect(css('.bar-chip', 'min-height')).toBe('1.5rem');
    expect(css('.bar-chip', 'font-size')).toBe('var(--fs-xs)');
    expect(css('.bar-chip', 'color')).toBe('var(--muted)');
    expect(css('.bar-chip-answered, .bar-chip-answering', 'background')).toBe('var(--accent-soft)');
    expect(css('.bar-chip-answered, .bar-chip-answering', 'color')).toBe('var(--accent-strong)');
    expect(css('.bar-chip-error', 'color')).toBe('var(--danger)');
  });
  it('has no rules left for the conclusion bar, its button row, status, reason or delivery note', () => {
    const raw = readCss('styles.css');
    expect(raw).not.toMatch(/\.conclusion-|\.bar-row\b|\.bar-status\b|\.bar-reason\b|\.delivery\b|\.turn-prompt-delivery|\.thread-conclusion|\.status-resolved|\.switcher-status/);
  });
});

describe('notification stack', () => {
  it('sits 1rem above the thread bar whatever its height, over the New reply button, and at the bottom without either', () => {
    expect(css('.notifications', 'bottom')).toBe('calc(var(--bar-h, 0px) + var(--stack-lift, 0px) + 1rem)');
  });
  it('never grows past the visible screen: dvh where it exists, vh before it as the fallback', () => {
    const raw = readCss('styles.css');
    const plain = raw.match(/\r?\n\.notifications \{([^}]*)\}/)?.[1] ?? '';
    expect(plain).toContain('max-height: calc(100vh - var(--bar-h, 0px) - var(--stack-lift, 0px) - 2rem);');
    expect(plain.match(/max-height:/g)).toHaveLength(1);
    expect(plain).not.toContain('dvh');
    expect(raw).toMatch(
      /@supports \(height: 100dvh\) \{\s*\.notifications \{\s*max-height: calc\(100dvh - var\(--bar-h, 0px\) - var\(--stack-lift, 0px\) - 2rem\);\s*\}\s*\}/,
    );
  });
  it('pin: stays under the drawer, its backdrop and the dialogs', () => {
    expect(css('.notifications', 'z-index')).toBe('var(--z-toast)');
    const t = themeTokens('light');
    expect(Number(t['--z-toast'])).toBeLessThan(Number(t['--z-backdrop']));
    expect(Number(t['--z-toast'])).toBeGreaterThan(Number(t['--z-sticky']));
  });
  it('times the card animation with tokens', () => {
    expect(css('.notification', 'animation')).toBe('notification-in var(--dur-slow) var(--ease-out)');
  });
  it('lines the state icon up with the label', () => {
    expect(css('.notification-label', 'display')).toBe('inline-flex');
    expect(css('.notification-label', 'gap')).toBe('var(--space-1)');
  });
  it('draws a failure as the same card with the danger edge and label', () => {
    expect(css('.notification-failed, .notification-error', 'border-left-color')).toBe('var(--danger)');
    expect(css('.notification-failed .notification-label, .notification-error .notification-label', 'color')).toBe('var(--danger)');
  });
  it('shows the whole error message, wrapped, in a box that scrolls when it is very long', () => {
    expect(css('.notification-message', 'overflow-wrap')).toBe('anywhere');
    expect(css('.notification-message', 'max-height')).toBe('8rem');
    expect(css('.notification-message', 'overflow-y')).toBe('auto');
    expect(css('.notification-message', 'font-size')).toBe('var(--fs-sm)');
    expect(css('.notification-message', 'color')).toBe('var(--text-soft)');
  });
  it('has no rule left for the old error banner', () => {
    expect(readCss('styles.css')).not.toMatch(/\.toast\b/);
  });
  it('stacks the failures and the finished work as two groups with the gap of the stack', () => {
    expect(css('.notifications', 'gap')).toBe('0.5rem');
    expect(css('.notifications-errors, .notifications-finished', 'display')).toBe('flex');
    expect(css('.notifications-errors, .notifications-finished', 'flex-direction')).toBe('column');
    // --space-2 is 8px: the 0.5rem of .notifications at the 16px root size.
    expect(css('.notifications-errors, .notifications-finished', 'gap')).toBe('var(--space-2)');
    expect(themeTokens('light')['--space-2']).toBe('8px');
  });
  it('spaces the content of a failure card with the spacing tokens', () => {
    expect(css('.notification-body', 'gap')).toBe('var(--space-1)');
    expect(css('.notification-body', 'padding')).toBe('var(--space-2) var(--space-2) var(--space-2) var(--space-3)');
    expect(css('.notification-body', 'min-width')).toBe('0');
  });
});

describe('errors in dialogs', () => {
  it('draws a failure inside a dialog as a readable danger note', () => {
    expect(css('.dialog-error', 'background')).toBe('var(--danger-soft)');
    expect(css('.dialog-error', 'color')).toBe('var(--text)');
    expect(css('.dialog-error', 'font-size')).toBe('var(--fs-md)');
    expect(css('.dialog-error', 'border-radius')).toBe('var(--radius-md)');
    expect(css('.dialog-error', 'overflow-wrap')).toBe('anywhere');
    // Never squeezed by the list it is in: a list that is too long scrolls.
    expect(css('.dialog-error', 'flex')).toBe('none');
    expect(css('.dialog-error .icon', 'color')).toBe('var(--danger)');
    expect(css('.dialog-error', 'border-left')).toBe('4px solid var(--danger)');
    // The same edge width as the card in the stack.
    expect(css('.dialog-error', 'border-left')!.split(' ')[0]).toBe(css('.notification', 'border-left')!.split(' ')[0]);
    // Newest on top, oldest first in the document: a repeat moves only its own alert.
    expect(css('.dialog-errors-list', 'display')).toBe('flex');
    expect(css('.dialog-errors-list', 'flex-direction')).toBe('column-reverse');
    expect(css('.dialog-errors-list', 'gap')).toBe('var(--space-1)');
    for (const theme of ['light', 'dark'] as const) {
      const t = themeTokens(theme);
      expect(contrast(t['--text']!, t['--danger-soft']!)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t['--danger']!, t['--danger-soft']!)).toBeGreaterThanOrEqual(3);
    }
  });
  it('floats them at the bottom of a full-screen diagram, clear of its tools at the top', () => {
    const sel = '.diagram-overlay > .dialog-errors';
    expect(css(sel, 'position')).toBe('absolute');
    expect(css(sel, 'bottom')).toBe('var(--space-2)');
    expect(css(sel, 'left')).toBe('50%');
    expect(css(sel, 'transform')).toBe('translateX(-50%)');
    expect(css(sel, 'width')).toBe('min(30rem, calc(100% - 2rem))');
    expect(css(sel, 'z-index')).toBe('1');
    expect(css('.diagram-full .diagram-toolbar', 'right')).toBe('0.4rem');
  });
  it('lets a long list over a full-screen diagram scroll instead of covering the diagram', () => {
    const sel = '.diagram-overlay > .dialog-errors';
    expect(css(sel, 'max-height')).toBe('40%');
    expect(css(sel, 'overflow-y')).toBe('auto');
    // Inside the two dialogs the dialog itself scrolls, so the list has no limit of its own there.
    expect(css('.dialog-errors', 'max-height')).toBeUndefined();
  });
  it('scrolls the outer element, never the reversed list, so a long list opens at the newest failure', () => {
    expect(css('.diagram-overlay > .dialog-errors', 'overflow-y')).toBe('auto');
    expect(css('.dialog-errors', 'flex-direction')).toBeUndefined();
    expect(css('.dialog-errors', 'display')).toBeUndefined();
    expect(css('.diagram-overlay > .dialog-errors', 'flex-direction')).toBeUndefined();
    expect(css('.dialog-errors-list', 'overflow')).toBeUndefined();
    expect(css('.dialog-errors-list', 'overflow-y')).toBeUndefined();
    expect(css('.dialog-errors-list', 'max-height')).toBeUndefined();
  });
  it('keeps the rules in the Notifications section', () => {
    expect(section('Notifications')).toMatch(/^\.dialog-errors \{/m);
    expect(offScale(decls(section('Notifications')))).toEqual([]);
  });
});

describe('skeleton', () => {
  it('draws quiet bars from the border colour and the radius scale, and pulses them', () => {
    expect(css('.skeleton-head, .skeleton-line', 'background')).toBe('var(--border-strong)');
    expect(css('.skeleton-head, .skeleton-line', 'border-radius')).toBe('var(--radius-sm)');
    expect(css('.skeleton-body', 'animation')).toBe('pulse 1.4s ease-in-out infinite');
  });
  it('lines the conversation skeleton up with the conversation, and leaves the file pane its own padding', () => {
    expect(css('.skeleton-conversation', 'padding')).toBe('var(--space-4) var(--space-5)');
    expect(css('.layout-compact .skeleton-conversation', 'padding')).toBe('var(--space-3) var(--space-2)');
    expect(css('.skeleton-file', 'padding')).toBeUndefined();
  });
  it('lines the sidebar skeleton up with the session rows', () => {
    expect(css('.skeleton-sidebar', 'padding')).toBe('var(--space-1) var(--space-3)');
    expect(section('Skeleton')).toMatch(/^\.skeleton-sidebar \{/m);
  });
  it('lives in its own section, before the Settings dialog section', () => {
    const raw = readCss('styles.css');
    expect(raw.indexOf('/* ---- Skeleton')).toBeGreaterThan(raw.indexOf('/* ---- Notifications'));
    expect(raw.indexOf('/* ---- Skeleton')).toBeLessThan(raw.indexOf('/* ---- Settings dialog'));
  });
  it('sets the Retry button of a failed load apart from its message', () => {
    expect(css('.placeholder .btn', 'margin-top')).toBe('var(--space-3)');
  });
});

describe('shortcuts dialog', () => {
  it('sits on the modal layer, above the drawer', () => {
    expect(css('.shortcuts-backdrop', 'z-index')).toBe('var(--z-modal)');
    expect(css('.shortcuts-backdrop', 'position')).toBe('fixed');
    expect(css('.shortcuts-backdrop', 'inset')).toBe('0');
  });
  it('dims the page like the drawer does and casts the shared shadow', () => {
    expect(css('.shortcuts-backdrop', 'background')).toBe(css('.drawer-backdrop', 'background'));
    expect(css('.shortcuts-backdrop', 'background')).toBe('rgb(0 0 0 / 0.3)');
    expect(css('.shortcuts-dialog', 'box-shadow')).toBe('var(--shadow)');
  });
  it('fits a phone and scrolls inside when it is taller than the screen', () => {
    expect(css('.shortcuts-dialog', 'width')).toBe('min(30rem, 100%)');
    expect(css('.shortcuts-dialog', 'max-height')).toBe('76vh');
    expect(css('.shortcuts-dialog', 'overflow-y')).toBe('auto');
    expect(css('.shortcuts-dialog', 'border-radius')).toBe('var(--radius-lg)');
  });
  it('draws each key as a readable key cap', () => {
    expect(css('.shortcuts-dialog kbd', 'font-family')).toBe('var(--font-mono)');
    expect(css('.shortcuts-dialog kbd', 'font-size')).toBe('var(--fs-sm)');
    expect(css('.shortcuts-dialog kbd', 'color')).toBe('var(--text)');
    expect(css('.shortcuts-dialog kbd', 'background')).toBe('var(--panel)');
    expect(css('.shortcuts-row dd', 'color')).toBe('var(--text-soft)');
  });
  it('lives in its own section, between Skeleton and the Settings dialog section', () => {
    const raw = readCss('styles.css');
    expect(raw.indexOf('/* ---- Shortcuts dialog')).toBeGreaterThan(raw.indexOf('/* ---- Skeleton'));
    expect(raw.indexOf('/* ---- Shortcuts dialog')).toBeLessThan(raw.indexOf('/* ---- Settings dialog'));
  });
});

describe('sidebar', () => {
  it('takes every font size, radius, layer and transition time in the Sidebar section from the scales', () => {
    expect(offScale(decls(section('Sidebar')))).toEqual([]);
  });
  it('keeps the sticky foot above a lifted project group, both within the 1-5 range of a component', () => {
    expect(css('.sidebar-foot', 'z-index')).toBe('5');
    expect(css('.project-group.is-lifted', 'z-index')).toBe('4');
  });
  it('makes the fold buttons 28px squares inside a 32px pill, and the day menu as tall', () => {
    // 2rem pill - 2 x 1px border - 2 x 1px padding = 1.75rem.
    expect(css('.fold-toggle', 'height')).toBe('2rem');
    expect(css('.fold-toggle', 'padding')).toBe('1px');
    expect(css('.fold-btn', 'width')).toBe('1.75rem');
    expect(css('.fold-btn', 'padding')).toBe('0');
    expect(css('.sidebar-days', 'height')).toBe('2rem');
  });
  it('sizes the day menu by its longest entry and lets the fold buttons wrap below it, so "Last N days" is never cut', () => {
    expect(css('.sidebar-toolbar', 'flex-wrap')).toBe('wrap');
    // Not `flex: 1` with `min-width: 0`: that let the toolbar squeeze the menu below its text.
    expect(css('.sidebar-days', 'flex')).toBe('none');
    expect(css('.sidebar-days', 'max-width')).toBe('100%');
    expect(css('.sidebar-days', 'min-width')).toBeUndefined();
    expect(css('.sidebar-days select', 'flex')).toBe('0 1 auto');
    expect(css('.fold-toggle', 'margin-left')).toBe('auto');
  });
  it('gives the sidebar a width in rem that the reader can change: stored, overridden while dragging, limited by the window', () => {
    // The limits and defaults here are those of sidebar-width.ts (visibleMaxRem, DEFAULT_SIDEBAR_REM, DEFAULT_DRAWER_REM,
    // MIN_SIDEBAR_REM). In rem, so a bigger root font widens the sidebar with its text.
    expect(css('.app', '--sidebar-shown')).toBe('min(var(--sidebar-drag, var(--sidebar-width, 16.25rem)), max(14rem, min(50vw, 100vw - 30rem)))');
    expect(css('.app.sidebar-overlay', '--sidebar-shown')).toBe('min(var(--sidebar-drag, var(--sidebar-width, 20rem)), 85vw)');
    // Beside the content in the wide layout and when pinned in the compact one: the class says which, not the layout.
    expect(css('.app.sidebar-docked', 'grid-template-columns')).toBe('var(--sidebar-shown) minmax(0, 1fr)');
    expect(sheet.filter((d) => d.selector.includes('.layout-wide'))).toEqual([]);
    expect(css('.app', 'position')).toBe('relative');
    expect(css('.sidebar-resizer', 'left')).toBe('calc(var(--sidebar-shown) - 4px)');
    expect(css('.sidebar-resizer', 'width')).toBe('7px');
    expect(css('.sidebar-resizer', 'touch-action')).toBe('none');
    expect(css('.sidebar-resizer', 'cursor')).toBe('col-resize');
    // Above the sidebar's sticky foot (also 5, earlier in the page), below every overlay.
    expect(css('.sidebar-resizer', 'z-index')).toBe('5');
    expect(css('body.sidebar-resizing', 'user-select')).toBe('none');
    expect(css('body.sidebar-resizing', 'cursor')).toBe('col-resize');
    // The drawer has the same width, and its edge is fixed like it, in the drawer's layer.
    expect(css('.sidebar-drawer', 'width')).toBe('var(--sidebar-shown)');
    expect(css('.app.sidebar-overlay .sidebar-resizer', 'position')).toBe('fixed');
    expect(css('.app.sidebar-overlay .sidebar-resizer', 'z-index')).toBe('var(--z-drawer)');
    expect(css('.sidebar-drawer', 'z-index')).toBe('var(--z-drawer)');
  });
  it('hides the reading-width handle that would sit right beside the docked sidebar edge: two drag handles 3px apart cannot be told apart', () => {
    expect(css('.app.sidebar-docked .reading-handle.at-edge', 'display')).toBe('none');
    // Only beside the docked sidebar: with the sidebar hidden, or under the drawer, that handle stays.
    expect(sheet.filter((d) => d.selector.includes('.at-edge')).map((d) => d.selector)).toEqual(['.app.sidebar-docked .reading-handle.at-edge']);
  });
  it('shows the resizer line on hover, while dragging and for keyboard focus, and gives a finger a wider strip', () => {
    expect(css('.sidebar-resizer::before', 'opacity')).toBe('0');
    expect(css('.sidebar-resizer:hover::before, .sidebar-resizer.active::before, .sidebar-resizer:focus-visible::before', 'opacity')).toBe('1');
    expect(css('.sidebar-resizer:focus-visible', 'outline')).toBe('2px solid var(--accent)');
    const coarse = declsInside(readCss('styles.css'), '@media (pointer: coarse)');
    expect(coarse.find((d) => d.selector === '.sidebar-resizer::after' && d.prop === 'inset')?.value).toBe('0 -0.5rem');
  });
  it('times the drag with the tokens: the settle (180 ms) ends before the 200 ms timer in Sidebar.tsx saves the order', () => {
    expect(css('.project-list.is-sorting > .project-group:not(.is-lifted)', 'transition')).toBe('transform var(--dur-slow) var(--ease-out)');
    expect(css('.project-group.is-settling', 'transition')).toBe('transform var(--dur-slow) var(--ease-out), box-shadow var(--dur-slow) var(--ease-out)');
    expect(css('.project-group.is-lifted', 'transition')).toBe('box-shadow var(--dur-base) var(--ease-out)');
    expect(themeTokens('light')['--dur-slow']).toBe('180ms');
  });
  it('draws its icons with the shared Icon: no svg rules of its own for the toolbar, the arrow or the Settings button', () => {
    expect(sheet.filter((d) => /\.sidebar-toolbar svg|\.sidebar-settings/.test(d.selector))).toEqual([]);
    expect(css('.project-caret', 'stroke')).toBeUndefined();
    expect(css('.project-caret', 'color')).toBe('var(--muted)');
    expect(css('.project-caret', 'transition')).toBe('transform var(--dur-base) var(--ease-out)');
    expect(css(".project-head[aria-expanded='true'] .project-caret", 'transform')).toBe('rotate(90deg)');
    expect(css('.sidebar-days-icon', 'width')).toBeUndefined();
  });
  it('keeps the title buttons with the sidebar rules, not with the settings dialog', () => {
    expect(section('Sidebar')).toMatch(/^\.sidebar-title-actions \{/m);
    expect(decls(section('Settings dialog')).filter((d) => d.selector.includes('sidebar'))).toEqual([]);
  });
  it('declares .session-btn once', () => {
    expect(readCss('styles.css').match(/^\.session-btn \{/gm)).toHaveLength(1);
  });
  it('pin: what dragging a project relies on', () => {
    expect(css('.project-grip', 'touch-action')).toBe('none');
    expect(css('.project-grip', 'cursor')).toBe('grab');
    expect(css('.sidebar.is-dragging, .sidebar.is-dragging *', 'cursor')).toBe('grabbing !important');
    expect(css('.project-group', 'position')).toBe('relative');
    expect(css('.project-group.is-lifted', 'will-change')).toBe('transform');
    expect(section('Sidebar')).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{\s*\.project-caret,\s*\.project-list\.is-sorting > \.project-group:not\(\.is-lifted\),\s*\.project-group\.is-settling \{\s*transition: none;/,
    );
  });
});

describe('session rows', () => {
  it('marks the selected row with the accent tint and a 3px bar inside its left edge, not with a raised card', () => {
    expect(css('.session.selected > .session-btn', 'background')).toBe('var(--accent-soft)');
    expect(css('.session.selected > .session-btn', 'box-shadow')).toBe('inset 3px 0 0 var(--accent)');
  });
  it('switches the small text of the selected row to --text-soft: --muted on the tint is only 4.50:1 in the dark theme', () => {
    expect(css('.session.selected .session-meta, .session.selected .session-time, .session.selected .worktree-chip', 'color')).toBe('var(--text-soft)');
    for (const theme of ['light', 'dark'] as const) {
      const t = themeTokens(theme);
      expect(contrast(t['--text-soft']!, t['--accent-soft']!)).toBeGreaterThanOrEqual(4.5);
    }
  });
  it("puts the time at the right of the title, on the title's first line", () => {
    expect(css('.session-top', 'display')).toBe('flex');
    expect(css('.session-top', 'align-items')).toBe('flex-start');
    expect(css('.session-project', 'flex')).toBe('1');
    expect(css('.session-project', 'min-width')).toBe('0');
    expect(css('.session-time', 'flex')).toBe('none');
    expect(css('.session-time', 'white-space')).toBe('nowrap');
    expect(css('.session-time', 'font-size')).toBe('var(--fs-xs)');
    // 12px x 1.875 = 22.5px, one line of the 15px title at line-height 1.5.
    expect(css('.session-time', 'line-height')).toBe('1.875');
    expect(css('.session-time', 'color')).toBe('var(--muted)');
  });
  it('shows the whole worktree name in a row: there the chip wraps and has no width limit or ellipsis', () => {
    expect(css('.session-meta', 'display')).toBe('flex');
    expect(css('.session-meta', 'align-items')).toBe('flex-start');
    expect(css('.session-meta', 'min-width')).toBe('0');
    expect(css('.session-meta', 'font-size')).toBe('var(--fs-xs)');
    expect(css('.session-agent', 'flex')).toBe('none');
    const chip = '.session-meta .worktree-chip';
    expect(css(chip, 'max-width')).toBe('none');
    expect(css(chip, 'min-width')).toBe('0');
    expect(css(chip, 'overflow')).toBe('visible');
    expect(css(chip, 'align-items')).toBe('flex-start');
    expect(css(chip, 'font-size')).toBe('var(--fs-xs)');
    const name = '.session-meta .worktree-chip-name';
    expect(css(name, 'white-space')).toBe('normal');
    expect(css(name, 'overflow-wrap')).toBe('anywhere');
    expect(css(name, 'overflow')).toBe('visible');
    expect(css(name, 'text-overflow')).toBe('clip');
    expect(section('Sidebar')).toMatch(/^\.session-meta \.worktree-chip \{/m);
    expect(sheet.filter((d) => d.selector.includes('.session-worktree'))).toEqual([]);
  });
  it("pin: the conversation header's chip is untouched: one line, cut with an ellipsis", () => {
    expect(css('.worktree-chip', 'max-width')).toBe('16rem');
    expect(css('.worktree-chip', 'overflow')).toBe('hidden');
    expect(css('.worktree-chip-name', 'white-space')).toBe('nowrap');
    expect(css('.worktree-chip-name', 'text-overflow')).toBe('ellipsis');
    // The sidebar's rules reach the chip only through .session-meta or .session.selected.
    expect(section('Sidebar')).not.toMatch(/^\.worktree-chip/m);
  });
  it('spaces the row with the spacing scale', () => {
    expect(css('.session-btn', 'padding')).toBe('var(--space-2) var(--space-3)');
    expect(css('.session-btn', 'gap')).toBe('var(--space-2)');
  });
  it('pin: the title still wraps, to three lines at most', () => {
    expect(css('.session-project', '-webkit-line-clamp')).toBe('3');
    expect(css('.session-project', 'overflow-wrap')).toBe('anywhere');
  });
  it('pin: a hovered row is tinted, and the selected row keeps its own tint under the mouse', () => {
    // .session.selected > .session-btn (0,3,0) outranks .session-btn:hover (0,2,0), so it needs no :hover rule.
    expect(css('.session-btn:hover', 'background')).toBe('var(--accent-faint)');
    expect(sheet.filter((d) => d.selector.includes('.session.selected') && d.selector.includes(':hover'))).toEqual([]);
  });
});

describe('theme switch', () => {
  it('sits in the sticky foot, left of Sign out', () => {
    expect(css('.sidebar-foot', 'position')).toBe('sticky');
    expect(css('.sidebar-foot', 'display')).toBe('flex');
    expect(css('.sidebar-foot', 'align-items')).toBe('center');
    expect(css('.sidebar-foot', 'justify-content')).toBe('space-between');
    expect(css('.sidebar-foot', 'padding')).toBe('var(--space-2) var(--space-3)');
    expect(css('.sidebar-foot', 'background')).toBe('var(--panel)');
  });
  it('is a 32px pill holding three 28px squares, like the fold buttons', () => {
    expect(css('.theme-switch', 'height')).toBe('2rem');
    expect(css('.theme-switch', 'padding')).toBe('1px');
    expect(css('.theme-switch', 'border-radius')).toBe('var(--radius-pill)');
    expect(css('.theme-option', 'width')).toBe('1.75rem');
    expect(css('.theme-option', 'padding')).toBe('0');
  });
  it('marks the picked theme with the accent tint, and the others stay quiet until hovered', () => {
    expect(css('.theme-option', 'color')).toBe('var(--muted)');
    expect(css('.theme-option:hover', 'background')).toBe('var(--accent-faint)');
    expect(css('.theme-option:hover', 'color')).toBe('var(--text)');
    expect(css(".theme-option[aria-checked='true']", 'background')).toBe('var(--accent-soft)');
    expect(css(".theme-option[aria-checked='true']", 'color')).toBe('var(--accent-strong)');
    for (const theme of ['light', 'dark'] as const) {
      const t = themeTokens(theme);
      expect(contrast(t['--accent-strong']!, t['--accent-soft']!)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(t['--muted']!, t['--surface']!)).toBeGreaterThanOrEqual(4.5);
    }
  });
  it('marks the checked theme with a ring, not only a tint', () => {
    expect(css(".theme-option[aria-checked='true']", 'box-shadow')).toBe('inset 0 0 0 1px var(--accent)');
    for (const theme of ['light', 'dark'] as const) {
      const t = themeTokens(theme);
      expect(contrast(t['--accent']!, t['--accent-soft']!)).toBeGreaterThanOrEqual(3);
      expect(contrast(t['--accent']!, t['--surface']!)).toBeGreaterThanOrEqual(3);
    }
  });
  it('shows keyboard focus on a segment', () => {
    expect(css('.theme-option:focus-visible', 'outline')).toBe('2px solid var(--accent)');
  });
  it('lives in the Sidebar section', () => {
    expect(section('Sidebar')).toMatch(/^\.theme-switch \{/m);
    expect(offScale(decls(section('Sidebar')))).toEqual([]);
  });
});

describe('settings dialog', () => {
  it('takes every font size, radius, layer and transition time in the Settings dialog section from the scales', () => {
    expect(offScale(decls(section('Settings dialog')))).toEqual([]);
  });
  it('opens on the modal layer, above the sidebar drawer', () => {
    expect(css('.settings-backdrop', 'z-index')).toBe('var(--z-modal)');
    const t = themeTokens('light');
    expect(Number(t['--z-modal'])).toBeGreaterThan(Number(t['--z-drawer']));
  });
  it('uses the shared icon button: no close-button or svg rules of its own', () => {
    expect(sheet.filter((d) => /\.settings-close|\.settings-dialog svg/.test(d.selector))).toEqual([]);
    expect(css('.day-chip-remove', 'color')).toBe('inherit');
    expect(css('.day-chip-remove', 'opacity')).toBeUndefined();
    expect(css('.day-chip-remove:disabled', 'opacity')).toBe('0.25');
  });
  it('sets its text from the type scale', () => {
    expect(css('.settings-head h2', 'font-size')).toBe('var(--fs-lg)');
    expect(css('.settings-section h3', 'font-size')).toBe('var(--fs-md)');
    expect(css('.settings-hint', 'font-size')).toBe('var(--fs-sm)');
    expect(css('.day-chip', 'font-size')).toBe('var(--fs-sm)');
    expect(css('.day-add-input', 'font-size')).toBe('var(--fs-md)');
    expect(css('.day-add-error', 'font-size')).toBe('var(--fs-sm)');
  });
  it('sizes the chips and the add row so that they can grow for fingers', () => {
    // The touch rules come before this section: a height, min-height or width set here on the same things would undo them.
    expect(css('.day-chip', 'min-height')).toBe('2rem');
    expect(css('.day-chip', 'height')).toBeUndefined();
    expect(css('.day-chip-remove', 'width')).toBeUndefined();
    expect(css('.day-chip-remove', 'height')).toBeUndefined();
    expect(css('.day-add', 'align-items')).toBe('stretch');
    expect(css('.day-add-input', 'height')).toBe('2rem');
    expect(css('.day-add-input', 'min-height')).toBeUndefined();
    expect(css('.day-add .btn', 'height')).toBeUndefined();
    expect(css('.day-add .btn', 'min-height')).toBeUndefined();
  });
  it('pin: is a bottom sheet on a narrow or portrait screen', () => {
    expect(section('Settings dialog')).toMatch(
      /@media \(max-width: 900px\), \(orientation: portrait\) \{\s*\.settings-backdrop \{\s*padding: 0;\s*place-items: end stretch;/,
    );
  });
  it('pin: stays the last section of the file', () => {
    const raw = readCss('styles.css');
    expect(raw.lastIndexOf('/* ---- ')).toBe(raw.indexOf('/* ---- Settings dialog'));
  });
});

describe('touch targets', () => {
  const raw = readCss('styles.css');
  // The block's own closing brace is the first one at the start of a line.
  const blocks = [...raw.matchAll(/@media \(pointer: coarse\) \{([\s\S]*?)\r?\n\}/g)];
  const coarse = decls(blocks[0]?.[1] ?? '');
  const at = (selector: string, prop: string) => coarse.find((d) => d.selector === selector && d.prop === prop)?.value;

  it('keeps every coarse-pointer rule in one block, the last thing before the Settings dialog section', () => {
    expect(blocks).toHaveLength(1);
    // A second query written differently (any-pointer: coarse, (hover: none) and (pointer: coarse), (pointer:coarse))
    // would escape the block's scope test below.
    expect(raw.match(/coarse/g)).toHaveLength(1);
    const end = blocks[0]!.index! + blocks[0]![0].length;
    expect(raw.slice(end).trimStart().startsWith('/* ---- Settings dialog')).toBe(true);
    expect(raw.indexOf('/* ---- Touch targets')).toBeGreaterThan(raw.indexOf('/* ---- Shortcuts dialog'));
  });

  it('starts every selector with the surface it is for, so nothing is resized by accident', () => {
    // An unscoped ".btn" or ".icon-btn" here would resize every button of the panel at once.
    // The sidebar's resizer is the one exception: it sits beside the sidebar, not in it (it must not scroll with the list).
    const parts = coarse.flatMap((d) => d.selector.split(',').map((s) => s.trim())).filter((s) => s !== '.sidebar-resizer::after');
    expect(parts.length).toBeGreaterThan(0);
    expect(parts.filter((s) => !/^\.(main|notifications|shortcuts-dialog|sidebar|settings-dialog|login|gate|diagram-full) \S/.test(s))).toEqual([]);
    // The Alt+S switcher exists only while Alt is held on a keyboard: a touch screen cannot open it, so it has no rule here.
    expect(parts.filter((s) => s.includes('.switcher'))).toEqual([]);
  });

  it('gives fingers 40px on icon buttons: tab close, notification close, Add file, copy, the header button', () => {
    const icons = '.main .icon-btn, .notifications .icon-btn, .shortcuts-dialog .icon-btn';
    expect(at(icons, 'width')).toBe('2.5rem');
    expect(at(icons, 'height')).toBe('2.5rem');
  });

  it('grows the hit area of the Ask button, not its box, which would cover the text', () => {
    // 1.75rem box + 0.375rem on every side = 2.5rem.
    expect(css('.ask-btn', 'height')).toBe('1.75rem');
    expect(css('.ask-btn', 'position')).toBe('absolute');
    expect(coarse.filter((d) => /\.ask-btn(?!::after)/.test(d.selector))).toEqual([]);
    expect(at('.main .ask-btn::after', 'content')).toBe("''");
    expect(at('.main .ask-btn::after', 'position')).toBe('absolute');
    expect(at('.main .ask-btn::after', 'inset')).toBe('-0.375rem');
    expect(at('.main .ask-selection', 'min-height')).toBe('2.5rem');
    expect(at('.main .ask-selection', 'min-width')).toBe('2.5rem');
  });

  it('makes thread heads, tabs, text buttons and the thread-bar chips 40px tall', () => {
    expect(at('.main .thread-toggle, .main .tab, .main .btn, .main .bar-chip, .main .diagram-btn, .notifications .btn', 'min-height')).toBe('2.5rem');
    expect(at('.main .diagram-btn', 'min-width')).toBe('2.5rem');
    expect(at('.main .bar-chip', 'padding')).toBe('0 var(--space-3)');
  });

  it('puts the diagram tools above a diagram instead of over it, where 40px buttons would not fit', () => {
    expect(at('.main .diagram-toolbar', 'position')).toBe('static');
    expect(at('.main .diagram-toolbar', 'flex-wrap')).toBe('wrap');
    expect(at('.main .diagram-toolbar', 'max-width')).toBe('calc(100% - 0.8rem)');
    expect(at('.main .diagram-toolbar', 'opacity')).toBe('1');
    expect(at('.main .diagram-source', 'padding-top')).toBe('1rem');
    expect(at('.main .diagram-zoom', 'min-width')).toBe('3.2rem');
    expect(css('.diagram-toolbar', 'position')).toBe('absolute');
    expect(css('.diagram-source', 'padding')).toBe('2.8rem 1rem 1rem');
  });

  it('gives fingers 40px in the sidebar, the settings, the sign-in screen and on the Retry of the "Can\'t reach" screen', () => {
    const icons = '.sidebar .icon-btn, .settings-dialog .icon-btn';
    expect(at(icons, 'width')).toBe('2.5rem');
    expect(at(icons, 'height')).toBe('2.5rem');
    const tall =
      '.sidebar .btn, .sidebar .project-head, .sidebar .session-btn, .sidebar .sidebar-days, .settings-dialog .btn, .settings-dialog .day-add-input, .login .btn, .login input, .gate .btn, .diagram-full .diagram-btn';
    expect(at(tall, 'min-height')).toBe('2.5rem');
    const squares = '.sidebar .fold-btn, .sidebar .theme-option';
    expect(at(squares, 'width')).toBe('2.5rem');
    expect(at(squares, 'height')).toBe('2.5rem');
    // The pills let go of their 32px height and 1px padding, or the segments could not grow.
    expect(at('.sidebar .fold-toggle, .sidebar .theme-switch', 'height')).toBe('auto');
    expect(at('.sidebar .fold-toggle, .sidebar .theme-switch', 'padding')).toBe('0');
  });

  it('keeps the drag grip its size and gives it a 40px hit area, as the Ask button has', () => {
    expect(at('.sidebar .project-grip', 'position')).toBe('relative');
    const hit = '.sidebar .project-grip::after';
    expect(at(hit, 'content')).toBe("''");
    expect(at(hit, 'position')).toBe('absolute');
    // Around the 18x28 box: 6px above and below, 8px to the left (up to the sidebar's edge), 14px to the right.
    expect(at(hit, 'inset')).toBe('-0.375rem -0.875rem -0.375rem -0.5rem');
    // The box itself does not grow: a 40px box would push the group name 22px to the right of its sessions.
    expect(coarse.filter((d) => /\.project-grip(?!::after)/.test(d.selector) && /^(min-)?(width|height)$/.test(d.prop))).toEqual([]);
    // The numbers the hit area is worked out from.
    expect(css('.project-grip', 'width')).toBe('18px');
    expect(css('.project-grip', 'height')).toBe('28px');
    expect(css('.sidebar', 'padding')).toBe('0.75rem 0.5rem 0');
    expect(css('.project-row', 'gap')).toBe('0.1rem');
  });

  it('moves the group names and the session rows right by the same 8px, so the hit area stops short of the caret and they stay lined up', () => {
    // For a mouse: the head's content starts 0.35rem in, the session list 1.05rem.
    expect(css('.project-head', 'padding')).toBe('0.4rem 0.5rem 0.4rem 0.35rem');
    expect(css('.project-group .session-list', 'margin')).toBe('0.1rem 0 0 1.05rem');
    // For fingers: both 0.5rem more.
    expect(at('.sidebar .project-head', 'padding-left')).toBe('0.85rem');
    expect(at('.sidebar .project-group .session-list', 'margin-left')).toBe('1.55rem');
    // Nothing else in the block moves the row, the list or a session (.session-btn only gets its min-height).
    const moved = coarse.filter((d) => /\.project-row\b|\.session-list\b|\.session(?![\w-])/.test(d.selector));
    expect(moved.map((d) => `${d.selector} { ${d.prop} }`)).toEqual(['.sidebar .project-group .session-list { margin-left }']);
  });

  it('gives the tools of a full-screen diagram 40px too: it is drawn outside the main view', () => {
    expect(at('.diagram-full .diagram-btn', 'min-width')).toBe('2.5rem');
    // The percentage keeps its width: same weight as the rule above, so it has to come after it.
    expect(at('.diagram-full .diagram-zoom', 'min-width')).toBe('3.2rem');
    const order = coarse.map((d) => d.selector);
    expect(order.indexOf('.diagram-full .diagram-zoom')).toBeGreaterThan(order.lastIndexOf('.diagram-full .diagram-btn'));
    // Its tools stay over the diagram, at the top right; only the tools in the main view move above theirs.
    expect(coarse.filter((d) => d.selector.includes('.diagram-full') && d.selector.includes('toolbar'))).toEqual([]);
    expect(css('.diagram-full .diagram-toolbar', 'right')).toBe('0.4rem');
  });

  it('pin: nothing in the Settings dialog section, which comes later, sets those sizes back', () => {
    expect(css('.day-add .btn', 'height')).toBeUndefined();
    expect(css('.day-add .btn', 'min-height')).toBeUndefined();
    expect(css('.day-chip-remove', 'width')).toBeUndefined();
    expect(css('.day-chip-remove', 'height')).toBeUndefined();
    expect(css('.day-chip', 'height')).toBeUndefined();
    expect(css('.day-add-input', 'min-height')).toBeUndefined();
    const later = decls(section('Settings dialog')).filter((d) => /^\.settings-dialog \.(btn|icon-btn)\b/.test(d.selector));
    expect(later).toEqual([]);
  });

  it('pin: the sidebar keeps its sizes for a mouse', () => {
    expect(css('.fold-btn', 'width')).toBe('1.75rem');
    expect(css('.theme-option', 'width')).toBe('1.75rem');
    expect(css('.fold-toggle', 'height')).toBe('2rem');
    expect(css('.project-grip', 'width')).toBe('18px');
    expect(css('.sidebar-days', 'height')).toBe('2rem');
  });

  it('pin: leaves the sizes for a mouse as they were', () => {
    expect(css('.icon-btn', 'width')).toBe('1.75rem');
    expect(css('.thread-toggle', 'min-height')).toBe('2rem');
    expect(css('.btn.small', 'min-height')).toBe('1.5rem');
    expect(css('.bar-chip', 'min-height')).toBe('1.5rem');
  });

  it('pin: the narrow layout still tightens the thread bar and the thread, as before', () => {
    expect(css('.layout-compact .thread-bar', 'padding')).toBe('0.5rem 0.75rem');
    expect(css('.layout-compact .thread-body', 'padding')).toBe('0 0.6rem 0.6rem');
    expect(css('.layout-compact .conversation-head, .layout-compact .turn-reply, .layout-compact .file-pane', 'padding-left')).toBe('0.5rem');
  });
});
