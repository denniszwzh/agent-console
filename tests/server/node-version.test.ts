import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { MIN_NODE, nodeTooOld } from '../../src/server/node-version.js';

const root = path.join(import.meta.dirname, '..', '..');
const json = (f: string) => JSON.parse(fs.readFileSync(path.join(root, f), 'utf8'));

describe('nodeTooOld', () => {
  it.each(['18.20.0', '20.19.0', '22.0.0', '22.9.0', '22.11.0', '22.11.9', '', 'x.y.z'])('refuses %j', (v) => {
    expect(nodeTooOld(v)).toBe(true);
  });

  it.each(['22.12.0', '22.13.1', '22.100.0', '23.0.0', '23.11.1', '24.0.0', '26.1.0', '100.0.0'])('accepts %j', (v) => {
    expect(nodeTooOld(v)).toBe(false);
  });
});

it('package.json and the lock file state the same minimum', () => {
  expect(json('package.json').engines.node).toBe(`>=${MIN_NODE}`);
  expect(json('package-lock.json').packages[''].engines.node).toBe(`>=${MIN_NODE}`);
});
