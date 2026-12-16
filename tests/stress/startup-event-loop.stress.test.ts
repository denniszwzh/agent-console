import { afterEach, beforeEach, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ActivityTracker } from '../../src/server/activity.js';
import { EventBus } from '../../src/server/events.js';
import { UnitStore } from '../../src/server/store.js';
import { SessionQueue } from '../../src/server/session-queue.js';
import { runStartupRecovery } from '../../src/server/reconcile/startup.js';

// Opt-in (npm run test:stress): timing under CPU contention from parallel workers is not reliable.
let root: string;
let claudeHome: string;
let codexHome: string;
let startedAtMs: number;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'ac-stress-'));
  claudeHome = path.join(root, 'claude');
  codexHome = path.join(root, 'codex');
  fs.mkdirSync(path.join(claudeHome, 'projects'), { recursive: true });
  fs.mkdirSync(codexHome, { recursive: true });
  startedAtMs = Date.now();
  fs.rmSync(path.join(process.env.AGENT_CONSOLE_HOME!, 'reconcile.json'), { force: true });
});

afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

const line = (o: unknown) => JSON.stringify(o);
const base = (sessionId: string, at: string) => ({ sessionId, cwd: '/work', timestamp: at });
const userRec = (sid: string, text: string, at: string) => line({ ...base(sid, at), type: 'user', message: { role: 'user', content: text } });
const assistantRec = (sid: string, text: string, at: string, stop: string) =>
  line({ ...base(sid, at), type: 'assistant', uuid: `${sid}-${at}`, message: { role: 'assistant', stop_reason: stop, content: [{ type: 'text', text }] } });
const stopRec = (sid: string, at: string) => line({ ...base(sid, at), type: 'system', subtype: 'stop_hook_summary' });

function writeTranscript(project: string, sid: string, lines: string[]): string {
  const dir = path.join(claudeHome, 'projects', project);
  fs.mkdirSync(dir, { recursive: true });
  const f = path.join(dir, `${sid}.jsonl`);
  fs.writeFileSync(f, lines.join('\n') + '\n');
  return f;
}

it('keeps the event loop responsive during startup recovery', { timeout: 300_000 }, async () => {
  const filler = 'The quick brown fox jumps over the lazy dog. '.repeat(40);
  const fixtureStart = startedAtMs - 6 * 3600_000;
  for (let i = 0; i < 300; i++) fs.mkdirSync(path.join(claudeHome, 'projects', `-work-project-${i}`), { recursive: true });
  for (let n = 0; n < 20; n++) {
    const sid = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const out: string[] = [];
    let size = 0;
    let t = fixtureStart;
    const push = (s: string) => {
      out.push(s);
      size += s.length + 1;
    };
    while (size < 5 * 1024 * 1024) {
      const at = () => new Date((t += 1000)).toISOString();
      push(userRec(sid, `question ${out.length} ${filler}`, at()));
      for (let k = 0; k < 8; k++) push(assistantRec(sid, `step ${k} ${filler}`, at(), 'tool_use'));
      push(assistantRec(sid, `answer ${filler}`, at(), 'end_turn'));
      push(stopRec(sid, at()));
    }
    writeTranscript(`-work-project-${n}`, sid, out);
  }
  const bus = new EventBus();
  const activity = new ActivityTracker(bus);
  const store = new UnitStore();
  let max = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const t = performance.now();
    max = Math.max(max, t - last);
    last = t;
  }, 10);
  last = performance.now();
  const result = await runStartupRecovery({
    store, bus, queue: new SessionQueue(), activity, claudeHome, codexHome, startedAtMs,
    locate: () => undefined,
    log: () => {},
  });
  clearInterval(timer);
  result.stopHeartbeat();
  expect(max, `max event-loop gap was ${max.toFixed(0)} ms`).toBeLessThan(500);
  activity.close();
});
