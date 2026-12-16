import { Fragment } from 'react';
import type { Source } from '../../shared/types.js';
import { countLines, uncoveredLines } from '../source-lines.js';
import { useUnit } from '../unit-context.js';
import { BlockView } from './BlockView.js';
import { Callout } from './Callout.js';
import { CopyButton } from './CopyButton.js';
import { ThreadView } from './ThreadView.js';

/** Numbered blank lines between blocks, shown by the code frame so every line of the file has a number. */
function GapLines({ numbers }: { numbers: number[] }) {
  if (numbers.length === 0) return null;
  return (
    <pre className="code-block numbered source-gap" aria-hidden="true">
      <code>
        {numbers.map((n) => (
          <span className="line" key={n}>
            <span className="ln">{n}</span>
            {'\n'}
          </span>
        ))}
      </code>
    </pre>
  );
}

function isMarkdownSource(source: Source): boolean {
  return source.kind === 'reply' || source.language === 'md' || source.language === 'markdown';
}

export function SourceView({ source }: { source: Source }) {
  const { unit, imageUrl } = useUnit();
  const blockIds = new Set(source.blocks.map((b) => b.id));
  // Top-level threads whose block no longer exists still need a home.
  const orphans = unit.threads.filter(
    (t) => t.parentThreadId === null && t.anchor.sourceId === source.id && !blockIds.has(t.anchor.blockId),
  );
  const markdown = isMarkdownSource(source);
  const asText = source.kind === 'file' && !source.binary && !source.image && !source.error;
  const views = source.blocks.map((b) => (
    <BlockView key={b.id} block={b} sourceId={source.id} mode={markdown ? 'markdown' : 'code'} lang={source.language} />
  ));
  // A file with nothing but blank lines shows the (empty) note instead of a frame of blank numbered lines.
  const hasContent = source.blocks.length > 0;
  const gaps = markdown ? null : uncoveredLines(source.blocks, countLines(source.content));

  return (
    <div className={`source ${markdown ? 'source-markdown' : 'source-code'}`}>
      {source.kind === 'file' && (
        <div className="source-head">
          <div className="source-path" title={source.path}>
            {source.path}
          </div>
          {asText && (
            <CopyButton
              variant="icon"
              text={source.content}
              label={source.truncated ? 'Copy the part shown (first 1 MB)' : 'Copy file contents'}
            />
          )}
        </div>
      )}
      {source.detectedBy === 'git' && (
        <Callout tone="info">
          This file is not in the agent's edit records; it was found by comparing this turn's git status. The agent may have written it with a shell command, or you or another program changed it during the turn.
        </Callout>
      )}
      {source.detectedBy === 'mtime' && (
        <Callout tone="info">
          Possibly from this turn: the file was modified during the turn, but the folder has no git, so only its modification time could be checked. You or another program may have changed it.
        </Callout>
      )}
      {source.notCaptured && <Callout tone="info">Contents were not saved for this recovered turn.</Callout>}
      {source.error && <Callout tone="danger">Could not read the file: {source.error}</Callout>}
      {source.truncated && <Callout tone="info">The file is larger than 1 MB; only the first 1 MB is shown.</Callout>}
      {source.image && source.path && !source.error ? (
        <figure className="image-source">
          <img src={imageUrl(source.id, source.path)} alt={source.path} />
        </figure>
      ) : source.binary ? (
        <Callout tone="info">Binary file; the content is not shown.</Callout>
      ) : (
        markdown || !gaps || !hasContent ? (
          views
        ) : (
          <div className="source-file">
            {views.map((v, i) => (
              <Fragment key={v.key}>
                <GapLines numbers={gaps.before[i]} />
                {v}
              </Fragment>
            ))}
            <GapLines numbers={gaps.tail} />
          </div>
        )
      )}
      {!source.error && !source.notCaptured && !source.binary && !source.image && source.blocks.length === 0 && (
        <Callout tone="info">(empty)</Callout>
      )}
      {orphans.length > 0 && (
        <div className="orphans">
          <h3>Other threads</h3>
          {orphans.map((t) => (
            <ThreadView key={t.id} thread={t} />
          ))}
        </div>
      )}
    </div>
  );
}
