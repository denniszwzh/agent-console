import { isTextField } from './reading-width.js';

export interface Shortcut {
  /** Key combinations that do the same kind of thing, each shown as its own key cap. */
  keys: readonly string[];
  label: string;
}

/** Every shortcut the panel has, in the order the list shows them. Each one is handled somewhere in src/web. */
export const SHORTCUTS: readonly Shortcut[] = [
  { keys: ['Alt+S'], label: 'Switch conversation: hold Alt, click one, release Alt' },
  { keys: ['Alt+←', 'Alt+→'], label: 'Go back or forward between tabs and jumps (also the mouse side buttons; Cmd+[ / Cmd+] on a Mac)' },
  { keys: ['Alt+[', 'Alt+]'], label: 'Make the reading column narrower or wider' },
  { keys: ['Alt+0'], label: 'Use the full reading width' },
  { keys: ['Ctrl+Enter'], label: 'Send the question or follow-up you are typing' },
  { keys: ['Esc'], label: 'Cancel what you are typing, or close a dialog' },
  { keys: ['?'], label: 'Show this list' },
];

/** Whether this key press asks for the shortcut list: a bare "?" (Shift is part of typing it), not while typing. */
export function isShortcutsKey(e: Pick<KeyboardEvent, 'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'repeat' | 'isComposing' | 'defaultPrevented' | 'target'>): boolean {
  if (e.key !== '?' || e.altKey || e.ctrlKey || e.metaKey || e.repeat || e.isComposing || e.defaultPrevented) return false;
  return !isTextField(e.target);
}
