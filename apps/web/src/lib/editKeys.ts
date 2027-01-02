import { useEffect, useRef } from 'react';
import { isImeKey } from './onScreenKeyboard';
import type { KeyPress } from './pickerKeyboard';
import { isMac } from './platform';
import { getTopDialog } from './useDialog';

export type EditKey = 'undo' | 'redo' | 'delete';

/** What a key does to the build, wherever it is pressed. */
export function getEditKey(e: KeyPress, mac = isMac()): EditKey | null {
  if (isImeKey(e) || e.altKey) return null;
  const hasCommand = e.ctrlKey || e.metaKey;
  if (e.key === 'Delete') return hasCommand || e.shiftKey || e.repeat ? null : 'delete';
  // The Delete key of a Mac laptop is Backspace, which takes back a pick.
  if (e.key === 'Backspace') return mac && e.metaKey && !e.ctrlKey && !e.shiftKey && !e.repeat ? 'delete' : null;
  const key = e.key.toLowerCase();
  if (hasCommand && key === 'z') return e.shiftKey ? 'redo' : 'undo';
  // Command+Y is the browser's own on a Mac.
  return e.ctrlKey && !e.metaKey && !e.shiftKey && key === 'y' ? 'redo' : null;
}

const NOT_TEXT: ReadonlySet<string> = new Set([
  'button', 'checkbox', 'color', 'file', 'image', 'radio', 'range', 'reset', 'submit',
]);

/** Whether the element has a text to edit, with its own undo. */
export function isTextField(element: Pick<Element, 'tagName'> & { type?: string; isContentEditable?: boolean }): boolean {
  if (element.isContentEditable || element.tagName === 'TEXTAREA') return true;
  return element.tagName === 'INPUT' && !NOT_TEXT.has(element.type ?? 'text');
}

export interface EditKeysOptions {
  /** Off while a slot is dragged. */
  isPaused: boolean;
  onUndo: () => void;
  onRedo: () => void;
  /** Whether a slot was emptied. Gets the key of the slot with the focus, or null for the one the picker is open for. */
  onDelete: (slotKey: string | null) => boolean;
}

/**
 * Undo, Redo and Delete on the page and in its slot picker. Text fields keep their keys, except for the picker's
 * search while it is empty, and so do other dialogs.
 */
export function useEditKeys(options: EditKeysOptions): void {
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const { isPaused, onUndo, onRedo, onDelete } = latest.current;
      const key = getEditKey(e);
      if (!key || e.defaultPrevented || isPaused) return;
      const dialog = getTopDialog();
      if (dialog && !dialog.hasAttribute('data-slot-picker')) return;

      const search = dialog?.querySelector<HTMLInputElement>('input[type="search"]');
      const isSearchEmpty = search?.value === '';
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && isTextField(focused) && !(focused === search && isSearchEmpty)) return;

      if (key === 'delete') {
        const slot = focused?.closest<HTMLElement>('[data-slot]');
        if (!slot && !isSearchEmpty) return;
        if (!onDelete(slot?.dataset.slot ?? null)) return;
        // The button that unequips goes away with what was in the slot.
        if (slot && slot !== focused) slot.querySelector<HTMLElement>('[data-tray-slot]')?.focus();
      } else if (key === 'undo') {
        onUndo();
      } else {
        onRedo();
      }
      // Even with nothing to undo: the browser would change a text field that the person has left.
      e.preventDefault();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
