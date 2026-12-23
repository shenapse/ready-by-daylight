import type { BalancingSelection } from './types';

/** Settings of the Build Crafter that last between visits. The build itself is saved as a draft. */
export const HIDE_BANNED_STORAGE_KEY = 'rbd:crafter:hideBanned';
export const SELECTION_STORAGE_KEY = 'rbd:crafter:selection.v1';

/** Which ruleset was chosen. The rules themselves are fetched again. */
export type SavedSelection =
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

export function toSavedSelection(selection: BalancingSelection): SavedSelection | null {
  switch (selection.kind) {
    case 'unrestricted':
      return null;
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
  if (kind === 'sandbox' || kind === 'demo') return { kind };
  if (kind === 'event' && isId(eventId)) return { kind, eventId };
  if (kind === 'public' && isId(orgSlug) && isId(rulesetSlug)) {
    return { kind, orgSlug, rulesetSlug, ...(isId(versionTag) && { versionTag }) };
  }
  return null;
}

export function loadSelection(): SavedSelection | null {
  try {
    return parseSavedSelection(JSON.parse(window.localStorage.getItem(SELECTION_STORAGE_KEY) ?? 'null'));
  } catch {
    return null;
  }
}

export function saveSelection(selection: SavedSelection | null): void {
  try {
    if (selection) window.localStorage.setItem(SELECTION_STORAGE_KEY, JSON.stringify(selection));
    else window.localStorage.removeItem(SELECTION_STORAGE_KEY);
  } catch {
    // Storage may be blocked or full; the choice then lasts for this visit only.
  }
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
    // As above.
  }
}
