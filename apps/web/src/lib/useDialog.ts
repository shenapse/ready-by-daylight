import { useEffect, type RefObject } from 'react';
import { useBackCloses } from './dialogHistory';
import { isImeKey, isTouchDevice } from './onScreenKeyboard';

/** Open dialogs, the topmost last: only that one listens to the keyboard. */
const open: RefObject<HTMLElement | null>[] = [];

/** The dialog in front, if any is open. */
export const getTopDialog = (): HTMLElement | null => open.at(-1)?.current ?? null;

/** Keeps the page behind the dialogs from scrolling, and its width as it is where a scrollbar takes room. */
function lockPage(): () => void {
  const { style, clientWidth } = document.documentElement;
  const { overflow, scrollbarGutter } = style;
  if (window.innerWidth > clientWidth) style.scrollbarGutter = 'stable';
  style.overflow = 'hidden';
  return () => {
    style.overflow = overflow;
    style.scrollbarGutter = scrollbarGutter;
  };
}
let unlockPage: (() => void) | null = null;

/**
 * Behavior of a modal dialog: Escape and the browser's Back button close it, Tab stays inside, the page behind it does not scroll,
 * and the focus returns to where it was once it closes, or to what is around that if it is gone by then.
 */
export function useDialog(
  panelRef: RefObject<HTMLElement | null>,
  isOpen: boolean,
  onClose: () => void,
  /** Selects what to focus first instead of the dialog itself. */
  initialFocus?: string,
): void {
  useBackCloses(isOpen, onClose);

  useEffect(() => {
    if (!isOpen) return;
    const opener = document.activeElement;
    const around = opener?.parentElement?.closest<HTMLElement>('[tabindex="-1"]');
    const panel = panelRef.current;
    // On touch devices, focusing a field would open the keyboard over the dialog.
    const field =
      initialFocus && !isTouchDevice()
        ? panel?.querySelector<HTMLElement>(initialFocus)
        : null;
    (field ?? panel)?.focus();
    return () => {
      if (!opener?.isConnected) around?.focus({ preventScroll: true });
      else if (opener instanceof HTMLElement) opener.focus();
    };
  }, [panelRef, isOpen, initialFocus]);

  useEffect(() => {
    if (!isOpen) return;
    open.push(panelRef);
    unlockPage ??= lockPage();
    return () => {
      open.splice(open.lastIndexOf(panelRef), 1);
      if (open.length > 0) return;
      unlockPage?.();
      unlockPage = null;
    };
  }, [panelRef, isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      // A field that used the key itself, such as a search that Escape empties, has already answered it.
      if (e.defaultPrevented || isImeKey(e) || open.at(-1) !== panelRef) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      } else if (e.key === 'Tab' && panelRef.current) {
        keepFocusInside(e, panelRef.current);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [panelRef, isOpen, onClose]);
}

function keepFocusInside(e: KeyboardEvent, panel: HTMLElement): void {
  const focusable = [
    ...panel.querySelectorAll<HTMLElement>(
      'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary',
    ),
    // What a closed `details` holds cannot take the focus, so it is neither the first nor the last stop.
    // Neither is what only a pointer is to reach.
  ].filter((element) => element.tabIndex >= 0 && (element.checkVisibility?.() ?? true));
  const first = focusable[0];
  const last = focusable.at(-1);
  const current = document.activeElement;
  const outside = !panel.contains(current);
  if (e.shiftKey && (outside || current === first || current === panel)) {
    e.preventDefault();
    last?.focus();
  } else if (!e.shiftKey && (outside || current === last)) {
    e.preventDefault();
    first?.focus();
  }
}
