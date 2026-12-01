import { describe, expect, it } from 'vitest';
import { parseFileHref, type FileHref } from '../../src/shared/file-links.js';

const cases: [string, FileHref | null][] = [
  ['src/a.ts', { path: 'src/a.ts' }],
  ['../x.md', { path: '../x.md' }],
  ['src/a.ts:42', { path: 'src/a.ts', line: 42 }],
  ['src/a.ts:42:7', { path: 'src/a.ts', line: 42 }],
  ['src/a.ts:42-50', { path: 'src/a.ts', line: 42, endLine: 50 }],
  ['src/a.ts#L42', { path: 'src/a.ts', line: 42 }],
  ['src/a.ts#L42-L50', { path: 'src/a.ts', line: 42, endLine: 50 }],
  ['docs/a.md#usage', { path: 'docs/a.md' }],
  ['a.ts:42', { path: 'a.ts', line: 42 }],
  ['package.json:3', { path: 'package.json', line: 3 }],
  ['Makefile:12', { path: 'Makefile', line: 12 }],
  ['README.md', { path: 'README.md' }],
  ['127.0.0.1:8080', null],
  ['file://server/share/a.ts', null],
  ['C:\\a\\b.ts', { path: 'C:\\a\\b.ts' }],
  ['C:\\a\\b.ts:12', { path: 'C:\\a\\b.ts', line: 12 }],
  ['C:/a/b.ts', { path: 'C:/a/b.ts' }],
  ['/C:/a/b.ts:3', { path: 'C:/a/b.ts', line: 3 }],
  ['/home/u/a.ts', { path: '/home/u/a.ts' }],
  ['file:///C:/a/b.ts', { path: 'C:/a/b.ts' }],
  ['file:///home/u/a.ts#L9', { path: '/home/u/a.ts', line: 9 }],
  ['src/my%20file.ts:4', { path: 'src/my file.ts', line: 4 }],
  ['https://example.com/a.ts', null],
  ['mailto:a@b.c', null],
  ['#heading', null],
  ['#terminal/3', null],
  ['#local_abc', null],
  ['localhost:3000', null],
  ['example.com:8080', null],
  ['', null],
  ['//host/share/a.ts', null],
  ['\\\\host\\share\\a.ts', null],
  ['src/a.ts:0', { path: 'src/a.ts' }],
  ['src/a.ts:50-42', { path: 'src/a.ts', line: 42, endLine: 50 }],
];

describe('parseFileHref', () => {
  it.each(cases)('parses %j', (input, expected) => {
    expect(parseFileHref(input)).toEqual(expected);
  });

  it('returns null for malformed percent-encoding instead of throwing', () => {
    expect(parseFileHref('src/%E0%A4%A.ts')).toBeNull();
  });
});
