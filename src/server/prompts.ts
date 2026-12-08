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
