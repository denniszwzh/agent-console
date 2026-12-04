import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject, type WheelEvent as ReactWheelEvent } from 'react';
import { rootRemPx, widthFromDrag, type ReadingWidth } from '../reading-width.js';

/** Width of each handle, in pixels. */
export const HANDLE_PX = 6;
/** A press must move this far before it counts as a drag, so a jittery click changes nothing. */
const DRAG_THRESHOLD_PX = 3;
/**
 * The left handle this close to the frame's left edge is marked `at-edge`. Beside the docked sidebar the stylesheet
 * hides it there: the sidebar's own edge is dragged at that spot, and two handles a few pixels apart, each changing
 * a different width, cannot be told apart. The right handle still changes the reading width.
 */
const EDGE_CLEAR_PX = 12;

interface Props {
  /** The scrolling conversation; the handles sit over its edges, outside it. */
  streamRef: RefObject<HTMLDivElement | null>;
  width: ReadingWidth;
  /** Called once when a drag or double-click starts, before the width changes. */
  onAdjustStart(): void;
  onChange(width: ReadingWidth): void;
  /** The reader scrolled with the wheel over a handle (the conversation is scrolled for them). */
  onReaderScroll?(): void;
}

const TITLE = 'Drag to change the reading width. Double-click for full width. Alt+[ / Alt+] / Alt+0';

/**
 * Handles on both edges of the reading column. Dragging either one moves both edges. While dragging,
 * the width is set on the stream directly (once per frame) and saved only when the pointer is released.
 */
export function ReadingWidthHandles({ streamRef, width, onAdjustStart, onChange, onReaderScroll }: Props) {
  const [available, setAvailable] = useState(0);
  const [drag, setDrag] = useState<number | null>(null);
  const dragRef = useRef<number | null>(null);
  const pointer = useRef<number | null>(null);
  const startX = useRef(0);
  const moved = useRef(false);
  const frame = useRef<number | null>(null);
  const pending = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = streamRef.current;
    if (!el) return;
    setAvailable(el.clientWidth);
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setAvailable(el.clientWidth));
    ro.observe(el);
    return () => ro.disconnect();
  }, [streamRef]);

  // A drag cut short by unmounting must not leave the page unselectable.
  useEffect(() => () => document.body.classList.remove('reading-resizing'), []);

  const rem = rootRemPx();
  const shown = drag ?? width;
  const column = shown === null ? available : Math.min(available, shown * rem);
  const left = Math.round((available - column) / 2);
  const right = left + Math.round(column) - HANDLE_PX;

  const apply = () => {
    frame.current = null;
    const w = pending.current;
    const el = streamRef.current;
    if (w === null || !el) return;
    el.style.setProperty('--reading-max', `${w}rem`);
    dragRef.current = w;
    setDrag(w);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || pointer.current !== null) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointer.current = e.pointerId;
    startX.current = e.clientX;
    moved.current = false;
    document.body.classList.add('reading-resizing');
    onAdjustStart();
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = streamRef.current;
    if (e.pointerId !== pointer.current || !el) return;
    if (!moved.current && Math.abs(e.clientX - startX.current) < DRAG_THRESHOLD_PX) return;
    moved.current = true;
    const box = el.getBoundingClientRect();
    const centre = box.left + el.clientWidth / 2;
    pending.current = widthFromDrag(e.clientX - centre, rootRemPx(), el.clientWidth / rootRemPx());
    if (frame.current === null) frame.current = requestAnimationFrame(apply);
  };

  const onPointerEnd = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.pointerId !== pointer.current) return;
    pointer.current = null;
    if (frame.current !== null) {
      cancelAnimationFrame(frame.current);
      apply();
    }
    pending.current = null;
    document.body.classList.remove('reading-resizing');
    const w = dragRef.current;
    dragRef.current = null;
    const el = streamRef.current;
    const availableRem = el ? el.clientWidth / rootRemPx() : 0;
    // Dragged to the edge: what shows is full width. Like Alt+], keep full width or a stored width
    // wider than this window (tuned on a bigger screen) instead of overwriting it with this window's.
    const keep = w !== null && w >= availableRem && (width === null || width >= availableRem);
    if (w !== null && !keep) onChange(w);
    // Cleared before React commits the new width to the frame; nothing paints in between.
    el?.style.removeProperty('--reading-max');
    setDrag(null);
  };

  const onDoubleClick = () => {
    onAdjustStart();
    onChange(null);
  };

  // The handles sit over the conversation but outside it, so the wheel would not reach it by itself.
  const onWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    const el = streamRef.current;
    if (!el) return;
    onReaderScroll?.();
    const unit = e.deltaMode === 1 ? rootRemPx() * 1.5 : e.deltaMode === 2 ? el.clientHeight : 1;
    el.scrollBy({ left: e.deltaX * unit, top: e.deltaY * unit });
  };

  const label = drag === null ? null : drag * rem >= available ? 'Full width' : `${drag} rem`;

  return (
    <>
      {[left, right].map((x, i) => (
        <div
          key={i}
          role="separator"
          aria-orientation="vertical"
          aria-label="Reading width"
          title={TITLE}
          className={`reading-handle${drag !== null ? ' active' : ''}${i === 0 && x < EDGE_CLEAR_PX ? ' at-edge' : ''}`}
          style={{ left: `${x}px` }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
          onLostPointerCapture={onPointerEnd}
          onDoubleClick={onDoubleClick}
          onWheel={onWheel}
        />
      ))}
      {label && (
        <div className="reading-label" style={{ left: `${right}px` }} aria-live="polite">
          {label}
        </div>
      )}
    </>
  );
}
