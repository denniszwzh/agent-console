import { useLayoutEffect, useMemo, useRef } from 'react';
import type { FileHref } from '../../shared/file-links.js';
import type { FilePreview } from '../../shared/types.js';
import { CodeBlock } from './CodeBlock.js';
import { Markdown } from './Markdown.js';

/** Files with more lines than this are shown without syntax colouring. */
export const PREVIEW_HIGHLIGHT_MAX_LINES = 5000;

export interface FilePreviewProps {
  preview: FilePreview | null; // null while loading
  error?: string;
  target: FileHref;
  /** Shown only when the latest turn can take files; absent hides the button. */
  review?: { label: 'Add to review' | 'Open in review'; onClick(): void; busy?: boolean };
}

export function FilePreviewView({ preview, error, target, review }: FilePreviewProps) {
  const bodyRef = useRef<HTMLDivElement>(null);

  // Same line rules as the server: CR/CRLF become LF and one trailing newline is ignored.
  const text = useMemo(() => (preview ? preview.content.replace(/\r\n?/g, '\n').replace(/\n$/, '') : ''), [preview]);
  const total = useMemo(() => (preview ? text.split('\n').length : 0), [preview, text]);

  const line = target.line;
  const end = Math.max(target.endLine ?? line ?? 0, line ?? 0);
  const past = line !== undefined && preview !== null && line > total;
  const asDocument = !!preview && (preview.language === 'md' || preview.language === 'markdown') && line === undefined;

  useLayoutEffect(() => {
    const root = bodyRef.current;
    if (!root || !preview || line === undefined) return;
    const el = root.querySelector('.line.hl') ?? Array.from(root.querySelectorAll('.line')).pop();
    (el as HTMLElement | undefined)?.scrollIntoView?.({ block: 'center' });
  }, [preview, target.path, target.line, target.endLine]);

  if (error) return <div className="note error">{error}</div>;
  if (!preview) return <div className="muted">Loading…</div>;

  return (
    <div className="file-preview">
      <div className="file-preview-bar">
        <span className="file-preview-path">{preview.absolutePath}</span>
        <span>Showing the file as it is now; lines may have moved since this reply.</span>
        {review && (
          <button type="button" className="btn primary" onClick={review.onClick} disabled={review.busy}>
            {review.label}
          </button>
        )}
      </div>
      {past && (
        <p className="file-preview-note">
          {preview.truncated
            ? `Line ${line} is beyond the first 1 MB shown`
            : `Line ${line} is past the end of the file (${preview.lineCount} lines)`}
        </p>
      )}
      {preview.binary ? (
        <p className="file-preview-note">Binary file; the content is not shown.</p>
      ) : (
        <div ref={bodyRef}>
          {asDocument ? (
            <Markdown content={text} />
          ) : (
            <CodeBlock
              code={text}
              lang={total > PREVIEW_HIGHLIGHT_MAX_LINES ? undefined : preview.language}
              startLine={1}
              highlight={line !== undefined && !past ? { start: line, end } : undefined}
            />
          )}
        </div>
      )}
      {preview.truncated && !past && <p className="file-preview-note">Only the first 1 MB is shown.</p>}
    </div>
  );
}
