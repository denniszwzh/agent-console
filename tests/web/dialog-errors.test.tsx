// @vitest-environment jsdom
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ErrorsContext } from '../../src/web/components/DialogErrors.js';
import { DiagramViewer } from '../../src/web/components/DiagramViewer.js';
import { SettingsDialog } from '../../src/web/components/SettingsDialog.js';
import { ShortcutsDialog } from '../../src/web/components/ShortcutsDialog.js';
import { stackErrors, type ErrorNote } from '../../src/web/notifications.js';

/** The moment every dialog in these tests opens. */
const T0 = Date.parse('2026-12-04T10:00:00.000Z');
const note = (message: string, at: number, count = 1): ErrorNote => ({ message, count, at });
const provide = (errors: ErrorNote[], ui: ReactNode) => <ErrorsContext.Provider value={errors}>{ui}</ErrorsContext.Provider>;
const settings = <SettingsDialog recentDaysOptions={[1, 7]} onAddDays={() => {}} onRemoveDays={() => {}} onReset={() => {}} onClose={() => {}} />;
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 200" style="max-width: 400px;"><rect width="10" height="10"/></svg>';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('errors while a dialog is open', () => {
  it('shows a failure reported while the settings are open inside the dialog, as an alert', () => {
    const { rerender } = render(provide([], settings));
    expect(document.querySelector('.dialog-errors')).toBeNull();
    rerender(provide([note('Could not save', T0 + 500)], settings));
    const alert = screen.getByRole('alert');
    expect(alert.className).toBe('dialog-error');
    expect(alert.textContent).toBe('Could not save');
    expect(screen.getByRole('dialog', { name: 'Settings' }).contains(alert)).toBe(true);
    // The list itself is not an alert: each failure is, so a new one is announced alone.
    const list = alert.parentElement!;
    expect(list.className).toBe('dialog-errors-list');
    expect(list.hasAttribute('role')).toBe(false);
    expect(list.children).toHaveLength(1);
    const outer = list.parentElement!;
    expect(outer.className).toBe('dialog-errors');
    expect(outer.hasAttribute('role')).toBe(false);
    expect(outer.children).toHaveLength(1);
    expect(outer.previousElementSibling!.className).toBe('settings-head');
  });

  it('does not repeat a failure from before the dialog opened', () => {
    const old = note('Old failure', T0 - 60_000);
    const { rerender } = render(provide([old], settings));
    expect(document.querySelector('.dialog-errors')).toBeNull();
    rerender(provide([old, note('New failure', T0 + 1)], settings));
    expect(screen.getByRole('alert').textContent).toBe('New failure');
  });

  it('counts a failure that repeats while the dialog is open, on one line', () => {
    const { rerender } = render(provide([], settings));
    rerender(provide([note('Could not save', T0 + 900, 3)], settings));
    expect(screen.getByRole('alert').textContent).toBe('Could not save (3 times)');
    expect(document.querySelectorAll('.dialog-error')).toHaveLength(1);
  });

  it('shows the running count of a failure first reported before the dialog opened that happens again', () => {
    // Twice before the dialog opened: not repeated in it.
    const { rerender } = render(provide([note('Could not save', T0 - 60_000, 2)], settings));
    expect(document.querySelector('.dialog-errors')).toBeNull();
    // A third time while it is open: the panel keeps one note per message, adds to its count and moves its time.
    rerender(provide([note('Could not save', T0 + 1, 3)], settings));
    expect(screen.getByRole('alert').textContent).toBe('Could not save (3 times)');
  });

  it('lists several failures oldest first in the document (shown newest first), each an alert of its own, and says "Action failed" for one without a message', () => {
    const { rerender } = render(provide([], settings));
    rerender(provide([note('First', T0 + 1), note('', T0 + 2), note('Third', T0 + 3)], settings));
    expect([...document.querySelectorAll('.dialog-error')].map((p) => p.textContent)).toEqual(['First', 'Action failed', 'Third']);
    expect(screen.getAllByRole('alert').map((a) => a.className)).toEqual(['dialog-error', 'dialog-error', 'dialog-error']);
  });

  it('marks each failure with a decorative icon and adds nothing that takes focus', () => {
    const { rerender } = render(provide([], settings));
    rerender(provide([note('Could not save', T0 + 1)], settings));
    expect(document.querySelector('.dialog-error svg.icon[aria-hidden="true"]')).not.toBeNull();
    expect(document.querySelectorAll('.dialog-errors button, .dialog-errors a, .dialog-errors input, .dialog-errors [tabindex]')).toHaveLength(0);
  });

  it('shows them in the shortcut list too', () => {
    const { rerender } = render(provide([], <ShortcutsDialog onClose={() => {}} />));
    rerender(provide([note('Connection lost', T0 + 1)], <ShortcutsDialog onClose={() => {}} />));
    const alert = screen.getByRole('alert');
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' }).contains(alert)).toBe(true);
    expect(alert.parentElement!.className).toBe('dialog-errors-list');
    expect(alert.parentElement!.parentElement!.className).toBe('dialog-errors');
    expect(alert.parentElement!.parentElement!.previousElementSibling!.className).toBe('shortcuts-head');
  });

  it('shows them over a full-screen diagram, and only those reported since it went full screen', () => {
    const viewer = <DiagramViewer svg={SVG} code={'flowchart TB\n  A --> B'} />;
    const before = note('Before full screen', T0 - 1);
    const { rerender } = render(provide([before], viewer));
    fireEvent.click(screen.getByRole('button', { name: 'Full screen' }));
    expect(document.querySelector('.dialog-errors')).toBeNull();
    rerender(provide([before, note('Connection lost', T0 + 1)], viewer));
    const errors = document.querySelector('.diagram-overlay > .dialog-errors')!;
    expect(errors.textContent).toBe('Connection lost');
    expect(errors.hasAttribute('role')).toBe(false);
    expect(errors.querySelector('.dialog-error')!.getAttribute('role')).toBe('alert');
    expect(document.querySelector('.diagram-overlay')!.firstElementChild).toBe(errors);
  });

  it('moves only the alert of a failure that repeats; the others keep their nodes', () => {
    const { rerender } = render(provide([], settings));
    const abc = [note('A', T0 + 1), note('B', T0 + 2), note('C', T0 + 3)];
    rerender(provide(abc, settings));
    const [a, b, c] = [...document.querySelectorAll('.dialog-error')];
    const list = document.querySelector('.dialog-errors-list')!;
    const observer = new MutationObserver(() => {});
    observer.observe(list, { childList: true });
    rerender(provide(stackErrors(abc, 'A', T0 + 4), settings));
    const records = observer.takeRecords();
    observer.disconnect();
    const now = [...document.querySelectorAll('.dialog-error')];
    expect(now).toHaveLength(3);
    expect(now.includes(b!) && now.includes(c!)).toBe(true);
    expect(now.find((n) => n.textContent === 'A (2 times)')).toBeDefined();
    const touched = records.flatMap((r) => [...r.removedNodes, ...r.addedNodes]);
    expect(touched).not.toContain(b);
    expect(touched).not.toContain(c);
    expect(a).toBeDefined();
  });

  it('shows nothing where no panel provides the failures', () => {
    render(settings);
    expect(document.querySelector('.dialog-errors')).toBeNull();
  });
});
