import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FileHref } from '../../shared/file-links.js';
import type { FilePreview } from '../../shared/types.js';
import { Callout } from './Callout.js';
import { CodeBlock } from './CodeBlock.js';
import { CopyButton } from './CopyButton.js';
import { Markdown } from './Markdown.js';
import { Skeleton } from './Skeleton.js';

/** Files with more lines than this are shown without syntax colouring. */
export const PREVIEW_HIGHLIGHT_MAX_LINES = 5000;
/** Files with more characters than this are shown without syntax colouring. */
export const PREVIEW_HIGHLIGHT_MAX_CHARS = 200_000;
/** Files with a longer line than this (minified code) are shown without syntax colouring. */
export const PREVIEW_HIGHLIGHT_MAX_LINE_CHARS = 10_000;

/**
 * Whether syntax colouring is cheap enough for this text (LF line ends, `lines` lines): the
 * highlighter would freeze the tab on a very large file or a very long line.
 */
export function highlightable(text: string, lines: number): boolean {
  if (lines > PREVIEW_HIGHLIGHT_MAX_LINES || text.length > PREVIEW_HIGHLIGHT_MAX_CHARS) return false;
  for (let start = 0; start <= text.length; ) {
    const nl = text.indexOf('\n', start);
    const end = nl === -1 ? text.length : nl;
    if (end - start > PREVIEW_HIGHLIGHT_MAX_LINE_CHARS) return false;
    start = end + 1;
  }
  return true;
}

export interface FilePreviewProps {
  preview: FilePreview | null; // null while loading
  error?: string;
  target: FileHref;
  /** Shown only when the latest turn can take files; absent hides the button. */
  review?: { label: 'Add to review' | 'Open in review'; onClick(): void; busy?: boolean };
  /** URL of the file as an image; a binary preview shows it in place of the binary note. */
  imageSrc?: string;
}

export function FilePreviewView({ preview, error, target, review, imageSrc }: FilePreviewProps) {
  const bodyRef = useRef<HTMLDivElement>(null);
  // The src that failed, not a flag: a later link to the same file can bring a src that loads.
  const [failedSrc, setFailedSrc] = useState<string>();

  // Same line rules as the server: CR/CRLF become LF and one trailing newline is ignored.
  const text = useMemo(() => (preview ? preview.content.replace(/\r\n?/g, '\n').replace(/\n$/, '') : ''), [preview]);
  const total = useMemo(() => (preview ? text.split('\n').length : 0), [preview, text]);
  const colour = useMemo(() => highlightable(text, total), [text, total]);

  const line = target.line;
  const end = Math.max(target.endLine ?? line ?? 0, line ?? 0);
  // A binary preview shows no lines, so no line is past its end.
  const past = line !== undefined && preview !== null && !preview.binary && line > total;
  const codeLang = colour ? preview?.language : undefined;
  const asDocument = !!preview && (preview.language === 'md' || preview.language === 'markdown') && line === undefined;

  useLayoutEffect(() => {
    const root = bodyRef.current;
    if (!root || !preview || line === undefined) return;
    const el = root.querySelector('.line.hl') ?? Array.from(root.querySelectorAll('.line')).pop();
    (el as HTMLElement | undefined)?.scrollIntoView?.({ block: 'center' });
  }, [preview, target.path, target.line, target.endLine]);

  if (error) return <Callout tone="danger">{error}</Callout>;
  if (!preview) return <Skeleton kind="file" />;

  return (
    <div className="file-preview">
      <div className="file-preview-bar">
        <span className="file-preview-path">{preview.absolutePath}</span>
        <span>Showing the file as it is now; lines may have moved since this reply.</span>
        {codeLang && !preview.binary && !asDocument && <span className="code-lang">{codeLang}</span>}
        {!preview.binary && (
          <CopyButton
            variant="icon"
            text={preview.content}
            label={preview.truncated ? 'Copy the part shown (first 1 MB)' : 'Copy file contents'}
          />
        )}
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
      {preview.binary && imageSrc && imageSrc !== failedSrc ? (
        <figure className="image-source file-preview-image">
          <img src={imageSrc} alt={preview.absolutePath} onError={() => setFailedSrc(imageSrc)} />
        </figure>
      ) : preview.binary ? (
        <p className="file-preview-note">Binary file; the content is not shown.</p>
      ) : (
        <div ref={bodyRef}>
          {asDocument ? (
            <Markdown content={text} />
          ) : (
            <CodeBlock
              code={text}
              lang={codeLang}
              startLine={1}
              highlight={line !== undefined && !past ? { start: line, end } : undefined}
            />
          )}
        </div>
      )}
      {preview.truncated && !past && !preview.binary && <p className="file-preview-note">Only the first 1 MB is shown.</p>}
    </div>
  );
}
