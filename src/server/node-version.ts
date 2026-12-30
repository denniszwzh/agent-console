/** The oldest Node.js that runs the panel: older ones cannot `require()` an ES module, which @fastify/static does. */
export const MIN_NODE = '22.12';

/** A version that cannot be read counts as too old. Imports nothing, so src/cli/require-node.ts can run it first. */
export function nodeTooOld(version: string): boolean {
  const [major, minor] = version.split('.').map(Number);
  const [minMajor, minMinor] = MIN_NODE.split('.').map(Number);
  return !(major > minMajor || (major === minMajor && minor >= minMinor));
}

export const tooOldMessage = (version: string): string =>
  `Node.js ${version} is too old; Agent Console needs ${MIN_NODE} or newer`;
