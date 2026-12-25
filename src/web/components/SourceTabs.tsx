import { useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useUnit } from '../unit-context.js';
import { useOverflowEdges, useWheelScrollX } from '../overflow.js';
import { Icon } from './Icon.js';

export interface TabSpec {
  id: string;
  label: string;
  title?: string;
  /** Threads on this tab's source answered and waiting for the reader. */
  answered?: number;
  /** Threads on this tab's source being answered right now. */
  answering?: number;
  /** Found by modification time only: may not be the agent's change. */
  guess?: boolean;
  closable?: boolean;
  /** Accessible name of the close button (closable tabs). */
  closeLabel?: string;
}

interface Props {
  /** The main conversation: drawn first and kept in view, outside the scrolling strip. */
  pinned?: TabSpec;
  tabs: TabSpec[];
  activeId: string;
  onSelect(id: string): void;
  onClose?(id: string): void;
  /** Rendered before the tabs (the "show sidebar" button when the sidebar is hidden). */
  leading?: ReactNode;
  /** Rendered after the tabs (the add-file control). */
  trailing?: ReactNode;
}

/** "3 answered, 1 being answered", or '' without threads. */
export function badgeText({ answered = 0, answering = 0 }: Pick<TabSpec, 'answered' | 'answering'>): string {
  return [answered > 0 && `${answered} answered`, answering > 0 && `${answering} being answered`].filter(Boolean).join(', ');
}

/** What a screen reader announces for a tab: its label, "maybe", then the counts. */
const tabName = (t: TabSpec) => [t.label, t.guess && 'maybe', badgeText(t)].filter(Boolean).join(' ');

/** The counts after a tab's label: answered threads as a number, threads being answered as a pulsing dot. */
function Badges({ answered = 0, answering = 0 }: Pick<TabSpec, 'answered' | 'answering'>) {
  return (
    <>
      {answered > 0 && (
        <span className="tab-count" title={`${answered} answered`}>
          {' '}
          {answered}
        </span>
      )}
      {answering > 0 && (
        <span className="tab-answering" title={`${answering} being answered`}>
          <span className="responding-dot" />
        </span>
      )}
    </>
  );
}

export function SourceTabs({ pinned, tabs, activeId, onSelect, onClose, leading, trailing }: Props) {
  const listRef = useRef<HTMLDivElement>(null);
  const overflow = useOverflowEdges(listRef);
  useWheelScrollX(listRef);
  return (
    <nav className="tabs" data-tour="tabs">
      {leading}
      <div role="tablist" aria-label="Review content" className="tab-strip">
        {pinned && (
          <button type="button" role="tab" aria-selected={pinned.id === activeId} className="tab tab-pinned" title={pinned.title} aria-label={tabName(pinned)} onClick={() => onSelect(pinned.id)}>
            <Icon name="message" size={16} />
            <span className="tab-label">{pinned.label}</span>
            <Badges answered={pinned.answered} answering={pinned.answering} />
          </button>
        )}
        <div className="tab-list" ref={listRef} data-overflow={overflow ?? undefined}>
          {tabs.map((t) => (
            <span key={t.id} className={`tab-wrap${t.closable ? ' closable' : ''}`}>
              <button type="button" role="tab" aria-selected={t.id === activeId} className="tab" title={t.title} aria-label={tabName(t)} onClick={() => onSelect(t.id)}>
                <span className="tab-label">{t.label}</span>
                {t.guess && (
                  <span className="tab-guess" title="Found by modification time; the agent may not have changed it">
                    {' '}
                    maybe
                  </span>
                )}
                <Badges answered={t.answered} answering={t.answering} />
              </button>
              {t.closable && onClose && (
                <button type="button" className="icon-btn tab-close" aria-label={t.closeLabel ?? `Close ${t.label}`} onClick={() => onClose(t.id)}>
                  <Icon name="x" size={14} />
                </button>
              )}
            </span>
          ))}
        </div>
      </div>
      {trailing}
    </nav>
  );
}

/** The "Add file" button for the unit in context; render it inside that unit's UnitProvider. */
export function AddFileButton({ onAdding }: { onAdding(): void }) {
  const { unit, readOnly, actions } = useUnit();
  const [adding, setAdding] = useState(false);
  const [path, setPath] = useState('');
  const [busy, setBusy] = useState(false);
  if (readOnly) return null;

  const addFile = async (e: FormEvent) => {
    e.preventDefault();
    if (!path.trim() || busy) return;
    setBusy(true);
    onAdding();
    try {
      await actions.addFile(path.trim());
      setPath('');
      setAdding(false);
    } catch {
      // Already reported; keep the path so it can be corrected.
    } finally {
      setBusy(false);
    }
  };

  return adding ? (
    <form className="add-file" onSubmit={addFile}>
      <input
        autoFocus
        value={path}
        placeholder={`File path (relative to ${unit.cwd})`}
        onChange={(e) => setPath(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && setAdding(false)}
      />
      <button type="submit" className="btn primary" disabled={!path.trim() || busy}>
        Add
      </button>
      <button type="button" className="btn ghost" title="Cancel (Esc)" onClick={() => setAdding(false)}>
        Cancel
      </button>
    </form>
  ) : (
    <button type="button" className="icon-btn add-file-btn" aria-label="Add file" title="Add file" onClick={() => setAdding(true)}>
      <Icon name="plus" />
    </button>
  );
}
