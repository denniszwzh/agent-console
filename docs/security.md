# Security

What a read-only fork may do, who can reach the panel, and which files it will show.

## Read-only forks

- Claude forks run with `--tools Read,Grep,Glob,Bash,PowerShell`, `--strict-mcp-config`, `--permission-mode default`,
  `--setting-sources project,local` (your user-level hooks and plugins stay out) and `--settings` with a
  PreToolUse guard for every tool: Read, Grep and Glob are left to Claude Code's normal permission checks (so a read
  outside the project folder is refused) except UNC and device paths, which are denied; Bash and PowerShell may run
  only a small read-only command list; every other tool is denied (the settings also force `disableAllHooks: false`, so
  a repository cannot switch the guard off).
- The guard is started directly, without a shell or `PATH`, by the full path of the Node.js that runs the panel, and
  it fails closed (`onFailure: "block"`): a guard that cannot start, crashes or times out blocks the tool. This needs
  Claude Code 2.1.295 or newer; with an older one, and when Node.js or the guard script is gone, the question is
  refused before Claude Code starts.
- Forks keep the main session's tool definitions on purpose (no `--disallowedTools`): removing a tool changes the
  start of the request, so the fork could not reuse the main session's prompt cache and would pay to re-cache the
  whole conversation. `--tools` makes Claude Code refuse the other tools without changing the definitions, and the
  guard hook blocks them as a second layer. `scripts/measure-fork-cache.mjs` measures the cache reuse and probes the
  guard against the real CLI (it costs real tokens).
- Codex forks run with `-s read-only`, `--disable plugins`, `--disable apps`, `-c features.hooks=false` and every
  configured MCP server disabled by name.
- On Windows the panel finds `claude`, `codex`, `git` and every other program it starts through `PATH` only, so a
  `claude.exe` inside a project folder is not started in their place. For this it sets
  `NoDefaultCurrentDirectoryInExePath` for itself at start. Codex inherits that during a question, so a command it runs
  with `cmd.exe` needs `.\` in front of a program in the current folder (`.\tool.exe`), as PowerShell always does.
  Claude Code sets the same variable by itself. The panel changes nothing for windows you open yourself.
- When a conversation's git worktree was deleted, its questions run from the main repository (see [Deleted
  worktrees](how-it-works.md#deleted-worktrees)) and must not get more access than before. The guard then also refuses Read,
  Grep and Glob, which Claude Code would now allow there, and the main folder's `.claude/settings.local.json` is not loaded.
  Its `.claude/settings.json` is, with the hooks and deny rules in it; local deny rules of the deleted worktree are gone with
  it. For Codex, MCP servers configured in the main folder are disabled too.
- Before and after every run the server fingerprints `git status`; any change shows as a warning in the turn.

## Hook launcher

The hooks run `bin/hook.cmd` (or `hook.sh`) from the data folder every time an agent finishes a turn or gets a prompt.
It holds paths only, no token. Anyone who can change it could already change your agent settings or the hook scripts,
but that is not so if you point `AGENT_CONSOLE_HOME` at a folder other people can write to: do not.

## Access and file previews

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
- File previews and **Add file** (see [File links](panel.md#file-links)) work the same locally and remotely. A file may lie in any folder,
  not only the session's folder; a preview needs the clicked reply, message or file to actually link to it, while
  **Add file** takes any path and needs no link. Text you quote from an added file when you ask a thread is sent
  to that thread's fork, that is, to the model. Which places are blocked depends on `filePreview` in `config.json` (see [Configuration](configuration.md)).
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
  navigation to another host); see [Charts and diagrams](panel.md#charts-and-diagrams). Only open replies from agents whose input you are willing to
  run in that frame. The panel takes one message from the frame: "go back" or "go forward", sent when a mouse side
  button or a back/forward key is pressed over it. The panel acts on it only while the pointer is over that frame
  or the frame has the focus, and it only moves between the panel's own tabs, so an SVG script that sends it can do
  no more than press the back button.
