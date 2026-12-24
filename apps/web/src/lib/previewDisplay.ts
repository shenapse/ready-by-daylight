import { useSyncExternalStore } from 'react';
import { loadDisplayScale, saveDisplayScale } from './displayScale';

// How the project preview shows perks, items, killers and the like. Every tab uses the same settings,
// and the browser remembers them.

export const ENTITY_STYLES = ['both', 'names', 'icons'] as const;
export type EntityStyle = (typeof ENTITY_STYLES)[number];

export interface PreviewDisplay {
  style: EntityStyle;
  /** Percentage, see DISPLAY_SCALE. */
  scale: number;
}

export const ENTITY_STYLE_STORAGE_KEY = 'rbd:preview:entityStyle';

/** Stored values may be missing or from another version. */
export const parseEntityStyle = (value: unknown): EntityStyle => ENTITY_STYLES.find((style) => style === value) ?? 'both';

function load(): PreviewDisplay {
  let style: string | null = null;
  try {
    style = window.localStorage.getItem(ENTITY_STYLE_STORAGE_KEY);
  } catch {
    // Storage may be blocked.
  }
  return { style: parseEntityStyle(style), scale: loadDisplayScale('preview') };
}

let current: PreviewDisplay | null = null;
const listeners = new Set<() => void>();

export const getPreviewDisplay = (): PreviewDisplay => (current ??= load());

export function setPreviewDisplay(next: Partial<PreviewDisplay>): void {
  current = { ...getPreviewDisplay(), ...next };
  if (next.scale !== undefined) saveDisplayScale('preview', next.scale);
  if (next.style !== undefined) {
    try {
      window.localStorage.setItem(ENTITY_STYLE_STORAGE_KEY, next.style);
    } catch {
      // Storage may be blocked or full; the style then lasts for this visit only.
    }
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const usePreviewDisplay = (): PreviewDisplay => useSyncExternalStore(subscribe, getPreviewDisplay, getPreviewDisplay);
