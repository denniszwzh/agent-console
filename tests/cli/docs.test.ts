import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { USAGE } from '../../src/cli/main.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (f: string): string => fs.readFileSync(path.join(root, f), 'utf8');

const CHECK_IDS = [
  'platform',
  'node',
  'claude-cli',
  'codex-cli',
  'claude-hooks',
  'codex-hooks',
  'codex-trust',
  'hook-launcher',
  'server',
  'remote-config',
  'remote-password',
  'remote-cert',
  'firewall',
  'autostart',
];

describe('docs/install.md', () => {
  const doc = read('docs/install.md');
  const usageLines = USAGE.split('\n');

  it('mentions every subcommand in USAGE', () => {
    const commands = usageLines
      .map((l) => /^ {2}([a-z][a-z-]+)\s{2,}\S/.exec(l)?.[1])
      .filter((c): c is string => c !== undefined);
    expect(commands).toEqual(expect.arrayContaining(['setup', 'doctor', 'client-kit', 'install', 'uninstall', 'set-password', 'logout-all']));
    for (const c of commands) expect(doc, `subcommand ${c}`).toContain(`agent-console ${c}`);
  });

  it('mentions every flag in USAGE', () => {
    const flags = [...USAGE.matchAll(/--[a-z][a-z-]*/g)].map((m) => m[0]);
    expect(flags).toEqual(expect.arrayContaining(['--no-open', '--yes', '--remote', '--no-remote', '--host', '--out', '--json']));
    for (const f of new Set(flags)) expect(doc, `flag ${f}`).toContain(f);
  });

  it('mentions every doctor check id', () => {
    for (const id of CHECK_IDS) expect(doc, `check ${id}`).toContain(`\`${id}\``);
  });
});

describe('command lines in the docs', () => {
  it.each(['docs/install.md', 'README.md'])('%s has no lone "--" after a script name', (f) => {
    expect(read(f)).not.toMatch(/\.(ps1|sh)\b.* --( |$)/m);
  });
});
