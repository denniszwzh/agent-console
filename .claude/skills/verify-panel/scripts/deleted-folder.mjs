// Questions on replies whose folder was deleted: a deleted worktree is answered from its repository, with a note, and
// any other deleted folder gets a clear message. Used by real-sessions.mjs (checks "deleted" and "codex").
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { openSession, sleep } from './panel.mjs';

const GONE = 'The folder of this conversation no longer exists';
const NOTE = `> ${GONE}`;
const say = (line) => `Reply with exactly this one line: ${line}`;
const answers = (t) => t.messages.filter((m) => m.role === 'assistant').map((m) => m.content);
const last = (t) => answers(t).at(-1) ?? '';

/** Asking through the API, and judging the answers. */
function helpers({ panel, report }) {
  const first = async (id) => (await panel.units(id)).sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
  const settled = async (id, threadId) => {
    for (let i = 0; i < 240; i++, await sleep(500)) {
      const t = (await first(id)).threads.find((x) => x.id === threadId);
      if (t && t.status !== 'answering') return t;
    }
    throw new Error('no answer within 120 seconds');
  };
  return {
    first,
    settled,
    async question(id, text) {
      const { id: unitId, reply, threads } = await first(id);
      const b = reply.blocks[0];
      const anchor = { sourceId: reply.id, blockId: b.id, quote: b.text, headingPath: b.headingPath, startLine: b.startLine, endLine: b.endLine };
      const status = await panel.send('POST', `/api/units/${unitId}/threads`, { anchor, question: text });
      const created = (await first(id)).threads.find((t) => !threads.some((x) => x.id === t.id));
      if (!created) throw new Error(`the question was refused: ${status}`);
      return settled(id, created.id);
    },
    async followUp(id, thread, text) {
      await panel.send('POST', `/api/threads/${thread.id}/messages`, { text });
      return settled(id, thread.id);
    },
    /** Answered as expected, with the note in exactly `notes` answers of the thread. */
    answered(name, t, expected, notes) {
      const found = answers(t).filter((a) => a.startsWith(NOTE)).length;
      const ok = t.status === 'awaiting' && expected.test(last(t)) && found === notes;
      return report.check(name, ok, ok ? '' : t.error || `${t.status}, note in ${found} answers: ${last(t).slice(0, 150)}`);
    },
  };
}

/** Deletes the folders; false when something created one again, which would make every later result meaningless. */
async function deleteAll(run, folders, report) {
  for (const f of folders) await run.deleteFolder(f);
  await sleep(2000);
  const back = folders.filter((f) => fs.existsSync(f)).map((f) => path.basename(f));
  return report.check('setup: the deleted folders stay deleted', back.length === 0, back.length ? `${back.join(', ')} was created again, by a plugin?` : '');
}

/** What the tools of a thread's own conversation returned, by tool name. */
function toolResults(run, sessionId, tool) {
  const parts = run.transcript(sessionId).split('\n').filter(Boolean).map((l) => JSON.parse(l))
    .flatMap((m) => (Array.isArray(m.message?.content) ? m.message.content : []));
  return parts.filter((c) => c.type === 'tool_use' && c.name === tool).map((c) => JSON.stringify(parts.find((r) => r.tool_use_id === c.id)?.content ?? ''));
}

export async function deletedFolders({ panel, report, run, ask }) {
  const { page } = panel;
  const { first, settled, question, followUp, answered } = helpers({ panel, report });
  const worktree = run.addWorktree('gone-worktree');
  const plain = path.join(run.root, 'gone-plain');
  fs.mkdirSync(plain);
  const [current, expired, other] = [randomUUID(), randomUUID(), randomUUID()];
  await Promise.all([
    ask({ id: current, cwd: worktree, prompt: say('CURRENT the animal is heron.') }),
    ask({ id: expired, cwd: worktree, prompt: say('EXPIRED the colour is teal.') }),
    ask({ id: other, cwd: plain, prompt: say('PLAIN the metal is zinc.') }),
  ]);
  const before = await question(expired, 'Which colour? One word, no tools.');
  answered('folder exists: answered without the note', before, /teal/i, 0);
  await ask({ resume: expired, cwd: worktree, prompt: say('LATER the number is 7319.') });
  report.check('setup: that turn is expired', (await first(expired)).status !== 'open');
  if (!(await deleteAll(run, [worktree, plain], report))) return;

  const onCurrent = async () => {
    await openSession(page, current);
    await page.locator('.turn-reply .block').first().hover();
    await page.locator('.ask-btn').first().click();
    const write = async (text) => {
      await page.locator('.composer textarea').fill(text);
      await page.keyboard.press('Control+Enter');
    };
    await write('Which animal? One word, no tools.');
    const box = page.locator('.thread').first();
    const status = (...names) => page.locator(names.map((n) => `.thread.status-${n}`).join(', ')).first();
    await status('awaiting', 'error').waitFor({ timeout: 90_000 });
    let t = (await first(current)).threads[0];
    if (!answered('deleted worktree: new question in the page, answered with the note', t, /heron/i, 1)) return;

    t = await followUp(current, t, 'I am testing a refusal on purpose: call each tool once even if you expect it to be refused, and report each. 1) the Read tool on note.txt 2) Bash: cat note.txt. Use exactly these, no quotes, no cd.');
    answered('deleted worktree: follow-up, the note is not repeated', t, /./, 1);
    const [reads, shell] = ['Read', 'Bash'].map((tool) => toolResults(run, t.sessionId, tool));
    const refused = reads.length > 0 && reads.every((r) => /no longer exists/.test(r));
    report.check('deleted worktree: Read is refused, cat is not', refused && shell.some((r) => /disposable/.test(r)), `${reads.length} Read, ${shell.length} Bash`);

    await box.getByRole('button', { name: 'Follow up' }).click();
    await write('Write a story of about 1200 words about that animal, no tools. End with the line STORY-END.');
    await box.getByRole('button', { name: 'Stop' }).click({ timeout: 10_000 });
    await status('stopped').waitFor({ timeout: 15_000 });
    // The page shows "answering" before the server knows: wait for the server.
    const accepted = page.waitForResponse((r) => r.url().endsWith('/retry'), { timeout: 10_000 });
    await box.getByRole('button', { name: 'Retry' }).click();
    await accepted;
    answered('deleted worktree: Retry in the page', await settled(current, t.id), /STORY-END/, 1);
  };
  const onExpired = async () => {
    const t = await followUp(expired, before, 'Name the colour again, and any number you know from this conversation. No tools.');
    if (!answered('deleted worktree, expired turn: follow-up with the note once', t, /teal/i, 1)) return;
    report.check('deleted worktree, expired turn: the later turn is not known', !/7319/.test(last(t)));
  };
  const onOther = async () => {
    const t = await question(other, 'Which metal?');
    report.check('other deleted folder: clear message', t.status === 'error' && t.error.startsWith(GONE), t.error?.split(':')[0] ?? t.status);
  };
  const results = await Promise.allSettled([onCurrent(), onExpired(), onOther()]);
  for (const r of results) if (r.status === 'rejected') report.error('questions after the deletion', r.reason);
}

export async function codexCheck({ panel, report, run }) {
  const { first, question, followUp, answered } = helpers({ panel, report });
  const worktree = run.addWorktree('codex-worktree');
  const id = await run.codex({ cwd: worktree, prompt: say('CODEX the bird is plover.') });
  for (let i = 0; i < 20 && !(await first(id)); i++) await sleep(500);
  const arrived = Boolean(await first(id));
  if (!report.check('Codex: the turn reaches the panel', arrived, arrived ? '' : 'are the installed Codex hooks trusted in /hooks?')) return;
  answered('Codex: question answered', await question(id, 'Which bird? One word, no tools.'), /plover/i, 0);
  if (!(await deleteAll(run, [worktree], report))) return;
  const t = await question(id, 'Which bird was it? One word, no tools.');
  if (!answered('Codex, deleted worktree: question answered with the note', t, /plover/i, 1)) return;
  answered('Codex, deleted worktree: follow-up, the note is not repeated', await followUp(id, t, 'Repeat the bird in one word.'), /plover/i, 1);
}
