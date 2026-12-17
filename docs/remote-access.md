# Remote access

By default Agent Console is reachable only from this computer. You can additionally open an HTTPS entry, protected by
a user name and password, so that you can use the same panel from another computer. It is off until you turn it on,
and the local entry (`127.0.0.1`, token) keeps working exactly as before.

The external entry serves the same panel and API, but it accepts only a password sign-in. It never accepts the local
token, and it answers `403` to any `Host` or `Origin` that is not one of `remote.hostnames`.

## Turn it on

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
[Configuration table](configuration.md). Only `enabled` and `hostnames` are required. `hostnames` must list every
name or address you will type in the other computer's browser. Example:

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

## Trust the certificate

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
  also take a remove option (`-Remove`, `--remove`). Details: [install.md](install.md#client-setup).
- Or click through the browser warning once, after checking that the certificate's SHA-256 fingerprint shown by the
  browser equals the one the console printed at startup.

Whenever the certificate is regenerated (the console then prints "A new self-signed certificate was created"), make a
new kit with `agent-console client-kit` and run the client script again on every client.

To use a certificate your clients already trust (for example a company one), set both `remote.certFile` and
`remote.keyFile` to PEM files. Agent Console then uses them as they are, never creates or renews anything, and the
host names you connect with must be covered by that certificate. Use absolute paths (in JSON, forward slashes or
escaped backslashes; `~` is not expanded), and restart agent-console after setting `certFile` and `keyFile`.

## Security

Signing in remotely gives the same powers as the local panel. Read [Security](security.md) before you open the port:
it covers the sign-in lockout, the session cookie, signing devices out and which files a signed-in browser can read.
