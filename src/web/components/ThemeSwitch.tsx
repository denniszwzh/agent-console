import { useRef, type KeyboardEvent } from 'react';
import type { Theme } from '../../shared/ui-settings.js';
import { Icon, type IconName } from './Icon.js';

const OPTIONS: readonly { value: Theme; label: string; icon: IconName }[] = [
  { value: 'system', label: 'System', icon: 'monitor' },
  { value: 'light', label: 'Light', icon: 'sun' },
  { value: 'dark', label: 'Dark', icon: 'moon' },
];

/** Three-way theme choice: follow the system, light or dark. A radio group: the arrow keys move and pick at once. */
export function ThemeSwitch({ theme, onChange }: { theme: Theme; onChange(theme: Theme): void }) {
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
    // Alt+arrow is Back / Forward in the browser: leave modified arrows alone.
    if (step === 0 || e.altKey || e.ctrlKey || e.metaKey) return;
    e.preventDefault();
    // A held key repeats; every change is a save, so only the first press counts.
    if (e.repeat) return;
    const next = (index + step + OPTIONS.length) % OPTIONS.length;
    buttons.current[next]?.focus();
    onChange(OPTIONS[next]!.value);
  };
  return (
    <div className="theme-switch" role="radiogroup" aria-label="Theme">
      {OPTIONS.map((o, i) => (
        <button
          key={o.value}
          ref={(el) => {
            buttons.current[i] = el;
          }}
          type="button"
          role="radio"
          className="theme-option"
          aria-checked={theme === o.value}
          aria-label={o.label}
          title={`${o.label} theme`}
          tabIndex={theme === o.value ? 0 : -1}
          onClick={() => {
            if (theme !== o.value) onChange(o.value);
          }}
          onKeyDown={(e) => onKeyDown(e, i)}
        >
          <Icon name={o.icon} />
        </button>
      ))}
    </div>
  );
}
