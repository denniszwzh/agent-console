// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { widthShortcut } from '../../src/web/reading-width.js';
import { SHORTCUTS, isShortcutsKey } from '../../src/web/shortcuts.js';

type Press = Parameters<typeof isShortcutsKey>[0];
const press = (over: Partial<Press> = {}): Press => ({
  key: '?',
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  repeat: false,
  isComposing: false,
  defaultPrevented: false,
  target: document.body,
  ...over,
});

describe('isShortcutsKey', () => {
  it('is a bare "?" pressed outside a text field', () => {
    expect(isShortcutsKey(press())).toBe(true);
    expect(isShortcutsKey(press({ target: document.createElement('button') }))).toBe(true);
    expect(isShortcutsKey(press({ target: null }))).toBe(true);
  });

  it.each(['input', 'textarea', 'select'])('leaves "?" to a %s', (tag) => {
    expect(isShortcutsKey(press({ target: document.createElement(tag) }))).toBe(false);
  });

  it('leaves "?" to an editable element', () => {
    const el = document.createElement('div');
    // jsdom does not compute isContentEditable.
    Object.defineProperty(el, 'isContentEditable', { value: true });
    expect(isShortcutsKey(press({ target: el }))).toBe(false);
  });

  it.each([
    ['Ctrl', { ctrlKey: true }],
    ['Alt', { altKey: true }],
    ['Meta', { metaKey: true }],
    ['a held key repeating', { repeat: true }],
    ['an input method composing', { isComposing: true }],
    ['a key something else already handled', { defaultPrevented: true }],
    ['another key', { key: '/' }],
  ] as const)('ignores "?" with %s', (_name, over) => {
    expect(isShortcutsKey(press(over))).toBe(false);
  });
});

describe('SHORTCUTS', () => {
  it('lists the shortcuts in the order of the spec', () => {
    expect(SHORTCUTS.map((s) => s.keys)).toEqual([['Alt+S'], ['Alt+←', 'Alt+→'], ['Alt+[', 'Alt+]'], ['Alt+0'], ['Ctrl+Enter'], ['Esc'], ['?']]);
  });
  it('pin: the reading-width keys it lists are the ones the panel handles', () => {
    const key = (code: string) => widthShortcut({ altKey: true, ctrlKey: false, metaKey: false, shiftKey: false, code, key: '', target: document.body });
    expect([key('BracketLeft'), key('BracketRight'), key('Digit0')]).toEqual(['narrower', 'wider', 'full']);
  });
});
