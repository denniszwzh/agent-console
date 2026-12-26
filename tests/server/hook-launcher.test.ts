import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  MIN_NODE_MAJOR, ensureLauncher, fileGone, launcherContent, launcherNodes, launcherPath, nodeLocations,
} from '../../src/server/hook-launcher.js';

let root: string;
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(tmpdir(), 'ac-launcher-')));
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const WIN_NODES = ['C:\\Program Files (x86)\\100% 節點\\node.exe', "D:\\O'Brien\\node.exe"];
const SH_NODES = ["/opt/O'Brien's 100%/節點/node", "/x'/node'"];

describe('launcherContent', () => {
  it('writes CRLF batch lines, doubles %, and lists one location per line', () => {
    const text = launcherContent(WIN_NODES, true);
    expect(text).toBe([
      '@echo off',
      'rem Written by Agent Console at every start. Do not edit.',
      'if "%~2"=="" exit /b 0',
      '"%SystemRoot%\\System32\\chcp.com" 65001 >nul',
      'if exist "C:\\Program Files (x86)\\100%% 節點\\node.exe" ("C:\\Program Files (x86)\\100%% 節點\\node.exe" "%~1" "%~2" & exit /b 0)',
      'if exist "D:\\O\'Brien\\node.exe" ("D:\\O\'Brien\\node.exe" "%~1" "%~2" & exit /b 0)',
      'for %%N in (node.exe) do if not "%%~$PATH:N"=="" ("%%~$PATH:N" "%~1" "%~2" & exit /b 0)',
      'exit /b 0',
      '',
    ].join('\r\n'));
  });

  it('switches the code page only for non-ASCII Node.js paths', () => {
    expect(launcherContent(['C:\\nodejs\\node.exe'], true)).not.toContain('chcp');
  });

  it("writes LF shell lines and escapes '", () => {
    expect(launcherContent(["/a b/O'Brien/node", '/usr/local/bin/node'], false)).toBe([
      '#!/bin/sh',
      '# Written by Agent Console at every start. Do not edit.',
      '[ $# -ge 2 ] || exit 0',
      "for n in '/a b/O'\\''Brien/node' '/usr/local/bin/node'; do",
      '  [ -x "$n" ] && { "$n" "$@"; exit 0; }',
      'done',
      'n=$(command -v node) || exit 0',
      '"$n" "$@"',
      'exit 0',
      '',
    ].join('\n'));
  });

  it('round-trips the recorded locations', () => {
    expect(launcherNodes(launcherContent(WIN_NODES, true), true)).toEqual(WIN_NODES);
    expect(launcherNodes(launcherContent(SH_NODES, false), false)).toEqual(SH_NODES);
  });

  it('reads nothing from a file that is not ours', () => {
    expect(launcherNodes('@echo off\r\nif exist "a" ("a" "%~1" "%~2" & exit /b 0)\r\n', true)).toEqual([]);
    expect(launcherNodes("#!/bin/sh\nfor n in 'a'; do\ndone\n", false)).toEqual([]);
    expect(launcherNodes('', true)).toEqual([]);
  });
});

describe('launcherPath', () => {
  it('is absolute, under bin, named for the platform', () => {
    expect(launcherPath('rel', true)).toBe(path.resolve('rel', 'bin', 'hook.cmd'));
    expect(launcherPath('rel', false)).toBe(path.resolve('rel', 'bin', 'hook.sh'));
  });
});

describe('nodeLocations', () => {
  it('is one entry when the path is already real', () => {
    const file = path.join(root, 'node');
    fs.writeFileSync(file, '');
    expect(nodeLocations(file)).toEqual([file]);
  });

  it('lists the real path first, then the link it was started through', () => {
    const real = path.join(root, 'v22');
    fs.mkdirSync(real);
    fs.writeFileSync(path.join(real, 'node'), '');
    const link = path.join(root, 'current');
    fs.symlinkSync(real, link, 'junction');
    expect(nodeLocations(path.join(link, 'node'))).toEqual([path.join(real, 'node'), path.join(link, 'node')]);
  });
});

describe('ensureLauncher', () => {
  const node = path.join('somewhere', 'node');
  const run = (o: Parameters<typeof ensureLauncher>[0] = {}) => ensureLauncher({ dir: root, nodes: [node], ...o });

  it('creates once, then leaves an identical file untouched', () => {
    const file = launcherPath(root);
    expect(run()).toEqual({ status: 'created', path: file, node });
    const old = new Date(2000, 0, 1);
    fs.utimesSync(file, old, old);
    expect(run()).toEqual({ status: 'unchanged', path: file, node });
    expect(fs.statSync(file).mtimeMs).toBe(old.getTime());
  });

  it('rewrites when Node.js moved and reports the old location', () => {
    run();
    expect(run({ nodes: ['/new/node'] })).toEqual({ status: 'updated', path: launcherPath(root), node: '/new/node', was: node });
    expect(launcherNodes(fs.readFileSync(launcherPath(root), 'utf8'))).toEqual(['/new/node']);
  });

  it('keeps the file when the running Node.js is too old', () => {
    run();
    const before = fs.readFileSync(launcherPath(root), 'utf8');
    expect(MIN_NODE_MAJOR).toBe(22);
    expect(run({ nodes: ['/old/node'], nodeVersion: '20.1.0' })).toEqual({
      status: 'failed', path: launcherPath(root), reason: 'Node.js 20.1.0 is too old; Agent Console needs 22 or newer',
    });
    expect(fs.readFileSync(launcherPath(root), 'utf8')).toBe(before);
  });

  it('reports a failure without throwing when bin is a file', () => {
    fs.writeFileSync(path.join(root, 'bin'), 'x');
    expect(run()).toMatchObject({ status: 'failed', reason: expect.any(String) });
    expect(fs.readdirSync(root)).toEqual(['bin']);
  });

  it('removes the temporary file when the rename fails', () => {
    fs.mkdirSync(path.join(root, 'bin'));
    vi.spyOn(fs, 'renameSync').mockImplementation(() => {
      throw Object.assign(new Error('nope'), { code: 'EIO' });
    });
    expect(run()).toMatchObject({ status: 'failed', reason: 'nope' });
    expect(fs.readdirSync(path.join(root, 'bin'))).toEqual([]);
  });
});

describe('fileGone', () => {
  it('is true only when the file is surely missing', async () => {
    const file = path.join(root, 'f');
    fs.writeFileSync(file, '');
    expect(await fileGone(file)).toBe(false);
    expect(await fileGone(path.join(root, 'missing'))).toBe(true);
    expect(await fileGone(path.join(file, 'below'))).toBe(true);
    vi.spyOn(fs.promises, 'stat').mockRejectedValue(Object.assign(new Error('denied'), { code: 'EACCES' }));
    expect(await fileGone(file)).toBe(false);
  });
});

describe('the launcher run for real', { timeout: 30_000 }, () => {
  const windows = process.platform === 'win32';
  const exe = windows ? 'node.exe' : 'node';
  const stdin = 'prompt 提示詞 O\'Brien %PATH% "x"\n'.repeat(2500); // About 100 KB of UTF-8.
  const sha = createHash('sha256').update(stdin, 'utf8').digest('hex');
  let dir: string;
  let script: string;

  beforeEach(() => {
    dir = path.join(root, "data 節點 O'Brien dir");
    fs.mkdirSync(dir);
    script = path.join(dir, 'echo.cjs');
    fs.writeFileSync(script, `const h = require('node:crypto').createHash('sha256');
process.stdin.on('data', (d) => h.update(d)).on('end', () =>
  console.log(JSON.stringify({ node: process.execPath, args: process.argv.slice(2), sha: h.digest('hex') })));`);
  });

  /** A runnable Node.js in its own folder with awkward characters in the name. */
  function placeNode(folder: string): string {
    const to = path.join(root, folder, exe);
    fs.mkdirSync(path.dirname(to));
    try {
      fs.linkSync(process.execPath, to);
    } catch {
      fs.copyFileSync(process.execPath, to);
    }
    return to;
  }

  function run(nodes: string[], o: { pathDir?: string; cwd?: string; ascii?: boolean } = {}) {
    const made = ensureLauncher({ dir, nodes });
    expect(made.status).not.toBe('failed');
    const empty = path.join(root, 'empty');
    fs.mkdirSync(empty, { recursive: true });
    if (o.ascii) expect(fs.readFileSync(made.path, 'utf8')).not.toContain('chcp');
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k.toUpperCase() !== 'PATH'));
    // On POSIX a system folder may hold a node, and the script needs no external command.
    const system = windows ? path.join(process.env.SystemRoot!, 'System32') : empty;
    env.PATH = o.pathDir ? `${o.pathDir}${path.delimiter}${system}` : system;
    const args = [script, '--agent-console-hook'];
    const [command, argv] = windows
      ? [path.join(system, 'cmd.exe'), ['/d', '/c', 'call', made.path, ...args]]
      : ['/bin/sh', [made.path, ...args]];
    // windowsHide gives the child its own console, so chcp does not touch the one running the tests.
    const r = spawnSync(command, argv, { env, cwd: o.cwd ?? root, input: stdin, encoding: 'utf8', windowsHide: true });
    expect({ status: r.status, stderr: r.stderr }).toEqual({ status: 0, stderr: '' });
    return r.stdout.trim() ? (JSON.parse(r.stdout) as { node: string; args: string[]; sha: string }) : null;
  }

  const gone = () => path.join(root, 'gone 節點', exe);
  const expected = (node: string) => ({ node, args: ['--agent-console-hook'], sha });

  it('runs the recorded Node.js and passes stdin through unchanged', () => {
    const node = placeNode("node 節點 O'Brien dir");
    expect(run([node])).toEqual(expected(node));
  });

  // Without chcp the batch file runs in the console's own code page.
  it('passes a non-ASCII script path through when the recorded Node.js path is ASCII', (ctx) => {
    const node = placeNode('node dir');
    ctx.skip(/[^\x00-\x7f]/.test(node), 'the temporary folder itself is not ASCII');
    expect(run([node], { ascii: true })).toEqual(expected(node));
  });

  it('falls back to the second recorded location', () => {
    const node = placeNode("node 節點 O'Brien dir");
    expect(run([gone(), node])).toEqual(expected(node));
  });

  it('falls back to the Node.js on PATH', () => {
    const node = placeNode("path 節點 O'Brien dir");
    expect(run([gone()], { pathDir: path.dirname(node) })).toEqual(expected(node));
  });

  it('stays silent and exits 0 when there is no Node.js at all', () => {
    expect(run([gone()])).toBeNull();
  });

  it.runIf(windows)('does not run a node from the working folder', () => {
    const fake = placeNode('project');
    const cwd = path.dirname(fake);
    fs.writeFileSync(path.join(cwd, 'node.cmd'), '@echo ran> ran.txt\r\n');
    expect(run([gone()], { cwd })).toBeNull();
    const node = placeNode('on path');
    expect(run([gone()], { cwd, pathDir: path.dirname(node) })).toEqual(expected(node));
    expect(fs.existsSync(path.join(cwd, 'ran.txt'))).toBe(false);
  });
});
