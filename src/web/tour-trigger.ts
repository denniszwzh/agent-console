import { useEffect, useRef } from 'react';
import { TOUR_IDLE_MS, TOUR_POLL_MS } from './tour.js';

/** What counts as the user doing something: typing, clicking or touching, wheeling, scrolling anything. */
const ACTIVITY = ['keydown', 'pointerdown', 'wheel', 'scroll'] as const;

/**
 * While `armed`, calls `start()` once the page is visible, the user has left it alone for TOUR_IDLE_MS, and
 * `eligible()` holds; checked every TOUR_POLL_MS, so a moment that was not right is tried again later. Starts at
 * most once per arming: disarm and arm again to allow another start.
 */
export function useIdleStart(armed: boolean, eligible: () => boolean, start: () => void): void {
  const eligibleRef = useRef(eligible);
  eligibleRef.current = eligible;
  const startRef = useRef(start);
  startRef.current = start;

  useEffect(() => {
    if (!armed) return;
    let lastActivity = Date.now();
    let started = false;
    const onActivity = () => {
      lastActivity = Date.now();
    };
    for (const type of ACTIVITY) window.addEventListener(type, onActivity, { capture: true, passive: true });
    const timer = setInterval(() => {
      if (started || Date.now() - lastActivity < TOUR_IDLE_MS) return;
      if (document.visibilityState !== 'visible' || !eligibleRef.current()) return;
      started = true;
      startRef.current();
    }, TOUR_POLL_MS);
    return () => {
      clearInterval(timer);
      for (const type of ACTIVITY) window.removeEventListener(type, onActivity, { capture: true });
    };
  }, [armed]);
}
