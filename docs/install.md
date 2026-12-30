# Installing Agent Console

This page is for people, and for coding agents installing Agent Console on a user's behalf. It describes what the
scripts and commands really do. Supported: Windows 11 and native Ubuntu. Under WSL the local panel works; remote
access and start at login are not supported.

## Requirements

- Windows 11 (the primary target) or Ubuntu. macOS should work but is not tested.
- [Node.js](https://nodejs.org/) 22.12 or newer, with npm.
- [git](https://git-scm.com/), to clone the repository. The server also uses it for the post-run change check;
  outside a git repository that check is skipped.
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code) (tested with 2.1.302) and/or
  [Codex CLI](https://github.com/openai/codex) (tested with 0.167.0; the Codex `Interrupt` hook needs a version
  that has that event), installed and signed in, with `claude` / `codex` on your `PATH`. The read-only forks run
  these same commands under your own account.
- Claude Code 2.1.139 or newer for the hooks on Windows, and 2.1.295 or newer to ask Claude a question in the panel
  (on every system).

Nothing else is needed: every dependency comes from the public npm registry, and the panel is built locally (no CDN).

## Quick start

### Windows workstation

You need Node.js 22.12 or newer (with npm) and Git. In PowerShell:

```powershell
git clone https://github.com/denniszwzh/agent-console.git
cd agent-console
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1
```

`-ExecutionPolicy Bypass` applies to this one run only; it does not change any system or user setting. The script
checks Node.js, npm and Git, runs `npm install` and `npm install -g .` in the clone, then runs `agent-console setup`.
Extra options go after the script name and are passed to `setup`, for example `--no-remote` or `--yes`.
`--skip-install` skips both npm steps and only runs `setup` (the clone must already be built).

If PowerShell refuses to run `agent-console` (script execution is disabled), run `agent-console.cmd` instead.

Do not keep the clone inside OneDrive. Syncing can lock files in `node_modules`, and the hooks and start at login
point at this folder. The script warns when it sees `OneDrive` in the path.

### Ubuntu workstation

You need Node.js 22.12 or newer (nvm or NodeSource; see the message the script prints), npm and Git.

```bash
git clone https://github.com/denniszwzh/agent-console.git
cd agent-console
./scripts/install.sh
```

The script runs `npm install`, then makes `agent-console` available without sudo: with `npm install -g .` when the
global npm folders are writable (for example Node.js from nvm), otherwise by linking `~/.local/bin/agent-console` to
`dist/cli/main.js`. It never edits npm settings, `~/.npmrc` or shell profiles. If `~/.local/bin` is not on `PATH`
yet, it says so (Ubuntu's `~/.profile` adds it at the next login). It then runs `agent-console setup` with the
remaining options. `--skip-install` skips the npm steps and the link.

Both scripts warn when neither `claude` nor `codex` is on `PATH`. Exit code: the exit code of `setup`, or 1 when a
check or an install step fails.

### Client computer

A computer that only opens the remote panel needs no install. Make a client kit on the workstation
(`agent-console client-kit`) and run the script inside it; see "Client setup".

### WSL

The scripts and `setup` run under WSL, and the local panel and hooks work. Remote access and start at login are not
supported there: `setup` and `doctor` only say so. Keep the clone in the Linux file system (for example
`~/agent-console`), not under `/mnt/c`; `install.sh` warns about that.

## Manual setup

The same thing without the scripts.

### 1. Clone and build

```
git clone https://github.com/denniszwzh/agent-console.git
cd agent-console
npm install
```

`npm install` also builds the server, hooks and panel into `dist/` (the `prepare` script).

Optional check: `npm test` runs the test suite (a few tests call the real `git`). `npm run test:stress` runs the opt-in stress test that checks the server's event loop stays responsive during the start-up recovery (see [How it works](how-it-works.md#turns-finished-while-agent-console-was-not-running)).

### 2. Put the `agent-console` command on your PATH

```
npm install -g .
```

This links the global command to this folder. If your npm prefix needs administrator rights (common on Linux and
macOS with a system Node), use a Node version manager instead, or skip this step and run `node dist/cli/main.js`
wherever the documentation says `agent-console`.

### 3. Install the hooks

```
agent-console install
```

- Claude: adds a `Stop` and a `UserPromptSubmit` hook to `~/.claude/settings.json`.
- Codex: adds `Stop`, `UserPromptSubmit` and `Interrupt` hooks to `~/.codex/hooks.json` (`$CODEX_HOME` is honoured;
  skipped if the directory does not exist, so run Codex once first). The last two drive the "responding" status.
- Both `UserPromptSubmit` hooks also add the panel's drawing rules to a prompt that mentions drawing (see
  [Charts and diagrams](panel.md#charts-and-diagrams)); `drawingHints` in `config.json` turns this off for Claude
  sessions opened by Claude Desktop or Orca, or for all sessions.

Each file is shown as a before/after dump of its `hooks` section and only written after you confirm; a backup
(`<file>.agent-console-backup-<timestamp>`) is made first. Existing hooks of other tools are kept. Every command
the installer writes points at this folder's `dist/hooks/` and ends with `--agent-console-hook`, which is how
`uninstall` finds them again.

**The hook launcher.** The hook commands do not call `node` directly. They run a small script,
`~/.agent-console/bin/hook.cmd` (Windows) or `hook.sh` (Ubuntu), which finds Node.js, so the hooks keep working when
Node.js moves. `install` writes it, and every start of the panel updates it. It belongs to the data folder that was in
use at install time (`AGENT_CONSOLE_HOME`), so use the same value for the panel.

**When `install` leaves the hooks alone.** It says why, and `install` exits with code 1:

- Windows only: the path of the data folder or of the Agent Console folder contains `^`, `%`, `$`, a backtick or a
  curly quote (`“ ” „`), or contains one of `& ( ) ; , =` and no space. Windows shells cannot pass such a path on.
  Move the folder, or for the data folder set `AGENT_CONSOLE_HOME` to another one. Neither agent's hooks are changed.
- Windows only: Claude Code is older than 2.1.139, or its version cannot be read (check `claude --version`). The
  Claude hooks are not changed; the Codex hooks are still installed. Without `claude` on `PATH`, the Claude hooks are
  installed with a note about the version they need.

**Codex trust step:** Codex silently skips hooks it has not been told to trust. After installing, open the Codex
TUI once and run `/hooks` to review and trust the Agent Console hooks (`Stop`, `UserPromptSubmit`, `Interrupt`).
Until then Codex turns will not appear in the panel. Hooks added or changed by a later `install` need the same
trust step.

`agent-console setup` does this step (and the others) in one go.

## Start the panel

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

## Update

```
git pull
npm install
```

`npm install` rebuilds `dist/`. Restart the panel afterwards (stop the running `agent-console` process and start it
again). The hooks keep working as long as the folder stays where it is. `agent-console doctor` tells you what is out
of date. If you moved the folder, run `agent-console setup` again so the hooks and start at login point at the new
place.

If a new version changes the hook commands (as the hook launcher did: `doctor` then says the hooks use the old
command), do this in order:

1. Restart the panel, so that it writes the launcher. The old hooks keep working meanwhile.
2. Run `agent-console install` (or `agent-console setup`).
3. In Codex, run `/hooks` and trust the hooks again.
4. Restart the Claude Code and Codex sessions that were already open.

## If Node.js moved

The panel shows **Node.js was moved or removed. Restart Agent Console.** when the Node.js it was started with is no
longer there (an upgrade, a version manager, a renamed folder). On the computer that runs Agent Console:

1. Open a new terminal and check that `node --version` shows 22.12 or newer. If Node.js was removed or is older, install
   it first, then open another new terminal. Use this terminal for the next steps: an old one can still point at the
   old Node.js.
2. If `agent-console` is no longer found (the global command can move with Node.js), run `npm install -g .` in the
   Agent Console folder, or on Ubuntu with a system Node.js run
   `./scripts/install.sh --no-hooks --no-remote --no-autostart` again.
3. If you set up start at login, point it at the new Node.js (on Ubuntu it also records this terminal's `PATH`):

   ```
   agent-console setup --no-hooks --no-remote --autostart
   ```

   It shows the start-at-login file and asks `Apply? (y/N)`: answer `y`. The two `--no-` options leave your hooks and
   remote access as they are. (The `agent-console setup --autostart` in the notice works too, but it also goes through
   the hooks and remote access, and may ask about them.) If it prints `Start at login: already set up.` and asks
   nothing, the entry is already right: go on to the next step.
4. Stop Agent Console and start it again:
   - Windows: close its window (or press Ctrl+C in the terminal it runs in), then run `agent-console`.
   - Ubuntu with start at login: `systemctl --user restart agent-console`
   - Otherwise: press Ctrl+C in its terminal, then run `agent-console`.

The notice then goes away, and the launcher records the new Node.js. Until then the hooks use the `node` on the
client's `PATH`, so most of the time no reply is lost and no client needs a restart. A client whose `PATH` is out of
date skips its hooks silently, and one whose `PATH` has a Node.js older than 22 loses the events without a message;
turns missed that way are
[recovered at the next start](how-it-works.md#turns-finished-while-agent-console-was-not-running).

Hooks installed before the launcher run `node` from the client's `PATH`. To get them going again at once, restart the
Claude Code or Codex client (from a new terminal, so that it sees the new `PATH`), then follow
[Update](#update) to replace them.

## Uninstall

Remove the hooks before you delete the folder. Use the version that installed them, or a newer one: an older Agent
Console does not recognise the Claude hooks of a newer one on Windows, so it leaves them or adds a second set.

```
agent-console uninstall
npm uninstall -g agent-console
```

`uninstall` removes only the hooks that `install` added (with the same confirm-and-backup flow), and the start-at-login
entry if `setup` made one. The launcher in `~/.agent-console/bin/` stays, for clients that are still open with the old
settings. Without a terminal it changes nothing unless you add `--yes`, and it prints an
"Action needed" line. If `install.sh` linked `~/.local/bin/agent-console` (system Node.js on Ubuntu), remove that link
too: `rm ~/.local/bin/agent-console`. Then delete the folder, and `~/.agent-console/` to remove all data. A client that trusted
the certificate can remove it with `setup-client.ps1 -Remove` (Windows) or `bash setup-client.sh --remove` (Ubuntu)
from its kit folder; see "Client setup".

## Commands

| Command | What it does |
| --- | --- |
| `agent-console` | Start the server and open the browser. |
| `agent-console setup` | Set up hooks, remote access and start at login. Safe to re-run. |
| `agent-console doctor` | Check the installation and print a report. Read-only. |
| `agent-console client-kit` | Write the files a remote client needs. |
| `agent-console install` | Add the hooks only (`setup` does this too). |
| `agent-console uninstall` | Remove the hooks, and start at login. |
| `agent-console set-password` | Set the user name and password for the remote entry; signs out remote sessions. |
| `agent-console logout-all` | Sign out every remote session without changing the password. |

Options:

| Option | Applies to | Meaning |
| --- | --- | --- |
| `--no-open` | server start | Start without opening the browser (no token is printed). |
| `--yes` | `setup`, `install`, `uninstall` | Answer yes to every confirmation. Never sets a password. |
| `--no-hooks` | `setup` | Do not install the hooks. |
| `--remote` / `--no-remote` | `setup` | Turn remote access on, or skip it. Both together is an error. |
| `--host <name>` | `setup` | A name clients use to reach this computer. Repeatable. Without it, existing `remote.hostnames` or the detected names are used. |
| `--remote-port <n>` | `setup` | Port of the remote entry, 1-65535 (default 4318). |
| `--autostart` / `--no-autostart` | `setup` | Start at sign-in, or not. Both together is an error. |
| `--json` | `doctor` | Print the report as JSON (`{ "checks": [...] }`). |
| `--out <dir>` | `client-kit` | Output folder (default `~/.agent-console/client-kit`). |
| `-h`, `--help` | all | Show the usage text. |

### setup

`setup` runs four steps and ends with a summary of what is done, what needs action and what failed:

1. Hooks: the same diff-confirm-backup flow as `agent-console install` for `~/.claude/settings.json` and, if
   `~/.codex` exists, `~/.codex/hooks.json`.
2. Remote access: with `--remote` (or a yes when asked) it writes `remote.enabled` and `remote.hostnames` (and
   `remote.port`) to `~/.agent-console/config.json` after a diff and a confirmation, then checks the password,
   creates or reuses the self-signed certificate (printing its path and SHA-256 fingerprint), and checks the
   firewall. It never sets `remote.certFile` / `remote.keyFile`.
3. Start at login: a Startup shortcut on Windows, a systemd user service on Ubuntu. It shows the file it writes.
4. Summary.

Every change to a settings file shows a diff, asks, makes a backup `<file>.agent-console-backup-<timestamp>`, then
writes atomically.

Input rules:

- With a terminal and no `--yes`, `setup` asks questions.
- With `--yes`, every confirmation is a yes. It still never asks for or sets a password.
- `install` and `uninstall` follow the same rules: `--yes` answers yes, a terminal asks, and without a terminal they ask
  nothing, change nothing and end with an "Action needed" line (exit code 0). Flags that do not apply to a command are
  a usage error.
- Without a terminal (stdin or stdout is not a TTY), it asks nothing and writes nothing that needs a confirmation.
  Each such step is listed under "Action needed" ("was not changed: no terminal to confirm in").

Things `setup` only tells you to do, because only the user can do them: `agent-console set-password`, the elevated
firewall command (`New-NetFirewallRule -DisplayName "Agent Console remote" -Direction Inbound -Protocol TCP
-LocalPort 4318 -Action Allow` on Windows, `sudo ufw allow 4318/tcp` on Ubuntu with ufw active), trusting the hooks
in Codex (`/hooks`), `agent-console client-kit` after the certificate was created or regenerated, and restarting a
running `agent-console` after the certificate changed.

Exit code: 1 when the summary lists errors, otherwise 0 (also when "Action needed" is not empty).

### doctor

Prints one line per check with a tag (`[ok]`, `[missing]`, `[action]`, `[?]`, `[error]`, `[skip]`) and a `fix` line
where there is one. It writes nothing. Exit code: 1 when any check is `error` or `missing`, otherwise 0. With
`--json` the same checks are printed as `{ "checks": [{ "id", "status", "message", "fix?" }] }`; the statuses are
`ok`, `missing`, `action-needed`, `unknown`, `error`, `skipped`.

### client-kit

Writes `.agent-console-client-kit` (a marker file), `README.txt`, `cert.pem`, `setup-client.ps1` and
`setup-client.sh` into the output folder. Only the public certificate goes in; never the private key. The folder
must be missing, empty, or an earlier kit; anything else is refused ("choose another --out"). It also refuses, with
exit code 1, when remote access is not turned on or not valid ("Run agent-console setup --remote first"), when
`config.json` cannot be read, and when you use your own `remote.certFile` (clients already trust it). If the
certificate had to be regenerated it says so; restart `agent-console` before using the kit. On success it prints the
folder and the certificate fingerprint, and: copy only this folder to the client.

### Exit codes

| Command | 0 | 1 |
| --- | --- | --- |
| `setup` | no errors | errors listed in the summary |
| `doctor` | no `error` / `missing` check | at least one |
| `client-kit` | kit written | no kit written |
| `set-password`, `logout-all` | done | failed |
| any | | a usage error (unknown command, bad or contradicting option) |

## For agents installing on a user's behalf

Ask first, then act. Two things need the user's explicit consent in this conversation:

- `--yes`. It skips the diff confirmation for `~/.claude/settings.json` and the Codex hooks. Ask the user whether
  you may modify those files, and run with `--yes` only after a yes.
- Turning on remote access (`--remote`, or answering yes to it). It opens a password-protected HTTPS port to the
  network. Without a clear request for it, pass `--no-remote`.

Recommended sequence, from the clone:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1 --yes --no-remote
agent-console doctor --json
```

On Ubuntu: `./scripts/install.sh --yes --no-remote`, then `agent-console doctor --json`. Then act on each check by
its `status`: `ok` and `skipped` need nothing; `missing`, `error` and `action-needed` carry a `fix` or an
explanation (see "doctor checks"). Without a terminal, `setup` without `--yes` changes nothing and reports
"Action needed"; that is the safe default, not an error.

Rules:

- Never put a separate double-dash argument between the script name and its options. Write the options directly after the script name, as in the sequence above.
- On Windows always call scripts as `powershell -ExecutionPolicy Bypass -File <script> ...`.
- If `agent-console` is refused by PowerShell, use `agent-console.cmd`.
- Never read, print, copy or move these files in the data directory: `key.pem`, `auth.json`, `sessions.json`,
  `token`. Only `cert.pem` ever leaves the workstation. To know whether a password exists, check that `auth.json`
  exists; do not open it.
- Never set `remote.certFile` or `remote.keyFile` to fix a certificate problem. That replaces the generated
  certificate; to use a company certificate is the user's decision.
- Never choose, type or log a password.
- Do not run elevated commands yourself.

Only the user can do these; give the exact command or instruction and wait for the result:

- Setting the password: `agent-console set-password`.
- The elevated firewall command (PowerShell "Run as administrator" on Windows, `sudo` on Ubuntu).
- The Windows certificate confirmation dialog, when importing the certificate and when removing it (`-Remove`).
- Trusting the hooks in Codex: open `codex` and run `/hooks`.

## doctor checks

`agent-console doctor` runs these checks, in this order.

| Id | Meaning and fix |
| --- | --- |
| `platform` | Windows, Linux, WSL or other. Always `ok`; for WSL it notes that remote access and start at login are unsupported. |
| `node` | Node.js 22.12 or newer. When older, `doctor` and every other command only print that Node.js is too old (on stderr, also with `--json`) and exit with 1: install Node.js 22.12 or newer. |
| `claude-cli` | `claude` on PATH. `skipped` when only `codex` is installed; `missing` when neither is installed: install Claude Code or Codex. It does not check the version that questions in the panel need (2.1.295 or newer); the panel says so when you ask. |
| `codex-cli` | `codex` on PATH. `skipped` when not installed. |
| `claude-hooks` | The Stop and UserPromptSubmit hooks in `~/.claude/settings.json`. `missing` with fix `agent-console install` when absent, pointing at another folder, or still the old `node ...` command; when `install` would refuse to write them, the message gives that reason and no fix. Fix `npm run build` when a hook script is missing. On Windows `action-needed` when the hooks are installed but Claude Code is older than 2.1.139. `error` when the file cannot be read. `skipped` without Claude Code. |
| `codex-hooks` | The Stop, UserPromptSubmit and Interrupt hooks in `~/.codex/hooks.json`. Same statuses and fixes as `claude-hooks`, without the Claude Code version. `skipped` when `~/.codex` does not exist (run Codex once first). |
| `codex-trust` | `action-needed` whenever the Codex hooks are installed: doctor cannot see Codex's trust state, so open `codex` and run `/hooks` to trust them. `skipped` otherwise. |
| `hook-launcher` | Runs the hook launcher the way the installed hooks do, with only the system folders on `PATH` (on Windows for Codex: in `cmd` and each PowerShell found). `skipped` when no installed hook uses it; `missing` with fix `agent-console install` without the launcher file; `action-needed` with fix `restart Agent Console` when the file is damaged or the Node.js it records is gone; `error` when it fails in a shell or finds Node.js older than 22.12. It does not test clients that are already open. |
| `server` | Whether Agent Console is running. Not running is `action-needed` (fix: `agent-console`), not an error: starting it is a normal next step. |
| `file-preview` | The `filePreview` mode in `config.json`. `ok` with the mode (`relaxed` when not set); `action-needed` for any other value, which the server treats as `strict`; `error` when `config.json` cannot be read or parsed: the server then uses the default settings with `strict` file previews. |
| `remote-config` | The `remote` block in `config.json`. `skipped` when not set up or turned off; `error` for invalid JSON, an invalid block, or `remote.port` equal to `port`; `action-needed` under WSL; `ok` with the addresses otherwise. |
| `remote-password` | Whether `auth.json` exists (its content is not read). `missing` with fix `agent-console set-password`. `skipped` when remote access is not active. |
| `remote-cert` | The generated certificate: `missing` when none exists yet (fix: `agent-console setup --remote` or start the server); `action-needed` when it is unusable, expiring, not yet valid or does not match `remote.hostnames` (a new one is created at startup and clients must import it again); `ok` with the expiry date and SHA-256. `ok` for your own `certFile`. |
| `firewall` | Whether the remote port is open. `action-needed` with the elevated command as `fix`; `unknown` when it cannot be told; on Windows only the rule name `Agent Console remote` is checked, not its port. `skipped` when remote access is not active. |
| `autostart` | Start at login. `ok`, `action-needed` when the entry points at another install (fix: `agent-console setup --autostart`), `skipped` when not set up (optional) or unsupported. |

## Client setup

The client is the computer whose browser opens `https://<host>:4318/`. The certificate is self-signed, so the
client must trust it once. Do it with the kit instead of by hand.

On the workstation (after `agent-console setup --remote` and `agent-console set-password`):

```
agent-console client-kit
```

Copy only the kit folder to the client (by default `~/.agent-console/client-kit`; use `--out <dir>` to put it
elsewhere). Do not copy its parent folder `.agent-console`, which holds the private key and the password hash.

### Windows client (Edge and Chrome)

```powershell
powershell -ExecutionPolicy Bypass -File .\setup-client.ps1
```

The script checks that `cert.pem` has the fingerprint printed by `client-kit`, then adds it to your own
"Trusted Root Certification Authorities" store (no administrator rights, other users are unaffected). Windows shows a
security dialog; choose Yes. The certificate is named `Agent Console (<first host name>)`. Close every Edge and Chrome
window, then open the address the script prints.

- `-CheckOnly` only checks the fingerprint.
- `-Remove` removes the certificate again. Windows asks for a confirmation here too; choose Yes.
- Older Agent Console certificates for the same name are only listed, with the command to remove each one. Removing
  them is your choice.
- Repeating the script when the certificate is already trusted changes nothing.

### Ubuntu client (Chrome and Chromium only)

```bash
bash setup-client.sh
```

It needs `openssl` and `certutil` (`sudo apt install libnss3-tools`; the script prints the command, it never uses
sudo). It adds the certificate to your user's NSS database (`~/.pki/nssdb`, and the Chromium snap's copy if it
exists) under the nickname `agent-console-<first host name>`. Quit Chrome or Chromium completely and start it again.
Firefox is not handled. This script has not been verified on a physical Ubuntu desktop. `--check-only` only checks
the fingerprint; `--remove` removes the certificate.

### When the certificate is regenerated

The server creates a new certificate when fewer than 30 days of validity remain, when `remote.hostnames` changes, or
when the files in `~/.agent-console/tls/` are missing or unusable (`setup` and the server print "A new ... certificate
was created"). Then:

1. Restart `agent-console` so it serves the new certificate.
2. Run `agent-console client-kit` again (it overwrites an earlier kit in the same folder).
3. Copy the new kit to each client and run the client script again.

### Windows firewall and node.exe

On the workstation, the first time Node.js listens on a public port Windows may ask whether to allow it. If that
prompt is cancelled, Windows adds Block rules for `node.exe` that override the allow rule `Agent Console remote`.
Remove those Block rules in "Windows Defender Firewall with Advanced Security" under Inbound Rules. `setup` and
`doctor` repeat this note.

## Troubleshooting remote access

| Browser or client shows | Meaning |
| --- | --- |
| `NET::ERR_CERT_AUTHORITY_INVALID` | The certificate is not trusted yet: run the client script, and close every browser window afterwards. |
| `NET::ERR_CERT_COMMON_NAME_INVALID`, or a plain `403` | The name typed is not in `remote.hostnames`. Add it (`agent-console setup --remote --host <name>`), restart, make a new kit and trust it again. |
| Timeout or refused | Network or firewall: run `agent-console doctor`, check `firewall`, `remote.bindHost` and that the server runs. |

The remote entry is off when the server prints `Remote access is off: <reason>`; fix the reason first (often a
missing password).
