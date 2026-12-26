// Step 3, read-only part: the signed-in live panel after an update. Changes nothing and asks nothing.
// Usage: node live-check.mjs [--check <file.mjs> [--check-only]] [--browser msedge|chrome] [--names]
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { CHECK_ARGS, LIVE_HOME, LIVE_NAME, Report, checkoutOf, mainOf, openPanel, openSession, parseArgs, portOf, processOnPort, readSidebar, requireCheck, runFeatureCheck, runScript } from './panel.mjs';
import { checkGrouping, checkOpening, checkProblems } from './view-checks.mjs';

/** The commit of the panel's folder and when it was built there: together they show whether a change can be in the build. */
function buildOf(command) {
  const main = mainOf(command);
  if (!main) return 'unknown';
  const built = `built ${fs.statSync(main).mtime.toISOString()}`;
  try {
    const git = (...a) => execFileSync('git', ['-C', checkoutOf(main), ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const moved = Number(/\{(\d+)\}/.exec(git('reflog', '-1', '--date=unix', '--format=%gd'))?.[1]) * 1000;
    const old = moved > fs.statSync(main).mtimeMs ? ', BEFORE that commit was checked out: the build does not have it' : '';
    return `its folder is at commit ${git('rev-parse', '--short', 'HEAD')}${git('status', '--porcelain', '-uno') ? ' with local changes' : ''}, ${built}${old}`;
  } catch {
    return built;
  }
}

await runScript(async () => {
  const args = parseArgs({ ...CHECK_ARGS, browser: 'msedge', names: false });
  requireCheck(args);
  const checkOnly = args['check-only'];
  const report = new Report(LIVE_NAME);
  let panel;
  try {
    const running = processOnPort(portOf(LIVE_HOME));
    report.check('the panel is running', running !== null, running ? `PID ${running.pid}${args.names ? `, ${running.command}` : ''}` : '');
    if (running) report.info('build', buildOf(running.command));
    panel = await openPanel(LIVE_HOME, { browser: args.browser });
    const sidebar = checkOnly ? await readSidebar(panel.page) : await checkGrouping(panel, LIVE_HOME, report, args);
    if (!checkOnly) await checkOpening(panel, sidebar, report);
    await runFeatureCheck(args.check, { page: panel.page, panel, sidebar, report, readSidebar, openSession });
    checkProblems(panel, report);
    report.check('nothing was changed', panel.refused.length === 0, panel.refused.join(', '));
  } catch (e) {
    report.error('run finished', e);
  } finally {
    await panel?.close();
  }
  report.finish('new turns and answers (use real-sessions.mjs --live), Codex runs, the remote entry, Claude Desktop, long use.', { checkOnly });
});
