import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { atLeast, MIN_ASK_VERSION, MIN_HOOK_VERSION, parseClaudeVersion, readClaudeVersion } from '../../src/agents/claude-version.js';

describe('parseClaudeVersion', () => {
  it('reads the version at the start of a line', () => {
    expect(parseClaudeVersion('2.1.356 (Claude Code)')).toBe('2.1.356');
    expect(parseClaudeVersion('2.1.356 (Claude Code)\r\n')).toBe('2.1.356');
    expect(parseClaudeVersion('Update available\r\n2.1.139 (Claude Code)\r\n')).toBe('2.1.139');
  });

  it('is null for other text', () => {
    expect(parseClaudeVersion('not a version')).toBeNull();
    expect(parseClaudeVersion('see release 2.1.356')).toBeNull();
    expect(parseClaudeVersion('')).toBeNull();
  });
});

describe('atLeast', () => {
  it('compares numerically, part by part', () => {
    expect(atLeast('2.1.1000', '2.1.295')).toBe(true);
    expect(atLeast('2.1.139', MIN_HOOK_VERSION)).toBe(true);
    expect(atLeast('2.1.138', MIN_HOOK_VERSION)).toBe(false);
    expect(atLeast('3.0.0', MIN_ASK_VERSION)).toBe(true);
    expect(atLeast('1.9.999', MIN_HOOK_VERSION)).toBe(false);
  });
});

describe('readClaudeVersion', () => {
  let dir: string;
  let out: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-version-'));
    out = path.join(dir, 'out.txt');
  });
  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  /** Runs `body` as the CLI; `note(text)` leaves text in `out`. */
  function read(body: string, o: Parameters<typeof readClaudeVersion>[2] = {}) {
    const file = path.join(dir, 'cli.mjs');
    fs.writeFileSync(
      file,
      `import fs from 'node:fs';
      const note = (text) => { fs.writeFileSync(${JSON.stringify(out)} + '.new', text); fs.renameSync(${JSON.stringify(out)} + '.new', ${JSON.stringify(out)}); };
      ${body}`,
    );
    return readClaudeVersion(process.execPath, [file], o);
  }
  const HANG = `note(String(process.pid)); console.log('2.1.356 (Claude Code)'); setInterval(() => {}, 1000);`;
  const processEnded = () =>
    vi.waitFor(() => expect(() => process.kill(Number(fs.readFileSync(out, 'utf8')), 0)).toThrow(), { timeout: 10_000 });

  it('asks the CLI for its version in the home folder', async () => {
    const r = await read(`note(JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(2) })); console.log('2.1.356 (Claude Code)');`);
    expect(r).toEqual({ status: 'ok', version: '2.1.356' });
    const got = JSON.parse(fs.readFileSync(out, 'utf8'));
    expect(fs.realpathSync(got.cwd)).toBe(fs.realpathSync(os.homedir()));
    expect(got.argv).toEqual(['--version']);
  }, 30_000);

  it('is unreadable for other text and for a failed run', async () => {
    expect(await read(`console.log('hello');`)).toEqual({ status: 'unreadable' });
    expect(await read(`console.log('2.1.356 (Claude Code)'); process.exitCode = 1;`)).toEqual({ status: 'unreadable' });
  }, 30_000);

  it('gives up on a CLI that hangs and ends it', async () => {
    expect(await read(HANG, { timeoutMs: 4000 })).toEqual({ status: 'unreadable' });
    await processEnded();
  }, 30_000);

  it('ends the CLI when cancelled', async () => {
    const ac = new AbortController();
    const result = read(HANG, { signal: ac.signal, timeoutMs: 25_000 });
    await vi.waitFor(() => expect(fs.existsSync(out)).toBe(true), { timeout: 15_000 });
    ac.abort();
    expect(await result).toEqual({ status: 'aborted' });
    await processEnded();
  }, 30_000);

  it('does not start the CLI when already cancelled', async () => {
    expect(await readClaudeVersion(path.join(dir, 'missing'), [], { signal: AbortSignal.abort() })).toEqual({ status: 'aborted' });
  });

  it('fails when the CLI cannot be started', async () => {
    expect(await readClaudeVersion(path.join(dir, 'missing'), [], {})).toEqual({
      status: 'failed',
      message: expect.stringContaining('ENOENT'),
    });
  });
});
