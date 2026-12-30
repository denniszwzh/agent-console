---
name: verify-panel
description: Verify a change to Agent Console in a real, signed-in browser - on a copy of the user's conversations, with real disposable Claude sessions, and on the live panel after an update. Use before calling a panel, hook, thread, grouping, recovery or storage change done, when asked whether a PR works in the real panel, to try hooks, trust prompts, Esc or the read-only guard with the real codex or claude program without using quota, and to restart the live panel safely from an agent session.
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

For hooks, trust, Esc, the guard or anything else about how the `codex` and `claude` programs behave, there is also the
[fake-model trial](#fake-model-trial): the real programs, no quota. Run it before a step that costs quota.

Every result line names the place it was measured. Keep that in your report: never present a trial result as a live one.
Exit code 0 means all checks passed, 1 a failed check, 2 a usage problem, 3 that a check only timed out.

**One at a time.** Run no step next to another one, the test suite, a build, `restart-panel.mjs`, or a step of another
session: they slow each other down until checks time out (`TIME`). That is no result: run it again alone, and treat a second timeout as
a failure. Only the comparison of two versions below may run in parallel, when nothing else does.

## Prepare

- `npm run build` in the version to test. Steps 1 and 2 test this repository, or another checkout with `--build <folder>`.
- `npm install --no-save playwright-core` once per checkout. The browser is the installed Edge; `--browser chrome` for Chrome.
- The fake-model trial uses no quota, because its home folders have no sign-in. So it needs no consent, also where
  `feature-flow.md` says to ask before a test with the real CLI. Step 2 and `--live` use a little of the user's Claude quota (about 25 turns on `--model haiku`, a few of them long): ask first,
  unless the user already agreed to it for this work.
- To let the user try a change on made-up data, use the demo panel instead:
  [docs/dev/feature-flow.md](../../../docs/dev/feature-flow.md), "Trial panel".

## Test the feature itself

The scripts only bring general checks. For each change, write down what the user should now see, then cover it:

1. Pick the general checks that touch it (`real-sessions.mjs --only turns,folders,expired,drawing,deleted,worktree`).
   `deleted` asks on conversations whose folder is gone. `codex` does so on a real Codex conversation; it runs only when
   named, uses the user's Codex quota and needs the installed hooks, trusted in `/hooks`. The fake-model trial runs Codex
   with the hooks of the build and without quota.
2. Write a check for the rest, in a temporary folder, and pass it with `--check <file.mjs>` to every step that can show it:

   ```js
   export default async function ({ page, panel, sidebar, report, readSidebar, openSession, run, ask }) {
     // page: Playwright page, signed in. panel.get('/api/...'), panel.units(sessionId): the API.
     // sidebar: [{ name, root, sessions: [id] }] (steps 1 and 3). run, ask: disposable sessions (step 2 and --live):
     //   await ask({ id: randomUUID(), prompt: '...', cwd: run.repo })
     report.check('the badge shows the number of turns', (await page.locator('.badge').count()) > 0);
   }
   ```

   While developing it, add `--check-only` to skip the general checks. The final verification needs both.
3. Make sure the check can fail: run it on the version from before the change, which must fail
   (or time out at the step that needs the change, also when run alone).

   ```bash
   git worktree add --detach ../before "$(git merge-base origin/main HEAD)"
   (cd ../before && npm ci)      # also builds
   node .claude/skills/verify-panel/scripts/real-sessions.mjs --build ../before --port 4497 --check <file.mjs> --check-only
   git worktree remove --force ../before      # afterwards
   ```

   Its own `--port` lets it run at the same time as the new version. The hooks come from that build too, except for Codex.
4. The first-run tour is switched off in all steps. A change to the tour needs a trial panel with a new data folder.
5. For something visual, look at it: `page.screenshot(...)`, then open the picture, in the light and the dark theme.

A check that deletes a folder uses `run.deleteFolder()`, which waits until Windows lets go of it, and passes `hooksFrom` to
`ask` on the live panel: a user's plugin can write into the folder when a conversation ends and so create it again.
`scripts/deleted-folder.mjs` is an example.

If a check fails, report how to reproduce it and the likely cause. A failure that also happens before the change is
reported as an older problem, not hidden.

## Fake-model trial

The installed `codex` or `claude` runs against a small local server that plays the model, in home folders of its own, with
the hooks of the build and a trial panel. Hooks, trust prompts, Esc, the guard and the panel are real; only the answer is
canned. Windows only so far.

| Use it for | Use the steps with a real model for |
| --- | --- |
| Whether a hook runs, what it sends, what happens on Esc or a refused tool | What a real model does with a prompt or with the drawing rules |
| Codex with the hooks of the build, before anyone installs them | The hooks as installed in the user's settings, their plugins and sign-in (`--live`) |
| A cheap repeat after each fix | Prompt cache, speed, real tool choices |

```bash
node .claude/skills/verify-panel/scripts/cli-trial.mjs --agent codex --rehearse     # and --agent claude; under a minute each
```

`--rehearse` does everything that needs no person. It never shows a trust prompt or an `Interrupt` hook: it ends the program
instead of pressing Esc. For a change to those, ask the user to double-click `scripts/codex-trial.cmd` or
`scripts/claude-trial.cmd` and follow the steps in the window. Rehearse first, and give them the full path. The trial finds
`codex.exe` and `claude.exe` on PATH, not the `.cmd` of an npm install.

As it is, the trial shows that hooks, a question and the guard work at all, which the version before your change also does.
To test the change itself (there is no `--check`):

1. Copy `cli-trial.mjs` and the `.cmd` next to the originals, uncommitted. In the copies change the file name in the `.cmd`,
   the steps, the `answer` of the fake model and the checks. `fake-model.mjs` and `isolated.mjs` stay as they are. Text in
   the window is in the user's language. `hooks.events` has what each hook sent, `model.log` what the program sent to the
   model. Delete the copies before you commit.
2. Show that it can fail: the same run with `--build ../before --port 4496` (see "Test the feature itself") must fail at the
   check for the change, and only there. Run the two one after the other: they share the trial folder. For "nothing was written" and the like also keep a control in which it is written.
3. Try changed steps yourself before you hand them over: start `conhost.exe --headless -- cmd.exe /c <the .cmd> --no-browser`
   from a script, wait for the text on its stdout and write the keys to its stdin (Enter is `\r`, Esc is `\x1b`; leave a
   second between text and Enter). In the report, say who pressed the keys.

What goes wrong when you build such a trial yourself or change `isolated.mjs`:

- **Environment**: build it from empty. A copy of the current one, also with some variables removed, hides problems: agent
  shells have `NoDefaultCurrentDirectoryInExePath` set, which other terminals do not.
- **Codex home**: short and outside TEMP; the socket of its background server has a length limit.
- **Codex trust**: `codex exec` runs untrusted hooks only with `--dangerously-bypass-hook-trust`, so it proves nothing about
  trust. Only the interactive program does. Use that option in a trial folder only.
- **Codex background server**: it outlives the window. End only the one whose program lies in the trial folder; the user's
  own looks the same otherwise.
- **PowerShell profile**: Windows does not look for it in the environment, so a shell started by Codex would run the user's,
  which is also slow. `allow_login_shell = false` in the trial's `config.toml` prevents that.
- **Browser**: Edge with a profile of its own. Cookies ignore the port, so a trial on 127.0.0.1 in the user's browser
  replaces the sign-in of their panel.
- **Copied programs**: a fresh copy of `node.exe` can be locked for some seconds by the virus scanner; try a rename or
  delete again instead of failing.

## What each step cannot show

A change in one of these areas needs its own real test. Say so in the report when it did not get one.

| Area | Why the scripts do not show it | What to do |
| --- | --- | --- |
| Codex | Steps 1 to 3 do not start it by default, and `--only codex` uses the installed hooks, not those of the build | The fake-model trial for the hooks of the build; `real-sessions.mjs --live --only codex` for the installed ones, after the user trusted changed hooks |
| Remote entry (4318) | The copy leaves out passwords, certificates and addresses | [docs/remote-access.md](../../../docs/remote-access.md); the user types the password |
| Claude Desktop, Orca | Step 2 only sets Orca's variable | A real session opened by that app |
| Long use, many active sessions | The runs last about a minute | Watch the live panel over time, or run several sessions at once |
| Real model | The fake-model trial has canned answers | Step 2, or `--only codex` |
| Installed hooks | Step 2 and the fake-model trial use the hooks of the build, not those in the user's settings | `real-sessions.mjs --live` |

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

   It checks, backs the data up, builds and restarts in this order. Do not build there by hand before: the running panel
   would serve the new page and hooks with the old server, and the previous build would be gone. It takes one to two
   minutes: run it in the background or with a timeout of ten minutes, so that it is not cut off half way. If it was, run
   it again: it still has the previous build. If the panel is already stopped then, copy `dist-before-rebuild` from the
   data folder over the checkout's `dist/` and use `--start-only --build <checkout> --apply`.
2. `live-check.mjs --check <file>`: read-only. It prints the commit of
   the panel's folder and the build time: make sure the change is in that commit and was built after it.
3. `real-sessions.mjs --live --check <file>`: the changed behaviour, with disposable sessions only.
4. When **all** live runs are done, remove them together: `restart-panel.mjs --clean all --apply`. The panel keeps
   conversations in memory and has no way to delete one, so this takes one restart; do not do it after each run. If another
   update follows soon, add `--clean all` to its `--rebuild` instead.

If the new build does not start, the script puts the previous build back and starts it, and says so. Only when that fails
too it says `THE PANEL IS DOWN`: tell the user at once.

### When the panel is busy

`restart-panel.mjs` does not stop a panel in which something is being answered or a draft is unsent. It names the conversations it waits for, with how long
they have been going. `--wait 30` tries again for 30 minutes; run it in the background. If it is still busy then, stop and
tell the user which conversation it is and since when. They can let it finish, end it themselves, or have the update later;
do not stop it for them. Only a conversation whose terminal was closed is not really busy: it counts as responding for up
to an hour, and `--ignore <session id>` skips it when the user confirms that.

### Backups

`--rebuild` puts a backup next to the data folder (`<data folder>-backup-<time>`): conversations, settings and the worktree
list, without token, passwords, sign-ins and certificates. Files that did not change since the newest backup share its
space, so another one costs little, and each can be deleted on its own. A restart without `--rebuild` makes none.

A backup can go once the update after it was verified and the user has worked with it for a few days. The script lists the
older ones; deleting them is up to the user. To restore one, stop the panel, copy its files over the data folder and start
the panel with `--start-only`.

### Why not `Start-Process`

On Windows everything an agent session starts ends with that session, also `Start-Process` and detached processes: the
panel would go down later, when nobody is looking. `restart-panel.mjs` lets WMI create the process, outside the session and
without its `ORCA*` and `CLAUDE*` variables. On Linux it uses the systemd service when that runs the panel, otherwise a
detached process (neither tried yet). The output goes to `panel.log` in the data folder. To start a panel that is not
running: `--start-only --build <folder> --apply`.

## Clean up

Each script lists what it created and then removes it: its folder in the temp folder, the transcripts of sessions started
in there, Codex conversations it started, and on the live panel the turns of its conversations. After an interrupted run, `cleanup.mjs` lists
what is left and `cleanup.mjs --apply` removes it. An interrupted step 1 leaves a copy of the user's conversations behind,
so always check. If its trial panel still runs (port 4398 or 4399), stop that process first. It also covers the folder of a
fake-model trial whose window was closed half way (`ac-trial-codex` or `ac-trial-claude` in the user's home folder); the next trial
removes it too.

## Report

For each PR or change: ready or not; a table with each check, its place (data copy, fake model, disposable sessions on
the trial panel, live panel), the result and the evidence; what was not verified; bugs with steps; and what was left behind.
