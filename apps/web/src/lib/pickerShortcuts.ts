import { isMac } from './platform';

/** What the page around the slot picker offers, and with it which keys do something. */
export interface PickerCapabilities {
  /** The slots of a player stand above the list, and the picker stays open after a pick. */
  hasTray: boolean;
  /** The page empties the slot on a key. */
  canClearSlot: boolean;
  /** The page has Undo and Redo on keys. */
  hasHistory: boolean;
}

export type ShortcutGroup = 'search' | 'move' | 'pick' | 'tray' | 'build' | 'close';
export type ShortcutId =
  | 'type' | 'clearSearch' | 'move' | 'pick' | 'equip' | 'revert' | 'tray' | 'slots' | 'searchSlot' | 'clearSlot' | 'undo' | 'redo' | 'close';

interface ShortcutDefinition {
  id: ShortcutId;
  group: ShortcutGroup;
  keys: string | { mac: string; other: string };
  labelKey: string;
  /** Defaults to always. */
  when?: (capabilities: PickerCapabilities) => boolean;
}

export interface PickerShortcut extends Pick<ShortcutDefinition, 'id' | 'labelKey'> {
  /** As printed on the keyboard at hand. */
  keys: string;
}

const hasTray = (capabilities: PickerCapabilities) => capabilities.hasTray;
const hasHistory = (capabilities: PickerCapabilities) => capabilities.hasHistory;

/** In the order of the cheat sheet. */
const SHORTCUTS: readonly ShortcutDefinition[] = [
  { id: 'type', group: 'search', keys: 'A–Z', labelKey: 'crafter.picker.shortcuts.type' },
  { id: 'clearSearch', group: 'search', keys: 'Esc', labelKey: 'crafter.picker.clearSearch' },
  { id: 'move', group: 'move', keys: '↑ ↓ ← →', labelKey: 'crafter.picker.keys.move' },
  { id: 'pick', group: 'pick', keys: 'Enter', labelKey: 'crafter.picker.shortcuts.pick', when: (c) => !c.hasTray },
  { id: 'equip', group: 'pick', keys: 'Enter', labelKey: 'crafter.picker.shortcuts.equip', when: hasTray },
  { id: 'revert', group: 'pick', keys: { mac: '⌫', other: 'Backspace' }, labelKey: 'crafter.picker.shortcuts.revert', when: hasTray },
  { id: 'tray', group: 'tray', keys: 'Shift+Tab', labelKey: 'crafter.picker.shortcuts.tray', when: hasTray },
  { id: 'slots', group: 'tray', keys: '← →', labelKey: 'crafter.picker.keys.slots', when: hasTray },
  { id: 'searchSlot', group: 'tray', keys: 'Enter', labelKey: 'crafter.picker.keys.search', when: hasTray },
  { id: 'clearSlot', group: 'build', keys: { mac: '⌘⌫', other: 'Del' }, labelKey: 'crafter.picker.shortcuts.clearSlot', when: (c) => c.canClearSlot },
  { id: 'undo', group: 'build', keys: { mac: '⌘Z', other: 'Ctrl+Z' }, labelKey: 'crafter.history.undo', when: hasHistory },
  { id: 'redo', group: 'build', keys: { mac: '⇧⌘Z', other: 'Ctrl+Y' }, labelKey: 'crafter.history.redo', when: hasHistory },
  { id: 'close', group: 'close', keys: 'Esc', labelKey: 'common.close' },
];

const keysOf = ({ keys }: ShortcutDefinition, mac: boolean) => (typeof keys === 'string' ? keys : mac ? keys.mac : keys.other);

/** The keys of one shortcut as printed on the keyboard at hand. */
export const shortcutKeys = (id: ShortcutId, mac = isMac()): string => keysOf(SHORTCUTS.find((each) => each.id === id)!, mac);

/** The shortcuts that work with these capabilities. Groups without any are left out. */
export function getPickerShortcuts(
  capabilities: PickerCapabilities,
  mac = isMac(),
): { group: ShortcutGroup; shortcuts: PickerShortcut[] }[] {
  const groups = new Map<ShortcutGroup, PickerShortcut[]>();
  for (const definition of SHORTCUTS) {
    const { id, group, labelKey, when } = definition;
    if (when && !when(capabilities)) continue;
    groups.set(group, [...(groups.get(group) ?? []), { id, labelKey, keys: keysOf(definition, mac) }]);
  }
  return [...groups].map(([group, shortcuts]) => ({ group, shortcuts }));
}

/** Room above and below the watermark together. */
const WATERMARK_MARGIN_PX = 40;
/** It stays until this much is missing, so that it does not come and go at the limit. */
const WATERMARK_SLACK_PX = 24;

/** Whether the room below the results takes the cheat sheet. A height of 0 means that the screen has no place for it. */
export const fitsWatermark = (free: number, height: number, isShown: boolean): boolean =>
  height > 0 && free >= height + WATERMARK_MARGIN_PX - (isShown ? WATERMARK_SLACK_PX : 0);

const RAIL_KEY = 'rbd:crafter:pickerShortcuts:v1';

/** Whether the cheat sheet stands beside the picker, where there is room. It does until somebody closes it. */
export function loadShortcutRail(): boolean {
  try {
    return window.localStorage.getItem(RAIL_KEY) !== 'closed';
  } catch {
    return true;
  }
}

export function saveShortcutRail(isOpen: boolean): void {
  try {
    window.localStorage.setItem(RAIL_KEY, isOpen ? 'open' : 'closed');
  } catch {
    // Storage may be blocked or full; the choice then lasts for this visit only.
  }
}
