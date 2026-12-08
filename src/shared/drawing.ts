/**
 * How an agent should draw so the panel can show it. Used by the read-only review threads' question
 * prompt and by the UserPromptSubmit hooks, which add it to a main session's context when the prompt
 * asks for a picture (main sessions get no other instructions from the panel).
 */

/** Rules for pictures the panel renders from Markdown (Markdown.tsx). */
export const DRAWING_RULES = [
  'The panel shows a ```svg code block as an image and renders a ```mermaid code block as a diagram.',
  'For ```svg write one complete, static <svg> with xmlns="http://www.w3.org/2000/svg" and a viewBox.',
  'Compute every coordinate before writing it (run a script if needed) and put the final shapes in the markup:',
  'no <script> and no on* event attributes (the panel runs those only in an isolated frame, as a fallback),',
  'no external resources (fonts, images, links). Keep it under about 30 KB: simplify dense data,',
  'for example one polyline of closing prices instead of hundreds of candles.',
].join('\n');

/** Context a main session gets when its prompt asks for a picture. */
export function panelDrawingContext(): string {
  return [
    'Agent Console: the user reads your replies in a web panel. To show a chart or diagram there, put it in your reply.',
    DRAWING_RULES,
    'An image file you saved shows inline with Markdown image syntax, ![title](C:/absolute/path/chart.png),',
    'or as a Markdown link to it, [title](C:/absolute/path/chart.png); a bare path in the text is not shown.',
    'Tool output, terminal output and app-specific widgets (such as a visualize directive) never appear in the panel.',
  ].join('\n');
}

// Words that only look like drawing requests are excluded: 計畫/規畫/企畫 (plan), 畫面 (screen),
// 意圖/試圖/企圖/力圖 (intent, attempt), 截圖 (screenshot), drawer, GraphQL, graphics, charter.
const DRAWING_WORDS = new RegExp(
  [
    '(?<![計規企])畫(?!面)',
    '繪',
    '(?<![意試企力截])圖',
    '視覺化|可視化',
    String.raw`\bsvg`,
    String.raw`\bmermaid`,
    'chart(?!er)',
    'histogram',
    String.raw`\bplot`,
    String.raw`\bdiagram`,
    String.raw`\bdraw(?!er)`,
    String.raw`\bgraph(?!ql|ic)`,
    String.raw`\bsketch`,
    String.raw`\bvisuali[sz]`,
  ].join('|'),
  'i',
);

/** True when a prompt asks for a picture, so the drawing rules are worth their tokens. */
export function mentionsDrawing(prompt: string): boolean {
  return DRAWING_WORDS.test(prompt);
}

/**
 * UserPromptSubmit hook output that adds the drawing rules to the context of a drawing prompt, '' otherwise.
 * Claude Code and Codex both accept this shape.
 */
export function drawingHookOutput(prompt: unknown): string {
  if (typeof prompt !== 'string' || !mentionsDrawing(prompt)) return '';
  return JSON.stringify({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: panelDrawingContext() } });
}
