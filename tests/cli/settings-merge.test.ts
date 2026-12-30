import { describe, expect, it } from 'vitest';
import { hookCommands } from '../../src/cli/main.js';
import { addHooks, assertRecognisable, isOurs, removeHooks, sameHook } from '../../src/cli/settings-merge.js';
import { claudeHook, codexHook, HOOK_MARKER } from '../../src/server/hook-launcher.js';

const cmds = {
  Stop: { command: 'node "C:\\x\\agent-console\\dist\\hooks\\claude-stop.js"' },
  UserPromptSubmit: { command: 'node "C:\\x\\agent-console\\dist\\hooks\\claude-prompt.js"' },
};

const WIN = { windows: true, systemRoot: 'C:\\Windows' };
const POSIX = { windows: false };
const LAUNCHER = 'C:\\d\\bin\\hook.cmd';
const SCRIPT = 'C:\\r\\dist\\hooks\\claude-stop.js';

function fixture() {
  return {
    model: 'x',
    hooks: {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node pre.js' }] }],
      PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'node post.js' }] }],
      SubagentStart: [{ hooks: [{ type: 'command', command: 'node a.js' }] }],
      SubagentStop: [{ hooks: [{ type: 'command', command: 'node b.js' }] }],
      PreCompact: [{ hooks: [{ type: 'command', command: 'node c.js' }] }],
      Stop: [{ hooks: [{ type: 'command', command: 'node other-stop.js' }] }],
    },
  };
}

describe('settings-merge', () => {
  it('addHooks preserves existing hooks', () => {
    const out = addHooks(fixture(), cmds) as ReturnType<typeof fixture>;
    const orig = fixture();
    for (const k of ['PreToolUse', 'PostToolUse', 'SubagentStart', 'SubagentStop', 'PreCompact'] as const) {
      expect(out.hooks[k]).toEqual(orig.hooks[k]);
    }
    expect(out.hooks.Stop[0]).toEqual(orig.hooks.Stop[0]);
    expect(out.hooks.Stop).toHaveLength(2);
    expect((out.hooks as Record<string, unknown[]>).UserPromptSubmit).toHaveLength(1);
    expect(out.model).toBe('x');
  });

  it('addHooks is idempotent', () => {
    const once = addHooks(fixture(), cmds);
    expect(addHooks(once, cmds)).toEqual(once);
  });

  it('removeHooks restores original', () => {
    expect(removeHooks(addHooks(fixture(), cmds))).toEqual(fixture());
    expect(removeHooks(addHooks({ hooks: {} }, cmds))).toEqual({ hooks: {} });
    expect(removeHooks(addHooks({}, cmds))).toEqual({ hooks: {} });
  });

  it('refuses a non-object hooks value', () => {
    for (const bad of ['x', [], null]) {
      expect(() => addHooks({ hooks: bad }, cmds)).toThrow(/not an object/);
      expect(() => removeHooks({ hooks: bad })).toThrow(/not an object/);
    }
  });

  it('assertRecognisable rejects paths without agent-console', () => {
    expect(() => assertRecognisable(cmds)).not.toThrow();
    expect(() => assertRecognisable({ ...cmds, Stop: { command: 'node "C:\\other\\claude-stop.js"' } })).toThrow(/not recognisable/);
  });

  it('does not mutate its input', () => {
    const x = fixture();
    addHooks(x, cmds);
    expect(x).toEqual(fixture());
  });

  it('recognises its hooks wherever the package was installed', () => {
    const elsewhere = {
      Stop: { command: 'node "D:\tools\review-panel\dist\hooks\claude-stop.js" --agent-console-hook' },
      UserPromptSubmit: { command: 'node "D:\tools\review-panel\dist\hooks\claude-prompt.js" --agent-console-hook' },
    };
    expect(() => assertRecognisable(elsewhere)).not.toThrow();
    expect(removeHooks(addHooks({}, elsewhere))).toEqual({ hooks: {} });
    // Hooks installed before the marker existed are still removed.
    expect(removeHooks(addHooks({}, cmds))).toEqual({ hooks: {} });
    // Another tool's script with the same name, without the marker, is left alone.
    expect(() => assertRecognisable({ Stop: { command: 'node "D:\other\claude-stop.js"' } })).toThrow();
  });

  it('marks the commands it generates', () => {
    for (const windows of [true, false]) {
      const c = hookCommands({ windows, dataDir: 'd', ensureLauncher: () => ({ status: 'failed', path: '', reason: '' }) });
      for (const h of [c.Stop, c.UserPromptSubmit]) {
        expect(h.args ? h.args.at(-1) : h.command.split(' ').at(-1)).toBe(HOOK_MARKER);
      }
      expect(JSON.stringify(c.Stop)).toContain('claude-stop.js');
      expect(JSON.stringify(c.UserPromptSubmit)).toContain('claude-prompt.js');
    }
  });

  it('keeps our hook in place when another hook follows it', () => {
    const ours = hookCommands();
    const before = addHooks({}, ours);
    // Another tool appends its Stop hook after ours.
    (before as any).hooks.Stop.push({ hooks: [{ type: 'command', command: 'other-tool --stop' }] });
    expect(addHooks(before, ours)).toEqual(before);
  });
});

describe('hook commands', () => {
  it('runs cmd.exe directly for Claude on Windows', () => {
    expect(claudeHook(SCRIPT, LAUNCHER, WIN)).toEqual({
      command: 'C:\\Windows\\System32\\Agent Console\\..\\cmd.exe',
      args: ['/d', '/c', 'call', LAUNCHER, SCRIPT, '--agent-console-hook'],
    });
  });

  it('gives Codex one command line on Windows', () => {
    expect(codexHook(SCRIPT, LAUNCHER, WIN)).toStrictEqual({
      command:
        'C:\\Windows\\System32\\cmd.exe /d /c call "C:\\d\\bin\\hook.cmd" "C:\\r\\dist\\hooks\\claude-stop.js" --agent-console-hook',
    });
  });

  it('writes Windows paths with backslashes', () => {
    expect(claudeHook('C:/r/dist/hooks/claude-stop.js', 'C:/d/bin/hook.cmd', WIN)).toEqual(claudeHook(SCRIPT, LAUNCHER, WIN));
    expect(codexHook('C:/r/dist/hooks/claude-stop.js', 'C:/d/bin/hook.cmd', WIN)).toEqual(codexHook(SCRIPT, LAUNCHER, WIN));
  });

  it('runs /bin/sh for both clients elsewhere', () => {
    const want = { command: "/bin/sh '/d/bin/hook.sh' '/r/dist/hooks/claude-stop.js' --agent-console-hook" };
    expect(claudeHook('/r/dist/hooks/claude-stop.js', '/d/bin/hook.sh', POSIX)).toStrictEqual(want);
    expect(codexHook('/r/dist/hooks/claude-stop.js', '/d/bin/hook.sh', POSIX)).toStrictEqual(want);
    expect(claudeHook("/o'b/claude-stop.js", "/a'b/hook.sh", POSIX).command).toBe(
      "/bin/sh '/a'\\''b/hook.sh' '/o'\\''b/claude-stop.js' --agent-console-hook",
    );
  });
});

describe('matching hook entries', () => {
  const launched = claudeHook(SCRIPT, LAUNCHER, WIN);
  const entry = (h: object) => ({ type: 'command', ...h });
  const ours = {
    Stop: launched,
    UserPromptSubmit: claudeHook('C:\\r\\dist\\hooks\\claude-prompt.js', LAUNCHER, WIN),
  };
  const other = { type: 'command', command: 'other-tool --stop' };

  it('replaces all three kinds of old entry and keeps other tools in order', () => {
    const old = [
      { command: 'node "D:/p/dist/hooks/claude-stop.js" --agent-console-hook' },
      { command: 'node "D:/x/agent-console/dist/hooks/claude-stop.js"' },
      claudeHook('D:\\o\\dist\\hooks\\claude-stop.js', 'D:\\h\\bin\\hook.cmd', WIN),
    ];
    for (const h of old) {
      expect(isOurs(entry(h))).toBe(true);
      const before = { hooks: { Stop: [{ hooks: [other] }, { hooks: [entry(h)] }, { hooks: [{ ...other, command: 'b' }] }] } };
      const out = addHooks(before, ours) as { hooks: { Stop: unknown[] } };
      expect(out.hooks.Stop).toEqual([{ hooks: [other] }, { hooks: [{ ...other, command: 'b' }] }, { hooks: [entry(launched)] }]);
    }
  });

  it('removes old and new entries', () => {
    const settings = {
      hooks: {
        Stop: [{ hooks: [entry(launched), other, entry({ command: 'node "D:/p/claude-stop.js" --agent-console-hook' })] }],
      },
    };
    expect(removeHooks(settings)).toEqual({ hooks: { Stop: [{ hooks: [other] }] } });
  });

  it('keeps a timeout the user added to our entry', () => {
    const once = addHooks({}, ours) as any;
    once.hooks.Stop[0].hooks[0].timeout = 10;
    expect(addHooks(once, ours)).toEqual(once);
  });

  it('compares command and args, not the timeout', () => {
    expect(sameHook({ ...entry(launched), timeout: 10 }, launched)).toBe(true);
    expect(sameHook({ command: launched.command }, launched)).toBe(false);
    expect(sameHook({ ...launched, args: [...launched.args!, 'x'] }, launched)).toBe(false);
    expect(sameHook(launched, { command: launched.command })).toBe(false);
    expect(sameHook(null, launched)).toBe(false);
  });

  it('leaves odd entries untouched', () => {
    const odd = [{}, { type: 'command' }, { command: 5, args: 'x' }, null];
    const settings = { hooks: { Stop: [{ hooks: odd }] } };
    expect(removeHooks(settings)).toEqual(settings);
    const out = addHooks(settings, ours) as { hooks: { Stop: unknown[] } };
    expect(out.hooks.Stop).toEqual([{ hooks: odd }, { hooks: [entry(launched)] }]);
  });
});
