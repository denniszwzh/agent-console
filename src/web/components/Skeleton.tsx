import { useEffect, useState } from 'react';

/** How long a load may take before the skeleton is drawn; shorter loads show nothing, so they never flash. */
export const SKELETON_DELAY_MS = 300;

/** Line lengths: prose-like for a conversation, shorter and more ragged (code-like) for a file. */
const WIDTHS = {
  conversation: ['92%', '78%', '85%', '45%', '88%', '60%'],
  file: ['35%', '60%', '52%', '70%', '28%', '64%', '48%', '20%'],
} as const;

/** A stand-in drawn while a conversation or a file loads. Busy and readable as "Loading" at once; the bars come after the delay. */
export function Skeleton({ kind }: { kind: 'conversation' | 'file' }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SKELETON_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className={`skeleton skeleton-${kind}`} aria-busy="true">
      <span className="sr-only">Loading</span>
      {shown && (
        <div className="skeleton-body" aria-hidden="true">
          <span className="skeleton-head" />
          {WIDTHS[kind].map((width, i) => (
            <span key={i} className="skeleton-line" style={{ width }} />
          ))}
        </div>
      )}
    </div>
  );
}
