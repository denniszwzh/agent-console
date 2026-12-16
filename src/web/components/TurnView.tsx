import { memo, useState } from 'react';
import type { ReviewUnit, TurnPrompt } from '../../shared/types.js';
import { UNIT_STATUS_LABELS, basename, formatTime } from '../labels.js';
import { UnitProvider, type UnitActions } from '../unit-context.js';
import { Callout } from './Callout.js';
import { SourceView } from './SourceView.js';

/** Prompts longer than this many lines are folded until expanded. */
const FOLD_LINES = 12;

function PromptText({ text }: { text: string }) {
  const lines = text.split(/\r?\n/);
  const [open, setOpen] = useState(false);
  const folded = !open && lines.length > FOLD_LINES;
  return (
    <div className="turn-prompt-text">
      {folded ? lines.slice(0, FOLD_LINES).join('\n') : text}
      {folded && (
        <button type="button" className="btn ghost small turn-prompt-more" onClick={() => setOpen(true)}>
          Show more
        </button>
      )}
    </div>
  );
}

function Prompts({ prompts, omitted }: { prompts: TurnPrompt[]; omitted: number }) {
  return (
    <div className="turn-prompts">
      {omitted > 0 && <div className="turn-prompts-omitted">{omitted} earlier {omitted === 1 ? 'prompt' : 'prompts'} not shown</div>}
      {prompts.map((p, i) => (
        <div key={i} className="turn-prompt">
          <span className="you-label turn-prompt-who">You</span>
          <PromptText text={p.text} />
        </div>
      ))}
    </div>
  );
}

function Notices({ unit, latestOpen }: { unit: ReviewUnit; latestOpen: boolean }) {
  const paths = [...new Set(unit.warnings.flatMap((w) => w.paths))].sort();
  return (
    <>
      {paths.length > 0 && (
        <Callout tone="warn" role="status" title="Files changed while a thread was running">
          <ul>
            {paths.map((p) => (
              <li key={p}>
                <code>{p}</code>
              </li>
            ))}
          </ul>
          <p className="hint">You may also have edited them in your editor yourself.</p>
        </Callout>
      )}
      {unit.origin === 'recovered' && unit.files.some((f) => !f.notCaptured) && (
        <Callout tone="info">File contents are as of the import, not as of this turn.</Callout>
      )}
      {unit.scanNotice && (
        <Callout tone="info">
          {unit.scanNotice.omitted > 0 && (
            <p>{unit.scanNotice.omitted} more changed files from this turn were not added (at most 30 are added per turn, newest first).</p>
          )}
          {unit.scanNotice.incomplete && <p>The folder is too large; the file scan did not finish and may have missed some files.</p>}
          {latestOpen && <p className="hint">Add the files you need with Add file (the + button above the conversation).</p>}
        </Callout>
      )}
    </>
  );
}

interface Props {
  unit: ReviewUnit;
  actions: UnitActions;
  /** The session's newest turn (its files are also the tabs above the conversation). */
  latest: boolean;
  /** Position of this turn in the whole session, from 1. */
  turnNumber: number;
  onOpenFile(unitId: string, sourceId: string): void;
}

/** One turn of a session: the user's prompts, the agent's reply (reviewable while open), and the files it changed. */
export const TurnView = memo(function TurnView({ unit, actions, latest, turnNumber, onOpenFile }: Props) {
  return (
    <section className={`turn turn-${unit.status}`} data-unit-id={unit.id} aria-label={`Turn ${turnNumber}`}>
      <div className="turn-head">
        <strong className="turn-number">Turn {turnNumber}</strong>
        <span className="turn-time" title={formatTime(unit.createdAt)}>{formatTime(unit.createdAt)}</span>
        <span className={`agent-badge agent-${unit.agent}`}>{unit.agent}</span>
        {unit.origin === 'recovered' && (
          <span className="agent-badge recovered-badge" title="Finished while Agent Console was not running; added from the transcript at startup.">
            Recovered
          </span>
        )}
        <span className={`status-pill turn-status turn-status-${unit.status}`}>{UNIT_STATUS_LABELS[unit.status]}</span>
      </div>
      {unit.prompts && unit.prompts.length > 0 && <Prompts prompts={unit.prompts} omitted={unit.promptsOmitted ?? 0} />}
      {/* The tour explains asking on the newest turn, the only one that can still be asked about. */}
      <div className="turn-reply" data-tour={latest && unit.status === 'open' ? 'reply' : undefined}>
        <UnitProvider unit={unit} actions={actions}>
          <SourceView source={unit.reply} />
        </UnitProvider>
      </div>
      <Notices unit={unit} latestOpen={latest && unit.status === 'open'} />
      {unit.files.length > 0 && (
        <div className="turn-files">
          <span className="turn-files-label">Changed this turn:</span>
          {unit.files.map((f) => (
            <button key={f.id} type="button" className="btn ghost small turn-file" title={f.path} onClick={() => onOpenFile(unit.id, f.id)}>
              {basename(f.path ?? 'file')}
            </button>
          ))}
        </div>
      )}
    </section>
  );
});
