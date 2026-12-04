// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ICON_PATHS } from '../../src/web/components/Icon.js';
import { Notifications } from '../../src/web/components/Notifications.js';
import type { Completion } from '../../src/web/notifications.js';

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
