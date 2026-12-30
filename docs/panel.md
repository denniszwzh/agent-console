# Using the panel

Everything the browser panel does, part by part. For a first look, see the [README](../README.md).

## Asking questions

Select text in a reply, a changed file or an answer (or use the Ask button beside a paragraph; once a paragraph has threads, the button shows how many), type the question and press
**Send**: the thread is created and its fork starts answering at once. A question on an answer opens a nested thread,
forked from that answer's session. In an answered thread, **Follow up** continues in the same fork. Each thread is sent on
its own, whenever you like; there are no drafts to collect first.

If the conversation ran in a git worktree that was deleted since, the question runs from its main repository, and the first
answer in the thread says so (see [Deleted worktrees](how-it-works.md#deleted-worktrees)).

Sent the wrong question? Press **Stop** while the thread is answering. Its fork is killed at once (or, if it was still
waiting for a free slot, never starts), and whatever answer arrived so far stays. A stopped thread can be followed up
(the fork is told its previous reply was stopped, so it does not carry on with it), retried, or deleted when no other
thread hangs from it.

While the active turn has threads, the bar at the bottom of the conversation lists them by state (answered, answering,
draft, error, stopped); click one to go to the first thread in that state.

Threads stay in the panel: nothing from them reaches the main session. When the main session moves on, the earlier
reply and its files become read-only history: no new questions can be asked on them. Its threads stay where they
were, and each one that has its own fork session can go on, because that fork does not depend on the main session:

- A thread still answering in its own fork session finishes its answer. So does a nested thread still waiting for a
  free slot or just started: it forks from its parent thread's session, not from the main session.
- An answered, failed or stopped thread can be followed up, and a failed or stopped one retried, in its fork session.
- Selecting part of such a thread's answer opens a nested thread, forked from that thread's session.
- A thread still unsent (nested or not), or a question on the reply or a file that had no fork session yet (it was
  waiting for a free slot or had just started), is marked **Expired** and stops there. An expired thread that
  already had a fork session can still be followed up.
- Threads of an earlier turn cannot be deleted, except a nested thread created after the turn expired and never
  sent.

## "Responding" status

When you send a prompt in a Claude or Codex session, the `UserPromptSubmit` hook tells the server. The sidebar marks the
session **Responding** (a session with no reply yet is listed too), and a banner at the end of the conversation shows
the elapsed time and the start of the prompt. If the session transcript has not grown for 3 minutes, the banner says the
turn may be waiting for a permission prompt or may have been interrupted. The `Stop` hook clears the status when the new
reply arrives. When you interrupt a turn, Codex runs its `Interrupt` hook, which clears the status. Claude Code has no
such hook and does not run `Stop` on an interrupt, so for Claude the server watches the lines appended to the transcript
and clears the status on the interrupt record. A turn whose transcript stays unchanged for an hour is dropped. The state
is kept in memory. After a restart the server reads the end of each known session's transcript (changed in the last
hour): a turn started after the session's last reply and not yet ended (Claude: no Stop, end-of-turn or interrupt
record; Codex: a `task_started` without `task_complete` or `turn_aborted`) is marked responding again, from its original
start time. A session that has never replied is not known after a restart and shows up again with its next prompt. A
turn started by another session's message or a background task shows that as its label instead of the raw message. The
Codex hooks print nothing, so they add nothing to the model's context.

## "Node.js was moved" notice

A warning at the top of the conversation says **Node.js was moved or removed. Restart Agent Console.** when the
Node.js that runs the panel is no longer on disk. It appears 30 to 60 seconds after that, on every open panel, local
or remote, and cannot be dismissed. Until you restart, new replies may not appear and you cannot ask Claude questions.
It goes away once the panel has been restarted, or within 30 seconds after Node.js is back in place. With start at
login set up, the notice also asks you to run `agent-console setup --autostart` first. See
[If Node.js moved](install.md#if-nodejs-moved).

## Session names and the quick switcher

Each session is listed under the agent's own name for it. For Claude this is the last `custom-title` record in the
transcript (set by the desktop app or `/rename`), else the last `ai-title` record (generated by Claude Code). For Codex
it is the latest `thread_name` for the thread in `~/.codex/session_index.jsonl`. A session without a name shows its
first prompt in a lighter style, or the folder name if there is none. The server also reads the session's start time
(the first transcript record) and its last change (the transcript's modification time). It finds the transcript from
the path the hooks report, else by searching `~/.claude/projects` (or `CLAUDE_CONFIG_DIR`) and `~/.codex/sessions`
(or `CODEX_HOME`). It reads only the first 256 KB and the last 4 MB of a transcript, then only what is appended.

Hold **Alt** and press **S** to open the quick switcher. It lists the sessions the sidebar's day filter shows, the most
recently changed first, with its name, folder, start time, last change (e.g. "3 min ago"), and live status: Responding
(with elapsed time) while the main session works on a turn, and the number of review threads being answered. While still holding Alt, click a session to
open it. Releasing Alt, pressing Esc, or switching away from the window closes the switcher. The shortcut
works only while the panel's browser tab has focus.

## Sidebar groups and the conversation view

The sidebar groups sessions by project. The project comes from the folder the conversation started in (the first working
directory in its transcript), so a later `cd` into a scratch folder or another repository does not move the session. It
is the folder holding that folder's `.git`, or the folder itself outside git; a git worktree is listed under its main
repository with the worktree name on its second line, even after it was deleted (see [Deleted
worktrees](how-it-works.md#deleted-worktrees)). When the session moved within one project, the name is that of the
worktree its newest turn ended in, if any. If the transcript cannot be read or gives no start folder, or that folder was
deleted and its repository is unknown, the folder of the newest turn is used instead. Groups are ordered the way you
arranged them; projects you have not placed yet sit on top, newest reply first. Each group can be collapsed (the panel
remembers it). Claude sessions are marked in orange, Codex sessions in green. Each session shows how long ago it last
changed (hover over it for the exact time); the selected one is tinted with a bar at its left edge. A long worktree name
wraps in the list, so it can always be read in full.

The toolbar above the list has a day menu (by default 1, 3, 7, 14 or 30 days, or all time) that hides conversations
with no change in that period, together with projects left empty by it. A conversation that is responding, selected,
or has a thread answering stays listed regardless. **Collapse all** / **Expand all** folds every group at once. Drag a
project by its handle (the dots left of its name; touch works too) to reorder projects: it lifts, the others make
room, and it settles where you let go. The **Settings** button (next to the sidebar's title) edits the day menu's
options: up to 10 whole numbers of days from 1 to 365, or back to the defaults; all time is always offered. The order,
the day setting, the day options, the theme and the tour progress are stored in `~/.agent-console/ui-settings.json`,
shared by the local and the remote entry, and synced live between open panels.

The switch at the bottom of the sidebar picks the theme: follow the system (the default), light or dark. The choice
is saved with the other settings, so every open panel follows it; each browser also remembers it, so a reload does
not flash in the other theme.

Selecting a session shows the whole session as one conversation, like the terminal: each turn's prompts, then the
agent's reply, oldest first, opened at the bottom. Scrolling up loads earlier turns. A new reply is followed when the
view is at the bottom; otherwise a **New reply** button appears. Each turn's head shows its state at the right:
**Active** for the newest turn, which is still open for questions, and **Expired** for a turn a newer reply has
superseded. Only the active turn can be reviewed: its changed files are tabs above the conversation, and **Add file**
(the + button at the right end of the tab strip) belongs to it. Earlier turns' replies and files are read-only; their
changed files open as temporary tabs. Their threads can still go on in their own fork sessions (see
[Asking questions](#asking-questions)).

The **Conversation** tab sits at the left of the tab strip, outside the part that scrolls, so it is always one click
away. The file tabs right of it are ordered by your questions: the file you last asked about comes first, then the
others you asked about, newest question first, then the files without questions in their usual order, then the
earlier turns' tabs and the file previews. An answer arriving does not move a tab, only a question you send does. Each
tab shows how many of its threads are answered (the number) and a pulsing dot while one is being answered; the
Conversation tab counts the threads on the reply. When a new turn arrives, the files you asked about in the turn
before stay open as its tabs, marked "(turn N)". Such a tab you never opened is closed when the next turn after that
arrives; one you opened stays until you close it.

The mouse's back and forward side buttons, and **Alt+Left** / **Alt+Right** (**Cmd+[** / **Cmd+]** on a Mac), move
back and forward through the places you went to in this conversation, the way an editor's Go Back does: tab
switches, opening a file or a link, and jumps to a thread (a notification card or a thread-bar count). Each step
returns to where you were reading, in the conversation and in a file. A click on a tab, or on a link to a file that is
already open, also returns to your last position in it; a file opened for the first time starts at its top, and a
link to a line always goes to that line. A tab closed since is skipped. While a conversation is shown, the
keys and buttons do not make the browser leave the panel, also over a scripted SVG; while a question typed on a file
tab is not sent yet, they do nothing, since leaving the tab would drop the text. The history starts again when you
switch sessions or reload. The browser's own back button, touchpad swipes and the screens without a conversation
(signing in, no session selected) are not part of it.

When a reply or a thread's answer finishes while the panel is open, a card appears at the bottom right, just above
the thread bar: click it to go there, or dismiss it. An action that fails (a file that cannot be added, a
question the server refuses) shows a card with a red edge on top of the same stack. It stays until you dismiss it,
and the same failure happening again is counted on its card instead of being shown twice.
While a dialog is open (the settings, the shortcut list, a full-screen diagram), a failure is shown inside that
dialog as well; its card is still in the stack when the dialog closes.

While the session list, the conversations or a file preview load, a grey placeholder is shown (only when loading takes
longer than about a third of a second); the sidebar does not say "No replies yet" before the list has arrived. If the
first load fails, the main view says "Could not load the conversations." with a **Retry** button, the sidebar says
"The conversations could not be loaded.", the reason is on an error card, and the panel also loads again by itself
when a lost connection to the server comes back. On screens up to 480px wide the header shows the title and the agent
only (the worktree name is hidden; it is still listed in the sidebar).

On touch screens the controls are at least 40px tall: the buttons, tabs and thread heads of the main view, the buttons
on the notification cards, the settings and shortcut dialogs, the sidebar (its buttons, rows, day menu and theme
switch), the sign-in and "Can't reach Agent Console" screens, and the tools of a full-screen diagram. The drag handle
of a project group keeps its size and gets a 40px touch area; the group names and the session rows move 8px to the
right to make room for it. The Alt+S switcher is not enlarged: it opens only while Alt is held on a keyboard.

The prompts come from the agent's transcript. The server reads them when a reply arrives, and fills in earlier
replies in the background after it starts. It skips text the agents inject (system reminders, environment context,
AGENTS.md, interrupt markers). The
first reply of a session shows only the prompt just before it; a turn keeps at most its five newest prompts.

The panel remembers the selected session and the reading position for each browser tab, so reloading a tab (F5)
returns it to the same place even when other tabs show other sessions. A new tab starts where any tab was last.

Several tabs can be open at once. They share one live connection to the server (one tab holds it and passes the
events on; when that tab closes, another takes over), so they do not use up the browser's six connections per host.

## Tour

A short guided tour points at the parts of the panel one by one: the page is dimmed except for the part being
explained, with a card beside it. It comes in three parts, each starting on its own the first time that part of the
panel is on screen:

- **Basics** (the conversation list, the day filter, settings and layout, the Tour button): the first time the panel
  is opened.
- **Reading a reply** (the conversation header, the reply and file tabs, asking about a passage): the first time a
  conversation with a reply is open.
- **Threads** (the thread bar and a thread): the first time a question has been answered.

A part only starts after you have left the panel alone for about three seconds, while no other dialog is open, you are
not typing, and the open conversation is not responding or answering a question. Parts that are ready at the same time
play as one tour. **Next** / **Back** (or **Right** / **Left**) move through it. **Skip tour** stops it and keeps every
part from starting on its own again; **Escape** only closes it this time.

Press **Tour** in the sidebar's title, or **Take the tour** in the keyboard shortcut list, to see it again at any time.
A part counts as seen as soon as it is shown. The progress (`tourSeen`, `tourSkipped`) is kept in `ui-settings.json`
with the other settings, so the local and the remote entry share it. To get the tour to start on its own again, stop
Agent Console, delete those two fields from the file, and start it again (the running server keeps the settings in
memory and would write them back).

## Sidebar: pinning and width

On a landscape screen wider than 900px the sidebar sits beside the conversation. On a portrait screen (a monitor turned
90 degrees) or in a narrow window it is a drawer that opens over the conversation and closes when a session is picked.
There, in a window at least 45rem wide (720px at the usual font size), the **Pin** button (next to **Settings** in the sidebar's title) keeps the
sidebar beside the conversation instead: it stays open when a session is picked, **Escape** does not close it, and it
is there again after a reload. Press **Pin** again to get the drawer back. The choice is kept per browser.

The sidebar's right edge can be moved, for example to read long session and worktree names on one line. This works
for the sidebar beside the conversation and for the drawer:

- Drag the edge (a line appears when the mouse is over it). Double-click it to return to the default width.
- Or move the keyboard focus to the edge (it comes after the sidebar in the Tab order) and press **Left** / **Right**
  (one step), **Home** (narrowest) or **End** (widest).

One width is used everywhere once it is chosen (before that the drawer is a little wider than the sidebar beside the
conversation). Beside the conversation the sidebar takes at most half of the window and leaves the conversation at
least 30rem (480px at the usual font size); the drawer covers at most 85% of the window. A width chosen on a bigger
screen is kept and shows again there. The width is kept per browser and shared by its windows; the local and the
remote address keep their own. The day menu is always as wide as its longest entry ("Last 30 days" is never cut
short); in a sidebar too narrow for both, the collapse / expand buttons move below it.

## Reading width

Long lines on a wide screen are tiring to read, so the conversation's text column can be made narrower:

- Drag either edge of the column (faint handles appear when the mouse is over the conversation). Both edges move
  together. Double-click a handle to return to full width. While the column reaches the sidebar beside it, only the
  right handle is there: at the left edge the sidebar's own edge is what is dragged.
- Or press **Alt+[** (narrower), **Alt+]** (wider) and **Alt+0** (full width). The shortcuts do nothing while a text
  field has focus, and they use the physical bracket keys, so they work on other keyboard layouts too.

The width is a maximum, not a share of the screen: on a screen narrower than the chosen width the text simply fills
the screen. The wide layout and the portrait / narrow layout remember separate widths (the latter starts at full width),
so tuning one never squeezes the other. The width is kept per browser and shared by all sessions; the local and the
remote address keep their own. File tabs always use the full width.

## Keyboard shortcuts

Press **?** (outside a text field) or the keyboard button at the right end of the conversation header to list the
shortcuts: **Alt+S** (hold) for the quick switcher, **Alt+Left** / **Alt+Right** (or the mouse side buttons) to go
back and forward between tabs and jumps, **Alt+[**, **Alt+]** and **Alt+0** for the reading width,
**Ctrl+Enter** to send the question or follow-up you are typing, and **Esc** to cancel it or close a dialog. Esc or a
click outside closes the list. The buttons these keys stand for say so in their tooltips. The list's **Take the tour**
button starts the tour (see "Tour"); in the tour, **Right** / **Left** move between its steps and **Esc** closes it.

## File links

Clicking a file link in a reply or a message opens a read-only preview tab beside the conversation's other tabs. The
target line (or range) is highlighted and scrolled to the centre. Recognised forms: `path`, `path:42`, `path:42-50`,
`path:42:7`, `path#L42`, `path#L42-L50`, absolute paths (Windows `C:\...` or `C:/...`, and POSIX) and `file://` URLs
on the local host. Relative paths are resolved against the session folder. The session folder is wherever the
agent's shell was when the turn ended, so after a `cd` a path written from the repository root may not exist there;
such a path in a reply or message (link or image) is then looked up once more from the root of the git work tree
(for a git worktree, the worktree itself, never its main repository). Links inside a Markdown file tab are resolved
against that file's folder only. A `.md` link without a line shows the rendered document; with a line it shows
the source. Ordinary web links still open in a new browser tab.

- The preview shows the file as it is on disk now, not as it was when the reply was written. It shows at most 1 MB and
  20,000 lines at a time. In a larger file, a link to a line opens the lines around it, keeping their line numbers;
  a link without a line opens at the start. **Earlier lines** and **Later lines** load the next part. A line past
  the end of the file is reported with the file's line count, and the end of the file is shown. Lines are searched
  for in the first 256 MB of a file only, and of a line longer than 1 MB only the start is shown. Files over 5000 lines are shown without syntax colouring, and binary files
  are not shown, except an image that a reply or message links to, which the preview shows as the picture.
- Links to the same file written in different ways reuse one tab. Links inside a preview are not clickable.
- **Add to review** adds the previewed file to the latest turn's review and switches to its tab. It appears only while
  the latest turn is open. If the file is already in the review, clicking it just switches to that tab; afterwards
  the button reads **Open in review**.
- A refused file shows the reason. A file that is missing or cannot be read shows "File not found or not readable".

Which files can be opened is described in [Security](security.md#access-and-file-previews).

## Charts and diagrams

The panel draws three kinds of pictures in a reply or a message:

- A ` ```mermaid ` code block, as a diagram.
- A ` ```svg ` code block, as an image. SVG that carries script (a `<script>` element or an `on*` attribute) cannot
  run as an image, so it runs in an isolated frame instead (`/svg-frame`): the frame has an opaque origin, so it
  sees no cookies and cannot reach the panel or its API, its Content-Security-Policy blocks fetches and forms, and
  the panel's own policy keeps the frame from being navigated to another host. A frame whose script navigates it
  anyway is removed. The script can only use what is written in the SVG.
- A saved image file written with Markdown image syntax, `![title](C:/path/chart.png)`, or linked to,
  `[title](C:/path/chart.png)`: a link to a local image file (png, jpg, gif, webp, svg, bmp, avif) shows the image
  with the link below it, and only the link when the image cannot be loaded. A bare path in the text is not shown.

Tool output, terminal output and widgets that only another app understands (such as a Codex App `visualize`
directive) are not shown. So that agents draw in a form the panel can show, the drawing rules (one complete, static
SVG with precomputed coordinates, no script, kept small) are given to every read-only fork, and the
`UserPromptSubmit` hooks add them to a main session's context whenever a prompt mentions drawing (for example
"畫", "圖", "svg", "chart", "plot", "diagram", "draw"). Other prompts get nothing extra.

The rules tell the agent to draw for the panel, which works against an app that shows pictures itself, such as
Claude Desktop, or does not draw SVG code blocks, such as Orca. Set `drawingHints` in `config.json` to
`"skip-claude-desktop"` to leave out Claude sessions that Claude Desktop or Orca opened, or to `"off"` to leave out
every main session (see [Configuration](configuration.md)). Those sessions still appear in the panel. Read-only forks
always get the rules, because their answers are only read in the panel.
