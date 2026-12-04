import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const cliDir = path.resolve(__dirname, '../../src/cli');

describe('CLI module boundaries', () => {
  it('no src/cli module other than main.ts imports main.js', () => {
    const offenders = fs
      .readdirSync(cliDir)
      .filter((f) => f.endsWith('.ts') && f !== 'main.ts')
      .filter((f) => /from\s+['"]\.\/main\.js['"]/.test(fs.readFileSync(path.join(cliDir, f), 'utf8')));
    expect(offenders).toEqual([]);
  });
});
