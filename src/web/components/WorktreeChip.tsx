import { Icon } from './Icon.js';

/** A git worktree name on one line: branch icon + monospace name, cut with an ellipsis; the tooltip has the full name. */
export function WorktreeChip({ name }: { name: string }) {
  return (
    <span className="worktree-chip" title={name}>
      <Icon name="git-branch" size={14} />
      <span className="worktree-chip-name">{name}</span>
    </span>
  );
}
