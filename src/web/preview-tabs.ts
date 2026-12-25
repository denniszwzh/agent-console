import { useCallback, useRef, useState } from 'react';
import type { FileHref } from '../shared/file-links.js';
import type { FilePreview, PreviewPage } from '../shared/types.js';
import type { FileLinkTarget } from './file-link-context.js';
import { basename } from './labels.js';

/** Tab ids of file previews start with this; unit and file tabs are `<unitId>:<sourceId>`. */
export const PREVIEW_PREFIX = 'preview:';

export const isPreviewId = (id: string) => id.startsWith(PREVIEW_PREFIX);

/** A read-only file opened from a link, shown as a closable tab. */
export interface PreviewTab {
  id: string;
  /** The server's key for the file (FilePreview.key); `unitId + '\n' + href` until it has loaded. */
  key: string;
  unitId: string;
  sourceId: string;
  href: string;
  target: FileHref;
  data: FilePreview | null;
  error?: string;
  /** "Add to review" is running. */
  adding?: boolean;
  /** The unit whose review this file was added to from here. */
  reviewedIn?: string;
  /** Another window of the file is loading: the request's number, so only the latest one lands. */
  paging?: number;
  /** Why the last window asked for could not be loaded. */
  pageError?: string;
}

/** Shown when the lines asked for lie past the part of the file the server searches. */
export const TOO_FAR_PAGE = 'they are too far into the file; only its first 256 MB are searched';

export type LoadPreview = (unitId: string, sourceId: string, href: string, page?: PreviewPage) => Promise<FilePreview>;

/** `a.ts`, `a.ts:42`, `a.ts:42-50`. */
export function previewLabel(p: PreviewTab): string {
  const name = basename(p.data?.absolutePath ?? p.target.path);
  const { line, endLine } = p.target;
  if (line === undefined) return name;
  return endLine !== undefined && endLine > line ? `${name}:${line}-${endLine}` : `${name}:${line}`;
}

/**
 * The preview tabs of one conversation. `open` keeps the same identity (as long as `show` does), so the
 * file-link context does not re-render every block; it shows a tab at once and, once the file has loaded,
 * folds it into an existing tab for the same file (by the server's key), telling `onMerge(from, to)`.
 */
export function usePreviewTabs(load: LoadPreview, show: (id: string) => void, onMerge: (from: string, to: string) => void) {
  const [previews, setPreviews] = useState<PreviewTab[]>([]);
  // The list as last changed, read by callbacks that finish after a render or two.
  const listRef = useRef(previews);
  const loadRef = useRef(load);
  loadRef.current = load;
  const mergeRef = useRef(onMerge);
  mergeRef.current = onMerge;
  const seq = useRef(0);
  const pageSeq = useRef(0);

  const change = useCallback((fn: (list: PreviewTab[]) => PreviewTab[]) => {
    listRef.current = fn(listRef.current);
    setPreviews(listRef.current);
  }, []);

  const update = useCallback((id: string, patch: Partial<PreviewTab>) => change((list) => list.map((p) => (p.id === id ? { ...p, ...patch } : p))), [change]);

  const remove = useCallback((id: string) => change((list) => list.filter((p) => p.id !== id)), [change]);

  const open = useCallback(
    (t: FileLinkTarget) => {
      const key = `${t.unitId}\n${t.href}`;
      // The same link is still loading or failed: show that tab (retrying a failure) instead of another.
      const pending = listRef.current.find((p) => p.key === key && p.data === null);
      if (pending && !pending.error) {
        show(pending.id);
        return;
      }
      const id = pending?.id ?? `${PREVIEW_PREFIX}${++seq.current}`;
      const tab: PreviewTab = { id, key, unitId: t.unitId, sourceId: t.sourceId, href: t.href, target: t.ref, data: null };
      change((list) => (pending ? list.map((p) => (p.id === id ? tab : p)) : [...list, tab]));
      show(id);
      loadRef.current(t.unitId, t.sourceId, t.href).then(
        (data) => {
          // Closed while loading.
          if (!listRef.current.some((p) => p.id === id)) return;
          const same = listRef.current.find((p) => p.id !== id && p.key === data.key);
          if (!same) {
            update(id, { key: data.key, data, error: undefined });
            return;
          }
          // Already open: show this link in that tab instead.
          change((list) =>
            list
              .filter((p) => p.id !== id)
              .map((p) =>
                p.id === same.id
                  ? { ...p, unitId: t.unitId, sourceId: t.sourceId, href: t.href, target: t.ref, data, error: undefined, paging: undefined, pageError: undefined }
                  : p,
              ),
          );
          mergeRef.current(id, same.id);
        },
        (e: unknown) => update(id, { error: e instanceof Error ? e.message : String(e) }),
      );
    },
    [change, update, show],
  );

  /** Loads another window of a loaded tab's file in its place; a newer request or link wins over this one. */
  const page = useCallback(
    (id: string, want: PreviewPage) => {
      const tab = listRef.current.find((p) => p.id === id);
      if (!tab?.data) return;
      const n = ++pageSeq.current;
      update(id, { paging: n, pageError: undefined });
      const current = () => listRef.current.find((p) => p.id === id && p.paging === n);
      loadRef.current(tab.unitId, tab.sourceId, tab.href, want).then(
        (data) => {
          if (!current()) return;
          // Past the server's search limit it answers with the start of the file: keep the reader's place.
          if (data.missedLine?.reason === 'too-far') update(id, { paging: undefined, pageError: TOO_FAR_PAGE });
          else update(id, { data, paging: undefined });
        },
        (e: unknown) => {
          if (current()) update(id, { paging: undefined, pageError: e instanceof Error ? e.message : String(e) });
        },
      );
    },
    [update],
  );

  return { previews, open, update, remove, page };
}
