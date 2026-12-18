import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { forwardCodexActivity } from '../../src/hooks/codex-activity.js';
import { panelDrawingContext } from '../../src/shared/drawing.js';

type Call = [string, string, unknown];
const record = () => {
  const calls: Call[] = [];
  const post = async (m: 'GET' | 'POST', u: string, b?: unknown) => {
    calls.push([m, u, b]);
    return null;
  };
  return { calls, post };
};

describe('forwardCodexActivity', () => {
  it('posts a UserPromptSubmit as a turn start, with at most 200 prompt characters', async () => {
    const { calls, post } = record();
    await forwardCodexActivity(
      JSON.stringify({
        hook_event_name: 'UserPromptSubmit',
        session_id: 'thr_1',
        cwd: 'C:\\proj',
        transcript_path: 'C:\\Users\\u\\.codex\\sessions\\rollout-1.jsonl',
        prompt: 'p'.repeat(500),
        turn_id: 't1',
      }),
      post,
    );
    expect(calls).toEqual([
      [
        'POST',
        '/api/hooks/codex/prompt',
        {
          session_id: 'thr_1',
          cwd: 'C:\\proj',
          transcript_path: 'C:\\Users\\u\\.codex\\sessions\\rollout-1.jsonl',
          prompt: 'p'.repeat(200),
          turn_id: 't1',
        },
      ],
    ]);
  });

  it('prints the panel drawing rules as context, before posting, when the prompt asks for a picture', async () => {
    const order: string[] = [];
    const written: string[] = [];
    await forwardCodexActivity(
      JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 'thr_1', prompt: '請直接把svg代碼輸出在對話中' }),
      async (_m, u) => {
        order.push(`post ${u}`);
        return null;
      },
      async (s) => {
        order.push('write');
        written.push(s);
      },
    );
    expect(order).toEqual(['write', 'post /api/hooks/codex/prompt']);
    expect(written.map((s) => JSON.parse(s))).toEqual([
      { hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: panelDrawingContext() } },
    ]);
  });

  it('prints no drawing context when drawingHints turns it off, and still posts the turn start', async () => {
    const { calls, post } = record();
    const written: string[] = [];
    await forwardCodexActivity(
      JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's', prompt: 'draw it' }),
      post,
      async (s) => {
        written.push(s);
      },
      () => false,
    );
    expect(written).toEqual([]);
    expect(calls.map((c) => c[1])).toEqual(['/api/hooks/codex/prompt']);
  });

  it('prints nothing for other prompts and for Interrupt', async () => {
    const written: string[] = [];
    const write = async (s: string) => {
      written.push(s);
    };
    const post = async () => null;
    await forwardCodexActivity(JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's', prompt: 'fix the test' }), post, write);
    await forwardCodexActivity(JSON.stringify({ hook_event_name: 'Interrupt', session_id: 's', prompt: 'draw' }), post, write);
    expect(written).toEqual([]);
  });

  it('posts an Interrupt as a turn end', async () => {
    const { calls, post } = record();
    await forwardCodexActivity(JSON.stringify({ hook_event_name: 'Interrupt', session_id: 'thr_1', transcript_path: null, turn_id: 't9' }), post);
    expect(calls).toEqual([['POST', '/api/hooks/codex/interrupt', { session_id: 'thr_1', turn_id: 't9' }]]);
  });

  it('ignores other events, a missing session, bad JSON and a failing server', async () => {
    const { calls, post } = record();
    await forwardCodexActivity(JSON.stringify({ hook_event_name: 'Stop', session_id: 's' }), post);
    await forwardCodexActivity(JSON.stringify({ hook_event_name: 'UserPromptSubmit' }), post);
    await forwardCodexActivity('not json', post);
    expect(calls).toEqual([]);
    await expect(
      forwardCodexActivity(JSON.stringify({ hook_event_name: 'Interrupt', session_id: 's' }), async () => Promise.reject(new Error('x'))),
    ).resolves.toBeUndefined();
  });
});

const script = path.join(import.meta.dirname, '..', '..', 'dist', 'hooks', 'codex-activity.js');
describe.skipIf(!fs.existsSync(script))('built codex-activity.js (needs npm run build)', () => {
  const run = (input: string, env: Record<string, string> = {}) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-cxa-'));
    try {
      return spawnSync(process.execPath, [script], {
        input,
        encoding: 'utf8',
        timeout: 8000,
        env: { ...process.env, AGENT_CONSOLE_HOME: home, ...env },
      });
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  };

  // Plain stdout would be added to the model's context (UserPromptSubmit) or rejected (Interrupt).
  it('prints nothing and exits 0 for both events, with no server running', () => {
    for (const event of ['UserPromptSubmit', 'Interrupt']) {
      const started = Date.now();
      const r = run(JSON.stringify({ hook_event_name: event, session_id: 's', cwd: '.', prompt: 'hi' }));
      expect(r.status).toBe(0);
      expect(r.stdout).toBe('');
      expect(Date.now() - started).toBeLessThan(3000);
    }
  });

  it('prints the drawing context as JSON for a drawing prompt, with no server running', () => {
    const r = run(JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's', cwd: '.', prompt: 'draw the waves' }));
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).hookSpecificOutput.additionalContext).toBe(panelDrawingContext());
  });

  it('prints nothing for a drawing prompt when config.json sets drawingHints to off', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-cxa-'));
    try {
      fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify({ drawingHints: 'off' }));
      const r = spawnSync(process.execPath, [script], {
        input: JSON.stringify({ hook_event_name: 'UserPromptSubmit', session_id: 's', cwd: '.', prompt: 'draw the waves' }),
        encoding: 'utf8',
        timeout: 8000,
        env: { ...process.env, AGENT_CONSOLE_HOME: home },
      });
      expect(r.status).toBe(0);
      expect(r.stdout).toBe('');
    } finally {
      fs.rmSync(home, { recursive: true, force: true });
    }
  });

  it('prints nothing inside a fork and for garbage stdin', () => {
    expect(run('{}', { AGENT_CONSOLE_FORK: '1' }).stdout).toBe('');
    const r = run('garbage');
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
  });
});
