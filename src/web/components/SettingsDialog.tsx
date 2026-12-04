import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { DEFAULT_RECENT_DAYS_OPTIONS } from '../../shared/ui-settings.js';
import { dayCount, parseDayOption } from '../day-options.js';
import { useModal } from '../modal.js';
import { DialogErrors } from './DialogErrors.js';
import { Icon } from './Icon.js';

interface Props {
  recentDaysOptions: readonly number[];
  onAddDays(days: number): void;
  onRemoveDays(days: number): void;
  onReset(): void;
  onClose(): void;
}

/** Touch screens: focusing the day box would raise the on-screen keyboard over the dialog. */
const TOUCH_QUERY = '(hover: none) and (pointer: coarse)';
const isTouchScreen = () => typeof window.matchMedia === 'function' && window.matchMedia(TOUCH_QUERY).matches;

/** Panel settings. Changes save at once; it closes with Escape, the close button or a click outside. */
export function SettingsDialog({ recentDaysOptions, onAddDays, onRemoveDays, onReset, onClose }: Props) {
  const titleId = useId();
  const errorId = useId();
  const lastHintId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  // The modal behaviour shared with the other dialogs. Focus starts in the day box; on a touch screen it starts on
  // the dialog itself, so the on-screen keyboard does not cover it.
  const backdrop = useModal(dialogRef, onClose, () => (isTouchScreen() ? null : inputRef.current));
  const isDefault =
    recentDaysOptions.length === DEFAULT_RECENT_DAYS_OPTIONS.length &&
    recentDaysOptions.every((d, i) => d === DEFAULT_RECENT_DAYS_OPTIONS[i]);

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

  // A removed chip takes its focused button with it: hand focus to the chip now in its place (or the day box).
  const refocusAt = useRef<number | null>(null);
  useEffect(() => {
    const at = refocusAt.current;
    if (at === null) return;
    refocusAt.current = null;
    const buttons = [...(dialogRef.current?.querySelectorAll<HTMLElement>('.day-chip-remove:not(:disabled)') ?? [])];
    (buttons[Math.min(at, buttons.length - 1)] ?? inputRef.current)?.focus();
  }, [recentDaysOptions]);

  const lastOne = recentDaysOptions.length <= 1;

  return createPortal(
    <div className="settings-backdrop" {...backdrop}>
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
          <button type="button" className="icon-btn" aria-label="Close settings" title="Close (Esc)" onClick={onClose}>
            <Icon name="x" />
          </button>
        </div>
        <DialogErrors />
        <section className="settings-section">
          <h3 id={`${titleId}-days`}>Time filter options</h3>
          <p className="settings-hint">The day counts the sidebar&apos;s time filter offers. All time is always there.</p>
          <ul className="day-chips" aria-labelledby={`${titleId}-days`}>
            {recentDaysOptions.map((d, i) => (
              <li key={d} className="day-chip">
                <span className="day-chip-label">{dayCount(d)}</span>
                <button
                  type="button"
                  className="icon-btn day-chip-remove"
                  aria-label={`Remove ${dayCount(d)}`}
                  title={lastOne ? undefined : 'Remove'}
                  disabled={lastOne}
                  aria-describedby={lastOne ? lastHintId : undefined}
                  onClick={() => {
                    refocusAt.current = i;
                    onRemoveDays(d);
                  }}
                >
                  <Icon name="x" size={14} />
                </button>
              </li>
            ))}
          </ul>
          {lastOne && (
            <p id={lastHintId} className="settings-hint">
              The last option cannot be removed.
            </p>
          )}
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
    </div>,
    document.body,
  );
}
