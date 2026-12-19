import { useCallback, useSyncExternalStore } from 'react';

/** "detailed" shows names next to the icons; "icons" shows them on hover, focus or touch only. */
export type EntityView = 'detailed' | 'icons';

/** Each area remembers its own view. "crafter" covers the loadout cards and their slot picker. */
export const ENTITY_VIEW_STORAGE_KEYS = {
  explorer: 'rbd:explorer:entityView',
  crafter: 'rbd:crafter:entityView',
} as const;
export type EntityViewArea = keyof typeof ENTITY_VIEW_STORAGE_KEYS;

const views = new Map<EntityViewArea, EntityView>();
const listeners = new Set<() => void>();

export function getEntityView(area: EntityViewArea): EntityView {
  let view = views.get(area);
  if (!view) {
    try {
      const saved = window.localStorage.getItem(ENTITY_VIEW_STORAGE_KEYS[area]);
      view = saved === 'icons' ? 'icons' : 'detailed';
    } catch {
      view = 'detailed';
    }
    views.set(area, view);
  }
  return view;
}

export function setEntityView(area: EntityViewArea, view: EntityView): void {
  views.set(area, view);
  try {
    window.localStorage.setItem(ENTITY_VIEW_STORAGE_KEYS[area], view);
  } catch {
    // Storage may be blocked or full; the view then lasts for this visit only.
  }
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The view of an area, kept in sync between all components that use it. */
export function useEntityView(area: EntityViewArea): [EntityView, (view: EntityView) => void] {
  const getSnapshot = () => getEntityView(area);
  const view = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const setView = useCallback((next: EntityView) => setEntityView(area, next), [area]);
  return [view, setView];
}
