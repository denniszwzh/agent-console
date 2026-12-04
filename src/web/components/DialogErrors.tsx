import { createContext, useContext, useState } from 'react';
import type { ErrorNote } from '../notifications.js';
import { Icon } from './Icon.js';

/** The failed actions the panel is showing (App provides them). Empty outside the panel, as in a component test. */
export const ErrorsContext = createContext<readonly ErrorNote[]>([]);

/**
 * The failures reported since this dialog opened, shown inside it. While a modal dialog is open the notification
 * stack is behind its backdrop and inert, so a failure caused from the dialog would be neither seen nor announced.
 * Failures from before are not repeated here; every card stays in the stack for after the dialog closes.
 * Each failure is an alert of its own, so a new one is announced alone, not together with those already shown.
 * The count is the card's running count: a failure first reported before the dialog opened that happens again while
 * it is open is listed here with every time it has happened, the same number its card shows.
 * The outer element is what scrolls when a list is too long (full-screen diagram); the inner one reverses the order
 * on screen, so the scroll starts at the newest.
 */
export function DialogErrors() {
  const errors = useContext(ErrorsContext);
  const [since] = useState(() => Date.now());
  const recent = errors.filter((e) => e.at >= since);
  if (recent.length === 0) return null;
  return (
    <div className="dialog-errors">
      <div className="dialog-errors-list">
        {recent.map((e) => (
          <p key={e.message} className="dialog-error" role="alert">
            <Icon name="alert-triangle" size={14} />
            <span>
              {e.message || 'Action failed'}
              {e.count > 1 ? ` (${e.count} times)` : ''}
            </span>
          </p>
        ))}
      </div>
    </div>
  );
}
