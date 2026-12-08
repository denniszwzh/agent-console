import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import { IMAGE_CONTENT_TYPES, imageExtension, isLocalImageFile, isLocalImagePath } from '../shared/images.js';
import type { ReviewUnit } from '../shared/types.js';
import { pathKey } from './paths.js';
import { workTreeOf } from './project.js';
import { isInside, tooBroad } from './turn-files.js';

/**
 * Images a Markdown document shows: URLs used with image syntax (inline or by reference), and links
 * (inline or by reference) to a local image file, which the panel shows as the image too.
 */
export function markdownImageRefs(content: string): string[] {
  const tree = unified().use(remarkParse).use(remarkGfm).parse(content);
  const refs: string[] = [];
  const definitions = new Map<string, string>();
  const imageRefIds: string[] = [];
  const linkRefIds: string[] = [];
  const walk = (node: any) => {
    if (node.type === 'image' && typeof node.url === 'string') refs.push(node.url);
    if (node.type === 'imageReference') imageRefIds.push(String(node.identifier).toLowerCase());
    if (node.type === 'link' && typeof node.url === 'string' && isLocalImageFile(node.url)) refs.push(node.url);
    if (node.type === 'linkReference') linkRefIds.push(String(node.identifier).toLowerCase());
    if (node.type === 'definition') {
      // CommonMark uses the first definition of a label, as the panel's renderer does.
      const id = String(node.identifier).toLowerCase();
      if (!definitions.has(id)) definitions.set(id, node.url);
    }
    if (Array.isArray(node.children)) for (const c of node.children) walk(c);
  };
  walk(tree);
  for (const id of imageRefIds) {
    const url = definitions.get(id);
    if (url) refs.push(url);
  }
  for (const id of linkRefIds) {
    const url = definitions.get(id);
    if (url && isLocalImageFile(url)) refs.push(url);
  }
  return refs;
}

function isMarkdownFile(language: string | undefined): boolean {
  return language === 'md' || language === 'markdown';
}

/** Where a source's image references come from and what relative paths resolve against. */
interface ImageScope {
  refs: string[];
  baseDir: string;
  /** Text the agent wrote (the reply or an answer): its paths are relative to the work tree root. */
  agentText: boolean;
}

/**
 * The image scope of one source of a unit: the reply, a file ('<fileId>') or an
 * answer ('msg:<messageId>'). Null when the source does not exist.
 */
function imageScope(unit: ReviewUnit, sourceId: string, requested: string): ImageScope | null {
  if (sourceId === unit.reply.id) return { refs: markdownImageRefs(unit.reply.content), baseDir: unit.cwd, agentText: true };
  if (sourceId.startsWith('msg:')) {
    const messageId = sourceId.slice('msg:'.length);
    for (const t of unit.threads) {
      const m = t.messages.find((x) => x.id === messageId && x.role === 'assistant');
      if (m) return { refs: markdownImageRefs(m.content), baseDir: unit.cwd, agentText: true };
    }
    return null;
  }
  const file = unit.files.find((f) => f.id === sourceId);
  if (!file?.path) return null;
  // An image file shows itself; its path is relative to the unit cwd.
  if (file.image && requested === file.path) return { refs: [file.path], baseDir: unit.cwd, agentText: false };
  if (!isMarkdownFile(file.language)) return null;
  // A Markdown file's relative images resolve against the file's own directory.
  return {
    refs: markdownImageRefs(file.content),
    baseDir: path.dirname(path.resolve(unit.cwd, file.path)),
    agentText: false,
  };
}

export interface ResolvedImage {
  file: string;
  contentType: string;
}

/**
 * Resolve an image requested for one source of a unit, or null when it must not be
 * served: the source does not reference it, it is not a local path, it is not an
 * image extension, it points at a network share, or the file does not exist.
 */
export function resolveUnitImage(unit: ReviewUnit, sourceId: string, requested: string): ResolvedImage | null {
  if (!sourceId || !requested || !isLocalImagePath(requested)) return null;
  const ext = imageExtension(requested);
  // Own keys only: 'constructor' or 'tostring' must not count as an image extension.
  const contentType = Object.hasOwn(IMAGE_CONTENT_TYPES, ext) ? IMAGE_CONTENT_TYPES[ext] : undefined;
  if (!contentType) return null;
  const scope = imageScope(unit, sourceId, requested);
  if (!scope || !scope.refs.includes(requested)) return null;
  const candidates = [requested];
  try {
    const decoded = decodeURI(requested);
    if (decoded !== requested) candidates.push(decoded);
  } catch {
    /* keep the literal path only */
  }
  // Codex writes absolute Windows paths with a leading slash, as in a file URL (/C:/dir/a.png).
  if (process.platform === 'win32') {
    for (const c of [...candidates]) if (/^\/[A-Za-z]:[\\/]/.test(c)) candidates.push(c.slice(1));
  }
  // Agents write paths relative to the work tree root, while cwd follows the session's last `cd`.
  const bases = [scope.baseDir];
  const workTree = scope.agentText ? workTreeOf(unit.cwd) : undefined;
  // A repository in the home folder (dotfiles) or above it is never a base, as in the file guard.
  const broad = (d: string) => tooBroad(d) || isInside(os.homedir(), d);
  if (workTree && !broad(workTree) && pathKey(workTree) !== pathKey(path.resolve(scope.baseDir))) bases.push(workTree);
  for (const base of bases) {
    for (const c of candidates) {
      const file = path.resolve(base, c);
      // Never touch network shares or device paths (e.g. \\host\share, \\?\...).
      if (file.startsWith('\\\\') || file.startsWith('//')) return null;
      try {
        if (fs.statSync(file).isFile()) return { file, contentType };
      } catch {
        /* try the next candidate */
      }
    }
  }
  return null;
}
