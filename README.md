# Agent Console

A local review panel that sits next to the Claude Code / Codex CLI terminal.

Every time the agent finishes a turn, a hook sends the reply (and the files it wrote that turn) to a small
server on `127.0.0.1`. The browser panel renders it properly (Markdown, Mermaid, SVG, code highlighting, local
images) and lets you anchor questions on any paragraph. Each question runs in its own read-only fork of the
session, so the main conversation is never touched: nothing from a thread is sent back to it.

Everything runs locally: the server listens on `127.0.0.1` only, the UI is bundled (no CDN), and every
`/api` call needs a token. An optional password-protected HTTPS entry for other computers is off by default (see
"Remote access").

## Requirements

- Windows 11 is the primary target. macOS and Linux should work but are not tested.
- [Node.js](https://nodejs.org/) 22 or newer, with npm.
- [git](https://git-scm.com/), to clone the repository. The server also uses it for the post-run change check;
  outside a git repository that check is skipped.
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (tested with 2.1.302) and/or
  [Codex CLI](https://github.com/openai/codex) (tested with 0.167.0; the Codex `Interrupt` hook needs a version
  that has that event), installed and signed in, with `claude` / `codex` on your `PATH`. The read-only forks run
  these same commands under your own account.

Nothing else is needed: every dependency comes from the public npm registry, and the panel is built locally (no CDN).

## Getting started

Run the install script from a clone. It checks Node.js, npm and Git, builds the project, puts the `agent-console`
command on your PATH and runs `agent-console setup`, which installs the hooks and (when you ask for it) turns on
remote access and start at login. It asks before it changes anything.

Windows (PowerShell):

```powershell
git clone https://github.com/denniszwzh/agent-console.git
cd agent-console
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

Ubuntu:

```bash
git clone https://github.com/denniszwzh/agent-console.git
cd agent-console
./scripts/install.sh
```

`-ExecutionPolicy Bypass` applies to this one run only. If PowerShell refuses to run `agent-console`, use
`agent-console.cmd`. Keep the clone outside OneDrive. Run `agent-console doctor` at any time to check the
installation. See [docs/install.md](docs/install.md) for all options, the doctor checks, client setup and notes for
agents that install it on your behalf.

Keep the folder: the hooks run the scripts in its `dist/hooks/`, so moving or deleting it breaks them (see "Update"
and "Uninstall" below).

### Manual setup

The same thing without the scripts.

#### 1. Clone and build

```
git clone https://github.com/denniszwzh/agent-console.git
cd agent-console
npm install
```

`npm install` also builds the server, hooks and panel into `dist/` (the `prepare` script).

Optional check: `npm test` runs the test suite (a few tests call the real `git`). `npm run test:stress` runs the opt-in stress test that checks the server's event loop stays responsive during the start-up recovery (see below).

#### 2. Put the `agent-console` command on your PATH

```
npm install -g .
```

This links the global command to this folder. If your npm prefix needs administrator rights (common on Linux and
macOS with a system Node), use a Node version manager instead, or skip this step and run `node dist/cli/main.js`
wherever this README says `agent-console`.

#### 3. Install the hooks

```
agent-console install
```

- Claude: adds a `Stop` and a `UserPromptSubmit` hook to `~/.claude/settings.json`.
- Codex: adds `Stop`, `UserPromptSubmit` and `Interrupt` hooks to `~/.codex/hooks.json` (`$CODEX_HOME` is honoured;
  skipped if the directory does not exist, so run Codex once first). The last two drive the "responding" status.
- Both `UserPromptSubmit` hooks also add the panel's drawing rules to a prompt that mentions drawing (see "Charts and
  diagrams").

Each file is shown as a before/after dump of its `hooks` section and only written after you confirm; a backup
(`<file>.agent-console-backup-<timestamp>`) is made first. Existing hooks of other tools are kept. Every command
the installer writes points at this folder's `dist/hooks/` and ends with `--agent-console-hook`, which is how
`uninstall` finds them again.

**Codex trust step:** Codex silently skips hooks it has not been told to trust. After installing, open the Codex
TUI once and run `/hooks` to review and trust the Agent Console hooks (`Stop`, `UserPromptSubmit`, `Interrupt`).
Until then Codex turns will not appear in the panel. Hooks added or changed by a later `install` need the same
trust step.

`agent-console setup` does this step (and the others) in one go.

### Start the panel

```
agent-console
```

Starts the server and opens the browser at `http://127.0.0.1:<port>/auth?token=...` (the console prints the same
URL). The token is stored in `~/.agent-console/token` and stays the same across restarts. Opening that URL once per
browser profile signs the browser in (it sets a cookie); after that `http://127.0.0.1:<port>/` is enough. Running
`agent-console` again while it is already running just opens the browser on the running instance. If the port is
taken by another program you get an `EADDRINUSE` message; change `port` in the config.

Keep it running while you work. Start it once per login, or let `agent-console setup --autostart` start it at
sign-in (a Startup shortcut on Windows, a systemd user service on Ubuntu). Add `--no-open` to start it without
opening the browser; no token is printed then.

Other commands:

| Command | What it does |
| --- | --- |
| `agent-console setup` | Install the hooks and, if you want, remote access and start at login. Safe to re-run; `--yes`, `--no-hooks`, `--remote` / `--no-remote`, `--host`, `--remote-port`, `--autostart` / `--no-autostart` (see [docs/install.md](docs/install.md)). |
| `agent-console doctor` | Check the installation and print a report; `--json` for machines. |
| `agent-console client-kit` | Write the files a remote client needs to trust the certificate; `--out <dir>`. |
| `agent-console --no-open` | Start the server without opening the browser. |
| `agent-console install` / `uninstall` | Add / remove the hooks (see "Manual setup" and "Uninstall"); `uninstall` also removes start at login. |
| `agent-console set-password` | Set the user name and password for the external entry (see "Remote access"). Signs out every remote device. |
| `agent-console logout-all` | Sign out every remote device without changing the password. |

### Use it with Claude Code or Codex

Work in the terminal as usual (`claude` or `codex`, in any project folder). Each time the agent finishes a turn, the
reply appears in the panel under its project, with the files it changed as tabs. Select text in the reply or a file,
ask, and press **Send**; the answer comes from a read-only fork of that session (see "Asking questions"). The main
session does not see the threads; tell it in the terminal what you want it to act on.

### Update

```
git pull
npm install
```

`npm install` rebuilds `dist/`. Restart the panel afterwards (stop the running `agent-console` process and start it
again). The hooks keep working as long as the folder stays where it is; if a new version changes them, run
`agent-console setup` (or `agent-console install`) again and repeat the Codex trust step. `agent-console doctor`
tells you what is out of date. If you moved the folder, run `agent-console setup` again so the hooks and start at
login point at the new place.

### Uninstall

Remove the hooks before you delete the folder:

```
agent-console uninstall
npm uninstall -g agent-console
```

`uninstall` removes only the hooks that `install` added (with the same confirm-and-backup flow), and the start-at-login
entry if `setup` made one. Without a terminal it changes nothing unless you add `--yes`, and it prints an
"Action needed" line. If `install.sh` linked `~/.local/bin/agent-console` (system Node.js on Ubuntu), remove that link
too: `rm ~/.local/bin/agent-console`. Then delete the folder, and `~/.agent-console/` to remove all data. A client that trusted
the certificate can remove it with `setup-client.ps1 -Remove` (Windows) or `bash setup-client.sh --remove` (Ubuntu)
from its kit folder; see [docs/install.md](docs/install.md).

## Configuration

`~/.agent-console/config.json` (the data directory can be moved with the `AGENT_CONSOLE_HOME` environment variable):

| Key | Default | Meaning |
| --- | --- | --- |
| `port` | `4317` | Port on `127.0.0.1`. |
| `concurrency` | `3` | Maximum number of fork runs at the same time. |
| `hardGate` | `false` | Claude only: block your next prompt while a review thread of the latest reply is still being answered. |
| `filePreview` | `"relaxed"` | Which files previews and **Add file** may open. `"relaxed"` blocks only key secret files; `"strict"` also blocks the home folder's dot folders, `AppData`, `.git` and agents' private state. Any other value, or a `config.json` that cannot be parsed, means `"strict"` (with a warning at startup). Read at startup; see "Security notes". |
| `runTimeoutMs` | `600000` | Upper bound for one fork run. On timeout the thread shows `Timed out after N min` and can be retried. |
| `remote` | not set | Optional object that turns on the external (HTTPS) entry; see "Remote access". |
| `remote.enabled` | `false` | The external entry starts only when this is exactly `true`. |
| `remote.hostnames` | none (required) | Non-empty list of the host names or IP addresses clients use to reach this computer. Bare names only: no scheme, port, path or `%zone`. They go into the self-signed certificate and are the only `Host` values the external entry accepts. |
| `remote.port` | `4318` | HTTPS port, an integer from 1 to 65535. |
| `remote.bindHost` | `0.0.0.0` | Address to listen on (all IPv4 interfaces by default). Use a specific address to limit it to one network interface. |
| `remote.sessionDays` | `30` | How long a remote sign-in lasts, an integer from 1 to 3650. Each use extends it (sliding expiry). |
| `remote.certFile`, `remote.keyFile` | not set | PEM certificate and private key of your own (for example a company certificate). Set both or neither. |

## Remote access

By default Agent Console is reachable only from this computer. You can additionally open an HTTPS entry, protected by
a user name and password, so that you can use the same panel from another computer. It is off until you turn it on,
and the local entry (`127.0.0.1`, token) keeps working exactly as before.

The external entry serves the same panel and API, but it accepts only a password sign-in. It never accepts the local
token, and it answers `403` to any `Host` or `Origin` that is not one of `remote.hostnames`.

### Turn it on

1. On the computer that runs Agent Console, run the wizard:

   ```
   agent-console setup --remote --host my-workstation
   ```

   `--host` is a name clients use to reach this computer (repeat it for more names; without it, the names already in
   `config.json` or the detected ones are used). `setup` writes the `remote` block to `~/.agent-console/config.json`
   after showing a diff, creates the self-signed certificate and prints its location and SHA-256 fingerprint, and
   tells you what is still open. Only you can do these:

   - Set the user name and password (at least 12 characters, a scrypt hash is stored in `~/.agent-console/auth.json`):

     ```
     agent-console set-password
     ```

     Typed passwords are not echoed on a terminal; if standard input is piped, the input is visible and the command
     says so. `setup` asks for it when it runs in a terminal without `--yes`.
   - Allow the port through the firewall, in an elevated shell. Agent Console never changes system or firewall
     settings; `setup` prints the command. On Windows (PowerShell, Run as administrator):

     ```powershell
     New-NetFirewallRule -DisplayName "Agent Console remote" -Direction Inbound -Protocol TCP -LocalPort 4318 -Action Allow
     ```

     You can narrow the Windows rule with `-RemoteAddress` or `-Profile Private`. On Ubuntu with ufw:
     `sudo ufw allow 4318/tcp`. Use your own `remote.port` if you changed it.

2. Start (or restart) `agent-console`. The console prints the certificate location and fingerprint, then one address
   per host name:

   ```
   Remote access certificate: C:\Users\you\.agent-console\tls\cert.pem (SHA-256 AB:CD:...)
   Remote access: https://my-workstation:4318/
   ```

3. Make the client kit and copy it to each client (see "Trust the certificate"):

   ```
   agent-console client-kit
   ```

Open the address on the other computer and sign in. The browser stays signed in for `sessionDays` days (each visit
extends it). `agent-console doctor` shows what is still missing.

You can also edit `~/.agent-console/config.json` yourself instead of running `setup`; the keys are in the
Configuration table. Only `enabled` and `hostnames` are required. `hostnames` must list every name or address you will
type in the other computer's browser. Example:

```json
{
  "remote": {
    "enabled": true,
    "hostnames": ["my-workstation", "192.168.1.20"],
    "port": 4318,
    "sessionDays": 30
  }
}
```

If the external entry cannot start, the console prints `Remote access is off: <reason>` and only that entry is
skipped; the local panel still starts. Typical reasons: no password is set yet, an invalid `remote` value, an
unreadable or mismatched `certFile` / `keyFile`, or the port is already in use.

### Trust the certificate

Unless you configure `certFile` and `keyFile`, Agent Console creates a self-signed certificate for `remote.hostnames`
in `~/.agent-console/tls/` (`cert.pem` and `key.pem`). It is valid for 2 years and is renewed automatically at the
next start when less than 30 days remain, when it no longer matches `remote.hostnames`, or when its files are
unusable. Browsers do not trust it by default, so on the other computer do one of these:

- Use the client kit (recommended). On the workstation run `agent-console client-kit`, then copy only the kit folder
  (`~/.agent-console/client-kit` by default, or the `--out` folder; never its parent folder) to the client. On a
  Windows client:

  ```powershell
  powershell -ExecutionPolicy Bypass -File .\setup-client.ps1
  ```

  The script checks the certificate's SHA-256 fingerprint and places it in "Trusted Root Certification Authorities"
  for your account; Windows asks you to confirm. Close every Edge and Chrome window afterwards; they then accept the
  address without a warning. On an Ubuntu client run `bash setup-client.sh` (Chrome and Chromium only). Both scripts
  also take a remove option (`-Remove`, `--remove`). Details: [docs/install.md](docs/install.md).
- Or click through the browser warning once, after checking that the certificate's SHA-256 fingerprint shown by the
  browser equals the one the console printed at startup.

Whenever the certificate is regenerated (the console then prints "A new self-signed certificate was created"), make a
new kit with `agent-console client-kit` and run the client script again on every client.

To use a certificate your clients already trust (for example a company one), set both `remote.certFile` and
`remote.keyFile` to PEM files. Agent Console then uses them as they are, never creates or renews anything, and the
host names you connect with must be covered by that certificate. Use absolute paths (in JSON, forward slashes or
escaped backslashes; `~` is not expanded), and restart agent-console after setting `certFile` and `keyFile`.

### Security notes

- Signing in remotely gives the same powers as the local panel: asking threads (read-only forks that run under your
  account) and sending them. Treat the password like a key to this computer's sessions and use a
  unique one.
- A remote sign-in can also change the sidebar settings (project order and the recent-days filter) and the tour
  progress stored in `ui-settings.json`.
- Five failed sign-ins from one IP address within 15 minutes lock that address out for 15 minutes, and every failed
  sign-in is answered after about a second.
- The session cookie is `__Host-ac_session` (`Secure`, `HttpOnly`, `SameSite=Strict`). Only a hash of each session id
  is stored (`~/.agent-console/sessions.json`).
- `agent-console set-password` signs out every device, and so does `agent-console logout-all`, which keeps the
  password. A running server notices either within a few seconds; open panels return to the sign-in screen. The
  panel's own **Sign out** button ends only that browser's session. If a device is lost or you think the session
  cookie leaked, run `agent-console logout-all`.
- HTTPS protects the password in transit, but expose the port only to networks you trust (a home or office LAN, or a
  VPN). Do not forward it to the internet.
- Signing in is what protects your files. Anyone signed in (locally with the token, remotely with the password) can
  preview any file on this computer that a reply, message or Markdown file links to, and add any file with
  **Add file**, apart from the sensitive places listed below. That list is a second line of defence: it cannot
  recognise every file that holds a secret. Give access only to yourself or to people you would trust with this
  account's files.
- File previews and **Add file** (see "File links") work the same locally and remotely. A file may lie in any folder,
  not only the session's folder; a preview needs the clicked reply, message or file to actually link to it, while
  **Add file** takes any path and needs no link. Text you quote from an added file when you ask a thread is sent
  to that thread's fork, that is, to the model. Which places are blocked depends on `filePreview` in `config.json` (see "Configuration").
- In the default `relaxed` mode only key secret files are blocked:
  - Agent Console's own data folder.
  - File names: `.env*`, keys (`*.pem`, `*.key`, `*.p12`, `*.pfx`, `*.jks`, `*.keystore`), `credential*`,
    `auth.json`, `token.json` / `tokens.json`, `secret.json` / `secrets.json`, `id_rsa*` (and the other SSH key
    names), `.npmrc`, `.netrc`, `_netrc`, `.pypirc` and `.claude.json*`.
  - Credential folders anywhere in a path: `.ssh`, `.aws`, `.gnupg`, `.azure`, `.kube`, `.docker` and `gcloud`.
  - The GitHub CLI token file (`hosts.yml` in a `gh` or `GitHub CLI` folder), and Codex's `secrets` and
    `.sandbox-secrets` (in a `.codex` folder or at the top of `~/.claude` / `~/.codex`).

  Everything else is readable, including the home folder's other dot folders, `AppData`, `.git`, transcripts, and
  agent settings such as `settings.json` and `config.toml`. Some of these can hold tokens: a remote URL in
  `.git/config`, an `env` block in `~/.claude/settings.json`. Use `strict` if that is not acceptable.
- With `"filePreview": "strict"` everything above is blocked, and also:
  - `.git`, anywhere in a path.
  - In the home folder, every entry whose name starts with a dot (`.config`, `.docker`, `.kube`, `.git-credentials`,
    `.gitconfig`, ...) and `AppData` / `Library`, where tools keep settings and credentials; also the folders named by
    `APPDATA`, `LOCALAPPDATA` and `XDG_CONFIG_HOME` wherever they are. The system temp folder (`%TEMP%`, under
    `AppData` on Windows) is exempt from these two rules only, so scratch files agents link to stay readable; the
    other rules still apply inside it. A `TEMP` set to the home folder, a drive root or `~\AppData` earns no exemption.
  - In a repository's `.claude` or `.codex` folder, transcripts, snapshots, settings and similar state, while `rules`,
    `skills`, `agents`, `commands` and the like stay readable. In the global `~/.claude` and `~/.codex` (or
    `CLAUDE_CONFIG_DIR` / `CODEX_HOME`) only `rules`, `skills`, `agents`, `commands`, `hooks`, `output-styles`,
    `prompts`, `worktrees`, `CLAUDE.md`, `AGENTS.md` and, of `plugins`, only `plugins/cache` and
    `plugins/marketplaces` are readable (the rest of `plugins`, such as plugin data, is blocked).

  A path that leads into a blocked place through a junction or symbolic link is answered as if the file did not
  exist ("File not found or not readable" in a preview, "file not found" for **Add file**). Older versions limited
  both to the session's folder, its project root and its git work tree root.
- `/svg-frame` is served without signing in, like the panel's own page: it holds no data. It runs the script of an SVG
  in a reply inside a sandboxed frame with an opaque origin (no cookies, no panel API, no network requests, no
  navigation to another host); see "Charts and diagrams". Only open replies from agents whose input you are willing to
  run in that frame.

## Hook time budget

The hooks never break the CLI. If the server is not running they exit silently. Each hook has a hard budget of
about 3 seconds (stdin read up to 1.5 s, each server call times out after 2 s, the process exits at 3 s no matter
what). Forked sessions (`AGENT_CONSOLE_FORK=1`) are ignored by the hooks. The `UserPromptSubmit` hooks print nothing
except the drawing rules for a prompt that mentions drawing (see "Charts and diagrams"). The Codex hook prints them
before it calls the server; the Claude hook waits at most 1 second for the server's answer (which can block the
prompt) and then prints them anyway, so a slow or stopped server cannot cut them off.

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

The sidebar groups sessions by project. A session's project is the folder holding its `.git`; a git worktree (including
Claude Code's `.claude/worktrees/<name>`, even after it was deleted) is listed under its main repository with the
worktree name on its second line. Groups are ordered the way you arranged them; projects you have not placed yet
sit on top, newest reply first. Each group can be collapsed (the panel remembers it). Claude sessions are marked in
orange, Codex sessions in green. Each session shows how long ago it last changed (hover over it for the exact time);
the selected one is tinted with a bar at its left edge. A long worktree name wraps in the list, so it can always be
read in full.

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
(the + button at the right end of the tab strip) belongs to it. Earlier turns are read-only; their changed files open
as temporary tabs.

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

### Tour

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

### Sidebar: pinning and width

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

### Reading width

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

### Keyboard shortcuts

Press **?** (outside a text field) or the keyboard button at the right end of the conversation header to list the
shortcuts: **Alt+S** (hold) for the quick switcher, **Alt+[**, **Alt+]** and **Alt+0** for the reading width,
**Ctrl+Enter** to send the question or follow-up you are typing, and **Esc** to cancel it or close a dialog. Esc or a
click outside closes the list. The buttons these keys stand for say so in their tooltips. The list's **Take the tour**
button starts the tour (see "Tour"); in the tour, **Right** / **Left** move between its steps and **Esc** closes it.

### File links

Clicking a file link in a reply or a message opens a read-only preview tab beside the conversation's other tabs. The
target line (or range) is highlighted and scrolled to the centre. Recognised forms: `path`, `path:42`, `path:42-50`,
`path:42:7`, `path#L42`, `path#L42-L50`, absolute paths (Windows `C:\...` or `C:/...`, and POSIX) and `file://` URLs
on the local host. Relative paths are resolved against the session folder. The session folder is wherever the
agent's shell was when the turn ended, so after a `cd` a path written from the repository root may not exist there;
such a path in a reply or message (link or image) is then looked up once more from the root of the git work tree
(for a git worktree, the worktree itself, never its main repository). Links inside a Markdown file tab are resolved
against that file's folder only. A `.md` link without a line shows the rendered document; with a line it shows
the source. Ordinary web links still open in a new browser tab.

- The preview shows the file as it is on disk now, not as it was when the reply was written. Only the first 1 MB of a
  larger file is shown, files over 5000 lines are shown without syntax colouring, and binary files are not shown,
  except an image that a reply or message links to, which the preview shows as the picture.
- Links to the same file written in different ways reuse one tab. Links inside a preview are not clickable.
- **Add to review** adds the previewed file to the latest turn's review and switches to its tab. It appears only while
  the latest turn is open. If the file is already in the review, clicking it just switches to that tab; afterwards
  the button reads **Open in review**.
- A refused file shows the reason. A file that is missing or cannot be read shows "File not found or not readable".

Which files can be opened is described under "Security notes" below.

### Charts and diagrams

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

- Window: the first run looks back 30 days. Later runs start from the last time the server was seen running (it
  records that every 60 seconds), minus 5 minutes of slack. The first start after upgrading from a version that
  judged a session by its latest unit also looks back 30 days, once.
- Matching: every turn in the window is compared with the session's existing units one by one, so a session whose
  later turns were captured still gets its earlier missing turns, and a gap between captured turns is filled. A unit
  stands for the last turn that ended before it was created; one that cannot be placed by time is matched by its
  reply. Turns that only fill in older history are added as stale units and never replace the session's open one.
- Copies: a resumed or forked session copies its parent's history into its own transcript. A turn found in several
  sessions is recovered once: not at all when one of them already has a unit for it, otherwise in the session that
  started first.
- Skipped: non-interactive sessions (`claude -p` and Agent SDK sessions, whose entrypoint starts with `sdk-`; Codex
  sessions whose source is not `cli` or `vscode`, such as `codex exec`) and forked sessions. The log counts the
  skipped Codex sessions by source (for example `exec=1`). A turn with no known working directory is skipped too.
- Files: only the newest recovered turn of a session gets a file snapshot, and only when the session has no newer
  live turn. The snapshot shows the file contents as they are at start-up, not as they were at the end of that turn.
  Other recovered turns show the reply and the prompts, and the panel says "Contents were not saved for this
  recovered turn." instead of file contents.
- A turn still running when Agent Console starts is not recovered at that start. It shows as responding and is
  captured by the `Stop` hook when it ends (or by a later start, if the server is down again by then). A turn that
  has already written its final reply but whose `Stop` has not reached the server yet is read again on the next
  start, in case that `Stop` never arrives.
- Recovered units are marked "Recovered" in the panel. They do not trigger notifications.
- `~/.agent-console/reconcile.json` holds the last-seen time, a mark while recovery is running, and the transcript
  files to retry on the next start. If the server stops before recovery finishes, the next start goes over the same
  period again; units created in the meantime are not recovered twice. A transcript that cannot be read is tried
  again on later starts, five attempts in all; after that its session is recovered from its other copies, if any.

## Asking questions

Select text in a reply, a changed file or an answer (or use the Ask button beside a paragraph; once a paragraph has threads, the button shows how many), type the question and press
**Send**: the thread is created and its fork starts answering at once. A question on an answer opens a nested thread,
forked from that answer's session. In an answered thread, **Follow up** continues in the same fork. Each thread is sent on
its own, whenever you like; there are no drafts to collect first.

Sent the wrong question? Press **Stop** while the thread is answering. Its fork is killed at once (or, if it was still
waiting for a free slot, never starts), and whatever answer arrived so far stays. A stopped thread can be followed up
(the fork is told its previous reply was stopped, so it does not carry on with it), retried, or deleted when no other
thread hangs from it.

While the active turn has threads, the bar at the bottom of the conversation lists them by state (answered, answering,
draft, error, stopped); click one to go to the first thread in that state.

Threads stay in the panel: nothing from them reaches the main session. When the main session moves on, the earlier
reply becomes read-only history, and its questions and answers stay readable.

## Read-only forks

- Claude forks run with `--tools Read,Grep,Glob,Bash,PowerShell`, `--strict-mcp-config`, `--permission-mode default`,
  `--setting-sources project,local` (your user-level hooks and plugins stay out) and a `--settings` file with a
  PreToolUse guard for every tool: Read, Grep and Glob are left to Claude Code's normal permission checks (so a read
  outside the project folder is refused) except UNC and device paths, which are denied; Bash and PowerShell may run
  only a small read-only command list; every other tool is denied (the file also forces `disableAllHooks: false`, so
  a repository cannot switch the guard off).
- Forks keep the main session's tool definitions on purpose (no `--disallowedTools`): removing a tool changes the
  start of the request, so the fork could not reuse the main session's prompt cache and would pay to re-cache the
  whole conversation. `--tools` makes Claude Code refuse the other tools without changing the definitions, and the
  guard hook blocks them as a second layer. `scripts/measure-fork-cache.mjs` measures the cache reuse and probes the
  guard against the real CLI (it costs real tokens).
- Codex forks run with `-s read-only`, `--disable plugins`, `--disable apps`, `-c features.hooks=false` and every
  configured MCP server disabled by name.
- Before and after every run the server fingerprints `git status`; any change shows as a warning in the turn.

## Known limitations

- Claude plan-mode plans (ExitPlanMode) are not captured; plans written to files are.
- Answers stream per message, not per token.
- Only the newest review unit of a session can take new questions; older ones become read-only history (threads
  still unsent or being answered at that point are marked expired).
- Codex: only `apply_patch` edits are detected as changed files, also when Codex applies the patch from code mode
  (read from the rollout's `FileChange` items). Files written by shell commands are found only by the end-of-turn
  scan (see above); add others with **Add file**. A Codex turn without a rollout path yields no files; deletions (and, in older rollouts without `FileChange` items, the source of a move) are shown as errors.
- Codex forks fail with a clear error if `codex mcp list` cannot be read or an MCP server name is not a plain
  `[A-Za-z0-9_-]` key (it could not be disabled).
- Managed (policy) Claude settings outrank the fork's own settings; a managed `disableAllHooks` would turn the guard off.
- Images are served from the live file (binary files are not snapshotted).
- CommonMark treats `\` in a link target as an escape, so a Windows path such as `C:\repo\_build\x` can lose a
  backslash and fail to open. Write the path with `/`, or wrap the target in `<...>`.
- No CLI version check at startup.

## License

MIT. See [LICENSE](LICENSE).

The panel bundles IBM Plex Sans and JetBrains Mono, both under the SIL Open Font License 1.1.
