import { describe, expect, it } from 'vitest';
import { atLeast, MIN_ASK_VERSION, MIN_HOOK_VERSION, parseClaudeVersion } from '../../src/agents/claude-version.js';

describe('parseClaudeVersion', () => {
  it('reads the version at the start of a line', () => {
    expect(parseClaudeVersion('2.1.356 (Claude Code)')).toBe('2.1.356');
    expect(parseClaudeVersion('2.1.356 (Claude Code)\r\n')).toBe('2.1.356');
    expect(parseClaudeVersion('Update available\r\n2.1.139 (Claude Code)\r\n')).toBe('2.1.139');
  });

  it('is null for other text', () => {
    expect(parseClaudeVersion('not a version')).toBeNull();
    expect(parseClaudeVersion('see release 2.1.356')).toBeNull();
    expect(parseClaudeVersion('')).toBeNull();
  });
});

describe('atLeast', () => {
  it('compares numerically, part by part', () => {
    expect(atLeast('2.1.1000', '2.1.295')).toBe(true);
    expect(atLeast('2.1.139', MIN_HOOK_VERSION)).toBe(true);
    expect(atLeast('2.1.138', MIN_HOOK_VERSION)).toBe(false);
    expect(atLeast('3.0.0', MIN_ASK_VERSION)).toBe(true);
    expect(atLeast('1.9.999', MIN_HOOK_VERSION)).toBe(false);
  });
});
