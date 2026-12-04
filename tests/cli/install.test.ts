import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyChange } from '../../src/cli/main.js';
import { addHooks, removeHooks } from '../../src/cli/settings-merge.js';

const cmds = {
  Stop: 'node "C:\\x\\agent-console\\dist\\hooks\\claude-stop.js"',
  UserPromptSubmit: 'node "C:\\x\\agent-console\\dist\\hooks\\claude-prompt.js"',
};
let dir: string;
let file: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-cli-'));
  file = path.join(dir, 'settings.json');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

const quiet = () => {};
const orig = { hooks: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node p.js' }] }] } };

describe('applyChange (temp settings file only)', () => {
  it('aborts without writing when not confirmed', async () => {
    fs.writeFileSync(file, JSON.stringify(orig));
    const changed = await applyChange(file, (s) => addHooks(s, cmds), async () => false, quiet);
    expect(changed).toBe(false);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(orig);
    expect(fs.readdirSync(dir)).toEqual(['settings.json']);
  });

  it('a custom view labels the diff and ignores changes outside it', async () => {
    fs.writeFileSync(file, JSON.stringify({ a: 1 }));
    const view = { label: 'remote', select: (s: object) => (s as { remote?: unknown }).remote ?? {} };
    const lines: string[] = [];
    const log = (l: string) => lines.push(l);
    expect(await applyChange(file, (s) => ({ ...s, remote: { enabled: true } }), async () => false, log, view)).toBe(false);
    expect(lines.join('\n')).toContain('--- remote (before)');
    expect(lines.join('\n')).toContain('+++ remote (after)');
    lines.length = 0;
    expect(await applyChange(file, (s) => ({ ...s, other: 2 }), async () => true, log, view)).toBe(false);
    expect(lines).toEqual(['Nothing to change.']);
  });

  it('writes a backup then the new file; uninstall restores', async () => {
    fs.writeFileSync(file, JSON.stringify(orig));
    expect(await applyChange(file, (s) => addHooks(s, cmds), async () => true, quiet)).toBe(true);
    const backups = fs.readdirSync(dir).filter((f) => f.startsWith('settings.json.agent-console-backup-'));
    expect(backups).toHaveLength(1);
    expect(JSON.parse(fs.readFileSync(path.join(dir, backups[0]), 'utf8'))).toEqual(orig);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(addHooks(orig, cmds));
    await applyChange(file, removeHooks, async () => true, quiet);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(orig);
  });

  it('refuses a non-object hooks value without writing', async () => {
    fs.writeFileSync(file, JSON.stringify({ hooks: [] }));
    await expect(applyChange(file, (s) => addHooks(s, cmds), async () => true, quiet)).rejects.toThrow(/not an object/);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual({ hooks: [] });
    expect(fs.readdirSync(dir)).toEqual(['settings.json']);
  });

  it('leaves no temp file behind', async () => {
    await applyChange(file, (s) => addHooks(s, cmds), async () => true, quiet);
    expect(fs.readdirSync(dir)).toEqual(['settings.json']);
  });

  it('treats a missing file as {}', async () => {
    await applyChange(file, (s) => addHooks(s, cmds), async () => true, quiet);
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toEqual(addHooks({}, cmds));
  });
});
