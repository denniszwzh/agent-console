# Configuration

`~/.agent-console/config.json` (the data directory can be moved with the `AGENT_CONSOLE_HOME` environment variable):

| Key | Default | Meaning |
| --- | --- | --- |
| `port` | `4317` | Port on `127.0.0.1`. |
| `concurrency` | `3` | Maximum number of fork runs at the same time. |
| `hardGate` | `false` | Claude only: block your next prompt while a review thread of the latest reply is still being answered. |
| `filePreview` | `"relaxed"` | Which files previews and **Add file** may open. `"relaxed"` blocks only key secret files; `"strict"` also blocks the home folder's dot folders, `AppData`, `.git` and agents' private state. Any other value, or a `config.json` that cannot be parsed, means `"strict"` (with a warning at startup). Read at startup; see [Security](security.md#access-and-file-previews). |
| `drawingHints` | `"on"` | Which main sessions the `UserPromptSubmit` hooks give the panel's drawing rules to (see [Charts and diagrams](panel.md#charts-and-diagrams)). `"on"`: every session. `"off"`: none, so every agent draws the way its own app expects. `"skip-claude-desktop"`: every session except Claude sessions opened by Claude Desktop (recognised by `CLAUDE_CODE_ENTRYPOINT=claude-desktop`) or by Orca (chats: `CLAUDE_CODE_ENTRYPOINT=orca`; terminals: `ORCA_PANE_KEY`), which keep the app's own way of showing pictures. Codex sessions still get the rules. Only the rules are left out: the panel still captures these sessions. Any other value means `"on"`. Read by the hooks at each drawing prompt, so a change needs no restart. |
| `runTimeoutMs` | `600000` | Upper bound for one fork run. On timeout the thread shows `Timed out after N min` and can be retried. |
| `remote` | not set | Optional object that turns on the external (HTTPS) entry; see [Remote access](remote-access.md). |
| `remote.enabled` | `false` | The external entry starts only when this is exactly `true`. |
| `remote.hostnames` | none (required) | Non-empty list of the host names or IP addresses clients use to reach this computer. Bare names only: no scheme, port, path or `%zone`. They go into the self-signed certificate and are the only `Host` values the external entry accepts. |
| `remote.port` | `4318` | HTTPS port, an integer from 1 to 65535. |
| `remote.bindHost` | `0.0.0.0` | Address to listen on (all IPv4 interfaces by default). Use a specific address to limit it to one network interface. |
| `remote.sessionDays` | `30` | How long a remote sign-in lasts, an integer from 1 to 3650. Each use extends it (sliding expiry). |
| `remote.certFile`, `remote.keyFile` | not set | PEM certificate and private key of your own (for example a company certificate). Set both or neither. |
