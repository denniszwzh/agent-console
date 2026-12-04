// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { ICON_PATHS } from '../../src/web/components/Icon.js';
import { Notifications } from '../../src/web/components/Notifications.js';
import type { Completion, ErrorNote } from '../../src/web/notifications.js';

afterEach(cleanup);

const item = (over: Partial<Completion> = {}): Completion => ({ key: 'reply:u1', kind: 'reply', sessionId: 's1', unitId: 'u1', text: 'The prompt', at: Date.now(), ...over });

function stack(items: Completion[], over: Partial<Parameters<typeof Notifications>[0]> = {}) {
  const handlers = { onOpen: vi.fn(), onDismiss: vi.fn(), onClear: vi.fn() };
  render(<Notifications items={items} titleOf={(id) => `title of ${id}`} {...handlers} {...over} />);
  return handlers;
}
const cards = () => [...document.querySelectorAll<HTMLElement>('.notification')];
const iconOf = (card: Element) => card.querySelector('.notification-label svg path')?.getAttribute('d');

describe('Notifications', () => {
  const failure = (message: string, over: Partial<ErrorNote> = {}): ErrorNote => ({ message, count: 1, at: Date.now(), ...over });

  it('puts failures on top of the stack, newest first, each as an alert with a warning triangle', () => {
    const onDismissError = vi.fn();
    stack([item()], { errors: [failure('first'), failure('second')], onDismissError });
    expect(cards().map((c) => c.classList.contains('notification-error'))).toEqual([true, true, false]);
    const alerts = screen.getAllByRole('alert');
    expect(alerts.map((a) => a.querySelector('.notification-message')!.textContent)).toEqual(['second', 'first']);
    expect(alerts[0]!.querySelector('.notification-label')!.textContent).toBe('Action failed');
    expect(iconOf(cards()[0]!)).toBe(ICON_PATHS['alert-triangle']);
    // The close button is outside the alert, so its name is not read out with the message.
    expect(alerts[0]!.querySelector('button')).toBeNull();
    // The time is redrawn every 30 s: hidden from the alert, or a screen reader would keep reading it out.
    expect(alerts[0]!.querySelector('.notification-time')!.getAttribute('aria-hidden')).toBe('true');
    fireEvent.click(within(cards()[0]!).getByRole('button', { name: 'Dismiss' }));
    expect(onDismissError).toHaveBeenCalledWith('second');
  });

  it('keeps the time of a finished notification out of the polite region', () => {
    stack([item()]);
    const time = document.querySelector('.notifications-finished .notification-time')!;
    expect(time.getAttribute('aria-hidden')).toBe('true');
  });

  it('keeps the alerts out of the polite region that announces finished work', () => {
    stack([item()], { errors: [failure('boom')] });
    const region = screen.getByRole('region', { name: 'Notifications' });
    expect(region.getAttribute('aria-live')).toBe('polite');
    expect(region.classList.contains('notifications-finished')).toBe(true);
    expect(within(region).queryByRole('alert')).toBeNull();
    expect(region.querySelectorAll('.notification')).toHaveLength(1);
    expect(screen.getByRole('alert').closest('[aria-live]')).toBeNull();
    // One box holds both, so they scroll and are placed together.
    const box = document.querySelector('.notifications')!;
    expect(box.hasAttribute('aria-live')).toBe(false);
    expect([...box.children].map((c) => c.className)).toEqual(['notifications-errors', 'notifications-finished']);
  });

  it('shows failures when nothing has finished, and keeps them out of the finished count', () => {
    stack([], { errors: [failure('boom')] });
    expect(document.querySelector('.notifications')).not.toBeNull();
    expect(screen.queryByRole('region', { name: 'Notifications' })).toBeNull();
    expect(document.querySelector('.notifications-head')).toBeNull();
    cleanup();
    stack([item({ key: 'a' }), item({ key: 'b' })], { errors: [failure('boom')] });
    expect(document.querySelector('.notifications-head')!.textContent).toContain('2 finished');
  });

  it('counts a repeated failure on its card, and shows one without a message as the label alone', () => {
    stack([], { errors: [failure('', { count: 1 }), failure('boom', { count: 3 })] });
    expect(cards()[0]!.querySelector('.notification-label')!.textContent).toBe('Action failed (3 times)');
    expect(cards()[1]!.querySelector('.notification-label')!.textContent).toBe('Action failed');
    expect(cards()[1]!.querySelector('.notification-message')).toBeNull();
  });

  it('marks a finished reply and an answered thread with a check, a failed thread with a warning triangle', () => {
    stack([
      item(),
      item({ key: 'thread:t1', kind: 'thread', threadId: 't1' }),
      item({ key: 'thread:t2', kind: 'thread', threadId: 't2', failed: true }),
    ]);
    // Newest first.
    expect(cards().map((c) => c.querySelector('.notification-label')!.textContent)).toEqual(['Thread failed', 'Thread answered', 'Reply finished']);
    expect(cards().map(iconOf)).toEqual([ICON_PATHS['alert-triangle'], ICON_PATHS.check, ICON_PATHS.check]);
    expect(cards()[0]!.querySelector('.notification-label svg')!.getAttribute('aria-hidden')).toBe('true');
  });

  it('pin: opens and dismisses a card, and renders nothing when the stack is empty', () => {
    const { onOpen, onDismiss } = stack([item()]);
    fireEvent.click(cards()[0]!.querySelector('.notification-open')!);
    expect(onOpen).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledWith('reply:u1');
    cleanup();
    stack([]);
    expect(document.querySelector('.notifications')).toBeNull();
  });
});
