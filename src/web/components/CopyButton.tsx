import { useEffect, useRef, useState } from 'react';
import { Icon } from './Icon.js';

/** How long the icon variant shows the check mark. */
export const COPIED_MS = 2000;

interface CopyButtonProps {
  text: string;
  /** 'text' (default): a small button that reads Copy, then Copied. 'icon': a 28px icon button. */
  variant?: 'text' | 'icon';
  /** Accessible name and tooltip of the icon variant. */
  label?: string;
}

/** Copies `text` to the clipboard. Never throws: when the Clipboard API is missing or refuses, nothing is shown as copied. */
export function CopyButton({ text, variant = 'text', label = 'Copy' }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      clearTimeout(timer.current);
    };
  }, []);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      if (!mounted.current) return;
      setCopied(true);
      if (variant === 'icon') {
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), COPIED_MS);
      }
    } catch {
      setCopied(false);
    }
  };

  if (variant === 'icon') {
    return (
      <>
        <button type="button" className="icon-btn copy-btn" aria-label={label} title={label} onClick={() => void copy()}>
          <Icon name={copied ? 'check' : 'copy'} />
        </button>
        <span className="sr-only" role="status">
          {copied ? 'Copied' : ''}
        </span>
      </>
    );
  }
  return (
    <button type="button" className="btn small" onClick={() => void copy()}>
      {copied ? 'Copied' : 'Copy'}
    </button>
  );
}
