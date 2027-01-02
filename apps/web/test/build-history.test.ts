import { getCatalog } from '@rbd/catalog';
import type { BuildLoadout, BuildSlotRef } from '@rbd/core';
import { describe, expect, it } from 'vitest';
import {
  type BuildHistory,
  HISTORY_LIMIT,
  recordEdit,
  redoStep,
  slotAfterStep,
  startHistory,
  undoStep,
} from '../src/lib/buildHistory.js';
import { createInitialBuild, normalizeRoster, setSurvivorCount, switchBuildSide } from '../src/lib/buildState.js';
import { getEditKey, isTextField } from '../src/lib/editKeys.js';
import {
  clearPlayer,
  emptySlot,
  getSlotSlug,
  KILLER_CHARACTER_SLOT,
  pickEntity,
  setPlayerLabel,
  setSlot,
  swapSlots,
} from '../src/lib/loadout.js';
import type { KeyPress } from '../src/lib/pickerKeyboard.js';

const slot = (survivorIndex: number, slotType: BuildSlotRef['slotType'], slotIndex?: number): BuildSlotRef => ({
  role: 'survivor', survivorIndex, slotType, ...(slotIndex !== undefined && { slotIndex }),
});
const perk = (index: number, survivor = 0) => slot(survivor, 'perk', index);
const start = (build: BuildLoadout = createInitialBuild('survivor_squad')): BuildHistory =>
  startHistory({ build, title: '', roster: normalizeRoster(null) });
const change = (history: BuildHistory, edit: (build: BuildLoadout) => BuildLoadout, typing?: string) =>
  recordEdit(history, { build: edit(history.present.build) }, typing);
const { items, itemAddons } = getCatalog();
const toolboxAddon = Object.values(itemAddons).find((a) => a.itemType === 'toolbox')!.slug;
const otherItem = Object.values(items).find((i) => i.itemType !== 'toolbox')!.slug;
const withToolbox = (build: BuildLoadout) => setSlot(setSlot(build, slot(0, 'item'), 'toolbox'), slot(0, 'addon', 0), toolboxAddon);

describe('the history of the Build Crafter', () => {
  it('goes back and forth through whole states, whoever they are about', () => {
    let history = change(start(), (b) => pickEntity(b, perk(0), 'lithe').build);
    history = change(history, (b) => setSlot(b, perk(2, 3), 'dead_hard'));
    history = change(history, (b) => swapSlots(b, perk(0), perk(1, 1)));
    history = change(history, (b) => clearPlayer(b, perk(0, 1)));
    const states = [...history.past, history.present];
    expect(states).toHaveLength(5);
    for (const state of states.slice(0, -1).reverse()) {
      history = undoStep(history);
      expect(history.present).toBe(state);
    }
    expect(undoStep(history)).toBe(history);
    for (const state of states.slice(1)) {
      history = redoStep(history);
      expect(history.present).toBe(state);
    }
    expect(redoStep(history)).toBe(history);
  });

  it('brings back the add-ons that went with an item in the same step', () => {
    const history = change(start(withToolbox(createInitialBuild('survivor_squad'))), (b) => emptySlot(b, slot(0, 'item'))!);
    expect(getSlotSlug(history.present.build, slot(0, 'addon', 0))).toBeNull();
    expect(getSlotSlug(undoStep(history).present.build, slot(0, 'addon', 0))).toBe(toolboxAddon);
  });

  it('keeps the build, the hidden players and the title together', () => {
    const before = change(start(), (b) => setSlot(b, perk(0, 3), 'lithe'));
    const { build, roster } = before.present;
    const smaller = recordEdit(before, setSurvivorCount(build, roster, 2));
    const killer = recordEdit(smaller, switchBuildSide(smaller.present.build, smaller.present.roster, 'killer'));
    const reset = recordEdit(killer, { build: createInitialBuild('solo_killer', 'the_nurse'), title: 'Finals' });
    expect(reset.past).toHaveLength(4);
    expect(undoStep(reset).present).toBe(killer.present);
    expect(undoStep(undoStep(undoStep(reset))).present).toBe(before.present);
  });

  it('drops what could be redone with a new edit, but not with one that changes nothing', () => {
    const undone = undoStep(change(start(), (b) => setSlot(b, perk(0), 'lithe')));
    expect(change(undone, (b) => ({ ...b })).future).toHaveLength(1);
    expect(change(undone, (b) => ({ ...b })).past).toHaveLength(0);
    expect(change(undone, (b) => setSlot(b, perk(1), 'dead_hard')).future).toHaveLength(0);
  });

  it(`keeps the last ${HISTORY_LIMIT} steps`, () => {
    let history = start();
    for (let i = 0; i < HISTORY_LIMIT + 5; i += 1) history = recordEdit(history, { title: `${i}` });
    expect(history.past).toHaveLength(HISTORY_LIMIT);
    while (history.past.length > 0) history = undoStep(history);
    expect(history.present.title).toBe('4');
  });

  it('makes one step of a name that is typed without a break', () => {
    const type = (history: BuildHistory, text: string, survivorIndex = 0) =>
      change(history, (b) => setPlayerLabel(b, { role: 'survivor', survivorIndex }, text), `label:${survivorIndex}`);
    const typed = ['M', 'Me', 'Meg'].reduce((h, text) => type(h, text), start());
    expect(typed.past).toHaveLength(1);
    expect(type(typed, 'D', 1).past).toHaveLength(2);
    // An equipped perk or Undo in between is a break.
    expect(type(change(typed, (b) => setSlot(b, perk(0), 'lithe')), 'Meg!').past).toHaveLength(3);
    const undone = undoStep(type(typed, 'D', 1));
    expect(type(undone, 'Megan').past).toHaveLength(2);
    // Also when it goes on with a space.
    const again = [' ', ' T'].reduce((h, text) => type(h, `Meg${text}`), change(typed, (b) => setSlot(b, perk(0), 'lithe')));
    expect(undoStep(again).present.build).toMatchObject({ survivors: [{ playerLabel: 'Meg' }, {}, {}, {}] });
    // Deleted again: no step is left that does nothing, and what follows is one again.
    expect(type(typed, '').past).toHaveLength(0);
    expect(type(type(typed, ''), 'N').past).toHaveLength(1);
  });
});

describe('the slot that the picker shows after Undo and Redo', () => {
  const empty = createInitialBuild('survivor_squad');

  it('is the one that changed, also of another player', () => {
    const after = pickEntity(empty, perk(0), 'lithe');
    expect(after.activeSlot).toEqual(perk(1));
    expect(slotAfterStep(after.build, empty, after.activeSlot)).toEqual(perk(0));
    expect(slotAfterStep(empty, after.build, perk(0, 2))).toEqual(perk(0));
  });

  it('stays if it is one of several, and is the item rather than its add-ons', () => {
    const swapped = swapSlots(setSlot(empty, perk(0), 'lithe'), perk(0), perk(1, 1));
    expect(slotAfterStep(swapped, setSlot(empty, perk(0), 'lithe'), perk(1, 1))).toEqual(perk(1, 1));
    const equipped = withToolbox(empty);
    expect(slotAfterStep(setSlot(equipped, slot(0, 'item'), otherItem), equipped, slot(0, 'addon', 0))).toEqual(slot(0, 'item'));
  });

  it('is the opponent when that changed', () => {
    expect(slotAfterStep(empty, { ...empty, againstKillerSlug: 'the_nurse' } as BuildLoadout, perk(0))).toEqual(KILLER_CHARACTER_SLOT);
  });

  it('stays without a changed slot, and is gone with its player or side', () => {
    const named = setPlayerLabel(empty, perk(0), 'Meg');
    expect(slotAfterStep(named, empty, perk(2))).toEqual(perk(2));
    const pair = setSurvivorCount(empty, normalizeRoster(null), 2).build;
    expect(slotAfterStep(empty, pair, perk(0, 3))).toBeNull();
    expect(slotAfterStep(empty, pair, KILLER_CHARACTER_SLOT)).toEqual(KILLER_CHARACTER_SLOT);
    expect(slotAfterStep(empty, createInitialBuild('solo_killer'), KILLER_CHARACTER_SLOT)).toBeNull();
  });
});

describe('emptying a slot', () => {
  it('does nothing without content or to the Killer of a Killer build', () => {
    const squad = createInitialBuild('survivor_squad');
    expect(emptySlot(squad, perk(0))).toBeNull();
    expect(emptySlot(squad, KILLER_CHARACTER_SLOT)).toBeNull();
    expect(emptySlot(createInitialBuild('solo_killer'), KILLER_CHARACTER_SLOT)).toBeNull();
  });

  it('empties only that slot, or leaves the opponent open', () => {
    const squad = setSlot(setSlot(createInitialBuild('survivor_squad'), perk(0), 'lithe'), perk(1), 'dead_hard');
    expect(emptySlot(squad, perk(0))).toEqual(setSlot(squad, perk(0), null));
    expect(emptySlot({ ...squad, againstKillerSlug: 'the_nurse' } as BuildLoadout, KILLER_CHARACTER_SLOT)).toEqual(squad);
  });
});

describe('the keys of the history', () => {
  const press = (key: string, changes: Partial<KeyPress> = {}): KeyPress => ({
    key, keyCode: 0, repeat: false, isComposing: false, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false, ...changes,
  });

  it.each([
    [press('z', { ctrlKey: true }), 'undo'],
    [press('z', { metaKey: true }), 'undo'],
    [press('Z', { ctrlKey: true, shiftKey: true }), 'redo'],
    [press('z', { metaKey: true, shiftKey: true }), 'redo'],
    [press('y', { ctrlKey: true }), 'redo'],
    [press('Delete'), 'delete'],
    [press('z'), null],
    [press('y', { metaKey: true }), null],
    [press('z', { ctrlKey: true, altKey: true }), null],
    [press('z', { ctrlKey: true, isComposing: true }), null],
    [press('Delete', { keyCode: 229 }), null],
    [press('Delete', { repeat: true }), null],
    [press('Delete', { shiftKey: true }), null],
    [press('Backspace'), null],
  ] as const)('%o: %s', (key, expected) => {
    expect(getEditKey(key, false)).toBe(expected);
  });

  it('include Command and Backspace on a Mac, whose laptops have no Delete key', () => {
    const key = press('Backspace', { metaKey: true });
    expect(getEditKey(key, true)).toBe('delete');
    expect(getEditKey(key, false)).toBeNull();
    expect(getEditKey(press('Delete'), true)).toBe('delete');
    for (const other of [press('Backspace'), { ...key, repeat: true }, { ...key, shiftKey: true }, { ...key, ctrlKey: true }, { ...key, isComposing: true }]) {
      expect(getEditKey(other, true)).toBeNull();
    }
  });

  it('are left to text fields, not to sliders and checkboxes', () => {
    for (const type of ['text', 'search']) expect(isTextField({ tagName: 'INPUT', type })).toBe(true);
    expect(isTextField({ tagName: 'TEXTAREA' })).toBe(true);
    expect(isTextField({ tagName: 'DIV', isContentEditable: true })).toBe(true);
    for (const type of ['range', 'checkbox']) expect(isTextField({ tagName: 'INPUT', type })).toBe(false);
    expect(isTextField({ tagName: 'BUTTON' })).toBe(false);
  });
});
