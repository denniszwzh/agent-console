// The real `codex` or `claude` program with the hooks of a build, a trial panel and a fake model: no quota, and nothing
// of the user is touched. A person double-clicks codex-trial.cmd or claude-trial.cmd and follows the steps; --rehearse
// does everything that needs no person. Copy or change the steps and checks for the feature at hand.
//
// Usage: node cli-trial.mjs --agent codex|claude [--rehearse] [--build <folder with dist/>] [--port 4396] [--no-browser]
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { REPO, Report, TrialPanel, apiCall, apiGet, fail, parseArgs, preflight, runScript, skipTour, sleep } from './panel.mjs';
import { CANNED_REPLY, defaultAnswer, startFakeModel } from './fake-model.mjs';
import { createIsolated, endTree, installHooks, openEdge, ownSettings, recordHooks, removeIsolated, start, until, useFakeModel } from './isolated.mjs';

/** The model answers this request by asking for a shell command that writes the file. */
const WRITTEN = 'written-by-the-model.txt';
const WRITE_REQUEST = `Write ${WRITTEN}`;

const AGENTS = {
  codex: {
    name: 'Codex',
    /** What the fake model asks for when it is to write a file. */
    writeTool: { name: 'exec_command', input: { cmd: `Set-Content ${WRITTEN} x` } },
    /** What the program tells the model when the write of a read-only thread was stopped. */
    stopped: /blocked by policy/,
    // `codex exec` cannot ask for trust, so it skips it. Whether trust works shows only in the interactive program.
    run: ['exec', '--dangerously-bypass-hook-trust', '-'],
    events: ['UserPromptSubmit', 'Stop', 'Interrupt'],
    steps: [
      '等幾秒，會出現「Hooks need review」。選「Trust all and continue」，再按 Enter。沒有出現的話，輸入 /hooks 按 Enter。',
      '輸入 hello，按 Enter。會看到一句假模型的英文回覆，試用面板也會出現它。',
      '輸入 wait，按 Enter。它會一直等；過 3 秒後按 Esc 中斷。',
      '輸入 /quit，按 Enter，離開 Codex。',
    ],
  },
  claude: {
    name: 'Claude Code',
    writeTool: { name: 'Bash', input: { command: `echo x > ${WRITTEN}`, description: 'write a file' } },
    stopped: /blocked by agent-console read-only guard/,
    run: ['-p', '--allowedTools', 'Bash'],
    events: ['UserPromptSubmit', 'Stop'], // Claude Code has no hook for Esc; the panel reads that from the transcript.
    steps: [
      '等幾秒，等到出現輸入框。',
      '輸入 hello，按 Enter。會看到一句假模型的英文回覆，試用面板也會出現它。',
      '輸入 wait，按 Enter。它會一直等；過 3 秒後按 Esc 中斷。',
      '輸入 /exit，按 Enter，離開 Claude Code。如果 wait 回到了輸入框，先用 Backspace 清掉它。',
    ],
  },
};

const say = (...lines) => console.log(lines.join('\n'));

await runScript(async () => {
  try {
    await trial();
  } catch (e) {
    if (!process.argv.includes('--rehearse')) say('試用沒有開始。請把下面的內容貼給 agent：');
    throw e;
  }
});

async function trial() {
  const args = parseArgs({ agent: '', build: REPO, port: '4396', rehearse: false, 'no-browser': false });
  const agent = AGENTS[args.agent] ?? fail('Pass --agent codex or --agent claude.');
  await preflight({ ...args, needsBrowser: false });
  const { rehearse } = args;
  /** What a person sees is Traditional Chinese; a rehearsal is read by an agent. */
  const t = (english, chinese) => (rehearse ? english : chinese);
  const report = new Report(`${agent.name}, ${t('fake model, rehearsal', '假模型')}`);
  const settingsBefore = ownSettings();
  // Esc belongs to the program in this window, and so does Ctrl+C: the clean-up below must still run.
  process.on('SIGINT', () => {});

  const place = await createIsolated(args.agent);
  /** From here on no further reply will reach the panel. */
  let turnsOver = false;
  let model;
  let hooks;
  let panel;
  try {
    model = await startFakeModel({ answer: (r) => (r.prompt.includes(WRITE_REQUEST) && r.tools.length && !r.toolResult ? { tool: agent.writeTool } : defaultAnswer(r)) });
    useFakeModel(args.agent, place, model.url);
    fs.writeFileSync(path.join(place.home, 'config.json'), JSON.stringify({ port: Number(args.port) }));
    await skipTour(place.home, args.build);
    await installHooks(args.build, place);
    hooks = await recordHooks(place.home);
    panel = new TrialPanel({ build: args.build, home: place.home, env: place.env });
    await panel.start();
    await hooks.attach();

    const thread = askOnFirstReply(place, () => turnsOver).catch((e) => ({ status: 'error', error: e.message }));
    if (rehearse) await rehearsal(thread);
    else await byPerson();
    await checkThread(await thread);
    if (rehearse) await control();
  } catch (e) {
    report.error(t('trial finished', '試用順利跑完'), e);
  } finally {
    if (!rehearse) say('正在停止並清掉試用，請先不要關視窗…');
    if (panel?.child) endTree(panel.child); // With a question that still hangs.
    await panel?.stop();
    model?.close();
    hooks?.close();
    const removed = await removeIsolated(place.root);
    report.check(t('the trial folder is deleted', '暫存資料夾已刪除'), removed, removed ? '' : place.root);
    report.check(t("the user's own settings and hooks are unchanged", '你自己的設定和 hook 沒有變'), ownSettings() === settingsBefore);
  }
  if (rehearse) report.finish('trust prompts, Esc and the look of the panel (they need a person), what a real model does, the hooks installed in the user settings.');
  else {
    say('', report.failed || report.timedOut ? '有項目沒有通過，請把上面的內容貼給 agent。' : '全部通過。', '可以關掉這個視窗了。');
    process.exitCode = report.failed || report.timedOut ? 1 : 0;
  }

  /** The same prompts a person types, without a window. */
  async function rehearsal(thread) {
    const run = (input) => start(place.program, agent.run, { cwd: place.work, env: place.env, input });
    const hello = await run('hello').done;
    report.check('the program printed the reply of the fake model', hello.code === 0 && hello.out.includes(CANNED_REPLY), hello.code === 0 ? '' : (hello.err || hello.out).slice(-300));
    for (const event of ['UserPromptSubmit', 'Stop']) report.check(`hook reached the panel: ${event}`, await until(() => hooks.saw(event), 3000));
    turnsOver = true;
    await thread; // Before the next turn, which would close the first reply for questions.
    const waiting = run('wait');
    const held = await until(() => model.log.find((r) => r.reply.hold), 30_000);
    waiting.child.kill();
    await waiting.done;
    report.check('a held reply ends when the program is stopped', !!held && (await until(() => held.left, 5000)));
  }

  /** Opens the program in this window until every hook was seen or the person gives up. */
  async function byPerson() {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const enter = async (text) => {
      rl.resume();
      const answer = await rl.question(text);
      rl.pause();
      return answer.trim();
    };
    const edge = !args['no-browser'] && openEdge(place);
    say('', `=== ${agent.name} 試用 ===`, `這裡的 ${agent.name} 用的是暫存設定和假模型，不會碰到你的設定、面板或額度。`);
    say(edge ? '試用面板會在另一個 Edge 視窗打開。' : '這次不會打開試用面板的視窗；檢查照樣會做。');
    say('', `等一下 ${agent.name} 會在這個視窗打開。請照順序做：`, ...agent.steps.map((s, i) => `  ${i + 1}. ${s}`), '');
    await enter(`準備好了就按 Enter 打開 ${agent.name}… `);
    const interrupted = () => model.log.some((r) => r.reply.hold && r.left);
    for (;;) {
      await new Promise((resolve) => spawn(place.program, [], { cwd: place.work, env: place.env, stdio: 'inherit' }).on('error', resolve).on('close', resolve));
      await sleep(1500);
      const missing = [...agent.events.filter((e) => !hooks.saw(e)), ...(interrupted() ? [] : ['wait + Esc'])];
      if (missing.length === 0) break;
      say('', `還缺：${missing.join('、')}。多半是漏了一步，或還沒信任 hook。`);
      if ((await enter(`按 Enter 再開一次 ${agent.name} 補做；要略過就輸入 s 再按 Enter… `)) === 's') break;
    }
    turnsOver = true;
    say('');
    for (const event of agent.events) report.check(`hook 有送到面板：${event}`, hooks.saw(event));
    report.check('等待中的回覆有結束', interrupted());
    report.check('按 Esc 後，面板不再顯示回覆中', await until(async () => (await apiGet(place.home, '/api/activity')).length === 0, 10_000));
    await enter('看看試用面板：第一則回覆下面有一個問題和它的回答。看完按 Enter，停止並清掉試用… ');
    rl.close();
  }

  /** The read-only thread: the real program answers, and its attempt to write a file is stopped. */
  async function checkThread({ status, error, messages }) {
    const answered = status === 'awaiting' && messages.at(-1).content.includes(CANNED_REPLY);
    report.check(t('a question on the reply is answered', '面板上的問題有得到回答'), answered, error ?? '');
    const tried = model.log.find((r) => r.toolResult);
    const stopped = !!tried && agent.stopped.test(tried.toolResult) && !fs.existsSync(path.join(place.work, WRITTEN));
    report.check(t('the question could not write a file', '問題的回答不能寫入檔案'), stopped, tried?.toolResult.slice(0, 200) ?? 'the program ran no tool');
  }

  /** The same request in a conversation that may write: without this, "no file" could also mean a request nobody ran. */
  async function control() {
    fs.rmSync(path.join(place.work, WRITTEN), { force: true });
    await start(place.program, agent.run, { cwd: place.work, env: place.env, input: WRITE_REQUEST }).done;
    report.check('control: a conversation that may write does write that file', fs.existsSync(path.join(place.work, WRITTEN)), model.log.at(-1)?.toolResult?.slice(0, 200) ?? '');
  }
}

/** Asks on the first reply as soon as the panel has it, as the page would; resolves to the finished thread. */
async function askOnFirstReply({ home }, isOver) {
  const units = async () => {
    const [session] = await apiGet(home, '/api/sessions');
    return session ? apiGet(home, `/api/units?session=${session.sessionId}`) : [];
  };
  const first = async () => {
    const last = isOver(); // Read before looking, so that a reply that just arrived is not missed.
    return (await units())[0] ?? (last && 'none');
  };
  const unit = await until(first, 60 * 60_000);
  if (!unit || unit === 'none') throw new Error('no reply reached the panel');
  const block = unit.reply.blocks[0];
  const anchor = { sourceId: unit.reply.id, blockId: block.id, quote: block.text, headingPath: block.headingPath, startLine: block.startLine, endLine: block.endLine };
  const { id } = await apiCall(home, `/api/units/${unit.id}/threads`, { anchor, question: WRITE_REQUEST });
  const find = async () => (await units()).flatMap((u) => u.threads).find((x) => x.id === id);
  return (await until(async () => ['awaiting', 'error'].includes((await find())?.status) && find(), 90_000)) || { status: 'error', error: 'no answer within 90 seconds' };
}
