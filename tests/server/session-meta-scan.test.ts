import { afterEach, describe, expect, it, vi } from 'vitest';
import { META_RULES, feedLines, scanLines, type FileState } from '../../src/server/session-meta.js';
import type { AgentKind } from '../../src/shared/types.js';

/**
 * scanLines must give exactly what parsing every line gives (feedLines + apply), while parsing only a
 * few lines, for transcripts whose writers do not escape printable ASCII other than '"' and '\'
 * (JSON.stringify, serde_json). These tests compare the two on hand-written edge cases and on random
 * transcripts; the last block pins what happens when a writer breaks that assumption.
 */

const fresh = (): FileState => ({ size: 0, mtimeMs: 0, offset: 0, partial: Buffer.alloc(0) });
const fields = (s: FileState) => {
  const { createdAt, startCwd, lastRecordAt, lastRecordMs, customTitle, aiTitle, lastPrompt, userText } = s;
  return { createdAt, startCwd, lastRecordAt, lastRecordMs, customTitle, aiTitle, lastPrompt, userText };
};

/** Marks a raw byte in test text: `${B}ff` becomes the single byte 0xff (invalid UTF-8 on its own). */
const B = '\u0007';
const bytes = (text: string) =>
  Buffer.concat(text.split(/\u0007([0-9a-f]{2})/).map((part, i) => (i % 2 ? Buffer.from([parseInt(part, 16)]) : Buffer.from(part))));

/** Reference: every complete line parsed, in order. */
function reference(agent: AgentKind, text: string, start: FileState = fresh()) {
  const s = { ...start };
  const tail = feedLines(bytes(text), (rec) => META_RULES[agent].apply(s, rec));
  return { ...fields(s), tail: tail.toString('utf8') };
}

/** scanLines over `text` cut into chunks at the given byte offsets, carrying the unfinished line like read() does. */
function scanned(agent: AgentKind, text: string, cuts: number[] = [], start: FileState = fresh()) {
  const s = { ...start };
  const buf = bytes(text);
  let partial = Buffer.alloc(0);
  let from = 0;
  for (const to of [...cuts, buf.length]) {
    partial = Buffer.from(scanLines(Buffer.concat([partial, buf.subarray(from, to)]), s, META_RULES[agent]));
    from = to;
  }
  return { ...fields(s), tail: partial.toString('utf8') };
}

const line = (obj: unknown) => `${JSON.stringify(obj)}\n`;
const T = (minute: number) => new Date(Date.UTC(2026, 10, 15, 1, minute)).toISOString();

afterEach(() => {
  vi.restoreAllMocks();
});

describe('scanLines matches parsing every line', () => {
  const cases: [string, AgentKind, string][] = [
    [
      'latest record time early in the file (records out of order)',
      'claude',
      line({ type: 'user', timestamp: T(1), message: { content: 'hi' } }) +
        line({ type: 'assistant', timestamp: T(50), message: { content: 'a' } }) +
        line({ type: 'assistant', timestamp: T(3), message: { content: 'b' } }) +
        line({ type: 'assistant', timestamp: T(2), message: { content: 'c' } }),
    ],
    [
      'a nested timestamp later than the record time',
      'claude',
      line({ type: 'user', timestamp: T(1), message: { content: 'hi' } }) +
        line({ type: 'assistant', timestamp: T(5), toolUseResult: { timestamp: T(59) } }) +
        line({ type: 'assistant', timestamp: T(4) }),
    ],
    [
      'a nested timestamp in a record without one',
      'claude',
      line({ type: 'user', timestamp: T(1), message: { content: 'hi' } }) + line({ type: 'cost-state', payload: { timestamp: T(59) } }),
    ],
    [
      'a timestamp quoted inside message text',
      'claude',
      line({ type: 'user', timestamp: T(1), message: { content: 'see "timestamp":"2030-01-01T00:00:00Z"' } }) +
        line({ type: 'assistant', timestamp: T(2), message: { content: '{"timestamp": "2031-01-01T00:00:00Z"}' } }),
    ],
    [
      'escaped timestamp values, spaced and duplicate timestamp keys',
      'claude',
      `${line({ type: 'user', timestamp: T(1), message: { content: 'hi' } })}{"type":"x","timestamp":"2026-11-15T01:30:00.000\\u005a"}\n` +
        `{"type":"x", "timestamp" : "2026-11-15T01:40:00.000Z"}\n` +
        `{"timestamp":"2026-11-15T01:55:00.000Z","type":"x","timestamp":"2026-11-15T01:20:00.000Z"}\n`,
    ],
    [
      'corrupt lines, non-object lines and lines that are not records',
      'claude',
      `${line({ type: 'user', timestamp: T(1), message: { content: 'hi' } })}{"type":"x","timestamp":"2030-01-01T00:00:00.000Z"\n` +
        `not json "timestamp":"2031-01-01T00:00:00Z"\n[{"timestamp":"2032-01-01T00:00:00Z"}]\n` +
        `{"timestamp":12345}\n{"timestamp":"not a date"}\n{"timestamp":"2033-01-01T00:00:00Z"} trailing\n` +
        `{"a":"timestamp","b":1}\n{"timestamp":"2026-11-15T01:02:03.000Z"\n\n\r\n`,
    ],
    [
      'a byte order mark and CRLF line ends',
      'claude',
      `﻿{"type":"user","timestamp":"${T(7)}","message":{"content":"bom"}}\r\n{"type":"ai-title","aiTitle":"t","timestamp":"${T(9)}"}\r\n`,
    ],
    [
      'titles and prompts with the record time elsewhere',
      'claude',
      line({ type: 'user', isMeta: true, timestamp: T(1), message: { content: 'meta' } }) +
        line({ type: 'user', timestamp: T(2), message: { content: [{ type: 'tool_result', content: 'r' }] } }) +
        line({ type: 'user', timestamp: T(3), message: { content: '<system-reminder>x</system-reminder>' } }) +
        line({ type: 'last-prompt', lastPrompt: '' }) +
        line({ type: 'last-prompt', lastPrompt: 'first\nsecond' }) +
        line({ type: 'last-prompt', lastPrompt: 'later' }) +
        line({ type: 'user', timestamp: T(4), message: { content: [{ type: 'text', text: 'typed' }] } }) +
        line({ type: 'custom-title', customTitle: 'one' }) +
        line({ type: 'custom-title', customTitle: '  ' }) +
        line({ type: 'ai-title', aiTitle: 'ai' }) +
        line({ type: 'assistant', timestamp: T(6), message: { content: 'page-title" in text' } }),
    ],
    [
      'record time only in the head of a Codex rollout',
      'codex',
      line({ timestamp: T(2), type: 'session_meta', payload: { id: 'x', timestamp: T(0) } }) +
        line({ timestamp: T(3), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions' }] } }) +
        line({ timestamp: T(4), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'do it' }] } }) +
        line({ timestamp: T(9), type: 'event_msg', payload: { type: 'token_count', timestamp: T(58) } }) +
        line({ timestamp: T(8), type: 'event_msg', payload: { type: 'x' } }),
    ],
    [
      'nested timestamps that beat several record times',
      'claude',
      line({ type: 'user', timestamp: T(1), message: { content: 'hi' } }) +
        line({ type: 'assistant', timestamp: T(10), toolUseResult: { timestamp: T(59) } }) +
        line({ type: 'assistant', timestamp: T(12), toolUseResult: { timestamp: T(58) } }) +
        line({ type: 'assistant', timestamp: T(11), toolUseResult: { timestamp: T(57) } }) +
        line({ type: 'assistant', timestamp: T(9), toolUseResult: { timestamp: T(13) } }) +
        line({ type: 'assistant', timestamp: T(8) }),
    ],
    [
      'tabs and carriage returns around a colon, invalid UTF-8 near a timestamp',
      'claude',
      `${line({ type: 'user', timestamp: T(1), message: { content: 'hi' } })}{"type":"x",\t"timestamp"\r:\t"${T(40)}"}\n` +
        `{"type":"x","a":"${B}ff${B}fe","timestamp":"${T(41)}${B}c0"}\n{"type":"x","timestamp":"${T(42)}","b":"${B}e2${B}82"}\n`,
    ],
    [
      'a start folder on a record with no other wanted field',
      'claude',
      line({ type: 'user', timestamp: T(1), message: { content: 'see "cwd":"C:\\\\quoted"' } }) +
        line({ type: 'last-prompt', lastPrompt: 'hi' }) +
        line({ type: 'attachment', nested: { cwd: 'C:\\nested' } }) +
        line({ type: 'attachment', cwd: '' }) +
        line({ type: 'attachment', cwd: 5 }) +
        line({ type: 'attachment', cwd: 'C:\\first' }) +
        line({ type: 'attachment', cwd: 'C:\\later' }),
    ],
    [
      'a start folder in a Codex session_meta that follows other records',
      'codex',
      line({ timestamp: T(1), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'go' }] } }) +
        line({ timestamp: T(2), type: 'turn_context', payload: { cwd: 'C:\\turn' } }) +
        line({ timestamp: T(3), type: 'session_meta', payload: { id: 'x', cwd: 'C:\\start' } }) +
        line({ timestamp: T(4), type: 'session_meta', payload: { id: 'y', cwd: 'C:\\copied' } }),
    ],
    ['an unfinished last line', 'claude', `${line({ type: 'user', timestamp: T(1), message: { content: 'hi' } })}{"type":"custom-title","customTitle":"半`],
  ];

  for (const [name, agent, text] of cases) {
    it(name, () => {
      const want = reference(agent, text);
      expect(scanned(agent, text)).toEqual(want);
      const size = bytes(text).length;
      expect(scanned(agent, text, [Math.floor(size / 3), Math.floor((2 * size) / 3)])).toEqual(want);
    });
  }

  it('reads the same with prompts and creation time already known (a grown file)', () => {
    const text =
      line({ type: 'user', timestamp: T(5), message: { content: 'new' } }) +
      line({ type: 'last-prompt', lastPrompt: 'later' }) +
      line({ timestamp: T(6), type: 'session_meta', payload: { timestamp: T(0) } }) +
      line({ timestamp: T(7), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'x' }] } });
    for (const agent of ['claude', 'codex'] as const) {
      for (const start of [
        { ...fresh(), createdAt: T(1), userText: 'old', lastPrompt: 'old' },
        { ...fresh(), createdAt: '', userText: '', lastPrompt: '' },
      ]) {
        expect(scanned(agent, text, [], start)).toEqual(reference(agent, text, start));
      }
    }
  });

  it('finds the start folder on a record that changes nothing else', () => {
    const claude = line({ type: 'user', timestamp: T(1), message: { content: 'hi' } }) + line({ type: 'attachment', timestamp: T(0), cwd: '/a' }) + line({ type: 'attachment', cwd: '/b' });
    expect(scanned('claude', claude).startCwd).toBe('/a');
    const codex =
      line({ timestamp: T(1), type: 'turn_context', payload: { cwd: '/turn' } }) + line({ timestamp: T(0), type: 'session_meta', payload: { cwd: '/a' } });
    expect(scanned('codex', codex).startCwd).toBe('/a');
  });

  it('keeps a record time learned from an earlier read', () => {
    const text = line({ type: 'user', timestamp: T(1), message: { content: 'hi' } }) + line({ type: 'assistant', timestamp: T(30) });
    const start = { ...fresh(), lastRecordMs: Date.parse(T(40)), lastRecordAt: T(40), createdAt: T(0) };
    expect(scanned('claude', text, [], start)).toEqual(reference('claude', text, start));
    expect(scanned('claude', text, [], start).lastRecordAt).toBe(T(40));
  });
});

describe('scanLines on random transcripts', () => {
  /** Small deterministic PRNG (mulberry32), so a failure can be replayed from its seed. */
  function rng(seed: number) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function transcript(agent: AgentKind, rand: () => number): string {
    const pick = <T>(xs: T[]): T => xs[Math.floor(rand() * xs.length)];
    const time = () =>
      pick([
        () => T(Math.floor(rand() * 60)),
        () => new Date(Date.UTC(2026, 10, 15, 1, Math.floor(rand() * 60))).toISOString().replace('Z', '+08:00'),
        () => 'not a date',
        () => T(Math.floor(rand() * 60)).replace('Z', '\\u005a'), // raw: an escaped Z
      ])();
    const texts = ['hi', '  題目\n細節', '', '<system-reminder>x</system-reminder>', '# AGENTS.md instructions for x', 'see "timestamp":"2031-01-01T00:00:00Z"', 'x-title" y'];
    const raw = (obj: Record<string, unknown>) => {
      // JSON with the timestamp written raw, so escaped values stay escaped.
      const { timestamp, ...rest } = obj;
      const body = JSON.stringify(rest).slice(1, -1);
      const sep = pick([':', ' : ']);
      const stamp = timestamp === undefined ? '' : `"timestamp"${sep}"${String(timestamp)}"`;
      const first = rand() < 0.5;
      const duplicate = stamp && rand() < 0.1 ? `"timestamp":"${time()}"` : '';
      return `{${[first ? stamp : '', body, first ? '' : stamp, duplicate].filter(Boolean).join(',')}}`;
    };
    const maybeTime = () => (rand() < 0.85 ? time() : undefined);
    const claudeLines = [
      () => raw({ type: 'user', timestamp: maybeTime(), isMeta: rand() < 0.2 || undefined, message: { role: 'user', content: pick(texts) } }),
      () => raw({ type: 'attachment', timestamp: maybeTime(), cwd: pick(['/a', '/b', '', undefined]), nested: { cwd: '/n' } }),
      () => raw({ type: 'user', timestamp: maybeTime(), message: { content: [{ type: pick(['text', 'tool_result']), text: pick(texts) }] } }),
      () => raw({ type: 'assistant', timestamp: maybeTime(), message: { content: pick(texts) }, toolUseResult: rand() < 0.3 ? { timestamp: time() } : undefined }),
      () => raw({ type: 'custom-title', customTitle: pick(['A', 'B', ' ', '']), timestamp: rand() < 0.3 ? time() : undefined }),
      () => raw({ type: 'ai-title', aiTitle: pick(['C', 'D', '']), timestamp: rand() < 0.3 ? time() : undefined }),
      () => raw({ type: 'last-prompt', lastPrompt: pick(texts) }),
      () => raw({ type: 'cost-state', sessionId: 's', nested: { timestamp: time() } }),
    ];
    const codexLines = [
      () => raw({ timestamp: maybeTime(), type: 'session_meta', payload: { id: 'x', cwd: pick(['/a', '/b', '', undefined]), timestamp: rand() < 0.8 ? time() : undefined } }),
      () => raw({ timestamp: maybeTime(), type: 'turn_context', payload: { cwd: '/turn' } }),
      () => raw({ timestamp: maybeTime(), type: 'response_item', payload: { type: 'message', role: pick(['user', 'assistant']), content: [{ type: 'input_text', text: pick(texts) }] } }),
      () => raw({ timestamp: maybeTime(), type: 'event_msg', payload: { type: 'token_count', timestamp: rand() < 0.3 ? time() : undefined } }),
    ];
    const junk = [
      () => `{"type":"x","timestamp":"${time()}"`,
      () => `not json "timestamp":"${time()}"`,
      () => '',
      () => `﻿${raw({ type: 'user', timestamp: time(), message: { content: pick(texts) } })}`,
      () => `[${raw({ timestamp: time() })}]`,
      () => `{"type":"x",\t"timestamp"\t:\r"${time()}","bad":"${B}ff${B}c0"}`,
      () => `{"type":"x","timestamp":"${time()}${B}e2${B}82"}`,
    ];
    const kinds = agent === 'claude' ? claudeLines : codexLines;
    const n = 1 + Math.floor(rand() * 30);
    let out = '';
    for (let i = 0; i < n; i++) out += (rand() < 0.15 ? pick(junk) : pick(kinds))() + pick(['\n', '\n', '\r\n']);
    if (rand() < 0.3) out += pick(kinds)().slice(0, Math.floor(rand() * 40)); // an unfinished last line
    return out;
  }

  for (const agent of ['claude', 'codex'] as const) {
    it(`gives the reference result for ${agent} (seeded)`, () => {
      for (let seed = 1; seed <= 600; seed++) {
        const rand = rng(seed * (agent === 'claude' ? 1 : 7919));
        const text = transcript(agent, rand);
        const size = bytes(text).length;
        const cuts = [Math.floor(rand() * size), Math.floor(rand() * size)].sort((a, b) => a - b);
        const want = reference(agent, text);
        expect({ seed, ...scanned(agent, text) }).toEqual({ seed, ...want });
        expect({ seed, ...scanned(agent, text, cuts) }).toEqual({ seed, ...want });
        // As if earlier reads of the file already learned some fields ('' too: Codex uses ??=).
        const known = (v: string) => (rand() < 0.3 ? v : rand() < 0.2 ? '' : undefined);
        const ms = rand() < 0.5 ? Date.parse(T(Math.floor(rand() * 60))) : undefined;
        const start: FileState = {
          ...fresh(),
          createdAt: known(T(0)),
          startCwd: rand() < 0.3 ? '/known' : rand() < 0.2 ? null : undefined,
          userText: known('earlier'),
          lastPrompt: known('earlier'),
          customTitle: known('earlier'),
          ...(ms === undefined ? {} : { lastRecordMs: ms, lastRecordAt: new Date(ms).toISOString() }),
        };
        expect({ seed, ...scanned(agent, text, cuts, start) }).toEqual({ seed, ...reference(agent, text, start) });
      }
    });
  }
});

describe('scanLines with a writer that escapes markers', () => {
  // Outside the writer assumption: an escaped key or type is not found by the byte markers. Pinned
  // here so a change to this behaviour is deliberate.
  it('misses an escaped timestamp key or record type', () => {
    const head = line({ type: 'user', timestamp: T(1), message: { content: 'hi' } });
    const stamp = `${head}{"type":"x","\\u0074imestamp":"${T(50)}"}\n`;
    expect(reference('claude', stamp).lastRecordAt).toBe(T(50));
    expect(scanned('claude', stamp).lastRecordAt).toBe(T(1));
    const title = `${head}{"type":"custom\\u002dtitle","customTitle":"X"}\n`;
    expect(reference('claude', title).customTitle).toBe('X');
    expect(scanned('claude', title).customTitle).toBeUndefined();
  });
});

describe('scanLines cost', () => {
  it('parses only a few lines of an ordinary transcript', () => {
    let text = line({ type: 'user', cwd: '/w', timestamp: T(0), message: { content: 'start' } });
    for (let i = 0; i < 2000; i++) {
      const at = new Date(Date.parse(T(0)) + i * 1000).toISOString();
      text += line({ type: i % 2 ? 'assistant' : 'user', cwd: '/w', timestamp: at, message: { content: [{ type: 'tool_result', content: `output ${i}` }] } });
    }
    text += line({ type: 'ai-title', aiTitle: 'named' }) + line({ type: 'last-prompt', lastPrompt: 'again' });
    const want = reference('claude', text);
    const parse = vi.spyOn(JSON, 'parse');
    expect(scanned('claude', text)).toEqual(want);
    expect(parse.mock.calls.length).toBeLessThan(10);
  });

  it('parses only a few lines of a Codex rollout', () => {
    let text = line({ timestamp: T(0), type: 'session_meta', payload: { id: 'x', cwd: '/w', timestamp: T(0) } });
    text += line({ timestamp: T(0), type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'go' }] } });
    for (let i = 0; i < 2000; i++) {
      const at = new Date(Date.parse(T(0)) + i * 1000).toISOString();
      text += line({ timestamp: at, type: i % 2 ? 'event_msg' : 'response_item', payload: { type: 'function_call_output', output: `out ${i}` } });
    }
    const want = reference('codex', text);
    const parse = vi.spyOn(JSON, 'parse');
    expect(scanned('codex', text)).toEqual(want);
    expect(parse.mock.calls.length).toBeLessThan(10);
  });

  it('parses only the newest line of an appended part once the record time is known', () => {
    const start = { ...fresh(), createdAt: T(0), startCwd: '/w', userText: 'u', lastPrompt: 'p', lastRecordMs: Date.parse(T(0)), lastRecordAt: T(0) };
    let text = '';
    for (let i = 1; i <= 500; i++) text += line({ type: 'assistant', cwd: '/w', timestamp: new Date(Date.parse(T(0)) + i * 1000).toISOString() });
    const want = reference('claude', text, start);
    const parse = vi.spyOn(JSON, 'parse');
    expect(scanned('claude', text, [], start)).toEqual(want);
    expect(parse.mock.calls.length).toBe(1);
  });
});
