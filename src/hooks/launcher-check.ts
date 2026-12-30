/**
 * Run by `agent-console doctor` through the hook launcher: reports which Node.js ran it and what arrived on
 * stdin. It does not contact the panel and writes no file.
 */
import { createHash } from 'node:crypto';

const hash = createHash('sha256');
for await (const chunk of process.stdin) hash.update(chunk as Buffer);
process.stdout.write(`${JSON.stringify({ node: process.execPath, version: process.versions.node, sha256: hash.digest('hex') })}\n`);
