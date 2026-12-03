import { RECENT_DAYS_OPTIONS } from '../../shared/ui-settings.js';

interface Props {
  recentDays: number | null;
  /** Without it the day menu is not shown. */
  onRecentDaysChange?(days: number | null): void;
  onCollapseAll(): void;
  onExpandAll(): void;
}

const dayLabel = (n: number) => `Last ${n} ${n === 1 ? 'day' : 'days'}`;

export function SidebarToolbar({ recentDays, onRecentDaysChange, onCollapseAll, onExpandAll }: Props) {
  const options: number[] = [...RECENT_DAYS_OPTIONS];
  // A stored value that is not one of the menu options still has to show up as the selection.
  if (recentDays !== null && !options.includes(recentDays)) options.push(recentDays);
  options.sort((a, b) => a - b);
  return (
    <div className="sidebar-toolbar">
      {onRecentDaysChange && (
        <select
          className="sidebar-days"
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
      )}
      <button type="button" className="btn ghost small" onClick={onCollapseAll}>
        Collapse all
      </button>
      <button type="button" className="btn ghost small" onClick={onExpandAll}>
        Expand all
      </button>
    </div>
  );
}
