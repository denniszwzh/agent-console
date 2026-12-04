import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface Decl {
  selector: string;
  prop: string;
  value: string;
}

/** Raw text of src/web/<file>. */
export function readCss(file: 'tokens.css' | 'styles.css'): string {
  return readFileSync(fileURLToPath(new URL(`../../src/web/${file}`, import.meta.url)), 'utf8');
}

/**
 * Drops the parts of styles.css that are migrated in batch 4, so the scale rules below skip them:
 * the "Sidebar" and "Settings dialog" sections (header to the next "/* ---- " header or the end of the file;
 * a missing section is not an error) and the .sidebar-foot rule.
 */
export function stripDeferred(raw: string): string {
  let out = raw;
  for (const name of ['Sidebar', 'Settings dialog']) {
    const start = out.indexOf(`/* ---- ${name}`);
    if (start < 0) continue;
    const next = out.indexOf('/* ---- ', start + 1);
    out = out.slice(0, start) + (next < 0 ? '' : out.slice(next));
  }
  return out.replace(/^\.sidebar-foot\s*\{[^}]*\}\s*/gm, '');
}

interface Found extends Decl {
  /** The at-rule preludes (e.g. "@media (prefers-color-scheme: dark)") the declaration sits in. */
  at: string[];
}

const squash = (s: string) => s.replace(/\s+/g, ' ').trim();

/** Walks the stylesheet text and reports every declaration with its selector and enclosing at-rules. */
function walk(raw: string): Found[] {
  const text = raw.replace(/\/\*[\s\S]*?\*\//g, '');
  const found: Found[] = [];
  const stack: { prelude: string; isAt: boolean }[] = [];
  let buf = '';
  let parens = 0;
  let quote = '';

  const flushDecl = () => {
    const colon = buf.indexOf(':');
    const top = stack[stack.length - 1];
    if (colon > 0 && top && !top.isAt) {
      found.push({
        selector: top.prelude,
        prop: buf.slice(0, colon).trim(),
        value: squash(buf.slice(colon + 1)),
        at: stack.filter((s) => s.isAt).map((s) => s.prelude),
      });
    }
    buf = '';
  };

  for (const ch of text) {
    if (quote) {
      buf += ch;
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
    } else if (ch === '(') {
      parens++;
      buf += ch;
    } else if (ch === ')') {
      parens--;
      buf += ch;
    } else if (parens > 0) {
      buf += ch;
    } else if (ch === '{') {
      const prelude = squash(buf);
      stack.push({ prelude, isAt: prelude.startsWith('@') && !/^@(keyframes|-webkit-keyframes)/.test(prelude) });
      buf = '';
    } else if (ch === ';') {
      flushDecl();
    } else if (ch === '}') {
      flushDecl();
      stack.pop();
    } else {
      buf += ch;
    }
  }
  return found;
}

/** Every declaration (comments removed), including those inside @media; selector is the innermost rule's selector. */
export function decls(raw: string): Decl[] {
  return walk(raw).map(({ selector, prop, value }) => ({ selector, prop, value }));
}

const DARK_QUERY = '@media (prefers-color-scheme: dark)';
const FORCED_DARK = ":root[data-theme='dark']";
const SYSTEM_DARK = ":root:not([data-theme='light'])";

/** Custom properties of tokens.css with var() references resolved. dark = light values overlaid with the forced-dark block. */
export function themeTokens(theme: 'light' | 'dark'): Record<string, string> {
  const tokens: Record<string, string> = {};
  for (const d of walk(readCss('tokens.css'))) {
    if (!d.prop.startsWith('--') || d.at.length > 0) continue;
    if (d.selector === ':root' || (theme === 'dark' && d.selector === FORCED_DARK)) tokens[d.prop] = d.value;
  }
  const resolve = (value: string, depth = 0): string => {
    if (depth > 10) throw new Error(`var() cycle in tokens.css near "${value}"`);
    return value.replace(/var\((--[\w-]+)\)/g, (_, name: string) => {
      const target = tokens[name];
      if (target === undefined) throw new Error(`tokens.css: unknown ${name}`);
      return resolve(target, depth + 1);
    });
  };
  return Object.fromEntries(Object.entries(tokens).map(([k, v]) => [k, resolve(v)]));
}

/** tokens.css lists the dark values twice: forced by the theme setting, and from the system unless light is forced. */
export function darkBlocks(): { forced: Decl[]; system: Decl[] } {
  const all = walk(readCss('tokens.css'));
  const plain = ({ selector, prop, value }: Found): Decl => ({ selector, prop, value });
  return {
    forced: all.filter((d) => d.selector === FORCED_DARK && d.at.length === 0).map(plain),
    system: all.filter((d) => d.selector === SYSTEM_DARK && d.at.length === 1 && d.at[0] === DARK_QUERY).map(plain),
  };
}

function luminance(hex: string): number {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`not a #rrggbb colour: ${hex}`);
  const n = parseInt(m[1]!, 16);
  const lin = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!;
}

/** WCAG 2 contrast ratio of two #rrggbb colours. */
export function contrast(fg: string, bg: string): number {
  const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
  return (hi! + 0.05) / (lo! + 0.05);
}
