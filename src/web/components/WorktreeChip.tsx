import { Icon } from './Icon.js';

/**
 * A git worktree name: branch icon + monospace name, with the full name in the tooltip. In the conversation header it
 * is one line, cut with an ellipsis; in a sidebar row it wraps, so the whole name can be read there (styles.css).
 */
export function WorktreeChip({ name }: { name: string }) {
  return (
    <span className="worktree-chip" title={name}>
      <Icon name="git-branch" size={14} />
      <span className="worktree-chip-name">{name}</span>
    </span>
  );
}
