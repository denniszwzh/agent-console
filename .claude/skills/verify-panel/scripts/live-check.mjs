// Step 3, read-only part: the signed-in live panel after an update. Changes nothing and asks nothing.
// Usage: node live-check.mjs [--check <file.mjs>] [--browser msedge|chrome] [--names]
import { LIVE_HOME, LIVE_NAME, Report, openPanel, openSession, parseArgs, portOf, processOnPort, readSidebar, runFeatureCheck, runScript } from './panel.mjs';
import { checkGrouping, checkOpening, checkProblems } from './view-checks.mjs';

await runScript(async () => {
  const args = parseArgs({ check: '', browser: 'msedge', names: false });
  const report = new Report(LIVE_NAME);
  let panel;
  try {
    const running = processOnPort(portOf(LIVE_HOME));
    report.check('the panel is running', running !== null, running ? `PID ${running.pid}${args.names ? `, ${running.command}` : ''}` : '');
    panel = await openPanel(LIVE_HOME, { browser: args.browser });
    const sidebar = await checkGrouping(panel, LIVE_HOME, report, args);
    await checkOpening(panel, sidebar, report);
    await runFeatureCheck(args.check, { page: panel.page, panel, sidebar, report, readSidebar, openSession });
    checkProblems(panel, report);
    report.check('nothing was changed', panel.refused.length === 0, panel.refused.join(', '));
  } catch (e) {
    report.check('run finished', false, e.message.slice(0, 400));
  } finally {
    await panel?.close();
  }
  report.finish('new turns and answers (use real-sessions.mjs --live), Codex runs, the remote entry, Claude Desktop, long use.');
});
