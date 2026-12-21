import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseTranscript } from '../../src/server/reconcile/turns.js';

const SID = 'sess-1';
const T = (s: number) => new Date(Date.parse('2026-12-01T10:00:00.000Z') + s * 1000).toISOString();
const ms = (iso: string) => Date.parse(iso);

const line = (o: unknown) => JSON.stringify(o);
type Extra = Record<string, unknown>;
const base = (at: string, extra: Extra) => ({ timestamp: at, sessionId: SID, cwd: '/work', ...extra });
const user = (text: string, at: string, extra: Extra = {}) =>
  line({ ...base(at, extra), type: 'user', message: { role: 'user', content: text }, ...extra });
const toolResult = (at: string, extra: Extra = {}) =>
  line({ ...base(at, extra), type: 'user', message: { content: [{ type: 'tool_result', content: 'ok' }] } });
const assistant = (stop: string, at: string, uuid: string, text: string | undefined, extra: Extra = {}) =>
  line({
    ...base(at, extra),
    type: 'assistant',
    uuid,
    message: { stop_reason: stop, content: text === undefined ? [{ type: 'thinking', thinking: '' }] : [{ type: 'text', text }] },
    ...extra,
  });
const edit = (at: string, uuid: string, file: string, extra: Extra = {}) =>
  line({
    ...base(at, extra),
    type: 'assistant',
    uuid,
    message: { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'Edit', input: { file_path: file } }] },
  });
const system = (subtype: string, at: string, extra: Extra = {}) => line({ ...base(at, extra), type: 'system', subtype, ...extra });
const summary = (at: string, extra: Extra = {}) => system('stop_hook_summary', at, extra);

const codex = (type: string, at: string, payload: Extra) => line({ timestamp: at, type, payload });
const codexEvent = (type: string, at: string, extra: Extra = {}) => codex('event_msg', at, { type, ...extra });
const codexUser = (text: string, at: string) => codex('response_item', at, { type: 'message', role: 'user', content: [{ type: 'input_text', text }] });
const codexReply = (text: string, at: string) => codex('response_item', at, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });
const codexMeta = (id: string, source: unknown, at: string) => codex('session_meta', at, { id, source, cwd: '/codex' });

describe('parseTranscript', () => {
  let dir: string;
  let n = 0;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ac-turns-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const write = (lines: string[]) => {
    const f = join(dir, `t${n++}.jsonl`);
    writeFileSync(f, `${lines.join('\n')}\n`);
    return f;
  };
  const claude = (lines: string[], nowMs = ms(T(100_000))) => parseTranscript('claude', write(lines), SID, { nowMs });
  const pick = (t: { key: string; start: string; end: string; reply: string }) => ({ key: t.key, start: t.start, end: t.end, reply: t.reply });

  it('splits Claude turns at stop_hook_summary', async () => {
    const p = await claude([
      user('first', T(0)),
      assistant('end_turn', T(5), 'a1', 'one'),
      summary(T(7)),
      user('second', T(10)),
      assistant('end_turn', T(15), 'a2-think', undefined),
      assistant('end_turn', T(16), 'a2', 'two'),
      summary(T(18)),
    ]);
    expect(p.turns.map(pick)).toEqual([
      { key: 'a1', start: T(0), end: T(5), reply: 'one' },
      { key: 'a2', start: T(10), end: T(16), reply: 'two' },
    ]);
    expect(p.open).toBeUndefined();
    expect(p.interactive).toBe(true);
    expect(p.cwd).toBe('/work');
    expect(p.turns[0].cwd).toBe('/work');
    expect(p.prompts).toEqual([
      { text: 'first', at: T(0) },
      { text: 'second', at: T(10) },
    ]);
  });

  it('a Claude turn without its summary yet is open, not ended', async () => {
    const p = await claude([
      user('first', T(0)),
      assistant('end_turn', T(5), 'a1', 'one'),
      summary(T(7)),
      user('second', T(10)),
      assistant('end_turn', T(15), 'a2', 'two'),
    ], ms(T(15)) + 5_000);
    expect(p.turns.map((t) => t.key)).toEqual(['a1']);
    expect(p.open).toEqual({ since: T(10), prompt: 'second', cwd: '/work' });
  });

  it('an unmarked end_turn at EOF ends after 10 minutes when the file has markers', async () => {
    const lines = [
      user('first', T(0)),
      assistant('end_turn', T(5), 'a1', 'one'),
      summary(T(7)),
      user('second', T(10)),
      assistant('end_turn', T(15), 'a2', 'two'),
    ];
    const early = await claude(lines, ms(T(15)) + 9 * 60_000);
    expect(early.turns.map((t) => t.key)).toEqual(['a1']);
    expect(early.open?.since).toBe(T(10));

    const late = await claude(lines, ms(T(15)) + 11 * 60_000);
    expect(late.turns.map(pick)).toEqual([
      { key: 'a1', start: T(0), end: T(5), reply: 'one' },
      { key: 'a2', start: T(10), end: T(15), reply: 'two' },
    ]);
    expect(late.open).toBeUndefined();

    // Without end_turn the last turn stays open however old it is.
    const narration = await claude([...lines.slice(0, 4), assistant('tool_use', T(15), 'a2', 'working')], ms(T(15)) + 60 * 60_000);
    expect(narration.turns.map((t) => t.key)).toEqual(['a1']);
    expect(narration.open?.since).toBe(T(10));
  });

  it('the end-of-file grace runs from the turn\'s last record, not its last text', async () => {
    const now = ms(T(100)) + 60 * 60_000;
    const min = (m: number) => new Date(now - m * 60_000).toISOString();
    const p = await claude(
      [
        user('first', T(0)),
        assistant('end_turn', T(5), 'a1', 'one'),
        summary(T(7)),
        user('second', min(15)),
        assistant('tool_use', min(11), 'a2', 'two'),
        toolResult(min(5)),
        assistant('end_turn', min(1), 'a2-end', undefined),
      ],
      now,
    );
    expect(p.turns.map((t) => t.key)).toEqual(['a1']);
    expect(p.open?.since).toBe(min(15));
    expect(p.pendingEnd).toBe(true);

    // The same with no markers in the file: 60 s from the last record.
    const bare = await claude([user('go', min(5)), assistant('tool_use', min(3), 'b1', 'text'), assistant('end_turn', min(0.5), 'b2', undefined)], now);
    expect(bare.turns).toEqual([]);
    expect(bare.pendingEnd).toBe(true);
    const later = await claude([user('go', min(5)), assistant('tool_use', min(3), 'b1', 'text'), assistant('end_turn', min(0.5), 'b2', undefined)], now + 60_000);
    expect(later.turns.map(pick)).toEqual([{ key: 'b1', start: min(5), end: min(3), reply: 'text' }]);
    expect(later.pendingEnd).toBeUndefined();
  });

  it('only an ended-looking turn inside the grace is pendingEnd', async () => {
    const running = await claude([user('go', T(0)), assistant('tool_use', T(5), 'a1', 'Let me look')], ms(T(5)) + 1_000);
    expect(running.open).toBeDefined();
    expect(running.pendingEnd).toBeUndefined();
    const waiting = await claude([user('go', T(0)), assistant('end_turn', T(5), 'a1', 'done')], ms(T(5)) + 1_000);
    expect(waiting.open).toBeDefined();
    expect(waiting.pendingEnd).toBe(true);
  });

  it('tool_use narration is not an end', async () => {
    const lines = [user('go', T(0)), assistant('tool_use', T(5), 'a1', 'Let me look'), toolResult(T(6))];
    const p = await claude(lines, ms(T(5)) + 120_000);
    expect(p.turns).toEqual([]);
    expect(p.open).toEqual({ since: T(0), prompt: 'go', cwd: '/work' });
  });

  it('without any end markers, an end_turn turn ends after 60 s or when the next starts', async () => {
    const lines = [user('go', T(0)), assistant('end_turn', T(5), 'a1', 'done')];
    const early = await claude(lines, ms(T(5)) + 59_000);
    expect(early.turns).toEqual([]);
    expect(early.open?.since).toBe(T(0));

    const late = await claude(lines, ms(T(5)) + 61_000);
    expect(late.turns.map(pick)).toEqual([{ key: 'a1', start: T(0), end: T(5), reply: 'done' }]);
    expect(late.open).toBeUndefined();

    const next = await claude([...lines, user('again', T(10)), assistant('tool_use', T(11), 'a2', 'working')], ms(T(11)));
    expect(next.turns.map(pick)).toEqual([{ key: 'a1', start: T(0), end: T(5), reply: 'done' }]);
    expect(next.open?.since).toBe(T(10));
  });

  it('meta starts before end_turn stay in the same turn', async () => {
    const p = await claude([
      user('use the skill', T(0)),
      assistant('tool_use', T(1), 'a0', undefined),
      user('Base directory for this skill: C:\\x', T(2), { isMeta: true }),
      user('<task-notification>done</task-notification>', T(3)),
      assistant('end_turn', T(5), 'a1', 'ok'),
      summary(T(6)),
    ]);
    expect(p.turns.map(pick)).toEqual([{ key: 'a1', start: T(0), end: T(5), reply: 'ok' }]);
  });

  it('api_error retries followed by success make one turn', async () => {
    const retry = (s: number, attempt: number) => system('api_error', T(s), { retryAttempt: attempt, maxRetries: 10, retryInMs: 500 });
    const p = await claude([user('go', T(0)), retry(1, 1), retry(2, 2), retry(3, 3), assistant('end_turn', T(5), 'a1', 'fine'), summary(T(6))]);
    expect(p.turns.map(pick)).toEqual([{ key: 'a1', start: T(0), end: T(5), reply: 'fine' }]);
    expect(p.open).toBeUndefined();
  });

  it('drops interrupted and API-error turns', async () => {
    const p = await claude([
      user('one', T(0)),
      assistant('tool_use', T(1), 'a1', 'starting'),
      user('[Request interrupted by user]', T(2)),
      user('two', T(10)),
      assistant('stop_sequence', T(11), 'a2', 'API Error: 500', { isApiErrorMessage: true }),
      user('three', T(20)),
      assistant('end_turn', T(25), 'a3', 'done'),
      summary(T(26)),
    ]);
    expect(p.turns.map(pick)).toEqual([{ key: 'a3', start: T(20), end: T(25), reply: 'done' }]);
    expect(p.open).toBeUndefined();
  });

  it('an API-error turn at the end of the file is neither a turn nor open', async () => {
    const p = await claude([
      user('one', T(0)),
      assistant('end_turn', T(1), 'a1', 'ok'),
      summary(T(2)),
      user('two', T(10)),
      assistant('stop_sequence', T(11), 'a2', 'API Error: 500', { isApiErrorMessage: true }),
    ]);
    expect(p.turns.map((t) => t.key)).toEqual(['a1']);
    expect(p.open).toBeUndefined();
  });

  it('a turn with no user record still counts', async () => {
    const p = await claude([summary(T(0)), assistant('end_turn', T(5), 'a1', 'hello'), summary(T(6))]);
    expect(p.turns.map(pick)).toEqual([{ key: 'a1', start: T(5), end: T(5), reply: 'hello' }]);
  });

  it('ignores records copied from another session', async () => {
    const parent = { sessionId: 'parent' };
    const child = { sessionId: 'child' };
    const f = write([
      user('p1', T(0), parent),
      assistant('end_turn', T(1), 'p-a1', 'x', parent),
      summary(T(2), parent),
      user('p2', T(3), parent),
      // The parent's last turn was copied mid-way: no end_turn, no summary.
      assistant('tool_use', T(4), 'p-a2', 'y', parent),
      line({ type: 'file-history-snapshot', messageId: 'm', snapshot: {} }),
      user('c1', T(10), child),
      assistant('end_turn', T(11), 'c-a1', 'z', child),
      summary(T(12), child),
    ]);
    const p = await parseTranscript('claude', f, 'child');
    expect(p.turns.map(pick)).toEqual([{ key: 'c-a1', start: T(10), end: T(11), reply: 'z' }]);
    expect(p.prompts).toEqual([{ text: 'c1', at: T(10) }]);
    expect(p.open).toBeUndefined();
  });

  it('a peer message starts a turn', async () => {
    const p = await claude([
      user('Another Claude session sent a message: <agent-message from="abc">\nhi</agent-message>', T(0), {
        isMeta: true,
        origin: { kind: 'peer' },
        promptSource: 'system',
      }),
      assistant('end_turn', T(5), 'a1', 'thanks'),
      summary(T(6)),
    ]);
    expect(p.turns.map(pick)).toEqual([{ key: 'a1', start: T(0), end: T(5), reply: 'thanks' }]);
    expect(p.prompts).toEqual([]);
  });

  it('marks sdk- entrypoints as non-interactive', async () => {
    const withEntry = (entrypoint: string | undefined) =>
      claude([
        line({ type: 'summary', summary: 'x' }),
        user('go', T(0), entrypoint === undefined ? {} : { entrypoint }),
        user('later', T(1), { entrypoint: 'sdk-ts' }),
      ]);
    expect((await withEntry('sdk-cli')).interactive).toBe(false);
    expect((await withEntry('cli')).interactive).toBe(true);
    expect((await withEntry('claude-desktop')).interactive).toBe(true);
    // Only the session's first record with an entrypoint decides; here that is the later sdk-ts one.
    expect((await withEntry(undefined)).interactive).toBe(false);
    expect((await claude([user('go', T(0))])).interactive).toBe(true);
    // Copied records of another session do not decide.
    expect((await claude([user('go', T(0), { sessionId: 'parent', entrypoint: 'sdk-cli' }), user('go', T(1), { entrypoint: 'cli' })])).interactive).toBe(true);
  });

  it('collects edited paths per turn', async () => {
    const p = await claude([
      user('one', T(0)),
      edit(T(1), 'e1', '/work/a.ts'),
      toolResult(T(2)),
      assistant('end_turn', T(3), 'a1', 'did a'),
      summary(T(4)),
      user('two', T(10)),
      edit(T(11), 'e2', '/work/b.ts'),
      edit(T(12), 'e3', '/work/side.ts', { isSidechain: true }),
      toolResult(T(13)),
      assistant('end_turn', T(14), 'a2', 'did b'),
      summary(T(15)),
    ]);
    expect(p.turns.map((t) => t.editedPaths)).toEqual([['/work/a.ts'], ['/work/b.ts']]);
  });

  it('skips malformed lines and rejects a missing file', async () => {
    const p = await claude(['{"type":"user", broken', '', '42', user('go', T(0)), assistant('end_turn', T(1), 'a1', 'ok'), summary(T(2))]);
    expect(p.turns.map((t) => t.key)).toEqual(['a1']);
    await expect(parseTranscript('claude', join(dir, 'missing.jsonl'), SID)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reads past several yield batches', async () => {
    const filler = Array.from({ length: 4500 }, (_, i) => toolResult(T(1 + i / 10000)));
    const p = await claude([user('go', T(0)), ...filler, assistant('end_turn', T(5), 'a1', 'ok'), summary(T(6))]);
    expect(p.turns.map(pick)).toEqual([{ key: 'a1', start: T(0), end: T(5), reply: 'ok' }]);
  });

  it('Codex: turn_id key, last_agent_message reply, aborted turn dropped', async () => {
    const f = write([
      codexMeta(SID, 'vscode', T(0)),
      codexEvent('task_started', T(1), { turn_id: 't1' }),
      codex('turn_context', T(1), { cwd: '/codex/sub' }),
      codexUser('<environment_context>\n</environment_context>', T(1)),
      codexUser('fix it', T(2)),
      codexReply('looking', T(3)),
      codex('response_item', T(4), { type: 'custom_tool_call', name: 'apply_patch', call_id: 'c1', input: '*** Begin Patch\n*** Update File: /codex/a.ts\n*** End Patch' }),
      codexReply('fixed', T(5)),
      codexEvent('task_complete', T(6), { turn_id: 't1', last_agent_message: 'fixed!' }),
      codexEvent('task_started', T(10), { turn_id: 't2' }),
      codexUser('try this', T(11)),
      codexReply('hmm', T(12)),
      codexEvent('turn_aborted', T(13), { turn_id: 't2' }),
      codexEvent('task_started', T(20), { turn_id: 't3' }),
      codexReply('no id', T(21)),
      codexEvent('task_complete', T(22), {}),
      codexEvent('task_started', T(30), { turn_id: 't4' }),
      codexUser('next', T(31)),
    ]);
    const p = await parseTranscript('codex', f, SID);
    expect(p.turns.map(pick)).toEqual([
      { key: 't1', start: T(1), end: T(5), reply: 'fixed!' },
      { key: 't3', start: T(20), end: T(21), reply: 'no id' },
    ]);
    expect(p.turns[0].cwd).toBe('/codex/sub');
    expect(p.turns[0].editedPaths).toEqual(['/codex/a.ts']);
    expect(p.turns[1].editedPaths).toEqual([]);
    expect(p.open).toEqual({ since: T(30), prompt: 'next', turnId: 't4', cwd: '/codex/sub' });
    expect(p.prompts.map((x) => x.text)).toEqual(['fix it', 'try this', 'next']);
    expect(p.interactive).toBe(true);
    expect(p.source).toBe('vscode');
  });

  describe('Codex: failed turns and reply phases', () => {
    const phased = (text: string, at: string, phase: string) =>
      codex('response_item', at, { type: 'message', role: 'assistant', phase, content: [{ type: 'output_text', text }] });
    const rateLimit = { codex_error_info: 'rate_limit_exceeded', message: 'Rate limit reached' };

    it('a failed turn with only commentary is not a reply', async () => {
      const f = write([
        codexMeta(SID, 'cli', T(0)),
        codexEvent('task_started', T(1), { turn_id: 'failed' }),
        codexUser('Investigate this problem', T(2)),
        phased('I will investigate the problem.', T(3), 'commentary'),
        codexEvent('task_complete', T(4), { turn_id: 'failed', last_agent_message: '', error: rateLimit }),
      ]);
      const p = await parseTranscript('codex', f, SID);
      expect(p.turns).toEqual([]);
      expect(p.open).toBeUndefined();
      expect(p.prompts.map((x) => x.text)).toEqual(['Investigate this problem']);
    });

    it('a failed turn without any text is not a reply', async () => {
      const f = write([
        codexMeta(SID, 'cli', T(0)),
        codexEvent('task_started', T(1), { turn_id: 'failed' }),
        codexUser('go', T(2)),
        codexEvent('task_complete', T(4), { turn_id: 'failed', last_agent_message: null, error: rateLimit }),
      ]);
      expect((await parseTranscript('codex', f, SID)).turns).toEqual([]);
    });

    it('a failed turn keeps a final answer it wrote, never its commentary', async () => {
      const f = write([
        codexMeta(SID, 'cli', T(0)),
        codexEvent('task_started', T(1), { turn_id: 't1' }),
        codexUser('go', T(2)),
        phased('Looking.', T(3), 'commentary'),
        phased('The answer.', T(4), 'final_answer'),
        phased('One more check.', T(5), 'commentary'),
        codexEvent('task_complete', T(6), { turn_id: 't1', last_agent_message: 'One more check.', error: rateLimit }),
      ]);
      const p = await parseTranscript('codex', f, SID);
      expect(p.turns.map(pick)).toEqual([{ key: 't1', start: T(1), end: T(4), reply: 'The answer.' }]);
    });

    it('a failed turn with phases never replies with its completion message alone', async () => {
      const f = write([
        codexMeta(SID, 'cli', T(0)),
        codexEvent('task_started', T(1), { turn_id: 't1' }),
        phased('Checking the logs.', T(2), 'commentary'),
        codexEvent('task_complete', T(3), { turn_id: 't1', last_agent_message: 'Checking the logs.', error: rateLimit }),
      ]);
      expect((await parseTranscript('codex', f, SID)).turns).toEqual([]);
    });

    it('a failed turn of a transcript without phases keeps its completion message', async () => {
      const f = write([
        codexMeta(SID, 'cli', T(0)),
        codexEvent('task_started', T(1), { turn_id: 't1' }),
        codexReply('partial', T(2)),
        codexEvent('task_complete', T(3), { turn_id: 't1', last_agent_message: 'partial', error: rateLimit }),
        codexEvent('task_started', T(10), { turn_id: 't2' }),
        codexReply('only progress', T(11)),
        codexEvent('task_complete', T(12), { turn_id: 't2', last_agent_message: '', error: rateLimit }),
      ]);
      const p = await parseTranscript('codex', f, SID);
      expect(p.turns.map(pick)).toEqual([{ key: 't1', start: T(1), end: T(2), reply: 'partial' }]);
    });

    it('a successful turn with commentary then a final answer replies with the final answer', async () => {
      const f = write([
        codexMeta(SID, 'cli', T(0)),
        codexEvent('task_started', T(1), { turn_id: 't1' }),
        codexUser('go', T(2)),
        phased('Looking.', T(3), 'commentary'),
        phased('Done.', T(4), 'final_answer'),
        codexEvent('task_complete', T(5), { turn_id: 't1', last_agent_message: '' }),
        codexEvent('task_started', T(10), { turn_id: 't2' }),
        phased('Still looking.', T(11), 'commentary'),
      ]);
      const p = await parseTranscript('codex', f, SID);
      expect(p.turns.map(pick)).toEqual([{ key: 't1', start: T(1), end: T(4), reply: 'Done.' }]);
      expect(p.open).toMatchObject({ since: T(10), turnId: 't2' });
    });

    it('a successful turn with only commentary replies with the message Codex completed it with', async () => {
      // Codex reports the trailing commentary as the turn's message when a normal completion has no final answer.
      const f = write([
        codexMeta(SID, 'cli', T(0)),
        codexEvent('task_started', T(1), { turn_id: 't1' }),
        phased('Nothing to change.', T(3), 'commentary'),
        codexEvent('task_complete', T(5), { turn_id: 't1', last_agent_message: 'Nothing to change.' }),
      ]);
      const p = await parseTranscript('codex', f, SID);
      expect(p.turns.map(pick)).toEqual([{ key: 't1', start: T(1), end: T(3), reply: 'Nothing to change.' }]);
    });

    it('a turn that stopped on an error left without an error field never replies with its commentary', async () => {
      // An unexpected task error, or one without a codex_error_info, completes the turn with neither an error nor a
      // message; only the transient (unsaved) error event told the user.
      for (const last of [null, '', undefined]) {
        const f = write([
          codexMeta(SID, 'cli', T(0)),
          codexEvent('task_started', T(1), { turn_id: 't1' }),
          codexUser('go', T(2)),
          phased('Let me run the tests first.', T(3), 'commentary'),
          codexEvent('task_complete', T(5), { turn_id: 't1', ...(last === undefined ? {} : { last_agent_message: last }) }),
        ]);
        const p = await parseTranscript('codex', f, SID);
        expect(p.turns).toEqual([]);
        expect(p.open).toBeUndefined();
      }
    });

    it('a turn that stopped on an error left without an error field keeps a final answer it wrote', async () => {
      const f = write([
        codexMeta(SID, 'cli', T(0)),
        codexEvent('task_started', T(1), { turn_id: 't1' }),
        phased('Done: the fix is in.', T(3), 'final_answer'),
        phased('Also checking the docs.', T(4), 'commentary'),
        codexEvent('task_complete', T(5), { turn_id: 't1', last_agent_message: null }),
      ]);
      const p = await parseTranscript('codex', f, SID);
      expect(p.turns.map(pick)).toEqual([{ key: 't1', start: T(1), end: T(3), reply: 'Done: the fix is in.' }]);
    });

    it('a failed turn whose text is only a partial answer is not a reply', async () => {
      const f = write([
        codexMeta(SID, 'cli', T(0)),
        codexEvent('task_started', T(1), { turn_id: 't1' }),
        phased('The first half of the answer', T(3), 'partial_answer'),
        codexEvent('task_complete', T(5), { turn_id: 't1', last_agent_message: null, error: rateLimit }),
      ]);
      const p = await parseTranscript('codex', f, SID);
      expect(p.turns).toEqual([]);
    });

    it('a transcript without phases keeps its last text when the completion has no message', async () => {
      // Without phases commentary cannot be told from an answer, so the earlier behaviour stays.
      const f = write([
        codexMeta(SID, 'cli', T(0)),
        codexEvent('task_started', T(1), { turn_id: 't1' }),
        codexReply('All done.', T(3)),
        codexEvent('task_complete', T(5), { turn_id: 't1', last_agent_message: null }),
      ]);
      const p = await parseTranscript('codex', f, SID);
      expect(p.turns.map(pick)).toEqual([{ key: 't1', start: T(1), end: T(3), reply: 'All done.' }]);
    });
  });

  it('Codex: a turn completed without a turn_id is keyed by its end time', async () => {
    const f = write([codexMeta(SID, 'cli', T(0)), codexEvent('task_started', T(1)), codexReply('r', T(2)), codexEvent('task_complete', T(3))]);
    const p = await parseTranscript('codex', f, SID);
    expect(p.turns.map(pick)).toEqual([{ key: T(2), start: T(1), end: T(2), reply: 'r' }]);
  });

  it('Codex: a turn without a tracked reply ends at its last record before task_complete', async () => {
    // task_complete is written after the Stop hook: using its time would let a restart duplicate the live unit.
    const f = write([
      codexMeta(SID, 'cli', T(0)),
      codexEvent('task_started', T(1), { turn_id: 't1' }),
      codexUser('do it', T(2)),
      codex('response_item', T(3), { type: 'custom_tool_call', name: 'apply_patch', call_id: 'c1', input: '*** Begin Patch\n*** Update File: /codex/a.ts\n*** End Patch' }),
      codexEvent('task_complete', T(9), { turn_id: 't1', last_agent_message: 'done' }),
      codexEvent('task_started', T(20), { turn_id: 't2' }),
      codexEvent('task_complete', T(25), { turn_id: 't2', last_agent_message: 'nothing else' }),
    ]);
    const p = await parseTranscript('codex', f, SID);
    expect(p.turns.map(pick)).toEqual([
      { key: 't1', start: T(1), end: T(3), reply: 'done' },
      { key: 't2', start: T(20), end: T(20), reply: 'nothing else' },
    ]);
  });

  it('Codex source allowlist', async () => {
    const of = async (source: unknown) => parseTranscript('codex', write([codexMeta('other', 'vscode', T(0)), codexMeta(SID, source, T(1))]), SID);
    for (const s of ['cli', 'vscode']) {
      const p = await of(s);
      expect(p.interactive).toBe(true);
      expect(p.source).toBe(s);
      expect(p.cwd).toBe('/codex');
    }
    expect(await of('exec')).toMatchObject({ interactive: false, source: 'exec' });
    expect(await of('mcp')).toMatchObject({ interactive: false, source: 'mcp' });
    expect(await of({ subagent: { review: {} } })).toMatchObject({ interactive: false, source: 'object' });
    expect(await of(undefined)).toMatchObject({ interactive: false, source: 'unknown' });
    expect(await of(null)).toMatchObject({ interactive: false, source: 'unknown' });
    // Only the session_meta whose id is this session counts.
    const foreign = await parseTranscript('codex', write([codexMeta('other', 'vscode', T(0))]), SID);
    expect(foreign.interactive).toBe(false);
    expect(foreign.source).toBeUndefined();
  });
});
