/** The Claude Code versions Agent Console depends on. */

/** Windows hooks are started with `args`, which older versions ignore. */
export const MIN_HOOK_VERSION = '2.1.139';
export const MIN_ASK_VERSION = '2.1.295';

/** First line that starts with x.y.z, or null. */
export function parseClaudeVersion(text: string): string | null {
  return /^\d+\.\d+\.\d+/m.exec(text)?.[0] ?? null;
}

export function atLeast(version: string, min: string): boolean {
  const have = version.split('.').map(Number);
  const need = min.split('.').map(Number);
  const i = need.findIndex((n, at) => have[at] !== n);
  return i === -1 || have[i] > need[i];
}
