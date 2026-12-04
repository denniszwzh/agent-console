import { useEffect, useRef, type KeyboardEvent, type MouseEvent, type PointerEvent, type RefObject } from 'react';

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href]';

/**
 * What a modal dialog drawn outside #root needs. While it is mounted the page behind is inert, focus is inside it
 * (on `initialFocus()` if given, else on the dialog itself) and returns to where it was afterwards, Escape closes
 * it without reaching anything behind, and Tab stays inside. Returns the props for the backdrop element.
 */
export function useModal(dialogRef: RefObject<HTMLElement | null>, onClose: () => void, initialFocus?: () => HTMLElement | null) {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const initialRef = useRef(initialFocus);

  // On open: the page behind becomes inert and focus moves in. On close: the page comes back first, so focus can
  // return to whatever had it.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const root = document.getElementById('root');
    const wasInert = root?.hasAttribute('inert') ?? true;
    if (root && !wasInert) root.setAttribute('inert', '');
    (initialRef.current?.() ?? dialogRef.current)?.focus();
    return () => {
      if (root && !wasInert) root.removeAttribute('inert');
      if (opener && opener !== document.body && opener.isConnected) opener.focus();
    };
  }, [dialogRef]);

  // On the window in the capture phase: works when focus slipped out of the dialog, and an Escape never reaches
  // the drawer, which closes itself on one.
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const dialog = dialogRef.current;
      if (!dialog) return;
      if (e.key === 'Escape') {
        // An Escape that cancels an input-method candidate window is not a request to close.
        if (e.isComposing || e.keyCode === 229) return;
        e.stopPropagation();
        e.preventDefault();
        onCloseRef.current();
      } else if (e.key === 'Tab') {
        const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)];
        if (items.length === 0) return;
        const first = items[0]!;
        const last = items[items.length - 1]!;
        const active = document.activeElement;
        const inside = active instanceof Node && dialog.contains(active);
        if (!inside || (e.shiftKey && (active === first || active === dialog)) || (!e.shiftKey && active === last)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
        }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [dialogRef]);

  // Only a press that starts and ends on the backdrop closes (not a drag that ends there).
  const pressedOnBackdrop = useRef(false);
  return {
    onPointerDown: (e: PointerEvent<HTMLElement>) => {
      pressedOnBackdrop.current = e.target === e.currentTarget;
    },
    onClick: (e: MouseEvent<HTMLElement>) => {
      if (e.target === e.currentTarget && pressedOnBackdrop.current) onCloseRef.current();
      pressedOnBackdrop.current = false;
    },
    // Page shortcuts (reading width, ...) listen on the window: keys typed here stop before they get there.
    onKeyDown: (e: KeyboardEvent<HTMLElement>) => e.stopPropagation(),
  };
}
