import { describe, expect, it } from 'vitest';
import { isImeKey } from '../src/lib/onScreenKeyboard.js';
import { endsRevert, isRevertKey, type KeyPress, moveInGrid, type OptionBox } from '../src/lib/pickerKeyboard.js';

/** Rows of options 100 wide and 50 high with gaps, from the number in each. */
const rows = (...lengths: number[]): OptionBox[] =>
  lengths.flatMap((length, row) =>
    Array.from({ length }, (_, column) => ({
      left: column * 110,
      right: column * 110 + 100,
      top: row * 80,
      bottom: row * 80 + 50,
    })),
  );

describe('moving through the options of the picker', () => {
  it('goes left and right in reading order, across rows', () => {
    const grid = rows(3, 2);
    expect(moveInGrid(grid, 0, 'ArrowRight')).toBe(1);
    expect(moveInGrid(grid, 2, 'ArrowRight')).toBe(3);
    expect(moveInGrid(grid, 3, 'ArrowLeft')).toBe(2);
    expect(moveInGrid(grid, 0, 'ArrowLeft')).toBeNull();
    expect(moveInGrid(grid, 4, 'ArrowRight')).toBeNull();
  });

  it('goes up and down in the same column', () => {
    const grid = rows(3, 3, 3);
    expect(moveInGrid(grid, 1, 'ArrowDown')).toBe(4);
    expect(moveInGrid(grid, 7, 'ArrowUp')).toBe(4);
    expect(moveInGrid(grid, 1, 'ArrowUp')).toBeNull();
    expect(moveInGrid(grid, 7, 'ArrowDown')).toBeNull();
  });

  it('takes the nearest option of a shorter row, such as the last of an item type', () => {
    const grid = rows(3, 1, 3);
    expect(moveInGrid(grid, 2, 'ArrowDown')).toBe(3);
    expect(moveInGrid(grid, 3, 'ArrowDown')).toBe(4);
    expect(moveInGrid(grid, 6, 'ArrowUp')).toBe(3);
  });

  it('has nowhere to go without options', () => {
    expect(moveInGrid([], 0, 'ArrowDown')).toBeNull();
  });
});

it('leaves the keys of an IME conversion alone', () => {
  expect(isImeKey({ isComposing: true, keyCode: 13 })).toBe(true);
  expect(isImeKey({ isComposing: false, keyCode: 229 })).toBe(true);
  expect(isImeKey({ isComposing: false, keyCode: 13 })).toBe(false);
});

describe('taking a pick back with Backspace', () => {
  const press = (changes: Partial<KeyPress> = {}): KeyPress => ({
    key: 'Backspace', keyCode: 8, repeat: false, isComposing: false,
    shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...changes,
  });

  it('takes a new press in an empty search', () => {
    expect(isRevertKey(press(), '')).toBe(true);
    expect(isRevertKey(press(), 'a')).toBe(false);
    expect(isRevertKey(press(), ' ')).toBe(false);
  });

  it.each([
    { repeat: true }, { isComposing: true }, { keyCode: 229 }, { key: 'Delete', keyCode: 46 },
    { shiftKey: true }, { ctrlKey: true }, { metaKey: true }, { altKey: true },
  ])('ignores %o', (changes) => {
    expect(isRevertKey(press(changes), '')).toBe(false);
  });

  it('is over with any other key, but not with a modifier alone', () => {
    for (const key of ['a', 'Process', 'ArrowDown', 'Tab', 'Enter', 'Escape']) expect(endsRevert(key)).toBe(true);
    for (const key of ['Backspace', 'Shift', 'Control']) expect(endsRevert(key)).toBe(false);
  });
});
