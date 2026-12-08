import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { useModal } from '../modal.js';
import { findTarget, type TourStep } from '../tour.js';

/** How far the spotlight reaches around its target, and the extra room on the right of a reply for its Ask button. */
const SPOT_PAD = 6;
const REPLY_EXTRA_RIGHT = 40;
/** The gap between the spotlight and the card, and the card's least distance from the window's edges. */
const GAP = 12;
const EDGE = 12;

interface Box {
  top: number;
  left: number;
  width: number;
  height: number;
}

interface Props {
  steps: readonly TourStep[];
  /** Each time a step shows, with its index. */
  onStep?(step: TourStep, index: number): void;
  /** Called once. 'done': Done on the last step. 'skip': the Skip tour button. 'close': Escape. */
  onClose(how: 'done' | 'skip' | 'close'): void;
}

/** The spotlight around the step's target, kept inside the window; null when the target is missing or not rendered. */
function measure(step: TourStep | undefined): Box | null {
  if (!step?.target) return null;
  const el = findTarget(step.target);
  if (!el || el.getClientRects().length === 0) return null;
  const r = el.getBoundingClientRect();
  const extraRight = step.target === 'reply' ? REPLY_EXTRA_RIGHT : 0;
  const top = Math.max(0, r.top - SPOT_PAD);
  const left = Math.max(0, r.left - SPOT_PAD);
  const bottom = Math.min(window.innerHeight, r.bottom + SPOT_PAD);
  const right = Math.min(window.innerWidth, r.right + SPOT_PAD + extraRight);
  if (bottom <= top || right <= left) return null;
  return { top, left, width: right - left, height: bottom - top };
}

/** Where the card goes: below the spotlight, else above, else to its right, else over its bottom; always in the window. */
function placeCard(spot: Box, card: { width: number; height: number }): { top: number; left: number } {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, Math.max(min, max)));
  const left = clamp(spot.left, EDGE, vw - EDGE - card.width);
  const below = spot.top + spot.height + GAP;
  if (below + card.height <= vh - EDGE) return { top: below, left };
  const above = spot.top - GAP - card.height;
  if (above >= EDGE) return { top: above, left };
  const right = spot.left + spot.width + GAP;
  if (right + card.width <= vw - EDGE) return { top: clamp(spot.top, EDGE, vh - EDGE - card.height), left: right };
  return { top: clamp(vh - EDGE - card.height, EDGE, vh), left };
}

/**
 * The tour: the page dimmed except for the current step's target, and a card that explains it. A step whose target
 * is missing shows the card centred over the dimmed page. Clicks outside the card do nothing.
 */
export function Tour({ steps, onStep, onClose }: Props) {
  const [index, setIndex] = useState(0);
  // Bumped when the step's missing target appears, so it is measured and watched from then on.
  const [found, setFound] = useState(0);
  const [spot, setSpot] = useState<Box | null>(null);
  const [cardPos, setCardPos] = useState<{ top: number; left: number } | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const mainRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const bodyId = useId();
  const closed = useRef(false);
  const step = steps[index];
  const last = index === steps.length - 1;

  const close = useCallback(
    (how: 'done' | 'skip' | 'close') => {
      if (closed.current) return;
      closed.current = true;
      onClose(how);
    },
    [onClose],
  );
  const backdrop = useModal(cardRef, () => close('close'), () => mainRef.current);

  const onStepRef = useRef(onStep);
  onStepRef.current = onStep;
  useEffect(() => {
    if (step) onStepRef.current?.(step, index);
  }, [step, index]);

  // Bring the target into view, then measure it now, on the next frame (after a sidebar drawer opened for this step
  // rendered), and whenever the window, a scroll position, the target's size or an animation changes it.
  useLayoutEffect(() => {
    const el = step?.target ? findTarget(step.target) : null;
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'nearest' });
    // A target that is not there yet (the sidebar opened for this step renders next): wait for it to appear.
    const target = step?.target;
    const appear =
      !el && target && typeof MutationObserver !== 'undefined'
        ? new MutationObserver(() => {
            if (findTarget(target)) setFound((n) => n + 1);
          })
        : null;
    appear?.observe(document.body, { childList: true, subtree: true });
    const update = () => setSpot(measure(step));
    update();
    const frame = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(update) : 0;
    window.addEventListener('resize', update);
    window.addEventListener('scroll', update, true);
    window.addEventListener('animationend', update, true);
    window.addEventListener('transitionend', update, true);
    const ro = el && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null;
    if (el) ro?.observe(el);
    return () => {
      if (frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('animationend', update, true);
      window.removeEventListener('transitionend', update, true);
      ro?.disconnect();
      appear?.disconnect();
    };
  }, [step, found]);

  useLayoutEffect(() => {
    const card = cardRef.current;
    setCardPos(spot && card ? placeCard(spot, { width: card.offsetWidth, height: card.offsetHeight }) : null);
  }, [spot, index]);

  // The main button keeps focus as the steps change (Back and Skip come and go).
  useEffect(() => {
    mainRef.current?.focus();
  }, [index]);

  if (!step) return null;

  const go = (to: number) => setIndex(Math.max(0, Math.min(steps.length - 1, to)));
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    backdrop.onKeyDown(e);
    if (e.key === 'ArrowRight') go(index + 1);
    else if (e.key === 'ArrowLeft') go(index - 1);
    else return;
    e.preventDefault();
  };

  const centred = spot === null || cardPos === null;
  const cardStyle: CSSProperties | undefined = centred ? undefined : { top: cardPos.top, left: cardPos.left };

  return createPortal(
    <div className={`tour-layer${spot ? '' : ' is-dimmed'}`}>
      {spot && <div className="tour-spotlight" aria-hidden="true" style={{ top: spot.top, left: spot.left, width: spot.width, height: spot.height }} />}
      <div
        ref={cardRef}
        className={`tour-card${centred ? ' is-centered' : ''}`}
        style={cardStyle}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
      >
        <div className="tour-head">
          <h2 id={titleId}>{step.title}</h2>
          <span className="tour-count">
            {index + 1} / {steps.length}
          </span>
        </div>
        <p id={bodyId} className="tour-body">
          {step.body}
        </p>
        <div className="tour-actions">
          {!last && (
            <button type="button" className="btn ghost small tour-skip" onClick={() => close('skip')}>
              Skip tour
            </button>
          )}
          <span className="tour-nav">
            {index > 0 && (
              <button type="button" className="btn ghost" onClick={() => go(index - 1)}>
                Back
              </button>
            )}
            <button ref={mainRef} type="button" className="btn primary" onClick={() => (last ? close('done') : go(index + 1))}>
              {last ? 'Done' : 'Next'}
            </button>
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
