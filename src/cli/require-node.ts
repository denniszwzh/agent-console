/**
 * Imported first by main.ts: on a Node.js that is too old the other imports crash before any command runs, so
 * every command, doctor included, prints only this line.
 */
import { nodeTooOld, tooOldMessage } from '../server/node-version.js';

export function requireNode(version: string): void {
  if (!nodeTooOld(version)) return;
  console.error(tooOldMessage(version));
  process.exit(1);
}

requireNode(process.versions.node);
