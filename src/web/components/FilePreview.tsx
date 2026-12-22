import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { FileHref } from '../../shared/file-links.js';
import type { FilePreview, PreviewPage } from '../../shared/types.js';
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
  /** Loads another window of a partial preview; absent hides the paging buttons. */
  onPage?(page: PreviewPage): void;
  /** Another window is loading. */
  paging?: boolean;
  /** Why the last window asked for could not be loaded. */
  pageError?: string;
}

const fmt = (n: number) => n.toLocaleString('en-US');

/** Where a partial preview's window sits in the file, with buttons to the lines before and after it. */
function PageNav({ preview, first, last, onPage, paging, pageError, where }: {
  preview: FilePreview;
  first: number;
  last: number;
  onPage?(page: PreviewPage): void;
  paging?: boolean;
  pageError?: string;
  /** Shown above and below the lines; only the top one announces the status and errors. */
  where: 'top' | 'bottom';
}) {
  const of = preview.totalLines !== undefined ? ` of ${fmt(preview.totalLines)}` : '';
  return (
    <nav className="file-preview-range" aria-label={where === 'top' ? 'Lines shown' : 'Lines shown, at the end'}>
      {onPage && first > 1 && (
        <button type="button" className="btn" disabled={paging} onClick={() => onPage({ until: first - 1 })}>
          Earlier lines
        </button>
      )}
      <span {...(where === 'top' ? { role: 'status' } : { 'aria-hidden': true })}>
        {preview.lineCount > 0 ? `Lines ${fmt(first)}–${fmt(last)}${of}` : `No lines${of}`}
        {preview.truncated && preview.totalLines === undefined ? '; the file goes on' : ''}
      </span>
      {onPage && preview.truncated && (
        <button type="button" className="btn" disabled={paging} onClick={() => onPage({ from: last + 1 })}>
          Later lines
        </button>
      )}
      {where === 'top' && (
        <span className="file-preview-error" role="alert">
          {pageError ? `Could not load those lines: ${pageError}` : ''}
        </span>
      )}
    </nav>
  );
}

export function FilePreviewView({ preview, error, target, review, imageSrc, onPage, paging, pageError }: FilePreviewProps) {
  const bodyRef = useRef<HTMLDivElement>(null);
  // The direction of the last page asked for: the next window lands at the top (later) or bottom (earlier).
  const pagedRef = useRef<'from' | 'until' | undefined>(undefined);
  // The src that failed, not a flag: a later link to the same file can bring a src that loads.
  const [failedSrc, setFailedSrc] = useState<string>();

  // Same line rules as the server: CR/CRLF become LF and one trailing newline is ignored.
  const text = useMemo(() => (preview ? preview.content.replace(/\r\n?/g, '\n').replace(/\n$/, '') : ''), [preview]);
  const total = useMemo(() => (preview ? text.split('\n').length : 0), [preview, text]);
  const colour = useMemo(() => highlightable(text, total), [text, total]);

  const line = target.line;
  const end = Math.max(target.endLine ?? line ?? 0, line ?? 0);
  // The window's line numbers in the file (an older server sends no startLine: the window starts at 1).
  const first = preview?.startLine ?? 1;
  const last = first + total - 1;
  // A binary preview shows no lines, so no line is missed.
  const missed = preview && !preview.binary ? preview.missedLine : undefined;
  const partial = !!preview && !preview.binary && (first > 1 || !!preview.truncated);
  const shown = line !== undefined && line <= last && end >= first;
  const codeLang = colour ? preview?.language : undefined;
  const asDocument = !!preview && (preview.language === 'md' || preview.language === 'markdown') && line === undefined && first === 1;

  useLayoutEffect(() => {
    const root = bodyRef.current;
    if (!root || !preview) return;
    const paged = pagedRef.current;
    pagedRef.current = undefined;
    if (paged) {
      // A new window: show it from the side the reader came from.
      const pane = root.closest('.file-pane');
      if (pane) pane.scrollTop = paged === 'from' ? 0 : pane.scrollHeight;
      return;
    }
    if (line === undefined) return;
    const el = root.querySelector('.line.hl') ?? (missed?.reason === 'past-end' ? Array.from(root.querySelectorAll('.line')).pop() : undefined);
    (el as HTMLElement | undefined)?.scrollIntoView?.({ block: 'center' });
  }, [preview, target.path, target.line, target.endLine]);

  const page = onPage
    ? (p: PreviewPage) => {
        pagedRef.current = 'from' in p ? 'from' : 'until';
        onPage(p);
      }
    : undefined;
  const nav = (where: 'top' | 'bottom') =>
    partial &&
    preview && <PageNav preview={preview} first={first} last={last} onPage={page} paging={paging} pageError={pageError} where={where} />;
  // A window cut inside a line over 1 MiB ends without a line end; "Later lines" goes on after that line.
  const cutLine = !!preview && !preview.binary && !!preview.truncated && preview.content !== '' && !/[\r\n]$/.test(preview.content);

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
            label={partial ? 'Copy the lines shown' : 'Copy file contents'}
          />
        )}
        {review && (
          <button type="button" className="btn primary" onClick={review.onClick} disabled={review.busy}>
            {review.label}
          </button>
        )}
      </div>
      {missed && (
        <p className="file-preview-note">
          {missed.reason === 'past-end'
            ? `Line ${fmt(missed.line)} is past the end of the file (${fmt(preview.totalLines ?? last)} lines)`
            : `Line ${fmt(missed.line)} is too far into the file to find; only its first 256 MB are searched`}
        </p>
      )}
      {cutLine && <p className="file-preview-note">Line {fmt(last)} is longer than 1 MB; only its start is shown.</p>}
      {nav('top')}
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
            <CodeBlock code={text} lang={codeLang} startLine={first} highlight={line !== undefined && shown ? { start: line, end } : undefined} />
          )}
        </div>
      )}
      {nav('bottom')}
    </div>
  );
}
