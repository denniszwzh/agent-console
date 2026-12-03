#!/usr/bin/env node
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defaultTargets, runInstall, runUninstall } from './install.js';
import { launch } from './launch.js';
import { runLogoutAll, runSetPassword } from './password-cli.js';
import { closePipedInput } from './prompt.js';

export * from './install.js';
export * from './launch.js';
export * from './password-cli.js';
export * from './prompt.js';

const USAGE = `Usage: agent-console [install | uninstall | set-password | logout-all]

  (no command)  start the server and open the browser
  install       add the Stop / UserPromptSubmit hooks to ~/.claude/settings.json
                and the Stop / UserPromptSubmit / Interrupt hooks to ~/.codex/hooks.json
                (if ~/.codex exists)
  uninstall     remove the hooks added by install
  set-password  set the username and password for the external (remote) entry;
                signs out existing remote sessions
  logout-all    sign out every remote session without changing the password`;

async function main(): Promise<void> {
  const sub = process.argv[2];
  if (sub === 'install') {
    await runInstall(defaultTargets());
  } else if (sub === 'uninstall') {
    await runUninstall(defaultTargets());
  } else if (sub === 'set-password') {
    let ok = false;
    try {
      ok = await runSetPassword();
    } finally {
      closePipedInput();
    }
    if (!ok) process.exit(1);
  } else if (sub === 'logout-all') {
    if (!(await runLogoutAll())) process.exit(1);
  } else if (sub === undefined) {
    const code = await launch();
    if (code !== null) process.exit(code);
  } else {
    console.error(USAGE);
    process.exit(1);
  }
}

// Run only when executed directly (npm bin shims are symlinks/wrappers, so compare real paths).
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
