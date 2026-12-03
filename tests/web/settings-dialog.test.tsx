// @vitest-environment jsdom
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
    fireEvent.click(document.querySelector('.settings-backdrop')!);
    expect(onClose).toHaveBeenCalledTimes(3);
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
});
