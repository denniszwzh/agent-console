import { useEffect, useRef } from 'react';
import { TOUR_IDLE_MS, TOUR_POLL_MS } from './tour.js';

/** What counts as the user doing something: typing, clicking or touching, wheeling, scrolling anything. */
const ACTIVITY = ['keydown', 'pointerdown', 'wheel', 'scroll'] as const;

/**
 * While `armed`, calls `start()` once the page has been visible with `eligible()` holding, and the user has left it
 * alone, for TOUR_IDLE_MS; checked every TOUR_POLL_MS, so a moment that was not right is tried again later. The wait
 * starts over whenever the conditions were not met: a reply that just arrived, or an answer that just came in, is not
 * covered at once (the user may be reading it without touching the panel). Starts at most once per arming: disarm and
 * arm again to allow another start.
 */
export function useIdleStart(armed: boolean, eligible: () => boolean, start: () => void): void {
  const eligibleRef = useRef(eligible);
  eligibleRef.current = eligible;
  const startRef = useRef(start);
  startRef.current = start;

  useEffect(() => {
    if (!armed) return;
    let lastActivity = Date.now();
    // Since when the page has been visible and `eligible()` held; null while either is not so.
    let readySince: number | null = Date.now();
    let started = false;
    const onActivity = () => {
      lastActivity = Date.now();
    };
    for (const type of ACTIVITY) window.addEventListener(type, onActivity, { capture: true, passive: true });
    const timer = setInterval(() => {
      if (started) return;
      if (document.visibilityState !== 'visible' || !eligibleRef.current()) {
        readySince = null;
        return;
      }
      const now = Date.now();
      readySince ??= now;
      if (now - Math.max(lastActivity, readySince) < TOUR_IDLE_MS) return;
      started = true;
      startRef.current();
    }, TOUR_POLL_MS);
    return () => {
      clearInterval(timer);
      for (const type of ACTIVITY) window.removeEventListener(type, onActivity, { capture: true });
    };
  }, [armed]);
}
