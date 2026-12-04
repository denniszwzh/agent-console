import { useEffect, useState, type RefObject } from 'react';

export type OverflowEdges = 'start' | 'end' | 'both' | null;

/** Which horizontal edges still have content beyond them; differences under 1px count as none. */
export function overflowEdges(scrollLeft: number, scrollWidth: number, clientWidth: number): OverflowEdges {
  const start = scrollLeft >= 1;
  const end = scrollWidth - clientWidth - scrollLeft >= 1;
  if (start && end) return 'both';
  return start ? 'start' : end ? 'end' : null;
}

/** Tracks overflowEdges for the element: on scroll, on resize (when ResizeObserver exists) and after every render of the caller. */
export function useOverflowEdges(ref: RefObject<HTMLElement | null>): OverflowEdges {
  const [edges, setEdges] = useState<OverflowEdges>(null);

  // No dependency array: re-measure after every render. Setting the same value again bails out, so this cannot loop.
  useEffect(() => {
    const el = ref.current;
    if (el) setEdges(overflowEdges(el.scrollLeft, el.scrollWidth, el.clientWidth));
  });

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => setEdges(overflowEdges(el.scrollLeft, el.scrollWidth, el.clientWidth));
    el.addEventListener('scroll', measure, { passive: true });
    // Web fonts change label widths without a scroll, resize or render; measure again once they are ready.
    let active = true;
    if (typeof document !== 'undefined') {
      void document.fonts?.ready.then(() => {
        if (active) measure();
      });
    }
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(el);
    return () => {
      active = false;
      el.removeEventListener('scroll', measure);
      observer?.disconnect();
    };
  }, [ref]);

  return edges;
}

/** Lets a vertical mouse wheel scroll a horizontally overflowing element. */
export function useWheelScrollX(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      if (event.deltaX !== 0 || event.deltaY === 0 || event.ctrlKey || event.shiftKey) return;
      if (el.scrollWidth - el.clientWidth < 1) return;
      const before = el.scrollLeft;
      el.scrollLeft += event.deltaMode === 1 ? event.deltaY * 16 : event.deltaY;
      // At either end nothing moved: let the page scroll instead.
      if (el.scrollLeft !== before) event.preventDefault();
    };
    // Native listener: React's onWheel is passive and cannot preventDefault.
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [ref]);
}
