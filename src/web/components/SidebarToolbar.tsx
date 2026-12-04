interface Props {
  recentDays: number | null;
  /** The day counts the menu offers (besides "All time"). */
  options: readonly number[];
  /** Without it the day menu is not shown. */
  onRecentDaysChange?(days: number | null): void;
  onCollapseAll(): void;
  onExpandAll(): void;
}

const dayLabel = (n: number) => `Last ${n} ${n === 1 ? 'day' : 'days'}`;

/** 16px stroke icons drawn on a 24-unit grid. */
function Icon({ d, className }: { d: string[]; className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
      {d.map((p) => (
        <path key={p} d={p} />
      ))}
    </svg>
  );
}

const CLOCK = ['M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18', 'M12 7.5V12l3 2'];
const CHEVRON_DOWN = ['m7 10 5 5 5-5'];
/** Chevrons pointing at each other: fold the groups shut. */
const FOLD = ['m7 4 5 5 5-5', 'm7 20 5-5 5 5'];
/** Chevrons pointing apart: open every group. */
const UNFOLD = ['m7 9 5-5 5 5', 'm7 15 5 5 5-5'];

export function SidebarToolbar({ recentDays, options: offered, onRecentDaysChange, onCollapseAll, onExpandAll }: Props) {
  // A selected day that was removed from the options stays listed until another one is picked.
  const options = [...offered];
  if (recentDays !== null && !options.includes(recentDays)) options.push(recentDays);
  options.sort((a, b) => a - b);
  return (
    <div className="sidebar-toolbar">
      {onRecentDaysChange && (
        <label className={`sidebar-days${recentDays === null ? '' : ' is-filtered'}`}>
          <Icon d={CLOCK} className="sidebar-days-icon" />
          <select
            aria-label="Show conversations from"
            value={recentDays === null ? 'all' : String(recentDays)}
            onChange={(e) => onRecentDaysChange(e.target.value === 'all' ? null : Number(e.target.value))}
          >
            {options.map((n) => (
              <option key={n} value={String(n)}>
                {dayLabel(n)}
              </option>
            ))}
            <option value="all">All time</option>
          </select>
          <Icon d={CHEVRON_DOWN} className="sidebar-days-chevron" />
        </label>
      )}
      <div className="fold-toggle" role="group" aria-label="Project groups">
        <button type="button" className="fold-btn" aria-label="Collapse all" title="Collapse all" onClick={onCollapseAll}>
          <Icon d={FOLD} />
        </button>
        <button type="button" className="fold-btn" aria-label="Expand all" title="Expand all" onClick={onExpandAll}>
          <Icon d={UNFOLD} />
        </button>
      </div>
    </div>
  );
}
