/** Display size of the Balancing Explorer rule lists, in percent. */
export const DISPLAY_SCALE = { min: 75, max: 200, step: 5, default: 100 } as const;

export const DISPLAY_SCALE_STORAGE_KEY = 'rbd:explorer:displayScale';

/** Accepts anything (stored values may be missing or tampered with) and returns a valid percentage. */
export function parseDisplayScale(value: unknown): number {
  const text = String(value ?? '').trim();
  const parsed = text ? Number(text) : Number.NaN;
  if (!Number.isFinite(parsed)) return DISPLAY_SCALE.default;
  const { min, max, step } = DISPLAY_SCALE;
  const snapped = min + Math.round((parsed - min) / step) * step;
  return Math.min(max, Math.max(min, snapped));
}

export function loadDisplayScale(): number {
  try {
    return parseDisplayScale(window.localStorage.getItem(DISPLAY_SCALE_STORAGE_KEY));
  } catch {
    return DISPLAY_SCALE.default;
  }
}

export function saveDisplayScale(scale: number): void {
  try {
    window.localStorage.setItem(DISPLAY_SCALE_STORAGE_KEY, String(scale));
  } catch {
    // Storage may be blocked or full; the size then lasts for this visit only.
  }
}
