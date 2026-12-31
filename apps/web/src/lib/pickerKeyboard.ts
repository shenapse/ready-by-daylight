import { isImeKey } from './onScreenKeyboard';

/** Where an option is on screen. */
export interface OptionBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export type ArrowKey = 'ArrowLeft' | 'ArrowRight' | 'ArrowUp' | 'ArrowDown';

export function isArrowKey(key: string): key is ArrowKey {
  return key === 'ArrowLeft' || key === 'ArrowRight' || key === 'ArrowUp' || key === 'ArrowDown';
}

const MODIFIERS: ReadonlySet<string> = new Set(['Shift', 'Control', 'Alt', 'Meta']);

/** Whether a key ends the chance to take a pick back: all but Backspace itself and keys that do nothing alone. */
export function endsRevert(key: string): boolean {
  return key !== 'Backspace' && !MODIFIERS.has(key);
}

export interface KeyPress {
  key: string;
  repeat: boolean;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  isComposing: boolean;
  keyCode: number;
}

/** Whether a key pressed in the search takes back the pick before it. Only a new press of Backspace alone does. */
export function isRevertKey(e: KeyPress, query: string): boolean {
  return (
    e.key === 'Backspace' &&
    query === '' &&
    !e.repeat &&
    !isImeKey(e) &&
    !(e.shiftKey || e.ctrlKey || e.metaKey || e.altKey)
  );
}

const centerOf = ({ left, right }: OptionBox) => (left + right) / 2;

/**
 * The option that an arrow key moves to, or null at the edge. Left and right follow the reading order, up and
 * down go to the nearest option of the next row. Rows are told by position, as their length depends on the
 * window, the size of the options and the headings between them.
 */
export function moveInGrid(boxes: readonly OptionBox[], from: number, key: ArrowKey): number | null {
  const current = boxes[from];
  if (!current) return null;
  if (key === 'ArrowLeft') return from > 0 ? from - 1 : null;
  if (key === 'ArrowRight') return from < boxes.length - 1 ? from + 1 : null;

  const isDown = key === 'ArrowDown';
  // In reading order, so the first one beyond the current row belongs to the row next to it.
  const order = isDown
    ? boxes.map((_, i) => i).slice(from + 1)
    : boxes.map((_, i) => i).slice(0, from).reverse();
  const isBeyond = (box: OptionBox) =>
    isDown ? box.top >= current.bottom - 1 : box.bottom <= current.top + 1;
  const start = order.find((i) => isBeyond(boxes[i]!));
  if (start === undefined) return null;
  const row = boxes[start]!;
  const distance = (i: number) => Math.abs(centerOf(boxes[i]!) - centerOf(current));
  return order
    .filter((i) => boxes[i]!.top < row.bottom && boxes[i]!.bottom > row.top)
    .reduce((best, i) => (distance(i) < distance(best) ? i : best), start);
}
