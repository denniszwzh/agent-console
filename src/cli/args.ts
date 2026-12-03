import { parseArgs } from 'node:util';

export type Command = 'start' | 'install' | 'uninstall' | 'set-password' | 'logout-all' | 'setup' | 'doctor' | 'client-kit' | 'help';

const COMMANDS: readonly Command[] = ['install', 'uninstall', 'set-password', 'logout-all', 'setup', 'doctor', 'client-kit'];

export interface CliArgs {
  command: Command;
  yes: boolean;
  open: boolean;
  hooks: boolean;
  remote?: boolean;
  hosts: string[];
  remotePort?: number;
  autostart?: boolean;
  json: boolean;
  out?: string;
}

export class UsageError extends Error {}

/** Resolves a --x / --no-x pair to true, false, or undefined when neither is given. */
function pair(on: boolean | undefined, off: boolean | undefined, name: string): boolean | undefined {
  if (on && off) throw new UsageError(`--${name} and --no-${name} contradict each other`);
  return on ? true : off ? false : undefined;
}

/** `argv` excludes the node binary and the script path. Throws UsageError on bad input. */
export function parseCliArgs(argv: string[]): CliArgs {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: true,
      options: {
        yes: { type: 'boolean' },
        'no-hooks': { type: 'boolean' },
        remote: { type: 'boolean' },
        'no-remote': { type: 'boolean' },
        host: { type: 'string', multiple: true },
        'remote-port': { type: 'string' },
        autostart: { type: 'boolean' },
        'no-autostart': { type: 'boolean' },
        json: { type: 'boolean' },
        out: { type: 'string' },
        'no-open': { type: 'boolean' },
        help: { type: 'boolean', short: 'h' },
      },
    });
  } catch (e) {
    throw new UsageError((e as Error).message);
  }
  const { values, positionals } = parsed;
  if (positionals.length > 1) throw new UsageError(`Unexpected argument: ${positionals[1]}`);
  let command: Command = 'start';
  if (values.help) {
    command = 'help';
  } else if (positionals.length === 1) {
    const c = positionals[0] as Command;
    if (!COMMANDS.includes(c)) throw new UsageError(`Unknown command: ${positionals[0]}`);
    command = c;
  }
  let remotePort: number | undefined;
  const rp = values['remote-port'];
  if (rp !== undefined) {
    remotePort = /^\d+$/.test(rp) ? Number(rp) : NaN;
    if (!Number.isInteger(remotePort) || remotePort < 1 || remotePort > 65535) {
      throw new UsageError(`--remote-port must be an integer from 1 to 65535 (got "${rp}")`);
    }
  }
  return {
    command,
    yes: values.yes ?? false,
    open: !values['no-open'],
    hooks: !values['no-hooks'],
    remote: pair(values.remote, values['no-remote'], 'remote'),
    hosts: values.host ?? [],
    remotePort,
    autostart: pair(values.autostart, values['no-autostart'], 'autostart'),
    json: values.json ?? false,
    out: values.out,
  };
}
