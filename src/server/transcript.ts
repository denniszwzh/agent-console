import { readJsonl, type JsonlEntry } from './jsonl.js';

const EDIT_TOOLS = new Set(['Write', 'Edit', 'MultiEdit', 'NotebookEdit']);

type Entry = JsonlEntry;

function isRealUserPrompt(e: Entry): boolean {
  if (e.type !== 'user' || e.isMeta || e.isSidechain) return false;
  const content = e.message?.content;
  if (typeof content === 'string') return true;
  return Array.isArray(content) && content.some((c: Entry) => c?.type === 'text');
}

export function findChangedFilesClaude(transcriptPath: string, sessionId: string): string[] {
  const entries = readJsonl(transcriptPath);
  let start = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (isRealUserPrompt(entries[i])) {
      start = i;
      break;
    }
  }
  return editedPathsClaude(entries.slice(start + 1), sessionId);
}

/** Main-chain edit paths of one session within the given records, in first-seen order. */
export function editedPathsClaude(records: JsonlEntry[], sessionId: string): string[] {
  const seen = new Set<string>();
  for (const e of records) {
    if (e.type !== 'assistant' || e.isSidechain === true || e.sessionId !== sessionId) continue;
    const content = e.message?.content;
    if (!Array.isArray(content)) continue;
    for (const item of content) {
      if (item?.type !== 'tool_use' || !EDIT_TOOLS.has(item.name)) continue;
      const p = item.name === 'NotebookEdit' ? item.input?.notebook_path : item.input?.file_path;
      if (typeof p === 'string' && p) seen.add(p);
    }
  }
  return [...seen];
}
