import { useState, type FormEvent, type KeyboardEvent } from 'react';

interface Props {
  /** Quoted text the question is about, shown above the input. */
  quote?: string;
  placeholder: string;
  submitLabel: string;
  /** Text to start with, such as a question whose sending failed. */
  initialText?: string;
  /**
   * Called with the trimmed text. Return nothing to hand the text off at once (the parent closes the composer);
   * return a promise to keep the composer busy until it settles (cleared on success, kept on failure).
   */
  onSubmit(text: string): Promise<void> | void;
  onCancel(): void;
}

export function Composer({ quote, placeholder, submitLabel, initialText, onSubmit, onCancel }: Props) {
  const [text, setText] = useState(initialText ?? '');
  const [busy, setBusy] = useState(false);

  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (!text.trim() || busy) return;
    const pending = onSubmit(text.trim());
    if (!pending) return;
    setBusy(true);
    try {
      await pending;
      setText('');
    } catch {
      // The action already reported the error; keep the text for another try.
    } finally {
      setBusy(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void submit();
    if (e.key === 'Escape') onCancel();
  };

  return (
    <form className="composer" onSubmit={submit}>
      {quote && <blockquote className="composer-quote">{quote}</blockquote>}
      <textarea
        autoFocus
        rows={3}
        value={text}
        placeholder={placeholder}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={onKeyDown}
      />
      <div className="composer-actions">
        <span className="hint">Ctrl+Enter to send · Esc to cancel</span>
        <button type="button" className="btn ghost" title="Cancel (Esc)" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn primary" title={`${submitLabel} (Ctrl+Enter)`} disabled={!text.trim() || busy}>
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
