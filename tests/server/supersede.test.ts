import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { UnitStore } from '../../src/server/store.js';
import { EventBus } from '../../src/server/events.js';
import { announceSuperseded, supersedeOpenUnits } from '../../src/server/supersede.js';
import type { ReviewUnit, Thread, ThreadStatus } from '../../src/shared/types.js';

let home: string;
const prevHome = process.env.AGENT_CONSOLE_HOME;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-console-test-'));
  process.env.AGENT_CONSOLE_HOME = home;
});

afterEach(() => {
  if (prevHome === undefined) delete process.env.AGENT_CONSOLE_HOME;
  else process.env.AGENT_CONSOLE_HOME = prevHome;
  fs.rmSync(home, { recursive: true, force: true });
});

function makeThread(id: string, status: ThreadStatus): Thread {
  return {
    id,
    unitId: 'x',
    parentThreadId: null,
    anchor: { sourceId: 'r', blockId: 'b', quote: '', headingPath: [], startLine: 1, endLine: 1 },
    forkFromSessionId: 's1',
    sessionId: null,
    status,
    messages: [],
  };
}

function makeUnit(id: string, status: 'open' | 'stale', threads: Thread[] = []): ReviewUnit {
  return {
    id,
    agent: 'claude',
    sessionId: 's1',
    cwd: 'C:/work',
    createdAt: '2026-01-01T00:00:00.000Z',
    reply: { id: 'reply', kind: 'reply', content: 'hello', blocks: [] },
    files: [],
    threads,
    status,
    warnings: [],
  };
}

describe('supersede', () => {
  it('stales open units and expires unfinished threads', () => {
    const store = new UnitStore();
    store.save(makeUnit('a', 'open'));
    store.save(makeUnit('b', 'open', [makeThread('t1', 'answering'), makeThread('t2', 'awaiting')]));
    store.save(makeUnit('c', 'stale'));

    const changed = supersedeOpenUnits(store, 's1');
    expect(changed.map((u) => u.id).sort()).toEqual(['a', 'b']);
    const b = store.get('b')!;
    expect(b.status).toBe('stale');
    expect(b.threads.find((t) => t.id === 't1')?.status).toBe('expired');
    expect(b.threads.find((t) => t.id === 't2')?.status).toBe('awaiting');
    expect(store.get('a')!.status).toBe('stale');
  });

  it('leaves a thread answering when it already has its own fork session (issue #48)', () => {
    const store = new UnitStore();
    const running = { ...makeThread('t1', 'answering'), sessionId: 'fork-1' };
    const draft = { ...makeThread('t2', 'draft'), parentThreadId: 't1', forkFromSessionId: 'fork-1' };
    const child = { ...makeThread('t4', 'answering'), parentThreadId: 't1', forkFromSessionId: 'fork-1' };
    store.save(makeUnit('a', 'open', [running, draft, makeThread('t3', 'answering'), child]));

    supersedeOpenUnits(store, 's1');
    // The child forks from t1's session, not the main one: it keeps running even without a session of its own yet.
    expect(store.get('a')!.threads.map((t) => t.status)).toEqual(['answering', 'expired', 'expired', 'answering']);
  });

  it('announces each superseded unit once', () => {
    const bus = new EventBus();
    const events: unknown[] = [];
    bus.subscribe((e) => events.push(e));
    const abortThreadRuns = vi.fn();
    const forks = { isForkSession: () => false, abortThreadRuns };

    const b = makeUnit('b', 'stale', [makeThread('t1', 'expired'), makeThread('t2', 'answering'), makeThread('t3', 'awaiting')]);
    announceSuperseded([makeUnit('a', 'stale'), b], bus, forks);
    // Only the expired threads' runs end; one still answering in its own fork session keeps running.
    expect(abortThreadRuns.mock.calls).toEqual([[[]], [['t1']]]);
    expect(events).toEqual([
      { type: 'unit.updated', unitId: 'a', sessionId: 's1' },
      { type: 'unit.updated', unitId: 'b', sessionId: 's1' },
    ]);
  });
});
