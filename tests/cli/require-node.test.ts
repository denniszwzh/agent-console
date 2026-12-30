import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { requireNode } from '../../src/cli/require-node.js';

const src = path.join(import.meta.dirname, '..', '..', 'src');
const imports = (file: string): string[] =>
  [...fs.readFileSync(path.join(src, file), 'utf8').matchAll(/^(?:import|export)\s(?:[^;'"]*?from\s)?'([^']+)'/gm)].map((m) => m[1]);

describe('requireNode', () => {
  it('prints one line to stderr and exits 1 on a Node.js that is too old', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never);
    try {
      requireNode('22.11.0');
      expect(error.mock.calls).toEqual([['Node.js 22.11.0 is too old; Agent Console needs 22.12 or newer']]);
      expect(exit.mock.calls).toEqual([[1]]);
      error.mockClear();
      exit.mockClear();
      requireNode('22.12.0');
      requireNode('23.0.0');
      expect(error).not.toHaveBeenCalled();
      expect(exit).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('checks the running Node.js as soon as it is imported', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const exit = vi.fn();
    vi.resetModules();
    vi.stubGlobal('process', Object.create(process, { versions: { value: { node: '22.11.0' } }, exit: { value: exit } }));
    try {
      await import('../../src/cli/require-node.js');
      expect(error).toHaveBeenCalledWith('Node.js 22.11.0 is too old; Agent Console needs 22.12 or newer');
      expect(exit).toHaveBeenCalledWith(1);
    } finally {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  });

  // Modules run in import order: anything before it could load a package that crashes on an old Node.js.
  it('is the first import of the command and loads nothing but the version', () => {
    expect(imports('cli/main.ts')[0]).toBe('./require-node.js');
    expect(imports('cli/require-node.ts')).toEqual(['../server/node-version.js']);
    expect(imports('server/node-version.ts')).toEqual([]);
  });
});
