import { createHighlighterCore, type HighlighterCore, type ThemedToken } from 'shiki/core';
import { createJavaScriptRegexEngine } from 'shiki/engine/javascript';

// Only these grammars are bundled; everything else renders as plain text.
const LANGS = {
  typescript: () => import('shiki/langs/typescript.mjs'),
  javascript: () => import('shiki/langs/javascript.mjs'),
  json: () => import('shiki/langs/json.mjs'),
  markdown: () => import('shiki/langs/markdown.mjs'),
  yaml: () => import('shiki/langs/yaml.mjs'),
  bash: () => import('shiki/langs/bash.mjs'),
  powershell: () => import('shiki/langs/powershell.mjs'),
  python: () => import('shiki/langs/python.mjs'),
  html: () => import('shiki/langs/html.mjs'),
  css: () => import('shiki/langs/css.mjs'),
  diff: () => import('shiki/langs/diff.mjs'),
  c: () => import('shiki/langs/c.mjs'),
  cpp: () => import('shiki/langs/cpp.mjs'),
  cmake: () => import('shiki/langs/cmake.mjs'),
  docker: () => import('shiki/langs/docker.mjs'),
  make: () => import('shiki/langs/make.mjs'),
  toml: () => import('shiki/langs/toml.mjs'),
  ini: () => import('shiki/langs/ini.mjs'),
  sql: () => import('shiki/langs/sql.mjs'),
  rust: () => import('shiki/langs/rust.mjs'),
  go: () => import('shiki/langs/go.mjs'),
  java: () => import('shiki/langs/java.mjs'),
  csharp: () => import('shiki/langs/csharp.mjs'),
  bat: () => import('shiki/langs/bat.mjs'),
};
type LangName = keyof typeof LANGS;

const ALIASES: Record<string, LangName> = {
  ts: 'typescript', mts: 'typescript', cts: 'typescript', tsx: 'typescript', typescript: 'typescript',
  js: 'javascript', mjs: 'javascript', cjs: 'javascript', jsx: 'javascript', javascript: 'javascript',
  json: 'json', jsonc: 'json', json5: 'json',
  md: 'markdown', markdown: 'markdown',
  yml: 'yaml', yaml: 'yaml',
  sh: 'bash', bash: 'bash', zsh: 'bash', shell: 'bash', shellscript: 'bash', console: 'bash',
  ps1: 'powershell', psm1: 'powershell', psd1: 'powershell', powershell: 'powershell', pwsh: 'powershell',
  py: 'python', python: 'python',
  html: 'html', htm: 'html', xml: 'html',
  css: 'css',
  diff: 'diff', patch: 'diff',
  c: 'c',
  // `.h` is shared by C and C++; the C++ grammar reads plain C headers well.
  cpp: 'cpp', cc: 'cpp', cxx: 'cpp', 'c++': 'cpp', hpp: 'cpp', hh: 'cpp', hxx: 'cpp', h: 'cpp', inl: 'cpp', ipp: 'cpp',
  cmake: 'cmake',
  dockerfile: 'docker', docker: 'docker', containerfile: 'docker',
  makefile: 'make', make: 'make', mk: 'make', mak: 'make',
  toml: 'toml',
  ini: 'ini', cfg: 'ini',
  sql: 'sql',
  rs: 'rust', rust: 'rust',
  go: 'go', golang: 'go',
  java: 'java',
  cs: 'csharp', csharp: 'csharp', 'c#': 'csharp',
  bat: 'bat', cmd: 'bat', batch: 'bat',
};

export function normalizeLang(lang: string | undefined): LangName | null {
  return lang ? (ALIASES[lang.toLowerCase()] ?? null) : null;
}

/**
 * Theme colours that fall under 4.5:1 on --code-bg, each replaced by the same hue at a readable lightness.
 * The last two of each theme are foregrounds the theme pairs with a background we do not draw; they take the theme's grey.
 * Keys are lower-case (Shiki looks them up that way).
 */
export const SYNTAX_COLOR_FIXES = {
  'github-light': { '#6a737d': '#68707a', '#22863a': '#208037', '#d73a49': '#d42d3d', '#e36209': '#b95007', '#fafbfc': '#586069', '#f6f8fa': '#586069' },
  'github-dark': { '#6a737d': '#8a949e', '#24292e': '#959da5', '#2f363d': '#959da5' },
} as const;

let highlighter: Promise<HighlighterCore> | null = null;

function getHighlighter(): Promise<HighlighterCore> {
  highlighter ??= createHighlighterCore({
    themes: [import('shiki/themes/github-light.mjs'), import('shiki/themes/github-dark.mjs')],
    langs: [],
    engine: createJavaScriptRegexEngine(),
  });
  return highlighter;
}

const loaded = new Map<LangName, Promise<void>>();

/**
 * Tokenize code with light and dark colours. Each token carries the CSS
 * variables --shiki-light / --shiki-dark; styles.css picks one per colour scheme.
 */
export async function highlight(code: string, lang: LangName): Promise<ThemedToken[][]> {
  const hl = await getHighlighter();
  let ready = loaded.get(lang);
  if (!ready) {
    ready = LANGS[lang]().then((m) => hl.loadLanguage(m.default));
    loaded.set(lang, ready);
  }
  await ready;
  return hl.codeToTokens(code, {
    lang,
    themes: { light: 'github-light', dark: 'github-dark' },
    defaultColor: false,
    colorReplacements: SYNTAX_COLOR_FIXES,
  }).tokens;
}
