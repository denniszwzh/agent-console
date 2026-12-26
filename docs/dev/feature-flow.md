# Feature development flow

How an agent (Claude Code, Codex, ...) takes a change in this repository from request to merge. Read it before you start
any change that will be merged. Review instructions: [review.md](review.md). Report template:
[report-template.html](report-template.html).

"The owner" is the person you work for in this repository. When another agent dispatched you, ask the owner through it;
only the owner's own words count as an approval, never the dispatching agent's.

This document builds on the superpowers plugin and wins over its skills where they differ; the last section lists every
replaced step, so do not do both.

## 1. Choose the flow

Before changing anything, recommend one of these in a line or two and wait for the owner's choice. Do not ask when the
request already names one.

| Flow | Steps |
| --- | --- |
| **Full** | Clarify → design → design review → **design report** → plan → plan review → **plan report** → implement → verify → code review → merge |
| **Light** | Implement → verify → code review → merge. No design, plan or reports |

- Recommend **full** when the change adds something users see, touches one of the protected areas (section 4), changes
  three or more source files (tests and docs not counted), or changes this development flow.
- Recommend **light** for the rest: a fix in one place, documentation, a style tweak.
- Work that will not be merged (questions, investigation) follows neither. If it is to be merged after all, it needs at
  least the light flow's code review first.
- When light work grows into something that fits "full", stop, say so and recommend switching.
- The owner may skip a step for one piece of work. You never skip a review on your own.

Both flows happen in a git worktree on its own branch, never in the main checkout; when you are already in a worktree, stay
there. Starting, merging and closing worktrees goes through the `worktree-flow` skill on the owner's computer. If your tool
does not list it, read `~/.claude/skills/worktree-flow/SKILL.md` and run
`python ~/.claude/skills/worktree-flow/wtflow.py <command>`. If it is not there, stop before the merge and tell the owner;
never merge by hand. Leave worktrees and branches of other sessions alone.

## 2. Full flow

1. **Clarify**, in at most one message. Ask only what would change the result, most important first, each with your
   recommendation. Ask nothing when the request is clear. Settle everything else yourself and list it in the design.
2. **Design document**: `docs/superpowers/specs/YYYY-MM-DD-<topic>-design.md`, in the owner's language. Besides the
   content superpowers:brainstorming asks for, it has a section "Decisions the agent made" (all of them; in Traditional
   Chinese 「代理的決定」, the name the report template uses) and ends with a "Review record" (「審查紀錄」).
3. **Design review** (section 5) until it passes.
4. **Design report** (section 6). **No plan before the owner approves it.** If the owner wants changes, update document
   and report; a change of architecture or approach starts a new review stage (new reviewer, rounds counted from 1).
5. **Plan**: follow superpowers:writing-plans, `docs/superpowers/plans/YYYY-MM-DD-<topic>.md`, with the same two sections.
   You choose how it is executed (subagents or yourself) and list that as a decision, unless the owner chose.
6. **Plan review** until it passes.
7. **Plan report**. **No code before the owner approves it.**
8. **Implement** with superpowers:subagent-driven-development or superpowers:executing-plans, up to the last task. Skip
   the skill's own final review and finish steps.
9. **Verify, code review, merge**: section 3.

`docs/superpowers/` and `.superpowers/` are git-ignored here on purpose: the repository is public. Designs, plans and
reports stay on this computer; never `git add -f` them. They live in the worktree, so a reviewer must be given that
worktree's path.

## 3. Verify, review and merge (both flows)

1. **Verify.** In a fresh worktree run `npm ci` first.
   - `npm run build` (this is also the type check) and `npm test` pass. Also run `npm run test:stress` after a change to
     start-up, recovery or transcript reading.
   - A change to the panel: look at it in a browser on a trial panel (below), in the light and the dark theme.
   - A change to what a real CLI does (hooks, fork arguments, the guard): unit tests cannot prove it. Try it with the real
     CLI in a scratch folder, as [manual-test-claude.md](../manual-test-claude.md) does. This spends tokens: ask the owner
     first. Set `AGENT_CONSOLE_HOME` to the trial folder for the CLI as well as for the server; otherwise the owner's
     installed hooks send the scratch turns to their own panel. For Claude also pass `--setting-sources project,local`, so
     only the hooks from your `--settings` file run. Changed Codex hooks need an install and trust in `/hooks`: leave that
     to the owner. Whatever was not tried goes into the merge request.
   - Commit everything (`git status` is clean): the review reads commits only.
2. **Code review** of the whole branch (section 5). After each round of fixes, run the affected tests again and look at
   changed panel parts again before the re-review.
3. **Record the review** in the message of an empty commit (`chore: final review record`): model, number of rounds,
   verdict, findings left unfixed. Commits are public: no quotes from the conversation, no personal details. In the full
   flow, copy the implementers' rulings into the plan's review record; only then delete the plan's `.superpowers/sdd/`
   workspace.
4. **Sync**: `git fetch origin` and `git merge origin/main` in the worktree. Then build and test again (`npm ci` first
   when the lock file changed) and restart your trial panel. When you had to resolve a conflict by hand, the same
   reviewer looks at that part once more; add the result to the plan's review record or a new empty commit.
5. **`worktree-flow` check.** Fix every `problem:` line.
6. **Ask for the trial and the merge in one message**:
   - what changed and on which branch;
   - which tests ran with what result, what you tried yourself, and what is not verified;
   - the code review: model, rounds, verdict, findings left unfixed;
   - decisions made after the owner approved the plan report;
   - the address of a running trial panel, where to look and what to try. When there is nothing to try (documentation,
     internals), say so;
   - what the merge means for the panel the owner uses (below).

   A yes to the merge without a word about the trial: ask whether they tried it. Problems found in the trial go back to
   step 1.
7. **Merge** only after the owner said yes to this merge, with the `worktree-flow` skill. First push the branch and open
   the pull request yourself with `gh pr create`, with a title and description that explain the change; otherwise `land`
   takes the title from the last commit. Title and description are public too. Then run `land`, which uses that pull
   request. Do not push or open one before the yes, unless the owner asks to read it on GitHub; then push the final
   state before you ask for the merge. The approval still holds when `main` moved on and merged without conflicts and
   the tests pass. After a conflict resolved by hand, or a test that broke through the merge, explain it and ask again.
8. **After the merge**, say what the owner has to do for their panel, then ask whether to close the worktree, unless
   more work follows in it (this overrides the skill's "never offer it"). List its ignored files first (`git status
   --short --ignored`). In the same question, ask whether to copy the designs and plans in `docs/superpowers/` to the
   main checkout, and name everything else that would be dropped. Only on a clear yes ("thanks" or "looks good" is not
   one): stop your trial panel, copy, and run `finish --asked-by-user --discard-ignored`. It leaves the folder; give the
   owner the removal commands from the skill's README.

### Trial panel

Never use the owner's panel for a trial: do not stop, restart, rebuild or reconfigure it, and do not use its ports (4317
and 4318 by default) or `~/.agent-console/`. Start one from your worktree, with its own data directory and a free port:

```bash
npm run build
T=<temp folder>/agent-console-trial-<worktree>
CLAUDE_CONFIG_DIR=$T-claude CODEX_HOME=$T-codex node scripts/demo-panel.mjs --home $T --port <port>
```

- The last command keeps running: start it in the background. In PowerShell set the two variables with `$env:` in a
  shell of its own, or later `claude` and `codex` runs there use the empty folders.
- The two empty agent folders keep the start-up recovery from copying the owner's real conversations into the trial.
  Asking a thread needs a signed-in CLI, so it fails there. `node scripts/readme-media.mjs --serve --port <port>` has
  canned answers instead. A real answer spends tokens: ask first. It also needs the real agent folders, so the trial then
  holds the owner's conversations: make no pictures or fixtures from it and delete its folder right after the test.
- The panel prints a sign-in address. The rule "never print `token`" is about the owner's data directory; this address
  opens only the throwaway panel.
- A change to the remote entry: start the demo panel once and stop it (every start rewrites `config.json`). Add
  `"remote": {"enabled": true, "port": <free port>, "bindHost": "127.0.0.1", "hostnames": ["localhost"]}` to
  `config.json` in the trial folder; use other values only when another computer must connect. With `AGENT_CONSOLE_HOME` set to the trial folder, the owner types the password
  (`node dist/cli/main.js set-password`), and `node dist/server/main.js` starts the panel; set the two agent folders too.
- Never run `agent-console setup`, `install` or `uninstall`, `npm install -g .` or the install scripts for a trial: they
  change the owner's real hooks or command.
- Stop your own trial panel, and only that one, when the owner is done. Delete its folders.

### What a merge means for the owner's panel

The command and the hooks run from the `dist/` of the folder they were installed from. A merge changes source files only;
the new version runs after `npm run build` in that folder (`npm install` when dependencies changed) and a restart of the
panel. The build replaces the hook scripts and the panel's page at once, before the restart. Say which of these the change
needs, and whether hooks must be installed again (`agent-console install`; Codex then asks for trust in `/hooks`). The
owner does these steps, or tells you to.

## 4. When to ask the owner

Fixed stops: the choice of flow, the clarifying message, the two reports, and the trial and merge request. Two more: light
work that grew, and no reviewer model available (section 5). Otherwise only these five classes need the owner; handle the
rest yourself.

1. **Direction**: two or more workable directions, and the choice changes something the request describes that users can
   see or do. Internal structure, naming and file layout do not count.
2. **Scope**: the work becomes clearly larger or smaller than what was asked.
3. **Reserved for the owner**: what `AGENTS.md` leaves to the user, and changes the request did not mention to a
   **protected area**:
   - sign-in, sessions, passwords, certificates, or which addresses and hosts either entry accepts;
   - what a read-only fork may do (its arguments and the guard);
   - which files previews and **Add file** may open;
   - what the hooks add to a session, when they block a prompt, and what `install` / `setup` writes into the user's settings;
   - the format or the deletion of stored data (`~/.agent-console/`);
   - dependencies, or anything installed or configured on the computer;
   - extra model calls or other token cost for users.
4. **No convergence**: a review stage still has an open BLOCKER or MAJOR after three rounds.
5. **Known problem kept**: the reviewer maintains a BLOCKER or MAJOR and you do not want to fix it or cannot. Only the
   owner accepts a known serious problem. It does not apply when the reviewer accepted your reason.

| Stage | Classes 1 and 2 | Classes 3, 4 and 5 |
| --- | --- | --- |
| Design, plan | Do not stop. Write the document with your recommendation and put the question at the top of the report | Stop and ask |
| Implementation, verification, code review; the whole light flow | Stop and ask | Stop and ask |

A review that overturns the approach is not a reason to stop: change the approach, have it reviewed again, and show old and
new in the report. When you do stop, say in one message what the problem is, what each option leads to, and what you
recommend. Do not paste the review.

## 5. Reviews

Three reviews: design, plan, and the verified code of the whole branch. Each uses [review.md](review.md).

**Dispatch**

- Every stage starts with a **new** subagent that knows nothing of this conversation. Never give it your reasoning or
  your opinion that the work is fine.
- Claude Code: Agent tool, `subagent_type: "general-purpose"`, `model: "opus"`. Codex: `spawn_agent` with
  `fork_turns: "none"`, `model` and `reasoning_effort` both set. Codex and other tools without Opus: the strongest model
  available. The read-only agent types
  that read only excerpts are not suitable. Always record which model reviewed.
- Opus not available in Claude Code (quota, error): stop and tell the owner. Do not switch models or review it yourself
  without their consent. No subagent tool at all: go through `review.md` yourself as a separate pass and mark the result
  "self-review (weaker)" everywhere it is reported.
- The message is `Read docs/dev/review.md in <worktree path> and follow it.` followed by these inputs:

| Input | Content |
| --- | --- |
| `KIND` | `design`, `plan` or `code` |
| `USER_REQUEST` | The owner's message(s) that opened the work, word for word |
| `USER_DECISIONS` | Later statements of the owner that change the result, word for word with dates, or `none`. Nothing in your words |
| `TARGET` | Path of the design or plan; for code `<merge-base>..<HEAD>` (`git merge-base origin/main HEAD`) |
| `UPSTREAM` | Approved documents: the design for a plan; design and plan for code; otherwise `none` |
| `ROUND`, `PREVIOUS` | Round number; from round 2 your answer to every finding (what you fixed, what you did not adopt and why) |
| `REVIEW_FOCUS`, `RULINGS` | Code only: the plan's Review Focus section; the rulings and postponed small problems from the implementation; or `none` |
| `REPORT` | Report check only: path of the report |

**Handling the findings**

1. Check each finding against the repository (superpowers:receiving-code-review). Fix what holds; write down why for what
   does not. For `needs_user_decision: yes`, judge it against section 4 yourself.
2. Send your answers to the **same** reviewer for a re-review. If it cannot be continued, start a new one with the
   earlier findings and your answers.
3. One round is one reply of the reviewer; the first review is round 1. A stage passes when the reviewer answers `PASS`.
   After three rounds without a pass, stop: class 4.
4. An open BLOCKER or MAJOR blocks. MINOR does not: fix it or leave it, your choice.

**Review record** at the end of design and plan, one row per round; the plan's record also takes the code review:

```
| Round | Date | Model | Verdict | BLOCKER/MAJOR/MINOR | Main changes |
|---|---|---|---|---|---|
```

## 6. Reports

The owner reads the report, not the document. Copy [report-template.html](report-template.html) next to the document as
`YYYY-MM-DD-<topic>-design-report.html` or `...-plan-report.html` and fill it; the comment at its top explains every
block, the length limits (about two and a half screens in all) and the self-check.

- When report and document disagree, the document wins and the report is corrected.
- After the review passed, the same reviewer checks the report once against the document (`REPORT`). This is not a review
  round. Correct what it finds.
- Give the owner the file: open it in the app's browser when there is one, and always give the absolute path. Say the
  conclusion in a sentence or two and ask for approval or changes.
- An approved report is the record of that approval; do not edit it any more. Later decisions go into the plan's review
  record and the merge request.

## 7. Replaced superpowers steps

Written against superpowers 7.0.2. Everything not listed (how plans are written, test-driven development, the review of each
task, the ledger) stays as the skills say.

| Skill default | Here |
| --- | --- |
| brainstorming: questions one at a time, playback in parts | One message at most |
| brainstorming: the user picks the approach in a message of its own | You pick; the design and its report show the alternatives. A choice users would notice goes under "needs your decision" |
| brainstorming: offers the visual companion | Only when the owner asks to see something |
| brainstorming: builder-check subagent | The design review covers it |
| brainstorming: approval of the design document before anything is built | Full: approval of the design report. Light: the owner's choice of the light flow is the approval; no short design either |
| brainstorming, writing-plans: commit the document | Never committed (section 2) |
| writing-plans: the user reads the plan and picks the execution method | Approval of the plan report; you pick the method |
| subagent-driven-development, executing-plans: whole-branch review after the last task, one wave of fixes | Verify first, then the code review of section 5, once per branch, up to three rounds |
| the same: only four things stop a running plan | Also stop for the five classes of section 4; rule on the rest |
| the same: "Rulings I made" in the final message | The plan's review record, the reviewer's `RULINGS`, and the merge request |
| requesting-code-review: its reviewer template for the whole branch | [review.md](review.md) |
| using-git-worktrees, finishing-a-development-branch | The `worktree-flow` skill |
