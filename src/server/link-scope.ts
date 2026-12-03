import path from 'node:path';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import type { ReviewUnit } from '../shared/types.js';

/** Link URLs and definition URLs written in a Markdown document. */
export function markdownLinkHrefs(content: string): string[] {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(content);
  const hrefs: string[] = [];
  const walk = (node: any) => {
    if ((node.type === 'link' || node.type === 'definition') && typeof node.url === 'string') hrefs.push(node.url);
    if (Array.isArray(node.children)) for (const c of node.children) walk(c);
  };
  walk(tree);
  return hrefs;
}

function isMarkdownFile(language: string | undefined): boolean {
  return language === 'md' || language === 'markdown';
}

export interface LinkScope {
  hrefs: string[];
  baseDir: string;
  /** Text the agent wrote (the reply or an answer): its paths are relative to the work tree root. */
  agentText: boolean;
}

/**
 * The links one source of a unit may open: the reply, an answer ('msg:<messageId>') or a
 * Markdown file ('<fileId>'). Null when the source does not exist or cannot carry links.
 */
export function fileLinkScope(unit: ReviewUnit, sourceId: string): LinkScope | null {
  if (sourceId === unit.reply.id) return { hrefs: markdownLinkHrefs(unit.reply.content), baseDir: unit.cwd, agentText: true };
  if (sourceId.startsWith('msg:')) {
    const messageId = sourceId.slice('msg:'.length);
    for (const t of unit.threads) {
      const m = t.messages.find((x) => x.id === messageId && x.role === 'assistant');
      if (m) return { hrefs: markdownLinkHrefs(m.content), baseDir: unit.cwd, agentText: true };
    }
    return null;
  }
  const file = unit.files.find((f) => f.id === sourceId);
  if (!file?.path || !isMarkdownFile(file.language)) return null;
  // A Markdown file's relative links resolve against the file's own directory.
  return {
    hrefs: markdownLinkHrefs(file.content),
    baseDir: path.dirname(path.resolve(unit.cwd, file.path)),
    agentText: false,
  };
}
