import { Icon } from './Icon.js';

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

export function SidebarToolbar({ recentDays, options: offered, onRecentDaysChange, onCollapseAll, onExpandAll }: Props) {
  // A selected day that was removed from the options stays listed until another one is picked.
  const options = [...offered];
  if (recentDays !== null && !options.includes(recentDays)) options.push(recentDays);
  options.sort((a, b) => a - b);
  return (
    <div className="sidebar-toolbar" data-tour="toolbar">
      {onRecentDaysChange && (
        <label className={`sidebar-days${recentDays === null ? '' : ' is-filtered'}`}>
          <span className="sidebar-days-icon">
            <Icon name="clock" size={14} />
          </span>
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
          <span className="sidebar-days-chevron">
            <Icon name="chevron-down" size={14} />
          </span>
        </label>
      )}
      <div className="fold-toggle" role="group" aria-label="Project groups">
        <button type="button" className="fold-btn" aria-label="Collapse all" title="Collapse all" onClick={onCollapseAll}>
          <Icon name="fold" />
        </button>
        <button type="button" className="fold-btn" aria-label="Expand all" title="Expand all" onClick={onExpandAll}>
          <Icon name="unfold" />
        </button>
      </div>
    </div>
  );
}
