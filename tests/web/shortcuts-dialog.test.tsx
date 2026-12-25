// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ShortcutsDialog } from '../../src/web/components/ShortcutsDialog.js';

afterEach(() => {
  cleanup();
  document.getElementById('root')?.remove();
  document.querySelectorAll('button.opener').forEach((b) => b.remove());
});

const dialog = () => screen.getByRole('dialog', { name: 'Keyboard shortcuts' });
const closeButton = () => screen.getByRole('button', { name: 'Close keyboard shortcuts' });
function opener() {
  const b = document.createElement('button');
  b.className = 'opener';
  document.body.appendChild(b);
  b.focus();
  return b;
}

describe('ShortcutsDialog', () => {
  it('lists every shortcut with its keys as key caps', () => {
    render(<ShortcutsDialog onClose={() => {}} />);
    const rows = [...dialog().querySelectorAll('.shortcuts-row')].map((r) => [[...r.querySelectorAll('kbd')].map((k) => k.textContent), r.querySelector('dd')!.textContent]);
    expect(rows).toEqual([
      [['Alt+S'], 'Switch conversation: hold Alt, click one, release Alt'],
      [['Alt+←', 'Alt+→'], 'Go back or forward between tabs and jumps (also the mouse side buttons; Cmd+[ / Cmd+] on a Mac)'],
      [['Alt+[', 'Alt+]'], 'Make the reading column narrower or wider'],
      [['Alt+0'], 'Use the full reading width'],
      [['Ctrl+Enter'], 'Send the question or follow-up you are typing'],
      [['Esc'], 'Cancel what you are typing, or close a dialog'],
      [['?'], 'Show this list'],
    ]);
    expect(dialog().getAttribute('aria-modal')).toBe('true');
    expect(closeButton().getAttribute('title')).toBe('Close (Esc)');
    expect(closeButton().classList.contains('icon-btn')).toBe(true);
  });

  it('moves focus into the dialog and gives it back to where it was', () => {
    const from = opener();
    const { unmount } = render(<ShortcutsDialog onClose={() => {}} />);
    expect(document.activeElement).toBe(dialog());
    unmount();
    expect(document.activeElement).toBe(from);
  });

  it('does not chase an opener that has gone, or one that never was', () => {
    const from = opener();
    const first = render(<ShortcutsDialog onClose={() => {}} />);
    from.remove();
    expect(() => first.unmount()).not.toThrow();
    expect(document.activeElement).toBe(document.body);
    // Opened with "?" while nothing had focus.
    const second = render(<ShortcutsDialog onClose={() => {}} />);
    expect(document.activeElement).toBe(dialog());
    expect(() => second.unmount()).not.toThrow();
  });

  it('makes the page behind inert while open, and leaves it inert if another dialog had made it so', () => {
    const root = document.createElement('div');
    root.id = 'root';
    document.body.appendChild(root);
    const first = render(<ShortcutsDialog onClose={() => {}} />);
    expect(root.hasAttribute('inert')).toBe(true);
    first.unmount();
    expect(root.hasAttribute('inert')).toBe(false);
    root.setAttribute('inert', '');
    const second = render(<ShortcutsDialog onClose={() => {}} />);
    second.unmount();
    expect(root.hasAttribute('inert')).toBe(true);
  });

  it('closes with Escape without letting the key reach the page', () => {
    const onClose = vi.fn();
    const page = vi.fn();
    window.addEventListener('keydown', page);
    render(<ShortcutsDialog onClose={onClose} />);
    fireEvent.keyDown(dialog(), { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    // Other keys typed here stop too: the reading-width shortcuts listen on the window.
    fireEvent.keyDown(dialog(), { key: '[', code: 'BracketLeft', altKey: true });
    expect(page).not.toHaveBeenCalled();
    window.removeEventListener('keydown', page);
  });

  it('closes from the close button or a press on the backdrop, not from a click inside or a drag that ends outside', () => {
    const onClose = vi.fn();
    render(<ShortcutsDialog onClose={onClose} />);
    const backdrop = document.querySelector('.shortcuts-backdrop')!;
    fireEvent.click(dialog());
    fireEvent.pointerDown(dialog());
    fireEvent.click(backdrop);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.pointerDown(backdrop);
    fireEvent.click(backdrop);
    fireEvent.click(closeButton());
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('keeps Tab inside the dialog', () => {
    render(<ShortcutsDialog onClose={() => {}} />);
    closeButton().focus();
    // fireEvent returns false when the default action was prevented.
    expect(fireEvent.keyDown(closeButton(), { key: 'Tab' })).toBe(false);
    expect(document.activeElement).toBe(closeButton());
    expect(fireEvent.keyDown(closeButton(), { key: 'Tab', shiftKey: true })).toBe(false);
    expect(document.activeElement).toBe(closeButton());
  });
});

describe('ShortcutsDialog tour', () => {
  it('closes the list, then starts the tour', () => {
    const calls: string[] = [];
    render(<ShortcutsDialog onClose={() => calls.push('close')} onStartTour={() => calls.push('tour')} />);
    fireEvent.click(screen.getByRole('button', { name: 'Take the tour' }));
    expect(calls).toEqual(['close', 'tour']);
  });

  it('offers no tour without onStartTour', () => {
    render(<ShortcutsDialog onClose={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Take the tour' })).toBeNull();
  });
});
