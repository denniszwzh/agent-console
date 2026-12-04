import type { ReactNode } from 'react';
import { Icon } from './Icon.js';

export type CalloutTone = 'info' | 'warn' | 'danger';

interface CalloutProps {
  tone: CalloutTone;
  title?: string;
  /** Shown in place of the tone's icon (the responding banner's pulsing dot). */
  icon?: ReactNode;
  role?: 'status' | 'alert';
  className?: string;
  children?: ReactNode;
}

/** A message set off from the text: info, warning or failure. info shows the info icon; warn and danger show alert-triangle. */
export function Callout({ tone, title, icon, role, className, children }: CalloutProps) {
  return (
    <div className={`callout callout-${tone}${className ? ` ${className}` : ''}`} role={role}>
      <span className="callout-icon">{icon ?? <Icon name={tone === 'info' ? 'info' : 'alert-triangle'} />}</span>
      <div className="callout-body">
        {title && <strong className="callout-title">{title}</strong>}
        {children}
      </div>
    </div>
  );
}
