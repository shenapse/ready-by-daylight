import { normalizeSheetDisplay, type BuildSheetDisplayOptions } from '@rbd/sheet';

export const SHEET_DISPLAY_STORAGE_KEY = 'rbd:crafter:sheetDisplay';

export function loadSheetDisplay(): BuildSheetDisplayOptions {
  try {
    return normalizeSheetDisplay(
      JSON.parse(window.localStorage.getItem(SHEET_DISPLAY_STORAGE_KEY) ?? 'null'),
    );
  } catch {
    return normalizeSheetDisplay(null);
  }
}

export function saveSheetDisplay(display: BuildSheetDisplayOptions): void {
  try {
    window.localStorage.setItem(SHEET_DISPLAY_STORAGE_KEY, JSON.stringify(display));
  } catch {
    // Storage may be blocked or full; the settings then last for this visit only.
  }
}
