import { useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useModal } from '../modal.js';
import { SHORTCUTS } from '../shortcuts.js';
import { DialogErrors } from './DialogErrors.js';
import { Icon } from './Icon.js';

/** The list of keyboard shortcuts. Closes with Escape, the close button or a click outside. */
export function ShortcutsDialog({ onClose, onStartTour }: { onClose(): void; /** Shows a Take the tour button. */ onStartTour?(): void }) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const backdrop = useModal(dialogRef, onClose);
  return createPortal(
    <div className="shortcuts-backdrop" {...backdrop}>
      <div ref={dialogRef} className="shortcuts-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <div className="shortcuts-head">
          <h2 id={titleId}>Keyboard shortcuts</h2>
          <button type="button" className="icon-btn" aria-label="Close keyboard shortcuts" title="Close (Esc)" onClick={onClose}>
            <Icon name="x" />
          </button>
        </div>
        <DialogErrors />
        <dl className="shortcuts-list">
          {SHORTCUTS.map((s) => (
            <div key={s.label} className="shortcuts-row">
              <dt>
                {s.keys.map((k) => (
                  <kbd key={k}>{k}</kbd>
                ))}
              </dt>
              <dd>{s.label}</dd>
            </div>
          ))}
        </dl>
        {onStartTour && (
          <div className="shortcuts-foot">
            <button
              type="button"
              className="btn ghost small"
              onClick={() => {
                onClose();
                onStartTour();
              }}
            >
              <Icon name="compass" size={14} />
              Take the tour
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
