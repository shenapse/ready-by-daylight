import type { BuildLoadout, BuildSlotRef, BuildViolation } from '@rbd/core';
import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { BuildOverview } from '../src/components/BuildOverview.js';
import type { IconButtonProps } from '../src/components/IconButton.js';
import { LoadoutCard } from '../src/components/LoadoutCard.js';
import { LoadoutTray } from '../src/components/LoadoutTray.js';
import { OpponentPicker } from '../src/components/OpponentPicker.js';
import { SlotPickerModal } from '../src/components/SlotPickerModal.js';
import { useSlotPicker } from '../src/components/useSlotPicker.js';
import { I18nProvider } from '../src/i18n/index.js';
import type { EntityView } from '../src/lib/entityView.js';
import { getPlayerRef } from '../src/lib/loadout.js';

// Tooltips open on hover, which static HTML has none of. Here they are always open.
vi.mock('../src/components/IconButton', () => ({
  IconButton: ({ tooltip, label, children }: IconButtonProps) =>
    createElement('button', { 'aria-label': label }, children, tooltip ? createElement('i', null, tooltip) : null),
}));

const nothing = () => undefined;
const REASON = 'Not allowed here';
const page = (element: ReactElement) => renderToStaticMarkup(createElement(I18nProvider, null, element));
/** What can be seen, without what only screen readers get. */
const visible = (html: string) =>
  html
    .replace(/<(\w+)[^>]*class="sr-only"[^>]*>.*?<\/\1>/gs, '')
    .replace(/<[^>]+>/g, '|')
    .replace(/\|+/g, '|');
const names = (html: string) => [...html.matchAll(/<button[^>]*aria-label="([^"]*)"/g)].map(([, name]) => name);
const titles = (html: string) => [...html.matchAll(/ title="([^"]*)"/g)].map(([, title]) => title);
const tooltips = (html: string) => [...html.matchAll(/<i>(.*?)<\/i>/gs)].map(([, tooltip]) => tooltip!.replace(/<[^>]+>/g, ''));

const SLOT_TYPES = /Perk \d|Add-on \d|\bItem\b|Offering|Empty|Select Killer/;
const VIEWS: EntityView[] = ['detailed', 'icons'];

const perk = (slotIndex: number): BuildSlotRef => ({ role: 'survivor', survivorIndex: 0, slotType: 'perk', slotIndex });
const violation = (slotRef: BuildSlotRef) =>
  ({ code: 'banned_perk', slotRef, entitySlugs: [], i18nKey: 'violation.unknown', i18nParams: {}, message: REASON }) as BuildViolation;
const survivor = (perks: (string | null)[] = [], item: string | null = 'commodious_toolbox') =>
  ({ mode: 'solo_survivor', againstKillerSlug: null, survivor: { perks, item, addons: [], offering: null } }) as BuildLoadout;
const killer: BuildLoadout = { mode: 'solo_killer', killer: { killerSlug: '', perks: [], addons: [] } };

describe('LoadoutCard', () => {
  const card = (build: BuildLoadout, view: EntityView, violations: BuildViolation[] = []) =>
    page(
      createElement(LoadoutCard, {
        build,
        player: build.mode === 'solo_killer' ? { role: 'killer' } : { role: 'survivor', survivorIndex: 0 },
        violations, view, gameLocale: 'en', onChangePlayerLabel: nothing, onClear: nothing, onPickSlot: nothing,
      }),
    );

  it('shows the name of what a slot holds, and nothing for an empty one', () => {
    for (const view of VIEWS) {
      const html = card(survivor(['bond']), view);
      expect(visible(html)).toContain('|Bond|');
      expect(visible(html)).not.toMatch(SLOT_TYPES);
      expect(visible(card(killer, view))).not.toMatch(SLOT_TYPES);
    }
  });

  it('has nothing to say on hovering over an empty slot', () => {
    expect(tooltips(card(survivor(['bond']), 'icons'))).toEqual(['Bond', 'Commodious Toolbox']);
    const slotTitles = (build: BuildLoadout) => titles(card(build, 'detailed')).filter((title) => !title!.startsWith('Clear'));
    expect(slotTitles(survivor(['bond']))).toEqual(['Bond', 'Commodious Toolbox']);
    expect(slotTitles(killer)).toEqual([]);
  });

  it('gives only the reason for a violation of an empty slot', () => {
    const icons = card(survivor(), 'icons', [violation(perk(1))]);
    expect(tooltips(icons)).toEqual([REASON, 'Commodious Toolbox']);
    const detailed = card(survivor(), 'detailed', [violation(perk(1))]);
    expect(titles(detailed)).toContain(REASON);
    expect(visible(detailed)).toContain(`|${REASON}|`);
    for (const html of [icons, detailed]) {
      expect(html).toContain('stroke-rose-500');
      expect(visible(html)).not.toMatch(SLOT_TYPES);
    }
  });

  it('names every slot for screen readers', () => {
    for (const view of VIEWS) {
      const html = card(survivor(['bond']), view, [violation(perk(1))]);
      expect(names(html)).toEqual(expect.arrayContaining(['Perk 1: Bond', `Perk 2: Empty\n${REASON}`, 'Perk 3: Empty', 'Item: Commodious Toolbox', 'Offering: Empty']));
      expect(names(card(killer, view))).toContain('Select Killer');
    }
  });

  it('still says why an add-on slot is disabled', () => {
    for (const view of VIEWS) expect(visible(card(survivor([], null), view)).split('Equip an item first')).toHaveLength(3);
  });
});

describe('OpponentPicker', () => {
  it('keeps its label, which the shape of the slot does not tell', () => {
    for (const view of VIEWS) {
      const html = page(createElement(OpponentPicker, { build: survivor(), violations: [], gameLocale: 'en', view, onPickSlot: nothing }));
      expect(visible(html)).toContain('|Facing Killer|Any killer|');
      expect(titles(html)).toEqual([]);
    }
  });
});

describe('LoadoutTray', () => {
  const tray = (violations: BuildViolation[] = []) =>
    page(createElement(LoadoutTray, { build: survivor(['bond']), activeSlot: perk(0), violations, gameLocale: 'en', onActivate: nothing, onUnequip: nothing }));

  it('shows names and shapes, and no slot types', () => {
    const html = tray();
    expect(visible(html)).toContain('|Bond|');
    expect(visible(html)).not.toMatch(SLOT_TYPES);
    // Three perks, two add-ons and the offering are empty.
    expect(html.match(/viewBox="0 0 100 100"/g)).toHaveLength(6);
    expect(html.match(/lucide-plus/g)).toHaveLength(6);
  });

  it('has a title only where there is something to tell, and a name everywhere', () => {
    const own = (html: string) => titles(html).filter((title) => !title!.startsWith('Unequip'));
    expect(own(tray())).toEqual(['Bond', 'Commodious Toolbox']);
    expect(own(tray([violation(perk(1))]))).toEqual(['Bond', REASON, 'Commodious Toolbox']);
    expect(names(tray())).toEqual(expect.arrayContaining(['Perk 1: Bond', 'Perk 2: Empty', 'Offering: Empty']));
  });
});

describe('SlotPickerModal', () => {
  const Picker = ({ slot }: { slot: BuildSlotRef }) => {
    const { config, activeSlot, setActiveSlot, close } = useSlotPicker({ build: survivor(['bond']), onBuild: nothing, violations: [], gameLocale: 'en' });
    if (!activeSlot) setActiveSlot({ ...getPlayerRef(slot), ...slot });
    return createElement(SlotPickerModal, { config, ruleset: null, gameLocale: 'en', hideBanned: false, onToggleHideBanned: nothing, onClose: close });
  };
  /** From the title to the tray. */
  const header = (slot: BuildSlotRef) => page(createElement(Picker, { slot })).match(/<p aria-live="polite" class="sr-only">.*?(?=<div[^>]*role="group")/s)![0];

  it('names what the slot holds, and says which slot it is to screen readers', () => {
    const filled = header(perk(0));
    expect(visible(filled)).toContain('|Bond|');
    expect(visible(filled)).not.toMatch(SLOT_TYPES);
    expect(filled).toContain('<p aria-live="polite" class="sr-only">Perk 1: Bond</p>');
    const empty = header(perk(1));
    expect(visible(empty)).not.toMatch(SLOT_TYPES);
    expect(empty).toContain('<p aria-live="polite" class="sr-only">Perk 2</p>');
    expect(empty.match(/<p /g)).toHaveLength(1);
  });
});

describe('BuildOverview', () => {
  it('gives only the reason for a violation of an empty slot', () => {
    for (const view of VIEWS) {
      const html = page(createElement(BuildOverview, { title: 'T', build: survivor(['bond']), violations: [violation(perk(1))], view, gameLocale: 'en' }));
      expect(visible(html)).toContain(`|${REASON}|`);
      expect(visible(html)).not.toContain('Empty');
    }
  });
});
