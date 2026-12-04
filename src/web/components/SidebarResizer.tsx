import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type WheelEvent as ReactWheelEvent,
} from 'react';
import { rootRemPx } from '../reading-width.js';
import { MIN_SIDEBAR_REM, visibleMaxRem, widthFromKey, widthFromPointer } from '../sidebar-width.js';

/** A press must move this far before it counts as a drag, so a jittery click changes nothing. */
const DRAG_THRESHOLD_PX = 3;

interface Props {
  /** The app grid: the sidebar starts at its left edge, and its `--sidebar-drag` overrides the stored width. */
  targetRef: RefObject<HTMLElement | null>;
  /** The width in rem: the stored one, or the default while none is stored. */
  width: number;
  /** The sidebar is the drawer over the content, which may cover more of the window than a sidebar beside it. */
  overlay?: boolean;
  onChange(rem: number): void;
  /** Back to the default width. */
  onReset(): void;
}

const TITLE = 'Drag to change the sidebar width. Double-click to reset. Arrow keys when focused';

const windowPx = () => window.innerWidth;

/**
 * The sidebar's right edge, which can be dragged or moved with the arrow keys. While dragging, the width is
 * set on the app grid directly (once per frame) and saved only when the pointer is released, so the whole panel does
 * not render again for every pointer move.
 */
export function SidebarResizer({ targetRef, width, overlay = false, onChange, onReset }: Props) {
  const [drag, setDrag] = useState<number | null>(null);
  const dragRef = useRef<number | null>(null);
  const pointer = useRef<number | null>(null);
  const startX = useRef(0);
  /** How far from the sidebar's edge the press landed; the edge keeps that distance from the pointer. */
  const grab = useRef(0);
  const moved = useRef(false);
  const frame = useRef<number | null>(null);
  const pending = useRef<number | null>(null);

  // A drag cut short by unmounting must not leave the page unselectable or the width overridden.
  useEffect(
    () => () => {
      document.body.classList.remove('sidebar-resizing');
      if (frame.current !== null) cancelAnimationFrame(frame.current);
      targetRef.current?.style.removeProperty('--sidebar-drag');
    },
    [targetRef],
  );

  // What the window can show changes with its size: the separator says the new limit and the new width on screen.
  const [windowWidth, setWindowWidth] = useState(windowPx);
  useEffect(() => {
    const onResize = () => setWindowWidth(windowPx());
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const rem = rootRemPx();
  const max = visibleMaxRem(windowWidth, rem, overlay);
  const shown = drag ?? Math.min(width, max);

  const apply = () => {
    frame.current = null;
    const w = pending.current;
    const el = targetRef.current;
    if (w === null || !el) return;
    el.style.setProperty('--sidebar-drag', `${w}rem`);
    dragRef.current = w;
    setDrag(w);
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = targetRef.current;
    if (e.button !== 0 || pointer.current !== null || !el) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    pointer.current = e.pointerId;
    startX.current = e.clientX;
    grab.current = e.clientX - (el.getBoundingClientRect().left + Math.min(width, max) * rem);
    moved.current = false;
    document.body.classList.add('sidebar-resizing');
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const el = targetRef.current;
    if (e.pointerId !== pointer.current || !el) return;
    if (!moved.current && Math.abs(e.clientX - startX.current) < DRAG_THRESHOLD_PX) return;
    moved.current = true;
    pending.current = widthFromPointer(e.clientX - grab.current - el.getBoundingClientRect().left, rootRemPx(), windowPx(), overlay);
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
    document.body.classList.remove('sidebar-resizing');
    const w = dragRef.current;
    dragRef.current = null;
    const limit = visibleMaxRem(windowPx(), rootRemPx(), overlay);
    // Dragged to this window's limit with a wider width stored (tuned on a bigger screen): keep the stored one.
    const keep = w !== null && w >= limit && width >= limit;
    if (w !== null && !keep) onChange(w);
    // Cleared before React commits the new width to the grid; nothing paints in between.
    targetRef.current?.style.removeProperty('--sidebar-drag');
    setDrag(null);
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    // The key is the resizer's, also when it changes nothing: Home and End must not scroll the page instead.
    e.preventDefault();
    const next = widthFromKey(e.key, width, visibleMaxRem(windowPx(), rootRemPx(), overlay));
    if (next !== null && next !== width) onChange(next);
  };

  // The strip lies over the sidebar's edge (and a few pixels of its scrollbar) but outside it, so the wheel would
  // not reach the list by itself.
  const onWheel = (e: ReactWheelEvent<HTMLDivElement>) => {
    const sidebar = targetRef.current?.querySelector('.sidebar');
    if (!sidebar) return;
    const unit = e.deltaMode === 1 ? rootRemPx() * 1.5 : e.deltaMode === 2 ? sidebar.clientHeight : 1;
    sidebar.scrollBy({ top: e.deltaY * unit });
  };

  return (
    <div
      role="separator"
      aria-orientation="vertical"
      aria-label="Sidebar width"
      aria-controls="sidebar"
      aria-valuenow={shown}
      aria-valuemin={MIN_SIDEBAR_REM}
      aria-valuemax={max}
      aria-valuetext={`${shown} rem`}
      tabIndex={0}
      title={TITLE}
      className={`sidebar-resizer${drag !== null ? ' active' : ''}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerEnd}
      onPointerCancel={onPointerEnd}
      onLostPointerCapture={onPointerEnd}
      onDoubleClick={onReset}
      onKeyDown={onKeyDown}
      onWheel={onWheel}
    />
  );
}
