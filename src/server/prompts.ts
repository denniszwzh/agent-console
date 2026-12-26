import { DRAWING_RULES } from '../shared/drawing.js';
import type { Anchor } from '../shared/types.js';

/**
 * Prompt for the first message of a review thread. The thread runs as a forked,
 * read-only side branch of the main session.
 */
export function questionPrompt(anchor: Anchor, sourceLabel: string, question: string): string {
  const quoted = anchor.quote
    .split(/\r?\n/)
    .map((l) => `> ${l}`)
    .join('\n');
  const range = `lines ${anchor.startLine}–${anchor.endLine}`;
  const heading = anchor.headingPath.length ? ` § ${anchor.headingPath.join(' > ')}` : '';
  const where = sourceLabel === 'agent reply' ? sourceLabel : `${sourceLabel}${heading} ${range}`;
  return [
    'You are answering a read-only side-branch review question about work done in this session.',
    'Do NOT modify, create or delete any files, and do not run commands that change state. Only read and explain.',
    // Forks cannot write image files, but the panel renders these code blocks as images (Markdown.tsx).
    'To draw a chart or diagram, put it in your answer instead of a file.',
    DRAWING_RULES,
    '',
    `Source: ${where}`,
    'Quoted text under review:',
    quoted,
    '',
    'Question:',
    question,
    '',
    'Answer in the same language the question above is written in.',
  ].join('\n');
}

/**
 * A follow-up to an expired thread: its run was cut off when its turn expired, so its last reply may be missing
 * or half written.
 */
export function afterInterruptPrompt(text: string): string {
  return [
    '(Your previous reply in this thread was cut off before it finished. Do not continue or finish that reply.',
    'Answer the message below; refer back only if it asks you to.)',
    '',
    text,
  ].join('\n');
}

/**
 * A follow-up sent after the user stopped the thread's previous run. The stopped request may be in the fork's
 * history without an answer (or with half of one), so the agent is told not to carry on with it.
 */
export function afterStopPrompt(text: string): string {
  return [
    '(The user stopped your previous reply before it finished, possibly because the request was a mistake.',
    'Do not continue or finish that reply. Answer the message below; refer back only if it asks you to.)',
    '',
    text,
  ].join('\n');
}

/** Tells the agent that its run takes place in the main repository of the deleted worktree the conversation was in. */
export function folderGonePrompt(prompt: string): string {
  return [
    "(The folder this conversation worked in no longer exists. You now run in the project's main folder, which may be on",
    'another branch: its files can differ from the ones discussed here. The Read, Grep and Glob tools are not available;',
    'simple read-only commands such as cat, ls, git log and git show are.)',
    '',
    prompt,
  ].join('\n');
}

/** Tells the user the same, at the start of a thread's first answer from there. */
export const FOLDER_GONE_NOTE =
  "> The folder of this conversation no longer exists. Answered from the project's main folder, whose files may differ.";
