import { useEffect, useId, useRef, useState } from 'react';
import { DEFAULT_RECENT_DAYS_OPTIONS } from '../../shared/ui-settings.js';
import { dayCount, parseDayOption } from '../day-options.js';

interface Props {
  recentDaysOptions: readonly number[];
  onAddDays(days: number): void;
  onRemoveDays(days: number): void;
  onReset(): void;
  onClose(): void;
}

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled)';

function CloseIcon({ size }: { size: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false">
      <path d="M6 6l12 12M18 6 6 18" />
    </svg>
  );
}

/** Panel settings. Changes save at once; it closes with Escape, the close button or a click outside. */
export function SettingsDialog({ recentDaysOptions, onAddDays, onRemoveDays, onReset, onClose }: Props) {
  const titleId = useId();
  const errorId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const isDefault =
    recentDaysOptions.length === DEFAULT_RECENT_DAYS_OPTIONS.length &&
    recentDaysOptions.every((d, i) => d === DEFAULT_RECENT_DAYS_OPTIONS[i]);

  // Focus the day box on open and give focus back to whatever had it (the Settings button) on close.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    inputRef.current?.focus();
    return () => {
      if (opener && opener !== document.body && opener.isConnected) opener.focus();
    };
  }, []);

  const add = () => {
    const result = parseDayOption(text, recentDaysOptions);
    if (!result.ok) {
      setError(result.error);
      return;
    }
    onAddDays(result.days);
    setText('');
    setError(null);
  };

  // Escape and Tab are handled on the window in the capture phase, so they work even when focus slipped out of the
  // dialog (onto the page body), and an Escape never reaches the drawer, which closes itself on one.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        onCloseRef.current();
      } else if (e.key === 'Tab') {
        const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)];
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        const active = document.activeElement;
        const inside = active instanceof Node && dialog.contains(active);
        if (!inside || (e.shiftKey && (active === first || active === dialog)) || (!e.shiftKey && active === last)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // A removed chip takes its focused button with it: hand focus to the chip now in its place (or the day box).
  const refocusAt = useRef<number | null>(null);
  useEffect(() => {
    const at = refocusAt.current;
    if (at === null) return;
    refocusAt.current = null;
    const buttons = [...(dialogRef.current?.querySelectorAll<HTMLElement>('.day-chip-remove:not(:disabled)') ?? [])];
    (buttons[Math.min(at, buttons.length - 1)] ?? inputRef.current)?.focus();
  }, [recentDaysOptions]);

  return (
    <div
      className="settings-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="settings-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
      >
        <div className="settings-head">
          <h2 id={titleId}>Settings</h2>
          <button type="button" className="settings-close" aria-label="Close settings" title="Close" onClick={onClose}>
            <CloseIcon size={18} />
          </button>
        </div>
        <section className="settings-section">
          <h3>Time filter options</h3>
          <p className="settings-hint">The day counts the sidebar&apos;s time filter offers. All time is always there.</p>
          <ul className="day-chips">
            {recentDaysOptions.map((d, i) => (
              <li key={d} className="day-chip">
                <span className="day-chip-label">{dayCount(d)}</span>
                <button
                  type="button"
                  className="day-chip-remove"
                  aria-label={`Remove ${dayCount(d)}`}
                  title={recentDaysOptions.length > 1 ? 'Remove' : 'Keep at least one option'}
                  disabled={recentDaysOptions.length <= 1}
                  onClick={() => {
                    refocusAt.current = i;
                    onRemoveDays(d);
                  }}
                >
                  <CloseIcon size={12} />
                </button>
              </li>
            ))}
          </ul>
          <div className="day-add">
            <input
              ref={inputRef}
              className="day-add-input"
              type="text"
              inputMode="numeric"
              autoComplete="off"
              placeholder="Days"
              aria-label="Days to add"
              aria-invalid={error ? true : undefined}
              aria-describedby={error ? errorId : undefined}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setError(null);
              }}
              onKeyDown={(e) => {
                // The Enter that commits an input-method composition is not a request to add.
                if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                  e.preventDefault();
                  add();
                }
              }}
            />
            <button type="button" className="btn small" onClick={add}>
              Add
            </button>
          </div>
          {error && (
            <p id={errorId} className="day-add-error">
              {error}
            </p>
          )}
          <button type="button" className="btn ghost small settings-reset" disabled={isDefault} onClick={onReset}>
            Reset to defaults
          </button>
        </section>
      </div>
    </div>
  );
}
