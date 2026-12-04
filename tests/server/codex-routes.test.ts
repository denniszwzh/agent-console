import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/server/app.js';
import { UnitStore } from '../../src/server/store.js';

const TOKEN = 'secret-token';
const PORT = 4317;
const headers = { host: `127.0.0.1:${PORT}`, authorization: `Bearer ${TOKEN}` };

let home: string;
let work: string;
let prev: string | undefined;
beforeEach(() => {
  prev = process.env.AGENT_CONSOLE_HOME;
  home = mkdtempSync(join(tmpdir(), 'ac-cx-'));
  work = mkdtempSync(join(tmpdir(), 'ac-cxw-'));
  process.env.AGENT_CONSOLE_HOME = home;
  writeFileSync(join(work, 'a.md'), '# A\n');
  const rec = (type: string, payload: object) => JSON.stringify({ type, payload });
  writeFileSync(
    join(work, 'rollout.jsonl'),
    [
      rec('event_msg', { type: 'task_started' }),
      rec('response_item', { type: 'custom_tool_call', call_id: 'c1', name: 'apply_patch', input: '*** Begin Patch\n*** Add File: a.md\n+# A\n*** End Patch' }),
      rec('response_item', { type: 'custom_tool_call_output', call_id: 'c1', output: 'Success. Updated the following files:\nA a.md' }),
    ].join('\n') + '\n',
  );
});
afterEach(() => {
  if (prev === undefined) delete process.env.AGENT_CONSOLE_HOME;
  else process.env.AGENT_CONSOLE_HOME = prev;
  rmSync(home, { recursive: true, force: true });
  rmSync(work, { recursive: true, force: true });
});

const stop = (app: ReturnType<typeof buildApp>, payload: object) =>
  app.inject({ method: 'POST', url: '/api/hooks/codex/stop', headers, payload });

describe('POST /api/hooks/codex/stop', () => {
  it('requires the token', async () => {
    const app = buildApp({ store: new UnitStore(), token: TOKEN, port: PORT });
    const res = await app.inject({ method: 'POST', url: '/api/hooks/codex/stop', headers: { host: headers.host }, payload: {} });
    expect(res.statusCode).toBe(401);
  });

  it('creates a codex unit with reply and rollout files', async () => {
    const store = new UnitStore();
    const app = buildApp({ store, token: TOKEN, port: PORT });
    const res = await stop(app, {
      session_id: 'thr-1',
      transcript_path: join(work, 'rollout.jsonl'),
      cwd: work,
      last_assistant_message: '# Done\n\nok',
    });
    expect(res.statusCode).toBe(200);
    const unit = store.get(res.json().unitId)!;
    expect(unit).toMatchObject({ agent: 'codex', sessionId: 'thr-1', cwd: work, status: 'open' });
    expect(unit.reply.content).toBe('# Done\n\nok');
    expect(unit.files.map((f) => f.path)).toEqual(['a.md']);
  });

  it('accepts a null transcript path and message, and stales the earlier open unit', async () => {
    const store = new UnitStore();
    const app = buildApp({ store, token: TOKEN, port: PORT });
    const first = (await stop(app, { session_id: 'thr-1', transcript_path: null, cwd: work, last_assistant_message: null })).json().unitId;
    expect(store.get(first)!.files).toEqual([]);
    const second = (await stop(app, { session_id: 'thr-1', transcript_path: null, cwd: work, last_assistant_message: 'x' })).json().unitId;
    expect(store.get(first)!.status).toBe('stale');
    expect(store.get(second)!.status).toBe('open');
  });

  it('400 for a session id that could be parsed as a flag (codex and claude routes)', async () => {
    const app = buildApp({ store: new UnitStore(), token: TOKEN, port: PORT });
    for (const url of ['/api/hooks/codex/stop', '/api/hooks/claude/stop']) {
      for (const bad of ['--oss', '-x', 'a b', '.hidden']) {
        const res = await app.inject({ method: 'POST', url, headers, payload: { session_id: bad, cwd: work } });
        expect(res.statusCode).toBe(400);
      }
    }
  });

  it('400 without session_id or cwd', async () => {
    const app = buildApp({ store: new UnitStore(), token: TOKEN, port: PORT });
    expect((await stop(app, { cwd: work })).statusCode).toBe(400);
    expect((await stop(app, { session_id: 's' })).statusCode).toBe(400);
  });

  it('ignores sessions the engine forked itself', async () => {
    const store = new UnitStore();
    const app = buildApp({ store, token: TOKEN, port: PORT, forks: { isForkSession: (id) => id === 'fork-1' } });
    expect((await stop(app, { session_id: 'fork-1', cwd: work })).json()).toEqual({ ignored: true });
    expect(store.listBySession('fork-1')).toEqual([]);
  });
});
