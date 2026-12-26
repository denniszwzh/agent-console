---
name: verify-panel
description: Verify a change to Agent Console in a real, signed-in browser - on a copy of the user's conversations, with real disposable Claude sessions, and on the live panel after an update. Use before calling a panel, hook, thread, grouping, recovery or storage change done, when asked whether a PR works in the real panel, and to restart the live panel safely from an agent session.
---

# Verify a panel change

Unit tests do not show what the user will see. Verification must fully exercise **the feature that was built**, in three
steps. A trial panel that passes is not a finished verification: when its data cannot faithfully show the feature, go on
to the live panel.

| Step | Where | Shows | Command (from the repository root) |
| --- | --- | --- | --- |
| 1. Data copy | Trial panel, port 4398 | The effect on existing data: grouping, order, display, old formats, restart, deleted and damaged files | `node .claude/skills/verify-panel/scripts/data-copy.mjs` |
| 2. Disposable sessions | New trial panel, port 4399 | New behaviour with real Claude sessions and the build's real hooks | `node .claude/skills/verify-panel/scripts/real-sessions.mjs` |
| 3. Live panel | The user's panel, after the update | The changed feature where the user will use it | `node .claude/skills/verify-panel/scripts/live-check.mjs`, then `real-sessions.mjs --live` |

Every result line names the place it was measured. Keep that in your report: never present a trial result as a live one.
Exit code 0 means all checks passed, 1 a failed check, 2 a usage problem.

## Prepare

- `npm run build` in the version to test. Steps 1 and 2 test this repository, or another checkout with `--build <folder>`.
- `npm install --no-save playwright-core` once per checkout. The browser is the installed Edge; `--browser chrome` for Chrome.
- Step 2 and `--live` use a little of the user's Claude quota (about ten short turns on `--model haiku`): ask first,
  unless the user already agreed to it for this work.
- To let the user try a change on made-up data, use the demo panel instead:
  [docs/dev/feature-flow.md](../../../docs/dev/feature-flow.md), "Trial panel".

## Test the feature itself

The scripts only bring general checks. For each change, write down what the user should now see, then cover it:

1. Pick the general checks that touch it (`real-sessions.mjs --only turns,folders,expired,drawing,worktree`).
2. Write a check for the rest, in a temporary folder, and pass it with `--check <file.mjs>` to every step that can show it:

   ```js
   export default async function ({ page, panel, sidebar, report, readSidebar, openSession, run, ask }) {
     // page: Playwright page, signed in. panel.get('/api/...'), panel.units(sessionId): the API.
     // sidebar: [{ name, root, sessions: [id] }] (steps 1 and 3). run, ask: disposable sessions (step 2 and --live):
     //   await ask({ id: randomUUID(), prompt: '...', cwd: run.repo })
     report.check('the badge shows the number of turns', (await page.locator('.badge').count()) > 0);
   }
   ```

3. Make sure the check can fail: run it with `--build` on a checkout from before the change.
4. The first-run tour is switched off in all steps. A change to the tour needs a trial panel with a new data folder.
5. For something visual, look at it: `page.screenshot(...)`, then open the picture, in the light and the dark theme.

If a check fails, report how to reproduce it and the likely cause. A failure that also happens before the change is
reported as an older problem, not hidden.

## What each step cannot show

A change in one of these areas needs its own real test. Say so in the report when it did not get one.

| Area | Why the scripts do not show it | What to do |
| --- | --- | --- |
| Codex | Only Claude sessions are started; Codex runs only hooks trusted by the user in `/hooks` | A real Codex turn on the live panel, after the user trusted the hooks |
| Remote entry (4318) | The copy leaves out passwords, certificates and addresses | [docs/remote-access.md](../../../docs/remote-access.md); the user types the password |
| Claude Desktop, Orca | Step 2 only sets Orca's variable | A real session opened by that app |
| Long use, many active sessions | The runs last about a minute | Watch the live panel over time, or run several sessions at once |
| Installed hooks | Step 2 uses the hooks of the build, not those in the user's settings | `real-sessions.mjs --live` |

## Rules

- **Never ask a question in a copied conversation.** Copied conversations point to the user's real project folders, so a
  question would run an agent there. The scripts refuse it twice: the browser blocks every change to a conversation that
  is not the run's own, and the server of step 1 finds no `claude` or `codex` command. Do not work around either.
- Browsing the copy writes nothing outside it: everything the server saves goes to its data folder. It does read
  outside it: transcripts, and the files and pictures replies link to.
- Never print the token, or put it in a command, a file or a screenshot. `openPanel()` reads it from its file and signs
  in before any page exists.
- On the live panel, change only the run's own conversations. Do not change settings: `openPanel()` answers the page's
  settings changes itself.
- Results, `--names` output and screenshots of **every** step can hold the user's own data. Never put them in a commit,
  issue or pull request. Step 2 too: its panel also shows conversations the user had in the last minutes, this session
  included.
- The write lock covers the pages of a check. Do not go around it with `page.context().request`; use `panel.send()`.

## Step 3 in detail

1. The user agreed to the update and to the restart for this change; without that, stop after step 2 and say that the live
   panel was not checked. The hooks and the panel run from the `dist/` of the installed checkout, so the change must be in
   that checkout first, normally by its merge. Then:

   ```bash
   node .claude/skills/verify-panel/scripts/restart-panel.mjs --rebuild           # checks only
   node .claude/skills/verify-panel/scripts/restart-panel.mjs --rebuild --apply
   ```

   It checks, builds and restarts in this order. Do not build there by hand before: the running panel would serve the new
   page and hooks with the old server, and the previous build would be gone. It takes one to two minutes: run it in the
   background or with a timeout of ten minutes, so that it is not cut off half way. If it was, run it again: it still has
   the previous build. If the panel is already stopped then, copy `dist-before-rebuild` from the data folder over the
   checkout's `dist/` and use `--start-only --build <checkout> --apply`.
   It refuses while another conversation or a thread is being answered, or a draft is unsent. Wait then. A conversation
   whose terminal was closed counts as responding for up to an hour; if you are sure, pass `--ignore <session id>`.
2. `live-check.mjs --check <file>`: read-only. It prints the commit of
   the panel's folder and the build time: make sure the change is in that commit and was built after it.
3. `real-sessions.mjs --live --check <file>`: the changed behaviour, with disposable sessions only.
4. Run the `restart-panel.mjs --clean <run>` command it prints, with `--apply`. The panel keeps conversations in memory, so
   deleting their files while it runs would leave empty ones in the sidebar.

If the new build does not start, the script puts the previous build back and starts it, and says so. Only when that fails
too it says `THE PANEL IS DOWN`: tell the user at once.

### Why not `Start-Process`

On Windows everything an agent session starts ends with that session, also `Start-Process` and detached processes: the
panel would go down later, when nobody is looking. `restart-panel.mjs` lets WMI create the process, outside the session and
without its `ORCA*` and `CLAUDE*` variables. On Linux it uses the systemd service when that runs the panel, otherwise a
detached process (neither tried yet). The output goes to `panel.log` in the data folder. To start a panel that is not
running: `--start-only --build <folder> --apply`.

## Clean up

Each script lists what it created and then removes it: its folder in the temp folder, the transcripts of sessions started
in there, and on the live panel the turns of the conversations it started. After an interrupted run, `cleanup.mjs` lists
what is left and `cleanup.mjs --apply` removes it. An interrupted step 1 leaves a copy of the user's conversations behind,
so always check. If its trial panel still runs (port 4398 or 4399), stop that process first.

## Report

For each PR or change: ready or not; a table with each check, its place (data copy, disposable sessions on the trial
panel, live panel), the result and the evidence; what was not verified; bugs with steps; and what was left behind.
