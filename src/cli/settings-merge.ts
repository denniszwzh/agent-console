import { HOOK_MARKER, type HookCommand } from '../server/hook-launcher.js';

export { HOOK_MARKER };

export class HooksShapeError extends Error {}

type Json = Record<string, unknown>;
type Group = { matcher?: string; hooks?: unknown[] };

export interface HookCmds {
  Stop: HookCommand;
  UserPromptSubmit: HookCommand;
}

/**
 * Codex (~/.codex/hooks.json): Stop ingests the reply; UserPromptSubmit and Interrupt only drive the
 * panel's "responding" status.
 */
export interface CodexHookCmds {
  Stop: HookCommand;
  UserPromptSubmit: HookCommand;
  Interrupt: HookCommand;
}

const CODEX_EVENTS: Array<keyof CodexHookCmds> = ['Stop', 'UserPromptSubmit', 'Interrupt'];
/** Codex runs Interrupt hooks with a 1 s default timeout (configurable up to 3 s); node needs the headroom. */
const CODEX_TIMEOUTS: Partial<Record<keyof CodexHookCmds, number>> = { Interrupt: 3 };

const EVENTS: Array<keyof HookCmds> = ['Stop', 'UserPromptSubmit'];

const SCRIPTS = ['claude-stop.js', 'claude-prompt.js', 'codex-stop.js', 'codex-activity.js'];

/**
 * True when a hook entry is one of ours: it runs one of our hook scripts and carries the marker (as the last
 * argument, or at the end of a command without `args`). Commands installed before the marker existed are
 * recognised by an "agent-console" folder in their path.
 */
export function isOurs(h: unknown): boolean {
  const { command, args } = (h ?? {}) as { command?: unknown; args?: unknown };
  if (typeof command !== 'string') return false;
  const list = Array.isArray(args) ? args.map(String) : [];
  const parts = [command, ...list].map((p) => p.toLowerCase());
  if (!parts.some((p) => SCRIPTS.some((s) => p.includes(s)))) return false;
  const marked = Array.isArray(args) ? parts.at(-1) === HOOK_MARKER : parts[0]!.endsWith(HOOK_MARKER);
  return marked || parts.some((p) => /[\\/]agent-console[\\/]/.test(p));
}

/** True when an entry runs exactly `b`. The timeout is not compared, so a user's own value survives. */
export function sameHook(a: unknown, b: HookCommand): boolean {
  const { command, args } = (a ?? {}) as { command?: unknown; args?: unknown };
  if (command !== b.command) return false;
  if (b.args === undefined) return args === undefined;
  return Array.isArray(args) && args.length === b.args.length && b.args.every((v, i) => args[i] === v);
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/** Removes our entries from a group list (except entries `keep` accepts); groups left empty by that are dropped. */
function stripOurs(groups: Group[], keep: (hook: unknown) => boolean = () => false): Group[] {
  const out: Group[] = [];
  for (const g of groups) {
    if (!g || !Array.isArray(g.hooks)) {
      out.push(g);
      continue;
    }
    const kept = g.hooks.filter((h) => !isOurs(h) || keep(h));
    if (kept.length === g.hooks.length) out.push(g);
    else if (kept.length > 0) out.push({ ...g, hooks: kept });
  }
  return out;
}

export function removeHooks(settings: object): object {
  assertHooksShape(settings);
  const out = clone(settings) as Json;
  const hooks = out.hooks as Json | undefined;
  if (!hooks || typeof hooks !== 'object') return out;
  for (const event of Object.keys(hooks)) {
    const groups = hooks[event];
    if (!Array.isArray(groups)) continue;
    const after = stripOurs(groups as Group[]);
    if (after.length === groups.length && after.every((g, i) => g === groups[i])) continue;
    if (after.length > 0) hooks[event] = after;
    else delete hooks[event];
  }
  return out;
}

/** Throws when `hooks` exists but is not a plain object. */
function assertHooksShape(settings: object): void {
  const h = (settings as Json).hooks;
  if (h !== undefined && (h === null || typeof h !== 'object' || Array.isArray(h))) {
    throw new HooksShapeError('"hooks" is not an object; refusing to modify it');
  }
}

/** Throws unless every generated command is recognisable by removeHooks. */
export function assertRecognisable(hookCmds: HookCmds | CodexHookCmds): void {
  for (const c of Object.values(hookCmds) as HookCommand[]) {
    if (!isOurs(c)) {
      throw new Error(`hook command is not recognisable as agent-console's (it must end with ${HOOK_MARKER}): ${[c.command, ...(c.args ?? [])].join(' ')}`);
    }
  }
}

export function addHooks(settings: object, hookCmds: HookCmds): object {
  return addEvents(settings, hookCmds, EVENTS);
}

/** hooks.json has the same hooks structure as Claude's settings.json. */
export function addCodexHooks(settings: object, hookCmds: CodexHookCmds): object {
  return addEvents(settings, hookCmds, CODEX_EVENTS, CODEX_TIMEOUTS);
}

function addEvents<K extends string>(
  settings: object,
  hookCmds: Record<K, HookCommand>,
  events: K[],
  timeouts: Partial<Record<K, number>> = {},
): object {
  assertHooksShape(settings);
  // Drop our entries from events we do not manage; managed events are handled one by one below.
  const out = clone(settings) as Json;
  const hooks = (out.hooks && typeof out.hooks === 'object' ? out.hooks : {}) as Json;
  for (const event of Object.keys(hooks)) {
    if ((events as string[]).includes(event) || !Array.isArray(hooks[event])) continue;
    const after = stripOurs(hooks[event] as Group[]);
    if (after.length > 0) hooks[event] = after;
    else delete hooks[event];
  }
  for (const event of events) {
    const wanted = hookCmds[event];
    const groups = Array.isArray(hooks[event]) ? (hooks[event] as Group[]) : [];
    // An identical entry of ours stays where it is (so re-running never reorders other tools' hooks).
    // Any other command of ours is stale and is removed; a missing one is appended.
    let found = false;
    const kept = stripOurs(groups, (h) => {
      if (!found && sameHook(h, wanted)) {
        found = true;
        return true;
      }
      return false;
    });
    if (!found) {
      const timeout = timeouts[event];
      const { command, args } = wanted;
      kept.push({ hooks: [{ type: 'command', command, ...(args ? { args: [...args] } : {}), ...(timeout ? { timeout } : {}) }] });
    }
    hooks[event] = kept;
  }
  out.hooks = hooks;
  return out;
}
