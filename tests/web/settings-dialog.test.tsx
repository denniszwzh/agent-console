// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { SettingsDialog } from '../../src/web/components/SettingsDialog.js';

afterEach(cleanup);

function renderDialog(options: number[] = [1, 7]) {
  const handlers = { onAddDays: vi.fn(), onRemoveDays: vi.fn(), onReset: vi.fn(), onClose: vi.fn() };
  const utils = render(<SettingsDialog recentDaysOptions={options} {...handlers} />);
  return { ...utils, ...handlers };
}
const input = () => screen.getByLabelText('Days to add') as HTMLInputElement;

describe('SettingsDialog', () => {
  it('lists the options as chips that can be removed', () => {
    const { onRemoveDays } = renderDialog();
    expect(screen.getByRole('dialog', { name: 'Settings' })).toBeTruthy();
    expect([...document.querySelectorAll('.day-chip-label')].map((c) => c.textContent)).toEqual(['1 day', '7 days']);
    fireEvent.click(screen.getByRole('button', { name: 'Remove 7 days' }));
    expect(onRemoveDays).toHaveBeenCalledWith(7);
  });

  it('keeps the last option', () => {
    renderDialog([7]);
    expect((screen.getByRole('button', { name: 'Remove 7 days' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('adds a day with Enter and clears the box', () => {
    const { onAddDays } = renderDialog();
    fireEvent.change(input(), { target: { value: '10' } });
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(onAddDays).toHaveBeenCalledWith(10);
    expect(input().value).toBe('');
  });

  it('ignores the Enter that ends an input-method composition', () => {
    const { onAddDays } = renderDialog();
    fireEvent.change(input(), { target: { value: '10' } });
    fireEvent.keyDown(input(), { key: 'Enter', isComposing: true });
    expect(onAddDays).not.toHaveBeenCalled();
    expect(input().value).toBe('10');
  });

  it('explains a bad entry, linked to the box, until the user types again', () => {
    const { onAddDays } = renderDialog();
    expect(input().type).toBe('text');
    fireEvent.change(input(), { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    expect(onAddDays).not.toHaveBeenCalled();
    const error = screen.getByText('Enter a whole number of days from 1 to 365.');
    expect(input().getAttribute('aria-invalid')).toBe('true');
    expect(input().getAttribute('aria-describedby')).toBe(error.id);
    fireEvent.change(input(), { target: { value: '5' } });
    expect(screen.queryByText('Enter a whole number of days from 1 to 365.')).toBeNull();
    expect(input().getAttribute('aria-invalid')).toBeNull();
  });

  it('resets to the defaults', () => {
    const { onReset } = renderDialog();
    fireEvent.click(screen.getByRole('button', { name: 'Reset to defaults' }));
    expect(onReset).toHaveBeenCalled();
  });

  it('focuses the box, and closes with Escape, the close button or the backdrop only', () => {
    const { onClose } = renderDialog();
    expect(document.activeElement).toBe(input());
    fireEvent.click(screen.getByRole('dialog'));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(input(), { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Close settings' }));
    const backdrop = document.querySelector('.settings-backdrop')!;
    fireEvent.pointerDown(backdrop);
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('stays open when a press that started inside ends on the backdrop', () => {
    const { onClose } = renderDialog();
    fireEvent.pointerDown(input());
    fireEvent.click(document.querySelector('.settings-backdrop')!);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('makes the page behind inert while open, and gives focus back after', () => {
    const root = document.createElement('div');
    root.id = 'root';
    const opener = document.createElement('button');
    const mount = document.createElement('div');
    root.append(opener, mount);
    document.body.append(root);
    opener.focus();
    const handlers = { onAddDays: vi.fn(), onRemoveDays: vi.fn(), onReset: vi.fn(), onClose: vi.fn() };
    const { unmount } = render(<SettingsDialog recentDaysOptions={[1, 7]} {...handlers} />, { container: mount });
    expect(root.hasAttribute('inert')).toBe(true);
    expect(root.contains(screen.getByRole('dialog'))).toBe(false);
    unmount();
    expect(root.hasAttribute('inert')).toBe(false);
    expect(document.activeElement).toBe(opener);
    root.remove();
  });

  it('keeps page shortcuts from running behind it', () => {
    renderDialog();
    const pageKeys = vi.fn();
    window.addEventListener('keydown', pageKeys);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Remove 7 days' }), { key: '[', code: 'BracketLeft', altKey: true });
    window.removeEventListener('keydown', pageKeys);
    expect(pageKeys).not.toHaveBeenCalled();
  });

  it('names the option list and says why the last option stays', () => {
    renderDialog([7]);
    expect(screen.getByRole('list', { name: 'Time filter options' })).toBeTruthy();
    const remove = screen.getByRole('button', { name: 'Remove 7 days' });
    const hint = screen.getByText('The last option cannot be removed.');
    expect(remove.getAttribute('aria-describedby')).toBe(hint.id);
  });

  it('does not raise the on-screen keyboard on a touch screen', () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes('pointer: coarse'),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    })) as unknown as typeof window.matchMedia;
    try {
      renderDialog();
      expect(document.activeElement).toBe(screen.getByRole('dialog'));
    } finally {
      window.matchMedia = original;
    }
  });

  it('keeps focus in the dialog after a chip is removed', () => {
    const { rerender, onRemoveDays, ...h } = renderDialog([1, 7, 30]);
    const remove7 = screen.getByRole('button', { name: 'Remove 7 days' });
    remove7.focus();
    fireEvent.click(remove7);
    expect(onRemoveDays).toHaveBeenCalledWith(7);
    rerender(<SettingsDialog recentDaysOptions={[1, 30]} onRemoveDays={onRemoveDays} {...h} />);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Remove 30 days' }));
  });

  it('closes with Escape and keeps Tab inside even when focus slipped out', () => {
    const { onClose } = renderDialog();
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    fireEvent.keyDown(document.body, { key: 'Tab' });
    expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('leaves an Escape that belongs to an input-method composition alone', () => {
    const { onClose } = renderDialog();
    const composing = new KeyboardEvent('keydown', { key: 'Escape', isComposing: true, bubbles: true, cancelable: true });
    window.dispatchEvent(composing);
    expect(onClose).not.toHaveBeenCalled();
    expect(composing.defaultPrevented).toBe(false);
    const plain = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    window.dispatchEvent(plain);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps Tab inside the dialog', () => {
    renderDialog();
    const focusable = [...screen.getByRole('dialog').querySelectorAll<HTMLElement>('button:not(:disabled), input')];
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    last.focus();
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(last);
  });

  it('gives focus back to where it was when closed', () => {
    const opener = document.createElement('button');
    document.body.append(opener);
    opener.focus();
    const { unmount } = renderDialog();
    expect(document.activeElement).toBe(input());
    unmount();
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it('draws its close and remove buttons as icon buttons with the shared icon', () => {
    renderDialog();
    const close = screen.getByRole('button', { name: 'Close settings' });
    expect(close.className).toBe('icon-btn');
    expect(close.getAttribute('title')).toBe('Close (Esc)');
    expect(close.querySelector('svg.icon[aria-hidden="true"]')).not.toBeNull();
    const remove = screen.getByRole('button', { name: 'Remove 7 days' });
    expect(remove.className).toBe('icon-btn day-chip-remove');
    expect(remove.getAttribute('title')).toBe('Remove');
    expect(remove.querySelector('svg.icon')).not.toBeNull();
    expect(document.querySelectorAll('.settings-dialog svg:not(.icon)')).toHaveLength(0);
  });

  it('shares its modal behaviour with the other dialogs instead of keeping a copy', () => {
    const src = readFileSync(resolve(process.cwd(), 'src/web/components/SettingsDialog.tsx'), 'utf8');
    expect(src).toContain('useModal(dialogRef, onClose,');
    expect(src).not.toContain("addEventListener('keydown'");
    expect(src).not.toContain("setAttribute('inert'");
    expect(src).not.toContain('<svg');
  });
});
