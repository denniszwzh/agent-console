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
    'To draw a chart or diagram, put it in your answer instead of a file: the panel renders a ```svg code block',
    '(a complete <svg> with xmlns="http://www.w3.org/2000/svg" and a viewBox, no external resources) and a',
    '```mermaid code block as images.',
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
