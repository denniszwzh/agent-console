import { useLayoutEffect, useRef, type RefObject } from 'react';
import { threadsInReadingOrder } from '../thread-order.js';
import { useUnit } from '../unit-context.js';

/** Publishes the bar's height as --bar-h on the page root, so the notification stack can sit just above the bar. */
function useBarHeight(ref: RefObject<HTMLElement | null>, shown: boolean): void {
  useLayoutEffect(() => {
    const el = ref.current;
    if (!shown || !el) return;
    const root = document.documentElement;
    const write = () => root.style.setProperty('--bar-h', `${el.offsetHeight}px`);
    write();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(write);
    ro?.observe(el);
    return () => {
      ro?.disconnect();
      root.style.removeProperty('--bar-h');
    };
  }, [ref, shown]);
}

const CHIPS = [
  { key: 'answered', statuses: ['awaiting'] },
  { key: 'answering', statuses: ['answering'] },
  { key: 'draft', statuses: ['draft'] },
  { key: 'error', statuses: ['error'] },
  { key: 'stopped', statuses: ['stopped'] },
] as const;

/**
 * The active turn's threads counted by state; each chip leads to the first such thread in reading order
 * (`onShowThread` gets its id). Nothing is shown while the turn has no thread.
 */
export function ThreadBar({ onShowThread }: { onShowThread?(threadId: string): void }) {
  const { unit } = useUnit();
  const barRef = useRef<HTMLElement>(null);
  const ordered = unit.status === 'open' ? threadsInReadingOrder(unit) : [];
  const chips = CHIPS.map((chip) => {
    const threads = ordered.filter((t) => (chip.statuses as readonly string[]).includes(t.status));
    return { key: chip.key, count: threads.length, first: threads[0] };
  }).filter((chip) => chip.count > 0);
  const shown = chips.length > 0;
  useBarHeight(barRef, shown);
  if (!shown) return null;

  return (
    <footer ref={barRef} className="thread-bar" data-tour="thread-bar" aria-label="Threads of this turn">
      <div className="bar-chips">
        {chips.map((chip) => (
          <button key={chip.key} type="button" className={`bar-chip bar-chip-${chip.key}`} onClick={() => onShowThread?.(chip.first.id)}>
            {chip.key === 'answering' && <span className="responding-dot" aria-hidden="true" />}
            {chip.count} {chip.key}
          </button>
        ))}
      </div>
    </footer>
  );
}
