// Step 2: new behaviour with real, disposable Claude conversations through the real hooks, on a new trial panel.
// With --live, the same checks on the live panel, for step 3. Uses a small amount of the user's Claude quota.
//
// Usage: node real-sessions.mjs [--build <folder with dist/>] [--port 4399] [--only <check>,...] [--model haiku]
//                               [--check <file.mjs> [--check-only]] [--browser msedge|chrome] [--live]
//   Checks: turns, folders, expired, drawing, deleted, worktree; and codex, which runs only when named (--only codex).
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { CHECK_ARGS, LIVE_HOME, LIVE_NAME, REPO, Report, TrialPanel, checkoutOf, fail, mainOf, openPanel, openSession, parseArgs, portOf, preflight, processOnPort, readJson, readSidebar, requireCheck, runFeatureCheck, runScript, skipTour, sleep } from './panel.mjs';
import { codexCheck, deletedFolders } from './deleted-folder.mjs';
import { Run, cleanupPlan, needsRestart, printPlan, removeRun } from './runs.mjs';
import { checkProblems } from './view-checks.mjs';

let args;
let report;
let run;
let home;
let trial;

const ask = async (options) => run.claude({ model: args.model, hooksFrom: args.live ? undefined : args.build, ...options });
const say = (line) => `Reply with exactly this one line: ${line}`;
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

/** Opens the panel for one check; only this run's conversations can be asked about. */
async function withPanel(use) {
  const panel = await openPanel(home, { browser: args.browser, sessions: run.sessions });
  try {
    await use(panel);
    checkProblems(panel, report);
  } finally {
    await panel.close();
  }
}

const turn = (page, text) => page.locator('section[data-unit-id]', { hasText: text });
const projectOf = async (panel, id) => (await readSidebar(panel.page)).find((g) => g.sessions.includes(id))?.root ?? '';

async function question(page, scope, text) {
  await scope.locator('.composer textarea').fill(text);
  await page.keyboard.press('Control+Enter');
}

const checks = {
  /** A new conversation and its next turn show in the open page without a reload. */
  turns: () => withPanel(async (panel) => {
    const { page } = panel;
    let loads = 0;
    page.on('load', () => loads++);
    const id = randomUUID();
    await ask({ id, prompt: say('TURN-ONE ready.') });
    await page.locator(`.session-btn[title$="${id}"]`).waitFor({ timeout: 15_000 });
    report.check('new conversation is under its project', same(await projectOf(panel, id), run.repo));
    await openSession(page, id);
    await turn(page, 'TURN-ONE').waitFor();
    await ask({ resume: id, prompt: say('TURN-TWO ready.') });
    const second = turn(page, 'TURN-TWO');
    await second.waitFor({ timeout: 10_000 });
    const prompt = await second.locator('.turn-prompts').innerText();
    const reply = (await second.locator('.turn-reply').innerText()).trim();
    report.check('new turn shows without a reload, with its prompt and reply', loads === 0 && prompt.includes('exactly this one line') && reply === 'TURN-TWO ready.');
  }),

  /** A turn that ends in a folder outside git stays under the start project, and can be asked about. */
  folders: () => withPanel(async (panel) => {
    const { page } = panel;
    const id = randomUUID();
    const target = run.plain.replaceAll('\\', '/');
    await ask({
      id,
      prompt: `Use the Bash tool once to run exactly: cd "${target}" && pwd\nThen reply with exactly this one line: MOVED the animal is otter.`,
      args: ['--allowedTools', 'Bash', '--add-dir', run.plain],
    });
    await page.locator(`.session-btn[title$="${id}"]`).waitFor({ timeout: 15_000 });
    const [unit] = await panel.units(id);
    if (!same(unit.cwd, run.plain)) return void report.check('turn ended in another folder', false, 'Claude did not change folder; run again');
    report.check('a turn that ended outside git stays under its start project', same(await projectOf(panel, id), run.repo));
    await openSession(page, id);
    await page.locator('.turn-reply .block').first().hover();
    await page.locator('.ask-btn').first().click();
    await question(page, page, 'Which animal? One word, no tools.');
    await page.locator('.thread.status-awaiting, .thread.status-error').first().waitFor({ timeout: 90_000 });
    const [thread] = (await panel.units(id))[0].threads;
    report.check('a question on that reply is answered', thread.status === 'awaiting' && /otter/i.test(thread.messages.at(-1).content), thread.error ?? '');
  }),

  /** Threads of an expired turn go on in their own session; the reply itself is read-only. */
  expired: () => withPanel(async (panel) => {
    const { page } = panel;
    const id = randomUUID();
    await ask({ id, prompt: say('FIRST the colour is teal.') });
    await page.locator(`.session-btn[title$="${id}"]`).waitFor({ timeout: 15_000 });
    await openSession(page, id);
    const first = turn(page, 'FIRST the colour');
    await first.locator('.turn-reply .block').first().hover();
    await first.locator('.ask-btn').first().click();
    await question(page, first, 'Write a story of about 1200 words about that colour, no tools. End with the line STORY-END.');
    const thread = async () => (await panel.units(id))[0].threads[0];
    for (let i = 0; i < 80 && !(await thread())?.sessionId; i++) await sleep(250);
    await ask({ resume: id, prompt: say('SECOND the number is 7319.') });
    await first.locator('.turn-status', { hasText: 'Expired' }).waitFor({ timeout: 10_000 });
    const running = (await thread()).status === 'answering';
    await first.locator('.thread.status-awaiting').waitFor({ timeout: 120_000 });
    const text = (await thread()).messages.at(-1).content;
    if (running) report.check('an answer that was running when its turn expired completes', text.includes('STORY-END'));
    else report.info('an answer running at expiry', 'not shown: it was done before the turn expired');

    await first.getByRole('button', { name: 'Follow up' }).click();
    await question(page, first, 'Name only the colour, and say whether you know a number from this conversation (yes or no). No tools.');
    await first.locator('.thread.status-answering').waitFor({ timeout: 10_000 });
    await first.locator('.thread.status-awaiting').waitFor({ timeout: 90_000 });
    const followUp = (await thread()).messages.at(-1).content;
    report.check('a follow-up on an expired turn is answered without the later turn', /teal/i.test(followUp) && !/7319/.test(followUp));

    await first.getByRole('button', { name: 'Follow up' }).click();
    await question(page, first, 'Write another story of about 1200 words, no tools.');
    await first.getByRole('button', { name: 'Stop' }).click({ timeout: 10_000 });
    await first.locator('.thread.status-stopped').waitFor({ timeout: 15_000 });
    report.check('Stop works on an expired turn, and offers Retry', (await first.getByRole('button', { name: 'Retry' }).count()) === 1);

    const [unit] = await panel.units(id);
    const block = unit.reply.blocks[0];
    const anchor = { sourceId: unit.reply.id, blockId: block.id, quote: block.text, headingPath: block.headingPath, startLine: block.startLine, endLine: block.endLine };
    const answers = [
      await panel.send('POST', `/api/units/${unit.id}/threads`, { anchor, question: 'x' }),
      await panel.send('POST', `/api/units/${unit.id}/files`, { path: 'note.txt' }),
      await panel.send('DELETE', `/api/threads/${unit.threads[0].id}`),
    ];
    const askOnReply = await first.locator('.turn-reply .ask-btn:not(.thread .ask-btn)').count();
    report.check('the expired reply is read-only in page and API', askOnReply === 0 && answers.every((s) => s === 409), answers);
  }),

  /** The prompt hook's drawing rules, read from what it really added to the transcript. */
  drawing: async () => {
    if (readJson(path.join(home, 'config.json'), {}).drawingHints !== 'skip-claude-desktop') {
      return report.info('drawing rules', 'not tried: drawingHints is not "skip-claude-desktop" on this panel');
    }
    const added = async (env) => {
      const id = randomUUID();
      await ask({ id, env, prompt: 'Draw a tiny diagram of A to B in one line of text.' });
      const text = run.transcript(id);
      if (!text) throw new Error('no transcript of the drawing session');
      return text.split('\n').some((l) => l.includes('hook_additional_context') && l.includes('Agent Console: the user reads your replies'));
    };
    const [plain, orca] = await Promise.all([added({}), added({ CLAUDE_CODE_ENTRYPOINT: 'orca' })]);
    report.check('a plain CLI session gets the drawing rules', plain);
    report.check('a session marked as opened by Orca gets none (its variable is set here, Orca did not open it)', !orca);
  },

  /**
   * Questions on conversations whose folder was deleted. Without the user's plugins, also on the live panel: one that
   * writes into the folder when a conversation ends creates it again, and the panel then rightly takes it as existing.
   */
  deleted: () => withPanel((panel) => {
    const live = args.live && processOnPort(portOf(home));
    const askBare = (options) => ask({ ...options, hooksFrom: live ? checkoutOf(mainOf(live.command)) : args.build });
    return deletedFolders({ panel, report, run, ask: askBare });
  }),

  /** The same on a Codex conversation. Not by default: it needs Codex, and hooks the user trusted. */
  codex: () => withPanel((panel) => codexCheck({ panel, report, run })),

  /** A deleted worktree's conversation stays under its repository after a restart. Restarts the trial panel, so it runs last. */
  worktree: async () => {
    if (args.live) return report.info('deleted worktree', 'not tried on the live panel: it needs a restart');
    const id = randomUUID();
    await ask({ id, cwd: run.worktree, prompt: say('WORKTREE ready.') });
    run.git('worktree', 'remove', '--force', run.worktree);
    await trial.restart();
    await withPanel(async (panel) => {
      report.check('after deleting a worktree and a restart, its conversation is under the repository', same(await projectOf(panel, id), run.repo));
      await openSession(panel.page, id);
      await turn(panel.page, 'WORKTREE ready').waitFor();
    });
  },
};

const attempt = async (name) => {
  try {
    await checks[name]();
  } catch (e) {
    report.error(`${name} finished`, e);
  }
};

await runScript(async () => {
  args = parseArgs({ build: REPO, port: '4399', only: '', ...CHECK_ARGS, model: 'haiku', browser: 'msedge', live: false });
  requireCheck(args);
  const checkOnly = args['check-only'];
  if (checkOnly && args.only) fail('Pass --only or --check-only, not both.');
  const only = checkOnly ? [] : args.only ? args.only.split(',') : Object.keys(checks).filter((n) => n !== 'codex');
  const unknown = only.filter((n) => !checks[n]);
  if (unknown.length) fail(`Unknown check: ${unknown.join(', ')}. Checks: ${Object.keys(checks).join(', ')}`);
  if (!args.live) await preflight(args);
  report = new Report(args.live ? `${LIVE_NAME}, disposable sessions` : 'trial panel, disposable sessions');
  run = new Run(args.live ? 'live' : 'trial');
  home = args.live ? LIVE_HOME : run.home;
  try {
    run.createFolders();
    if (!args.live) {
      fs.mkdirSync(run.home);
      fs.writeFileSync(path.join(run.home, 'config.json'), JSON.stringify({ port: Number(args.port), drawingHints: 'skip-claude-desktop' }));
      // "Last seen now": the start-up recovery then looks back five minutes only, not 30 days. Conversations the user has
      // had in that time still show up; the browser lets nobody ask in them.
      const now = new Date().toISOString();
      fs.writeFileSync(path.join(run.home, 'reconcile.json'), JSON.stringify({ version: 3, lastSeenAt: now, checkedUntil: now, retry: [] }));
      trial = new TrialPanel({ build: args.build, home: run.home, agents: true });
      await skipTour(run.home, args.build);
      await trial.start();
    }
    // These start many conversations or restart the panel, so not next to the others.
    const alone = ['deleted', 'codex', 'worktree'].filter((n) => only.includes(n));
    await Promise.all(only.filter((n) => !alone.includes(n)).map(attempt));
    for (const name of alone) await attempt(name);
    if (args.check) await withPanel((panel) => runFeatureCheck(args.check, { page: panel.page, panel, report, run, ask, readSidebar, openSession }));
    else await runFeatureCheck('', { report });
  } catch (e) {
    report.error('run finished', e);
  } finally {
    await run.finished();
    await trial?.stop();
    const plan = cleanupPlan(run.name);
    if (args.live && needsRestart(plan)) {
      printPlan(plan);
      console.log(`Not removed yet: a running panel would keep showing them as empty conversations.\nWhen all live runs are done, remove them with one restart: node restart-panel.mjs --clean all`);
    } else {
      report.check('everything this run created is deleted', await removeRun(run.name));
    }
  }
  report.finish(`existing conversations, ${only.includes('codex') ? '' : 'Codex, '}the remote entry, Claude Desktop, long use, many active sessions${args.live ? '' : ', the hooks as installed in the user settings'}.`, { checkOnly });
});
