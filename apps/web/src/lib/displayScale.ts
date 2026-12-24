/** Display sizes are percentages. */
export const DISPLAY_SCALE = { min: 75, max: 200, step: 5, default: 100 } as const;

/** Each area remembers its own size. */
export const DISPLAY_SCALE_STORAGE_KEYS = {
  explorer: 'rbd:explorer:displayScale',
  loadout: 'rbd:crafter:loadoutScale',
  picker: 'rbd:crafter:pickerScale',
  preview: 'rbd:preview:displayScale',
} as const;
export type DisplayScaleArea = keyof typeof DISPLAY_SCALE_STORAGE_KEYS;

/** Accepts anything (stored values may be missing or tampered with) and returns a valid percentage. */
export function parseDisplayScale(value: unknown): number {
  const text = String(value ?? '').trim();
  const parsed = text ? Number(text) : Number.NaN;
  if (!Number.isFinite(parsed)) return DISPLAY_SCALE.default;
  const { min, max, step } = DISPLAY_SCALE;
  const snapped = min + Math.round((parsed - min) / step) * step;
  return Math.min(max, Math.max(min, snapped));
}

export function loadDisplayScale(area: DisplayScaleArea): number {
  try {
    return parseDisplayScale(window.localStorage.getItem(DISPLAY_SCALE_STORAGE_KEYS[area]));
  } catch {
    return DISPLAY_SCALE.default;
  }
}

export function saveDisplayScale(area: DisplayScaleArea, scale: number): void {
  try {
    window.localStorage.setItem(DISPLAY_SCALE_STORAGE_KEYS[area], String(scale));
  } catch {
    // Storage may be blocked or full; the size then lasts for this visit only.
  }
}
