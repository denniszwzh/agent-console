# AGENTS.md

Notes for coding agents (Claude Code, Codex, ...) working in this repository.

## Project at a glance

- Agent Console is a local web panel for Claude Code / Codex sessions. Server: Fastify 5, Node 22.12+, ESM TypeScript.
  Panel: React 19 + Vite. Tests: vitest (`npm test`). Build: `npm run build` (writes `dist/`).
- The CLI is `dist/cli/main.js` (`agent-console` when installed with `npm install -g .`). `agent-console` with no
  arguments starts the server.
- Data directory: `~/.agent-console/` (override with `AGENT_CONSOLE_HOME`). It holds `config.json`, `token`,
  `auth.json`, `sessions.json`, `ui-settings.json`, `reconcile.json`, `tls/`, `units/` (one JSON file per review
  unit) and `units-index.json` (a cache of the unit list, checked against each file's size and mtime at start;
  safe to delete, the next start reads every unit file again). `worktrees.json` remembers the main repository of git
  worktrees outside it, so their sessions keep their project after the folder is deleted (`src/server/worktree-registry.ts`).
  `bin/` holds the launcher the installed hooks run to find Node.js, checked at each start and rewritten when it differs (`src/server/hook-launcher.ts`).
- The `UserPromptSubmit` hooks (`src/hooks/claude-prompt.ts`, `src/hooks/codex-activity.ts`) add the panel's drawing
  rules (`src/shared/drawing.ts`) to a main session's context when a prompt mentions drawing. `config.json`
  `drawingHints` limits that: `"on"` (default), `"off"`, or `"skip-claude-desktop"` (leaves out Claude
  sessions opened by Claude Desktop, `CLAUDE_CODE_ENTRYPOINT=claude-desktop`, which show pictures in the app itself, and
  by Orca, `CLAUDE_CODE_ENTRYPOINT=orca` or `ORCA_PANE_KEY`, which shows SVG blocks as code).
  The hooks read it at each drawing prompt, so no restart is needed; an unknown value means `"on"`. If a user says the hook pushes SVG or Mermaid code
  blocks into an app that renders pictures on its own, point them to this setting (see `docs/configuration.md`).
- Two entries share one server process:
  - local: `http://127.0.0.1:4317`, signed in with the token.
  - remote (optional): `https://<host>:4318`, signed in with a user name and password.
- User-facing documentation: `README.md` is the overview and quick start; the reference lives in `docs/`
  (`install.md`, `panel.md`, `configuration.md`, `remote-access.md`, `security.md`, `how-it-works.md`). Keep them in
  sync when behaviour changes.
- The README's pictures are in `docs/images/`. The screenshots and the demo animation are made by
  `node scripts/readme-media.mjs` from made-up sessions (see the header of that script); run it again after a
  visible change to the panel. `banner.svg` and `how-it-works.svg` are written by hand.
- Before you call a change to the panel, the hooks or the stored data done, verify it in a real browser with the
  `verify-panel` skill: [.claude/skills/verify-panel/SKILL.md](.claude/skills/verify-panel/SKILL.md). It also has the
  reliable way to restart the live panel from an agent session, for when the user agreed to a restart.

## Developing a change

Before you start any change that will be merged, read [docs/dev/feature-flow.md](docs/dev/feature-flow.md) and follow it.
It covers the choice between the full and the light flow, the reviews by an independent agent
([docs/dev/review.md](docs/dev/review.md)), the trial panel and the merge. What always holds:

- Recommend a flow and wait for the user's choice. In the full flow no plan before the user approved the design report,
  and no code before they approved the plan report.
- Work in a git worktree, never in the main checkout. Merge only with the `worktree-flow` skill and only after the user
  said yes to that merge; do not use superpowers' `finishing-a-development-branch`.
- While developing, never stop, restart, rebuild or reconfigure the panel the user is running, except in step 3 of the
  `verify-panel` skill once the user agreed to it. Try changes on a trial panel with its own data directory and port.
- This repository is public: nothing personal and nothing from other projects in files, fixtures, commit messages or
  pull requests. Designs and plans (`docs/superpowers/`) stay git-ignored.
- Commit messages: `<type>: <description>` with type feat, fix, refactor, docs, test, chore, perf or ci.
- Keep this file short: it is loaded into every session. Details belong in `docs/`.

## Installing Agent Console for a user

Follow [docs/install.md](docs/install.md), especially "For agents installing on a user's behalf". In short:

- Ask the user before you use `--yes` (it skips the diff confirmation of `~/.claude/settings.json` and the Codex
  hooks) and before you turn on remote access. Without consent, run `install.ps1` / `install.sh` with `--no-remote`
  and without `--yes`, or let the user run it.
- Run `powershell -ExecutionPolicy Bypass -File .\scripts\install.ps1 ...` (Windows) or `./scripts/install.sh ...`
  (Ubuntu), then `agent-console doctor --json`, and act on each check's `status`. Never put a separate `--`
  argument between the script name and its options. If PowerShell refuses `agent-console`, use `agent-console.cmd`.
- Leave these to the user: the password (`agent-console set-password`), elevated firewall commands, the Windows
  certificate confirmation dialog (import and `-Remove`), and Codex `/hooks`.
- Never read, print, copy or move `key.pem`, `auth.json`, `sessions.json` or `token`, and never set
  `remote.certFile` / `remote.keyFile` to work around a certificate problem.

## Remote access: verify the auto-generated self-signed certificate

Goal: confirm that a client computer trusts the certificate Agent Console creates by itself (no `certFile` /
`keyFile` configured) after it is imported into the client's "Trusted Root Certification Authorities" store, so Edge
and Chrome open the remote entry without a certificate warning.

Why this needs checking: the generated certificate is a self-signed server (leaf) certificate, not a CA certificate.
Details: EC P-256, `basicConstraints cA:false`, `extKeyUsage serverAuth`, SAN = `remote.hostnames`, valid 2 years.
The code is in `src/server/remote/tls.ts`. Windows normally accepts such a certificate as a trust anchor, but this has
not been tested with real browsers yet.

### Ground rules for the agent

- Two computers are involved: the **workstation** (runs Agent Console) and the **client** (opens the browser). You
  may only have access to one of them. Ask the user to do the steps on the other one and to paste back what they see.
- The user runs these steps themselves. Give them the exact command and wait for the result:
  - Firewall rules, and anything else that needs an elevated (administrator) shell.
  - Changes to a certificate store: importing into `Root`, or removing from it (`setup-client.ps1`, with or without `-Remove`). Windows shows a security warning that
    the user must confirm.
  - `agent-console set-password`, which asks for a password the user types. Never type, choose, or log a password.
- Never read, print, copy or move these files: `key.pem`, `auth.json`, `sessions.json`, `token`. Only the client kit
  (made by `agent-console client-kit`, which holds the public `cert.pem` and the client scripts) leaves the
  workstation.
- Do not set `remote.certFile` / `remote.keyFile` for this check. That would switch off the auto-generated
  certificate being tested.

### Workstation steps

1. Find the name the client will use. Ask the user for the company-assigned DNS name, or show the candidates with:

   ```powershell
   [System.Net.Dns]::GetHostEntry('').HostName
   ```

2. Make sure a remote password exists. If `~/.agent-console/auth.json` is missing, ask the user to run
   `agent-console set-password`. Only check whether the file exists; do not read it.

3. Add or check the `remote` block in `~/.agent-console/config.json` with the wizard, which shows a diff and asks
   before it writes. Keep the other keys, and do not add `certFile` / `keyFile`:

   ```powershell
   agent-console setup --remote --host <dns-name>
   ```

   Every name typed in the client's browser must be listed in `hostnames` (repeat `--host`). The certificate's SAN is
   built from this list. Without a terminal, or without the user's consent to `--yes`, `setup` changes nothing and
   lists what is left under "Action needed".

4. Ask the user to allow the port, in an elevated PowerShell (`setup` prints the same command):

   ```powershell
   New-NetFirewallRule -DisplayName "Agent Console remote" -Direction Inbound -Protocol TCP -LocalPort 4318 -Action Allow
   ```

5. Start or restart `agent-console`, then note the startup lines (`setup` prints the certificate path and
   fingerprint too):
   - `Remote access certificate: <path>\tls\cert.pem (SHA-256 AB:CD:...)`: record the SHA-256 fingerprint.
   - `Remote access: https://<dns-name>:4318/`: this is the address to open.
   - `A new self-signed certificate was created; ...` appears when the certificate was just (re)generated.
   - `Remote access is off: <reason>` means the remote entry did not start. Fix the reason first.

6. Check the result. `agent-console doctor` reports `remote-config`, `remote-password`, `remote-cert` and `firewall`.
   Optionally confirm the SAN and fingerprint from the file. `cert.pem` is public, so reading it is fine:

   ```bash
   node -e "const x=new (require('crypto').X509Certificate)(require('fs').readFileSync(process.argv[1]));console.log(x.subjectAltName);console.log(x.fingerprint256);console.log(x.validTo)" "$HOME/.agent-console/tls/cert.pem"
   ```

7. Make the client kit and copy it (the kit folder only, never its parent `.agent-console`) to the client, for
   example over a share or USB stick:

   ```powershell
   agent-console client-kit
   ```

   The default folder is `~/.agent-console/client-kit`; `--out <dir>` chooses another one.

### Client steps

1. Run the kit's script in check-only mode. It prints `Fingerprint OK` when `cert.pem` matches the fingerprint the
   kit was made for (also written in the kit's `README.txt`); compare that fingerprint with the one recorded in
   workstation step 5:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\setup-client.ps1 -CheckOnly
   ```

2. Ask the user to run the script, which trusts the certificate for their own account. Windows shows a security
   dialog that only the user can confirm:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\setup-client.ps1
   ```

3. Close **every** Edge and Chrome window, so the browsers reload the certificate store. Then open
   `https://<dns-name>:4318/` in each browser.

4. In each browser, open the padlock, then the certificate details. Confirm the SHA-256 fingerprint matches.

### Reading the result

| What the browser shows | Meaning | Next step |
| --- | --- | --- |
| Agent Console sign-in screen, padlock, no warning | **PASS**: the auto-generated certificate is trusted | Record browser names and versions; done |
| `NET::ERR_CERT_AUTHORITY_INVALID` | **FAIL**: the browser does not accept the self-signed leaf as a trust anchor | Confirm the import landed in `CurrentUser\Root` and the browsers were fully restarted; if it still fails, report it (see fallback below) |
| `NET::ERR_CERT_COMMON_NAME_INVALID` | The typed name is not in the certificate's SAN | Add the name to `remote.hostnames`, restart (a new certificate is created), make a new kit with `agent-console client-kit`, and run `setup-client.ps1` again |
| A plain `403` response | The `Host` header is not in `remote.hostnames` | Same as the row above |
| Connection timed out / refused | Network or firewall, not the certificate | Check the firewall rule, `remote.bindHost`, and that the server is running |

Firefox uses its own certificate store and ignores the Windows one, unless `security.enterprise_roots.enabled` is
`true`. Test Edge and Chrome; Firefox is optional.

To inspect the store, use the commands below. They list or remove one certificate by its SHA-1 thumbprint. The user
runs the removal.

```powershell
Get-ChildItem Cert:\CurrentUser\Root | Where-Object Subject -like "*<dns-name>*" | Format-List Subject, Thumbprint, NotAfter
Get-ChildItem Cert:\CurrentUser\Root\<THUMBPRINT> | Remove-Item
```

### Fallback if the check fails

Do not change `src/server/remote/tls.ts` during the check. Report the browser, its version, and the exact error to the
user. The known alternatives are:

- Click through the warning once, after comparing the SHA-256 fingerprint with the startup line. This is supported
  today.
- Create a small local CA and sign a server certificate with it. Point `remote.certFile` / `remote.keyFile` at the
  result, and import the CA's certificate on clients instead.
- Change the generator so that it creates a local CA plus a server certificate. This is a code change and needs the
  user's go-ahead.

### Things that make the client trust it again

The certificate is regenerated, and every client must run the script from a new kit (`agent-console client-kit`),
when any of these happens:

- Fewer than 30 days of validity remain at startup.
- `remote.hostnames` changes.
- The files in `~/.agent-console/tls/` are missing or unusable.

The startup line `A new self-signed certificate was created` signals this.
