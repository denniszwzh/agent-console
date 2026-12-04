import { describe, it, expect } from 'vitest';
import githubDark from 'shiki/themes/github-dark.mjs';
import githubLight from 'shiki/themes/github-light.mjs';
import { SYNTAX_COLOR_FIXES, highlight, normalizeLang } from '../../src/web/highlight.js';
import { contrast, themeTokens } from './css.js';

describe('normalizeLang', () => {
  it.each([
    ['cpp', 'cpp'], ['cc', 'cpp'], ['cxx', 'cpp'], ['c++', 'cpp'], ['hpp', 'cpp'], ['hh', 'cpp'], ['h', 'cpp'],
    ['c', 'c'],
    ['cmake', 'cmake'],
    ['dockerfile', 'docker'], ['Dockerfile', 'docker'],
    ['makefile', 'make'], ['mk', 'make'],
    ['toml', 'toml'],
    ['ini', 'ini'], ['cfg', 'ini'],
    ['sql', 'sql'],
    ['rs', 'rust'], ['rust', 'rust'],
    ['go', 'go'],
    ['java', 'java'],
    ['cs', 'csharp'], ['csharp', 'csharp'],
    ['bat', 'bat'], ['cmd', 'bat'],
    // Already supported before; must keep working.
    ['py', 'python'], ['ps1', 'powershell'], ['sh', 'bash'], ['js', 'javascript'], ['md', 'markdown'],
  ])('%s -> %s', (alias, name) => {
    expect(normalizeLang(alias)).toBe(name);
  });

  it('returns null for unknown or missing names', () => {
    expect(normalizeLang('txt')).toBeNull();
    expect(normalizeLang(undefined)).toBeNull();
  });
});

// Each grammar must load under the JavaScript regex engine and actually colour the sample.
const SAMPLES: Record<string, string> = {
  cpp: '#include <vector>\ntemplate <typename T>\nclass Box { public: T value; };\nint main() { return 0; } // done',
  c: '#include <stdio.h>\nint main(void) { printf("hi\\n"); return 0; }',
  cmake: 'cmake_minimum_required(VERSION 3.20)\nproject(demo CXX)\nadd_executable(demo main.cpp) # app',
  docker: 'FROM node:22-alpine\nWORKDIR /app\nRUN npm ci\nCMD ["node", "main.js"]',
  make: 'CC := gcc\nall: main.o\n\t$(CC) -o app main.o # link',
  toml: '[package]\nname = "demo"\nversion = 1',
  ini: '[core]\neditor = vim ; comment',
  sql: 'SELECT id, name FROM users WHERE id = 1; -- one',
  rust: 'fn main() {\n    let x: u32 = 5;\n    println!("{}", x);\n}',
  go: 'package main\nimport "fmt"\nfunc main() { fmt.Println("hi") }',
  java: 'public class A {\n  public static void main(String[] a) { System.out.println("hi"); }\n}',
  csharp: 'using System;\nclass A { static void Main() { Console.WriteLine("hi"); } }',
  bat: '@echo off\nset NAME=demo\nif "%NAME%"=="demo" echo yes\nREM comment',
};

describe('highlight', () => {
  // The first case loads Shiki and its themes cold. On a loaded machine that alone can pass the default 5 s.
  const COLD_LOAD_MS = 30_000;
  it.each(Object.entries(SAMPLES))('colours %s', { timeout: COLD_LOAD_MS }, async (lang, code) => {
    const name = normalizeLang(lang);
    expect(name).toBe(lang);
    // Shiki stops a line after 500 ms. The first pass compiles the grammar's patterns, which can take longer than that
    // when the whole suite is running; the second pass reads them from the cache.
    await highlight(code, name!);
    const tokens = await highlight(code, name!);
    const colours = new Set(
      tokens.flat().map((t) => (t.htmlStyle as Record<string, string> | undefined)?.['--shiki-light']),
    );
    expect(colours.size).toBeGreaterThan(2);
  });
});

describe('syntax colours', () => {
  const cases = [['light', 'github-light', githubLight], ['dark', 'github-dark', githubDark]] as const;
  const themeColours = (def: (typeof cases)[number][2]) => {
    const out = new Set<string>();
    const fg = def.colors?.['editor.foreground'];
    if (fg) out.add(fg.toLowerCase());
    for (const rule of def.tokenColors ?? []) if (rule.settings?.foreground) out.add(rule.settings.foreground.toLowerCase());
    return out;
  };

  it.each(cases)('%s: every token colour of the theme reaches 4.5:1 on the code background', (theme, name, def) => {
    const bg = themeTokens(theme)['--code-bg']!;
    const fixes: Record<string, string> = SYNTAX_COLOR_FIXES[name];
    const colours = themeColours(def);
    expect(colours.size).toBeGreaterThan(8);
    expect([...colours].map((c) => fixes[c] ?? c).filter((c) => contrast(c, bg) < 4.5)).toEqual([]);
  });

  // File-view code blocks are transparent, so a hovered block (.block:hover > .block-body) shows --accent-faint behind the code.
  it.each(cases)('%s: every token colour of the theme also reaches 4.5:1 on the hovered block background', (theme, name, def) => {
    const bg = themeTokens(theme)['--accent-faint']!;
    expect(bg).toMatch(/^#[0-9a-f]{6}$/i);
    const fixes: Record<string, string> = SYNTAX_COLOR_FIXES[name];
    expect([...themeColours(def)].map((c) => fixes[c] ?? c).filter((c) => contrast(c, bg) < 4.5)).toEqual([]);
  });

  it.each(cases)('%s: replaces only theme colours that needed it', (theme, name, def) => {
    const tokens = themeTokens(theme);
    const colours = themeColours(def);
    for (const from of Object.keys(SYNTAX_COLOR_FIXES[name])) {
      expect(colours.has(from)).toBe(true);
      expect(Math.min(contrast(from, tokens['--code-bg']!), contrast(from, tokens['--accent-faint']!))).toBeLessThan(4.5);
    }
  });

  it('hands the replaced colours to the page', async () => {
    await highlight('// note\nconst a = 1;', 'typescript'); // warm the patterns: see 'colours %s'
    const tokens = (await highlight('// note\nconst a = 1;', 'typescript')).flat();
    expect(tokens.find((t) => t.content.includes('note'))!.htmlStyle).toMatchObject({ '--shiki-light': '#68707a', '--shiki-dark': '#8a949e' });
    expect(tokens.find((t) => t.content === 'const')!.htmlStyle).toMatchObject({ '--shiki-light': '#d42d3d' });
  });
});
