<p align="center">
  <img src="docs/images/banner.svg" alt="Agent Console: review every Claude Code and Codex reply in your browser" width="100%">
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-2f6f8f" alt="License: MIT"></a>
  <img src="https://img.shields.io/badge/node-22.12%2B-2f6f8f" alt="Node.js 22.12 or newer">
  <img src="https://img.shields.io/badge/platform-Windows%2011%20%7C%20Ubuntu-2f6f8f" alt="Platform: Windows 11 and Ubuntu">
  <img src="https://img.shields.io/badge/works%20with-Claude%20Code%20%7C%20Codex%20CLI-c96442" alt="Works with Claude Code and Codex CLI">
  <img src="https://img.shields.io/badge/runs-100%25%20locally-1f2328" alt="Runs locally">
</p>

<p align="center">
  <a href="#quick-start">Quick start</a> ·
  <a href="#what-you-get">What you get</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#documentation">Documentation</a>
</p>

A long agent reply is hard to review in a terminal. **Agent Console** is a local web panel that sits next to the
Claude Code / Codex CLI terminal: every reply shows up in your browser, properly rendered, and you can ask about any
passage. Each question is answered by a read-only fork of the session, so the main conversation is never touched.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/demo-dark.gif">
    <img src="docs/images/demo-light.gif" alt="Four steps: asking about a selected passage of a reply, following up in the thread, asking about a phrase of the answer, and opening a changed file to ask about a line of it" width="100%">
  </picture>
</p>

<p align="center"><sub>Ask about a passage, follow up, ask about the answer, then open a changed file and ask there. The sessions shown are made up.</sub></p>

## What you get

- **Replies you can actually read.** Markdown, tables, Mermaid diagrams, SVG, highlighted code and local images,
  instead of raw text scrolling past in a terminal.
- **Questions that do not derail the agent.** Select text, ask, and the answer appears in a thread under that
  passage. Follow up in the same thread, select part of an answer to ask about it in a nested thread, or stop an
  answer you no longer need. Nothing from a thread is sent back to the main session.
- **The files of each turn, next to the reply.** Files the agent wrote are listed under its reply and open as
  tabs. Select any text in a file to ask about it, the same way as in a reply.
- **All your sessions in one place.** Claude Code and Codex sessions grouped by project, with a live "Responding"
  status and a quick switcher (hold **Alt**, press **S**).
- **Local by design.** The server listens on `127.0.0.1` only, the UI is bundled (no CDN), and every API call needs a
  token.

### Replies, rendered

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/reply-dark.png">
    <img src="docs/images/reply-light.png" alt="A reply with a Mermaid flowchart, a table and a highlighted code block" width="100%">
  </picture>
</p>

A Mermaid block becomes a diagram, an SVG block becomes an image, and a link to a local file opens a preview at the
right line. Every paragraph, list item, table and code block has an **Ask** button beside it.

### Changed files as tabs

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/files-dark.png">
    <img src="docs/images/files-light.png" alt="A file the agent changed, open in a tab beside the conversation, with an answered question under one of its lines" width="100%">
  </picture>
</p>

The files an agent wrote in a turn open beside its reply, including files written by shell commands. A question
about a line stays under that line. Add any other file with the **+** button.

### Also in the box

- Nested threads: ask about an answer, and that thread forks from the answer's own session.
- Turns that finished while Agent Console was not running are recovered from the transcripts at the next start.
- Light and dark themes, an adjustable reading width, keyboard shortcuts and a short guided tour.
- An optional password-protected HTTPS entry, off by default, to use the same panel from another computer.

## How it works

<p align="center">
  <img src="docs/images/how-it-works.svg" alt="A hook sends each finished turn to a local server; the browser panel shows it; a read-only fork answers your questions" width="100%">
</p>

1. You work in the terminal as usual. When the agent finishes a turn, a hook sends the reply and the files written
   in that turn to a small server on `127.0.0.1`.
2. The browser panel shows the turn under its project.
3. When you ask about a passage, the server runs a **read-only fork** of that session under your own account. The
   fork can read and search, and it cannot edit files.
4. The answer stays in the panel. You decide what to tell the agent in the terminal.

The hooks never break the CLI: if the server is not running they exit silently, and each one has a hard budget of
about 3 seconds.

## Quick start

You need:

- Windows 11 (the primary target) or Ubuntu. macOS should work but is not tested.
- [Node.js](https://nodejs.org/) 22.12 or newer, with npm, and [git](https://git-scm.com/).
- [Claude Code](https://docs.anthropic.com/en/docs/claude-code) and/or [Codex CLI](https://github.com/openai/codex),
  installed and signed in, with `claude` / `codex` on your `PATH`. Tested versions are listed in
  [docs/install.md](docs/install.md#requirements).

**1. Install.** The script builds the project, puts the `agent-console` command on your `PATH` and installs the
hooks. It shows every change and asks before it writes.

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

**2. Start the panel.** It opens in your browser, already signed in. Keep it running while you work.

```
agent-console
```

**3. Use `claude` or `codex` as usual**, in any project folder. Each finished turn appears in the panel.

Good to know:

- Codex skips hooks it has not been told to trust. Open the Codex TUI once and run `/hooks` to trust the Agent
  Console hooks; until then Codex turns do not appear in the panel.
- Keep the clone, and keep it outside OneDrive: the hooks run the scripts in its `dist/hooks/`.
- The hooks find Node.js through a small script in `~/.agent-console/bin/`. If the panel says Node.js was moved, see
  [If Node.js moved](docs/install.md#if-nodejs-moved).
- `-ExecutionPolicy Bypass` applies to that one run only. If PowerShell refuses to run `agent-console`, use
  `agent-console.cmd`.
- `agent-console doctor` checks the installation at any time.

Manual setup, updating, uninstalling and every command option are in [docs/install.md](docs/install.md).

## Documentation

| Page | What it covers |
| --- | --- |
| [Install](docs/install.md) | The install scripts, manual setup, update and uninstall, all commands and options, `doctor` checks, notes for agents installing on your behalf. |
| [Using the panel](docs/panel.md) | Asking questions, the sidebar and conversation view, the quick switcher, file links, charts and diagrams, keyboard shortcuts. |
| [Configuration](docs/configuration.md) | Every key in `~/.agent-console/config.json`. |
| [Remote access](docs/remote-access.md) | The optional HTTPS entry for other computers, and how to trust its certificate. |
| [Security](docs/security.md) | What a read-only fork may do, who can reach the panel, and which files it will show. |
| [How it works](docs/how-it-works.md) | Hook time budget, how changed files are found, recovery of missed turns, known limitations. |

## License

MIT. See [LICENSE](LICENSE).

The panel bundles IBM Plex Sans and JetBrains Mono, both under the SIL Open Font License 1.1.
