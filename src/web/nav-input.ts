import { useEffect, useRef } from 'react';
import { FRAME_NAV_MESSAGE } from '../shared/nav-message.js';

export { FRAME_NAV_MESSAGE };

export type NavDirection = 'back' | 'forward';

/** The mouse's side buttons: 3 is back, 4 is forward. */
export function mouseNav(button: number): NavDirection | null {
  return button === 3 ? 'back' : button === 4 ? 'forward' : null;
}

type NavKeyEvent = Pick<KeyboardEvent, 'key' | 'code' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'isComposing'>;

/**
 * The browser's back/forward keys: Alt+Left / Alt+Right, or Cmd+[ / Cmd+] on a Mac (where Option+arrows move
 * the cursor by word and stay with the text). Held keys match on every repeat.
 */
export function navKey(e: NavKeyEvent, mac: boolean): NavDirection | null {
  if (e.isComposing || e.ctrlKey || e.shiftKey) return null;
  if (mac) {
    if (!e.metaKey || e.altKey) return null;
    const k = e.code === '' ? e.key : e.code;
    return k === 'BracketLeft' || k === '[' ? 'back' : k === 'BracketRight' || k === ']' ? 'forward' : null;
  }
  if (!e.altKey || e.metaKey) return null;
  return e.key === 'ArrowLeft' ? 'back' : e.key === 'ArrowRight' ? 'forward' : null;
}

type PlatformInfo = { platform?: string; userAgentData?: { platform?: string } };

export function isMacPlatform(nav: PlatformInfo | undefined = typeof navigator === 'undefined' ? undefined : (navigator as PlatformInfo)): boolean {
  return /mac/i.test(nav?.userAgentData?.platform ?? nav?.platform ?? '');
}

/** A modal dialog makes the page behind it inert (modal.ts): back/forward then does nothing. */
const blocked = () => document.getElementById('root')?.hasAttribute('inert') ?? false;

/** The /svg-frame frame that posted `source`, if the pointer is over it or it has the focus. */
function fromLiveFrame(source: MessageEventSource | null): boolean {
  if (!source) return false;
  return [...document.querySelectorAll<HTMLIFrameElement>('iframe[src="/svg-frame"]')].some(
    (f) => f.contentWindow === source && (f.matches(':hover') || document.activeElement === f),
  );
}

/**
 * Takes the mouse's side buttons and the back/forward keys for the panel while mounted. They are always
 * swallowed, so the browser never leaves the panel, even with nowhere to go or a dialog open.
 */
export function useNavInput(onNavigate: (d: NavDirection) => void): void {
  const ref = useRef(onNavigate);
  ref.current = onNavigate;
  useEffect(() => {
    const go = (d: NavDirection) => {
      if (!blocked()) ref.current(d);
    };
    const swallow = (e: MouseEvent) => {
      if (mouseNav(e.button)) e.preventDefault();
    };
    const onMouseUp = (e: MouseEvent) => {
      const d = mouseNav(e.button);
      if (!d) return;
      e.preventDefault();
      go(d);
    };
    const mac = isMacPlatform();
    const onKey = (e: KeyboardEvent) => {
      const d = navKey(e, mac);
      if (!d) return;
      e.preventDefault();
      if (!e.repeat) go(d);
    };
    const onMessage = (e: MessageEvent) => {
      const data = e.data as { type?: unknown; direction?: unknown } | null;
      if (!data || typeof data !== 'object' || data.type !== FRAME_NAV_MESSAGE) return;
      if (data.direction !== 'back' && data.direction !== 'forward') return;
      if (fromLiveFrame(e.source)) go(data.direction);
    };
    window.addEventListener('mousedown', swallow, true);
    window.addEventListener('auxclick', swallow, true);
    window.addEventListener('mouseup', onMouseUp, true);
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('mousedown', swallow, true);
      window.removeEventListener('auxclick', swallow, true);
      window.removeEventListener('mouseup', onMouseUp, true);
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('message', onMessage);
    };
  }, []);
}
