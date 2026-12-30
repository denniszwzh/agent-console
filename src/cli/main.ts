#!/usr/bin/env node
import './require-node.js'; // must stay the first import
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseCliArgs, UsageError, type CliArgs } from './args.js';
import { defaultAutostartEnv } from './autostart.js';
import { runClientKit } from './client-kit.js';
import { defaultDoctorDeps, doctorExitCode, formatChecks, runDoctor } from './doctor.js';
import { defaultTargets, runInstall, runUninstall, type InstallEnv, type InstallTargets } from './install.js';
import { launch } from './launch.js';
import { runLogoutAll, runSetPassword } from './password-cli.js';
import { detectPlatform, realExec } from './platform.js';
import { closePipedInput, isInteractive, makeCliConfirm } from './prompt.js';
import { defaultSetupDeps, formatSummary, runSetup } from './setup.js';

export * from './args.js';
export * from './install.js';
export * from './launch.js';
export * from './password-cli.js';
export * from './prompt.js';

export const USAGE = `Usage: agent-console [command] [options]

  (no command)  start the server and open the browser
  setup         set up hooks, remote access and start at login; safe to re-run
  doctor        check the installation and print a report
  client-kit    write the files a remote client needs
  install       add the Stop / UserPromptSubmit hooks to ~/.claude/settings.json
                and the Stop / UserPromptSubmit / Interrupt hooks to ~/.codex/hooks.json
                (if ~/.codex exists)
  uninstall     remove the hooks added by install, and start at login
  set-password  set the username and password for the external (remote) entry;
                signs out existing remote sessions
  logout-all    sign out every remote session without changing the password

Options:
  --no-open           (no command) start without opening the browser (no token is printed)
  --yes               setup, install, uninstall: answer yes to every confirmation (never sets a password)
  --no-hooks          setup: do not install the hooks
  --remote / --no-remote            setup: enable or skip remote access
  --host <name>       setup: a name clients use to reach this machine (repeatable)
  --remote-port <n>   setup: port of the remote entry (1-65535)
  --autostart / --no-autostart      setup: start at sign-in, or not
  --json              doctor: print the report as JSON
  --out <dir>         client-kit: output directory
  -h, --help          show this help`;

/** The `install` command; resolves to its exit code, 1 when a hook change was refused. */
export async function runInstallCommand(
  confirm: (q: string) => Promise<boolean>,
  targets: InstallTargets = defaultTargets(),
  log?: (s: string) => void,
  env?: InstallEnv,
): Promise<number> {
  return (await runInstall(targets, confirm, log, env)).length > 0 ? 1 : 0;
}

async function main(): Promise<void> {
  let args: CliArgs;
  try {
    args = parseCliArgs(process.argv.slice(2));
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    console.error(`${e.message}

${USAGE}`);
    process.exit(1);
  }
  switch (args.command) {
    case 'help':
      console.log(USAGE);
      return;
    case 'install':
    case 'uninstall': {
      const c = makeCliConfirm({ yes: args.yes, interactive: isInteractive() });
      if (args.command === 'install') {
        process.exitCode = await runInstallCommand(c.confirm);
      } else {
        await runUninstall(defaultTargets(), c.confirm, undefined, defaultAutostartEnv(realExec, detectPlatform()));
      }
      if (c.skipped.length > 0) {
        console.log(`Action needed: ${c.skipped.length} step(s) were skipped because there is no terminal to confirm in.`);
        console.log(`Run \`agent-console ${args.command}\` in a terminal, or add --yes once the user agrees.`);
      }
      return;
    }
    case 'set-password': {
      let ok = false;
      try {
        ok = await runSetPassword();
      } finally {
        closePipedInput();
      }
      if (!ok) process.exit(1);
      return;
    }
    case 'logout-all':
      if (!(await runLogoutAll())) process.exit(1);
      return;
    case 'doctor': {
      const checks = await runDoctor(defaultDoctorDeps());
      console.log(args.json ? JSON.stringify({ checks }, null, 2) : formatChecks(checks));
      process.exitCode = doctorExitCode(checks);
      return;
    }
    case 'setup': {
      const r = await runSetup(args, defaultSetupDeps());
      console.log(formatSummary(r));
      // Exit explicitly so a leftover readline handle cannot keep the process alive.
      process.exit(r.errors.length > 0 ? 1 : 0);
    }
    case 'client-kit':
      if (!(await runClientKit(args, console.log))) process.exit(1);
      return;
    case 'start': {
      const code = await launch({ open: args.open });
      if (code !== null) process.exit(code);
    }
  }
}

// Run only when executed directly (npm bin shims are symlinks/wrappers, so compare real paths).
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  main().catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(1);
  });
}
