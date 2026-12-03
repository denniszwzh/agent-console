import { describe, it, expect } from 'vitest';
import { highlight, normalizeLang } from '../../src/web/highlight.js';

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
  it.each(Object.entries(SAMPLES))('colours %s', async (lang, code) => {
    const name = normalizeLang(lang);
    expect(name).toBe(lang);
    const tokens = await highlight(code, name!);
    const colours = new Set(
      tokens.flat().map((t) => (t.htmlStyle as Record<string, string> | undefined)?.['--shiki-light']),
    );
    expect(colours.size).toBeGreaterThan(2);
  });
});
