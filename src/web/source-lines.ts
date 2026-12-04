/** Lines of a text as splitBlocks counts them: LF and CRLF end a line, one trailing newline adds none, '' has none. */
export function countLines(content: string): number {
  if (content === '') return 0;
  const n = content.split('\n').length;
  return content.endsWith('\n') ? n - 1 : n;
}

const range = (from: number, to: number): number[] => {
  const out: number[] = [];
  for (let i = from; i <= to; i++) out.push(i);
  return out;
};

/**
 * Line numbers that no block covers (blank lines), so a code view can show them as numbered blank lines:
 * before[i] are the lines between the previous block (or the start) and blocks[i]; tail follow the last block up to totalLines.
 */
export function uncoveredLines(
  blocks: readonly { startLine: number; endLine: number }[],
  totalLines: number,
): { before: number[][]; tail: number[] } {
  let next = 1;
  const before = blocks.map((b) => {
    const gap = range(next, Math.min(b.startLine - 1, totalLines));
    next = Math.max(next, b.endLine + 1);
    return gap;
  });
  return { before, tail: range(next, totalLines) };
}
