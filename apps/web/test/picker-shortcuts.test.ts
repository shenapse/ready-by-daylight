import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ShortcutSheet } from '../src/components/PickerShortcuts.js';
import { type SlotPickerConfig, SlotPickerModal, type SlotPickerModalProps } from '../src/components/SlotPickerModal.js';
import { formatMessage, I18nProvider, UI_LOCALES } from '../src/i18n/index.js';
import { fitsWatermark, getPickerShortcuts, loadShortcutRail, type PickerCapabilities, saveShortcutRail, shortcutKeys } from '../src/lib/pickerShortcuts.js';
import { isMac } from '../src/lib/platform.js';
import { memoryStorage } from './memory-storage.js';

const ALL: PickerCapabilities = { hasTray: true, canClearSlot: true, hasHistory: true };
const NONE: PickerCapabilities = { hasTray: false, canClearSlot: false, hasHistory: false };
const ids = (capabilities: PickerCapabilities) =>
  getPickerShortcuts(capabilities, false).map(({ group, shortcuts }) => [group, shortcuts.map(({ id }) => id)]);
const render = (element: ReactElement) => renderToStaticMarkup(createElement(I18nProvider, null, element));
const ignore = () => undefined;

afterEach(() => vi.unstubAllGlobals());

describe('the shortcuts of the slot picker', () => {
  it('are only those that do something on the page', () => {
    expect(ids(ALL)).toEqual([
      ['search', ['type', 'clearSearch']],
      ['move', ['move']],
      ['pick', ['equip', 'revert']],
      ['tray', ['tray', 'slots', 'searchSlot']],
      ['build', ['clearSlot', 'undo', 'redo']],
      ['close', ['close']],
    ]);
    expect(ids(NONE).map(([group]) => group)).toEqual(['search', 'move', 'pick', 'close']);
    expect(ids(NONE)[2]).toEqual(['pick', ['pick']]);
    expect(ids({ ...ALL, canClearSlot: false })[4]).toEqual(['build', ['undo', 'redo']]);
  });

  it('are named as on the keyboard at hand, in every language', () => {
    expect((['clearSlot', 'undo', 'redo', 'revert'] as const).map((id) => shortcutKeys(id, true))).toEqual(['⌘⌫', '⌘Z', '⇧⌘Z', '⌫']);
    expect((['clearSlot', 'undo', 'redo', 'revert'] as const).map((id) => shortcutKeys(id, false))).toEqual(['Del', 'Ctrl+Z', 'Ctrl+Y', 'Backspace']);
    for (const { messages } of UI_LOCALES) {
      for (const { group, shortcuts } of [...getPickerShortcuts(ALL), ...getPickerShortcuts(NONE)]) {
        expect(messages[`crafter.picker.shortcuts.group.${group}`]).toBeTruthy();
        for (const { labelKey } of shortcuts) expect(messages[labelKey]).toBeTruthy();
      }
    }
  });

  it('tell a Mac by its platform', () => {
    vi.stubGlobal('navigator', { platform: 'MacIntel' });
    expect(isMac()).toBe(true);
    vi.stubGlobal('navigator', { platform: 'Win32' });
    expect(isMac()).toBe(false);
  });

  it('dim what cannot be taken back, and point out the slots with the focus', () => {
    const sheet = (canRevert: boolean, isTrayFocused: boolean) => render(createElement(ShortcutSheet, { capabilities: ALL, canRevert, isTrayFocused }));
    expect(sheet(false, false)).toMatch(/data-shortcut="revert"[^>]*opacity-50/);
    expect(sheet(true, false)).not.toContain('opacity-50');
    expect(sheet(true, false)).not.toContain('bg-slate-700/60');
    expect(sheet(true, true)).toMatch(/data-shortcut-group="tray"[^>]*bg-slate-700\/60/);
  });

  it('are faint as a watermark, whatever is going on', () => {
    const sheet = (canRevert: boolean) =>
      render(createElement(ShortcutSheet, { capabilities: ALL, variant: 'watermark', canRevert, isTrayFocused: true }));
    expect(sheet(false)).toBe(sheet(true));
    expect(sheet(false)).toContain('grid-cols-[repeat(auto-fit,minmax(11rem,1fr))]');
    expect(sheet(false)).toContain('data-shortcut="redo"');
    expect(sheet(false)).not.toMatch(/opacity-50|bg-slate/);
  });

  it('have a watermark only with enough room, and keep it a little beyond that', () => {
    expect(fitsWatermark(140, 100, false)).toBe(true);
    expect(fitsWatermark(139, 100, false)).toBe(false);
    expect(fitsWatermark(116, 100, true)).toBe(true);
    expect(fitsWatermark(115, 100, true)).toBe(false);
    // Not displayed on this screen.
    expect(fitsWatermark(900, 0, false)).toBe(false);
  });
});

describe('the cheat sheet', () => {
  const config: SlotPickerConfig = { title: 'Perk 1', category: 'perk', role: 'survivor', selectedSlug: null, onSelect: ignore, tray: () => null };
  const picker = (props: Partial<SlotPickerModalProps> = {}, isTouch = false) => {
    vi.stubGlobal('window', { localStorage: memoryStorage(), matchMedia: () => ({ matches: isTouch }) });
    return render(
      createElement(SlotPickerModal, { config, ruleset: null, gameLocale: 'en', hideBanned: false, onToggleHideBanned: ignore, onClose: ignore, ...props }),
    );
  };

  it('stands beside the window inside the dialog, and below the list on narrower screens', () => {
    const html = picker({ canClearSlot: true, hasHistory: true });
    expect(html.indexOf('data-shortcut-rail="open"')).toBeGreaterThan(html.indexOf('role="dialog"'));
    expect(html).toMatch(/data-shortcut-rail="open"[^>]*min-\[82\.5rem\]:flex short:hidden/);
    expect(html).toMatch(/data-shortcut-footer=""[^>]*md:flex short:hidden min-\[82\.5rem\]:hidden/);
    expect(html).toContain('data-shortcut="clearSlot"');
    expect(html).toMatch(/<button[^>]*tabindex="-1"[^>]*aria-expanded="true"/);
  });

  it('has no watermark before a search', () => {
    expect(picker()).not.toContain('data-shortcut-watermark');
  });

  it('leaves out what the page does not do', () => {
    const html = picker();
    expect(html).toContain('data-shortcut="tray"');
    expect(html).not.toContain('data-shortcut-group="build"');
    expect(picker({ config: { ...config, tray: undefined } })).not.toContain('data-shortcut-group="tray"');
  });

  it('is not for touchscreens', () => {
    const html = picker({}, true);
    expect(html).toContain('role="dialog"');
    expect(html).not.toContain('data-shortcut');
  });

  it('stays closed once closed', () => {
    vi.stubGlobal('window', { localStorage: memoryStorage() });
    expect(loadShortcutRail()).toBe(true);
    saveShortcutRail(false);
    expect(loadShortcutRail()).toBe(false);
    saveShortcutRail(true);
    expect(loadShortcutRail()).toBe(true);
    vi.stubGlobal('window', undefined);
    expect(loadShortcutRail()).toBe(true);
    expect(formatMessage('ja', 'crafter.picker.shortcuts.title')).toBe('キーボード操作');
  });
});
