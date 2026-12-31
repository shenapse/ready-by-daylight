import type { BalancingSelection } from './types';

/** Settings of the Build Crafter that last between visits. The build itself is saved as a draft. */
export const HIDE_BANNED_STORAGE_KEY = 'rbd:crafter:hideBanned';
/** The ruleset that the person chose, for every page of the player view and for later visits. */
export const SELECTION_STORAGE_KEY = 'rbd:crafter:selection.v1';
/** The ruleset of this tab, which a link may have opened. It comes before the chosen one. */
export const TAB_SELECTION_STORAGE_KEY = 'rbd:player:tabSelection.v1';

/** Which ruleset was chosen. The rules themselves are fetched again. */
export type SavedSelection =
  | { kind: 'unrestricted' }
  | { kind: 'sandbox' }
  | { kind: 'demo' }
  | {
      kind: 'public';
      orgSlug: string;
      rulesetSlug: string;
      /** Only for an older version. Otherwise the latest one is opened, even if it is newer by then. */
      versionTag?: string;
    }
  | { kind: 'event'; eventId: string };

export function toSavedSelection(selection: BalancingSelection): SavedSelection {
  switch (selection.kind) {
    case 'unrestricted':
    case 'sandbox':
    case 'demo':
      return { kind: selection.kind };
    case 'event':
      return { kind: 'event', eventId: selection.eventId };
    case 'public':
      return {
        kind: 'public',
        orgSlug: selection.orgSlug,
        rulesetSlug: selection.rulesetSlug,
        ...(selection.isOutdated && { versionTag: selection.versionTag }),
      };
  }
}

/** Accepts anything, because stored values may be outdated or tampered with. */
export function parseSavedSelection(value: unknown): SavedSelection | null {
  if (typeof value !== 'object' || value === null) return null;
  const { kind, orgSlug, rulesetSlug, versionTag, eventId } = value as Record<string, unknown>;
  const isId = (id: unknown): id is string => typeof id === 'string' && id !== '';
  if (kind === 'unrestricted' || kind === 'sandbox' || kind === 'demo') return { kind };
  if (kind === 'event' && isId(eventId)) return { kind, eventId };
  if (kind === 'public' && isId(orgSlug) && isId(rulesetSlug)) {
    return { kind, orgSlug, rulesetSlug, ...(isId(versionTag) && { versionTag }) };
  }
  return null;
}

export function sameSelection(a: SavedSelection | null, b: SavedSelection | null): boolean {
  if (!a || !b || a.kind !== b.kind) return a === b;
  if (a.kind === 'event') return a.eventId === (b as typeof a).eventId;
  if (a.kind !== 'public') return true;
  const other = b as typeof a;
  return a.orgSlug === other.orgSlug && a.rulesetSlug === other.rulesetSlug && a.versionTag === other.versionTag;
}

type Layer = 'chosen' | 'tab';
const LAYERS = {
  chosen: [SELECTION_STORAGE_KEY, () => window.localStorage],
  tab: [TAB_SELECTION_STORAGE_KEY, () => window.sessionStorage],
} as const satisfies Record<Layer, unknown>;

/** Stands in for storage that is blocked: the choice then lasts until the page is reloaded. */
const memory: Record<Layer, SavedSelection | null> = { chosen: null, tab: null };

function read(layer: Layer): SavedSelection | null {
  const [key, storage] = LAYERS[layer];
  let raw: string | null;
  try {
    raw = storage().getItem(key);
  } catch {
    return memory[layer];
  }
  try {
    return parseSavedSelection(JSON.parse(raw ?? 'null'));
  } catch {
    return null;
  }
}

function write(layer: Layer, selection: SavedSelection | null): void {
  const [key, storage] = LAYERS[layer];
  memory[layer] = selection;
  try {
    if (selection) storage().setItem(key, JSON.stringify(selection));
    else storage().removeItem(key);
  } catch {
    // Blocked or full.
  }
}

/** What the last choice replaced, in case the chosen ruleset turns out to be gone. */
let replaced: { by: SavedSelection; chosen: SavedSelection | null; tab: SavedSelection | null } | null = null;

/** The ruleset of the player view in this tab, or `null` when nothing was ever chosen. */
export const loadSelection = (): SavedSelection | null => read('tab') ?? read('chosen');

/** The person chose it: it stays until they choose another one. */
export function chooseSelection(selection: SavedSelection): void {
  replaced = { by: selection, chosen: read('chosen'), tab: read('tab') };
  write('chosen', selection);
  write('tab', selection);
}

/** An address or a sheet opened it: it stays in this tab, and the person's own choice is left alone. */
export const visitSelection = (selection: SavedSelection): void => write('tab', selection);

/** It no longer exists. Not for failed requests, after which it may well be there again. */
export function forgetSelection(gone: SavedSelection): void {
  const before = replaced && sameSelection(replaced.by, gone) ? replaced : null;
  for (const layer of ['chosen', 'tab'] as const) {
    if (!sameSelection(read(layer), gone)) continue;
    const previous = before?.[layer] ?? null;
    write(layer, sameSelection(previous, gone) ? null : previous);
  }
  if (before) replaced = null;
}

export function loadHideBanned(): boolean {
  try {
    return window.localStorage.getItem(HIDE_BANNED_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveHideBanned(hideBanned: boolean): void {
  try {
    window.localStorage.setItem(HIDE_BANNED_STORAGE_KEY, String(hideBanned));
  } catch {
    // Storage may be blocked or full; the setting then lasts for this visit only.
  }
}
