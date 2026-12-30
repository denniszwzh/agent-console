# How it works

![A hook sends each finished turn to a local server; the browser panel shows it; a read-only fork answers questions](images/how-it-works.svg)

A hook sends every finished turn of a Claude Code or Codex session to a small server on `127.0.0.1`. The browser
panel shows the reply and the files written in that turn. A question about a passage is answered by a
[read-only fork](security.md#read-only-forks) of the session, and nothing from a thread is sent back to the main
session. The details:

## How the hooks find Node.js

A hook command runs a launcher script in the data folder (`bin/hook.cmd` on Windows, `bin/hook.sh` elsewhere) and
gives it the hook script to run:

- Claude Code on Windows starts `cmd.exe` directly (`command` plus `args`, no shell).
- Codex on Windows runs a `cmd.exe /d /c call ...` command line in its shell.
- On Ubuntu both run `/bin/sh` with the launcher.

The launcher holds the path of the Node.js that last ran the panel or `install`. If that is gone, it uses the `node` on
`PATH`, and without one it exits silently. The panel rewrites it at every start when something changed; a hook that
runs at the very moment of a rewrite can be missed. On Windows, when a session's folder is a network path
(`\\server\share\...`), `cmd.exe` adds a warning that UNC paths are not supported to the hook's error output; the event
is still delivered. The read-only guard of the forks does not use the launcher (see
[Security](security.md#read-only-forks)).

## Hook time budget

The hooks never break the CLI. If the server is not running they exit silently. Each hook has a hard budget of
about 3 seconds (stdin read up to 1.5 s, each server call times out after 2 s, the process exits at 3 s no matter
what). Forked sessions (`AGENT_CONSOLE_FORK=1`) are ignored by the hooks. The `UserPromptSubmit` hooks print nothing
except the drawing rules for a prompt that mentions drawing, unless `drawingHints` in `config.json` leaves that
session out (see [Charts and diagrams](panel.md#charts-and-diagrams)). The Codex hook prints them
before it calls the server; the Claude hook waits at most 1 second for the server's answer (which can block the
prompt) and then prints them anyway, so a slow or stopped server cannot cut them off.

## Files changed outside the edit tools

The agent's own edit records (Claude `Write`/`Edit`, Codex `apply_patch`) miss files written by shell commands. So
when a turn ends, the server also looks for files modified since the prompt (the time the `UserPromptSubmit` hook
reported; without it there is no scan):

- In a git work tree: files under the session folder that `git status` lists as changed or untracked
  (`.gitignore` is honoured) and whose modification time is after the prompt. They are marked as found through git.
  If git is there but cannot report (not installed, an untrusted `safe.directory`, a 2-second timeout), nothing is
  scanned, rather than falling back to a walk that would ignore `.gitignore`.
- Elsewhere: the session folder is walked (at most 20,000 entries or 1 second; `node_modules`, `dist`, `build`,
  `.venv` and similar folders are skipped, and the home folder or a drive root is never walked). These files are
  marked "maybe", because a modification time cannot tell who made the change.

Both ways also pick up files you or another program changed during the turn (a second agent session in the same
folder included). Symlinks are not followed, secret-looking names (`.env*`, `*.pem`, `*.key`, `*credential*`,
`auth.json`, `token.json`, SSH keys, `.npmrc`) are left out, and nothing in `~/.claude`, `~/.codex` or the Agent
Console data folder is scanned. At most 30 files are added per turn, newest first; the panel says how many were left
out and whether the walk ran out of budget. Deleted files are not listed.

## Turns finished while Agent Console was not running

Hooks only reach the server while it is running, so a turn that finished while it was down would leave no review
unit. On every start, the server therefore reads the Claude Code and Codex transcripts in the background and
recreates the missing units. The panel and the hook endpoints are available at once; recovery does not delay them.
When it ends, the server logs `Recovered N turns in M sessions from transcripts (since ...).`

- Window: the first run looks back 30 days. Later runs go over every turn again since the start of the previous run that
  finished (minus 5 minutes of slack), at most 30 days back, because a live hook can also fail while the server is
  running (for example in a client that could not find Node.js). The whole time the server was down is always
  covered, even when it was longer than 30 days. The first start after upgrading from a version that judged a session by
  its latest unit, or by the time the server was last seen running, also looks back 30 days, once.
- Matching: every turn in the window is compared with the session's existing units one by one, so a session whose
  later turns were captured still gets its earlier missing turns, and a gap between captured turns is filled. A unit
  stands for the last turn that ended before it was created; one that cannot be placed by time is matched by its
  reply. Turns that only fill in older history are added as stale units and never replace the session's open one.
- Prompts: a unit shows the prompts typed after the previous unit and after the previous finished turn of the
  transcript ended, so a turn whose `Stop` was missed keeps its prompts off the next unit, also while the server
  runs. Prompts typed while a turn runs stay with that turn. A failed or interrupted turn is not a finished turn: its
  prompts show with the next unit. Every start also takes the prompts of earlier turns off the existing units of the
  sessions it checks (only removing, never adding), which puts right units saved by earlier versions (the first start
  after upgrading checks the last 30 days) and a run that stopped part-way.
- Copies: a resumed or forked session copies its parent's history into its own transcript. A turn found in several
  sessions is recovered once: not at all when one of them already has a unit for it, otherwise in the session that
  started first.
- Skipped: non-interactive sessions (`claude -p` and Agent SDK sessions, whose entrypoint starts with `sdk-`; Codex
  sessions whose source is not `cli` or `vscode`, such as `codex exec`) and forked sessions. The log counts the
  skipped Codex sessions by source (for example `exec=1`). A turn with no known working directory is skipped too, and
  so is a Codex turn that ended with an error (a rate limit, say) without writing a final answer: its progress
  messages are not a reply. Codex also ends some failed turns without an `error` on `task_complete`; in a rollout
  that marks its messages as commentary or final answer, a completion without a message counts as failed too.
  Claude turns that end in an API error or are interrupted are never recovered.
- Files: only the newest recovered turn of a session gets a file snapshot, and only when the session has no newer
  live turn. The snapshot shows the file contents as they are at start-up, not as they were at the end of that turn.
  Other recovered turns show the reply and the prompts, and the panel says "Contents were not saved for this
  recovered turn." instead of file contents.
- A turn still running when Agent Console starts is not recovered at that start. It shows as responding and is
  captured by the `Stop` hook when it ends (or by a later start, if the server is down again by then). A turn that
  has already written its final reply but whose `Stop` has not reached the server yet is read again on the next
  start, in case that `Stop` never arrives.
- Recovered units are marked "Recovered" in the panel. They do not trigger notifications.
- `~/.agent-console/reconcile.json` holds the last-seen time (written every 60 seconds), the start of the last finished
  run, a mark while recovery is running, and the transcript files to retry on the next start. If the server stops before
  recovery finishes, the next start goes over the same period again; units created in the meantime are not recovered
  twice. A transcript that cannot be read is tried again on later starts, five attempts in all; after that its session
  is recovered from its other copies, if any.

## Deleted worktrees

A worktree inside its repository, such as Claude Code's `.claude/worktrees/<name>`, is still found under it after it was
deleted. Nothing on disk tells where a deleted worktree outside its repository belonged, so the server remembers it
while the folder exists: `~/.agent-console/worktrees.json` holds the folder of each such worktree and its main
repository, read from the worktree's own `.git` file.

- Recorded: at every start (also for turns recovered then), when sessions are listed, and at each prompt and end of a
  turn.
- Used: only when the folder is gone or a leftover (see below), no repository is found above it, and the main repository
  still exists. Any other folder that exists counts as it is. If it is now a worktree of another repository, its record
  is updated; if it is a repository of its own, the record is dropped. A folder without `.git` keeps the record, as a
  failed removal can leave one behind.
- Not recorded: a worktree that was created and deleted while the server was off, or deleted before this file
  existed. Its sessions are listed under the deleted folder's own name, as nothing is guessed.
- A damaged file is set aside as `worktrees.json.damaged-<time>` at the next save and a new one is started. A file
  written by another version is neither used nor changed. The file can be deleted: worktrees that still exist are
  recorded again at the next start.

A plugin can create the folder again after the worktree was deleted: `remember` writes its `.remember` folder when a
conversation ends, into the folder that conversation started in. A known worktree whose folder holds nothing but
`.remember`, directly or in subfolders that hold nothing else, is therefore a leftover and counts as deleted. Everything
else is a folder in use and is treated as before: one with a `.git` (damaged ones too), with any other file, with a link,
an empty one, and one that cannot be read. The server only reads these folders and never deletes them. One case cannot be
told apart: a new folder made at the path of a deleted worktree counts as a leftover while `.remember` is all it holds.

Questions, follow-ups and retries on a turn whose worktree was deleted run from its main repository, and the first such
answer in a thread says so. This needs a known worktree: one recorded as above, or in the
`.claude/worktrees/` of a folder that still is a repository. Any other
deleted folder may have been a repository of its own, so the thread fails with "The folder of this conversation no longer
exists". That includes a worktree elsewhere inside its repository, such as `.worktrees/<name>`, which is not recorded, and
every worktree of a repository that is the home folder, whose `.claude` holds your own settings. What
the agent may do in the main repository is described in [Security](security.md#read-only-forks).

## Known limitations

- Claude plan-mode plans (ExitPlanMode) are not captured; plans written to files are.
- Answers stream per message, not per token.
- Only the newest review unit of a session can take new questions on its reply and files; older ones become
  read-only history. Their threads go on in their own fork sessions: a running answer finishes, answered threads
  take follow-ups, and answers take nested questions. A nested question that is queued or just started keeps going
  too, since it forks from its parent thread's session. Threads still unsent, and questions on the reply or a file
  that have no fork session yet, are marked expired, since forking the main session again would include the later
  turns.
- Codex: only `apply_patch` edits are detected as changed files, also when Codex applies the patch from code mode
  (read from the rollout's `FileChange` items). Files written by shell commands are found only by the end-of-turn
  scan (see "Files changed outside the edit tools"); add others with **Add file**. A Codex turn without a rollout path yields no files; deletions (and, in older rollouts without `FileChange` items, the source of a move) are shown as errors.
- Codex forks fail with a clear error if `codex mcp list` cannot be read or an MCP server name is not a plain
  `[A-Za-z0-9_-]` key (it could not be disabled).
- Managed (policy) Claude settings outrank the fork's own settings; a managed `disableAllHooks` would turn the guard off.
- Images are served from the live file (binary files are not snapshotted).
- CommonMark treats `\` in a link target as an escape, so a Windows path such as `C:\repo\_build\x` can lose a
  backslash and fail to open. Write the path with `/`, or wrap the target in `<...>`.
- No CLI version check at startup.
- A turn whose live `Stop` failed while the server was running gets its unit only at the next start, not at once.
  Until then, a following Claude turn that has no typed prompt of its own (one started by a background task's
  notification) shows the missed turn's prompt; the next start takes it off.
  A server that runs for more than 30 days without a restart looks back only 30 days at that start.
