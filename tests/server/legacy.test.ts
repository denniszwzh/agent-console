import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeLegacyUnit } from '../../src/server/legacy.js';
import { UnitStore } from '../../src/server/store.js';
import type { ReviewUnit } from '../../src/shared/types.js';

type Rec = Record<string, unknown>;

/** A unit as it was written while "integrate conclusions" still existed. */
function legacyUnit(over: Rec = {}, threads: Rec[] = []): Rec {
  return {
    id: 'u1',
    agent: 'claude',
    sessionId: 's1',
    cwd: 'C:/work',
    createdAt: '2026-01-01T00:00:00.000Z',
    reply: { id: 'reply', kind: 'reply', content: 'hello', blocks: [] },
    files: [],
    threads,
    status: 'open',
    delivered: false,
    warnings: [],
    ...over,
  };
}

function legacyThread(id: string, status: string, over: Rec = {}): Rec {
  return {
    id,
    unitId: 'u1',
    parentThreadId: null,
    anchor: { sourceId: 'reply', blockId: 'b', quote: 'q', headingPath: [], startLine: 1, endLine: 1 },
    forkFromSessionId: 's1',
    sessionId: 'fork',
    status,
    messages: [],
    conclusion: null,
    noConclusion: false,
    ...over,
  };
}

const normalize = (u: Rec) => normalizeLegacyUnit(u as unknown as ReviewUnit) as unknown as Rec;
const statuses = (u: Rec) => (u.threads as Rec[]).map((t) => t.status);

describe('normalizeLegacyUnit', () => {
  it("turns a 'submitted' unit into a stale one", () => {
    expect(normalize(legacyUnit({ status: 'submitted', delivered: true })).status).toBe('stale');
  });

  it('keeps open and stale units as they are', () => {
    expect(normalize(legacyUnit({ status: 'open' })).status).toBe('open');
    expect(normalize(legacyUnit({ status: 'stale' })).status).toBe('stale');
  });

  it("turns a concluded ('resolved') thread into an answered one", () => {
    const u = normalize(legacyUnit({}, [legacyThread('t1', 'resolved', { conclusion: 'Keep it.' }), legacyThread('t2', 'resolved', { noConclusion: true })]));
    expect(statuses(u)).toEqual(['awaiting', 'awaiting']);
  });

  it('turns a thread whose conclusion was being written into an answered one', () => {
    const u = normalize(legacyUnit({ integrating: true }, [legacyThread('t1', 'answering'), legacyThread('t2', 'draft'), legacyThread('t3', 'error')]));
    expect(statuses(u)).toEqual(['awaiting', 'draft', 'error']);
  });

  it('leaves an answering thread alone when the unit was not integrating', () => {
    for (const integrating of [undefined, false]) {
      const u = normalize(legacyUnit(integrating === undefined ? {} : { integrating }, [legacyThread('t1', 'answering')]));
      expect(statuses(u)).toEqual(['answering']);
    }
  });

  it('keeps the other thread states', () => {
    const all = ['draft', 'answering', 'awaiting', 'error', 'expired'];
    const u = normalize(legacyUnit({}, all.map((s, i) => legacyThread(`t${i}`, s))));
    expect(statuses(u)).toEqual(all);
  });

  it('drops the removed unit, thread and prompt fields', () => {
    const u = normalize(
      legacyUnit(
        {
          status: 'submitted',
          delivered: true,
          conclusionsPath: 'C:/h/conclusions/u1.md',
          integrating: false,
          integrationError: 'Interrupted by server restart',
          delivery: { queued: true, instruction: 'Read the review conclusions in C:/h/conclusions/u1.md and apply them.' },
          prompts: [
            { text: 'hi', at: '2026-01-01T00:00:00.000Z' },
            { text: 'Read the review conclusions in C:/h/conclusions/u1.md and apply them.', at: '2026-01-01T00:01:00.000Z', delivery: true },
          ],
        },
        [legacyThread('t1', 'resolved', { conclusion: 'Keep it.', noConclusion: false, error: 'kept' })],
      ),
    );
    for (const k of ['delivered', 'conclusionsPath', 'integrating', 'integrationError', 'delivery']) expect(u).not.toHaveProperty(k);
    const [t] = u.threads as Rec[];
    expect(t).not.toHaveProperty('conclusion');
    expect(t).not.toHaveProperty('noConclusion');
    // Fields that still exist stay.
    expect(t).toMatchObject({ id: 't1', status: 'awaiting', error: 'kept', sessionId: 'fork' });
    expect(u.prompts).toEqual([
      { text: 'hi', at: '2026-01-01T00:00:00.000Z' },
      { text: 'Read the review conclusions in C:/h/conclusions/u1.md and apply them.', at: '2026-01-01T00:01:00.000Z' },
    ]);
  });

  it('changes the unit in place and returns it', () => {
    const u = legacyUnit({ status: 'submitted' });
    expect(normalize(u)).toBe(u);
    expect(u.status).toBe('stale');
  });

  it('leaves a current unit unchanged', () => {
    const current = legacyUnit({}, [legacyThread('t1', 'awaiting')]);
    delete current.delivered;
    for (const t of current.threads as Rec[]) {
      delete t.conclusion;
      delete t.noConclusion;
    }
    const copy = structuredClone(current);
    expect(normalize(current)).toEqual(copy);
  });

  it('copes with a unit without threads or prompts arrays', () => {
    const u = legacyUnit({ status: 'submitted' });
    delete u.threads;
    expect(() => normalize(u)).not.toThrow();
    expect(u.status).toBe('stale');
  });
});

describe('UnitStore reads old unit files in the current shape', () => {
  let home: string;
  const prevHome = process.env.AGENT_CONSOLE_HOME;

  beforeEach(() => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-console-legacy-'));
    process.env.AGENT_CONSOLE_HOME = home;
  });

  afterEach(() => {
    if (prevHome === undefined) delete process.env.AGENT_CONSOLE_HOME;
    else process.env.AGENT_CONSOLE_HOME = prevHome;
    fs.rmSync(home, { recursive: true, force: true });
  });

  /** Writes the unit file the way an older version left it on disk. */
  function writeOld(u: Rec): void {
    const dir = path.join(home, 'units');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${u.id as string}.json`), JSON.stringify(u));
  }

  it('get() normalizes a submitted unit with concluded threads', () => {
    writeOld(
      legacyUnit({ status: 'submitted', delivered: true, conclusionsPath: 'C:/h/conclusions/u1.md' }, [
        legacyThread('t1', 'resolved', { conclusion: 'Keep it.' }),
      ]),
    );
    const u = new UnitStore().get('u1') as unknown as Rec;
    expect(u.status).toBe('stale');
    expect(u).not.toHaveProperty('delivered');
    expect(u).not.toHaveProperty('conclusionsPath');
    expect((u.threads as Rec[])[0]).toMatchObject({ status: 'awaiting' });
    expect((u.threads as Rec[])[0]).not.toHaveProperty('conclusion');
  });

  it('get() turns the answering threads of a unit left integrating into answered ones', () => {
    writeOld(legacyUnit({ integrating: true, integrationError: 'x' }, [legacyThread('t1', 'answering'), legacyThread('t2', 'draft')]));
    const u = new UnitStore().get('u1') as unknown as Rec;
    expect(u.status).toBe('open');
    expect(statuses(u)).toEqual(['awaiting', 'draft']);
    expect(u).not.toHaveProperty('integrating');
    expect(u).not.toHaveProperty('integrationError');
  });

  it('lists normalize too, and a save writes the current shape back', () => {
    writeOld(legacyUnit({ status: 'submitted', delivered: false }, [legacyThread('t1', 'resolved')]));
    const store = new UnitStore();
    const [u] = store.listBySession('s1');
    expect(u.status).toBe('stale');
    expect(u.threads[0].status).toBe('awaiting');
    expect(store.latestForSession('s1')?.status).toBe('stale');
    store.save(u);
    const raw = JSON.parse(fs.readFileSync(path.join(home, 'units', 'u1.json'), 'utf8')) as Rec;
    expect(raw.status).toBe('stale');
    expect(raw).not.toHaveProperty('delivered');
    expect((raw.threads as Rec[])[0]).not.toHaveProperty('conclusion');
  });
});
