import type { BuildLoadout, BuildSlotRef, BuildViolation } from '@rbd/core';
import { ROLE_COLORS, SLOT_GAP_RATIOS, SLOT_SIZE_RATIOS } from '@rbd/sheet';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { BuildOverview, nextStop, type Stop } from '../src/components/BuildOverview.js';
import { SheetGrid } from '../src/components/SheetGrid.js';
import { ViolationList } from '../src/components/ViolationList.js';
import { GallerySheetCard } from '../src/components/gallery/GallerySheetCard.js';
import { WatchBuildCard } from '../src/components/watch/WatchBuildCard.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import type { EntityView } from '../src/lib/entityView.js';
import type { PublicGallerySheet, WatchBuild, WatchlistDetails } from '../src/lib/types.js';

const { useApp } = vi.hoisted(() => ({ useApp: vi.fn(() => ({ gameLocale: 'en' })) }));
vi.mock('../src/lib/context', () => ({ useApp }));
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ children }: { children: React.ReactNode }) => createElement('a', null, children),
}));

const text = (key: string, params?: Record<string, string | number>) => formatMessage('en', key, params);
const count = (html: string, part: string) => html.split(part).length - 1;
const page = (element: React.ReactElement) => renderToStaticMarkup(createElement(I18nProvider, null, element));
const render = (build: BuildLoadout, violations: BuildViolation[] = [], view: EntityView = 'icons') =>
  page(createElement(BuildOverview, { title: 'My build', build, violations, view, gameLocale: 'en' }));

const survivor = (perks: string[] = [], playerLabel?: string) => ({ perks, item: null, addons: [], offering: null, playerLabel });
const team = (againstKillerSlug: string | null = 'the_nurse'): BuildLoadout => ({
  mode: 'survivor_squad',
  againstKillerSlug,
  survivors: [survivor(['bond'], 'Ada'), survivor(['lithe']), survivor(), survivor()],
});
const nurse: BuildLoadout = { mode: 'solo_killer', killer: { killerSlug: 'the_nurse', perks: ['a_nurse_s_calling'], addons: [] } };
const perk = (survivorIndex: number, slotIndex: number): BuildSlotRef => ({ role: 'survivor', survivorIndex, slotType: 'perk', slotIndex });
const violation = (slotRef: BuildSlotRef, more: Partial<BuildViolation> = {}) =>
  ({
    code: 'banned_perk',
    slotRef,
    entitySlugs: [],
    i18nKey: 'violation.unknown_to_the_page',
    i18nParams: {},
    message: 'Not allowed here',
    ...more,
  }) as BuildViolation;

const SLOT = /[" ]build-slot /g;
const slots = (html: string) => html.match(SLOT)?.length ?? 0;

describe('the Killer of a build', () => {
  it('is named alone, because the build shows the side', () => {
    for (const build of [team(), nurse]) {
      expect(render(build)).toContain('>The Nurse<');
      expect(render(build)).not.toMatch(/Against|Playing/);
    }
  });

  it('gives way to the common rules if none is named', () => {
    const html = render(team(null));
    expect(html).toContain(text('gallery.commonRules'));
    expect(html).toContain(text('gallery.commonRulesNote'));
    expect(html).not.toContain('build-face');
  });
});

describe('the slots', () => {
  it('are all there as icons, also the empty ones', () => {
    expect(slots(render(team()))).toBe(4 * 8);
    expect(slots(render(nurse))).toBe(7);
  });

  it('stand in three groups as icons: the perks, the item or power with its add-ons, and the offering', () => {
    const groups = (html: string) =>
      [...html.matchAll(/<ul>(.*?)<\/ul>/gs)].map(([, group]) => [...group!.matchAll(/build-slot build-slot-(\w+)/g)].map(([, kind]) => kind));
    expect(groups(render(nurse))).toEqual([['perk', 'perk', 'perk', 'perk'], ['addon', 'addon'], ['offering']]);
    expect(groups(render(team())).slice(0, 3)).toEqual([['perk', 'perk', 'perk', 'perk'], ['item', 'addon', 'addon'], ['offering']]);
  });

  it('tell the add-ons of a power from those of an item, which leads them', () => {
    expect([count(render(nurse), 'build-slot-power'), count(render(team()), 'build-slot-power')]).toEqual([2, 0]);
    expect([count(render(nurse), 'build-item-lead'), count(render(team()), 'build-item-lead')]).toEqual([0, 4]);
    expect(count(render(nurse, [], 'detailed'), 'build-item-lead')).toBe(0);
  });

  it('have no frame, whatever the rarity', () => {
    const equipped: BuildLoadout = {
      mode: 'solo_survivor',
      againstKillerSlug: null,
      survivor: { ...survivor(['bond']), item: 'commodious_toolbox', addons: ['wire_spool'] },
    };
    for (const view of ['icons', 'detailed'] as const) expect(render(equipped, [], view)).not.toMatch(/class="[^"]*build-slot [^"]*\b(border|bg)-/);
  });

  it('show the outline over an icon only for a violation, and never a plus', () => {
    const outlines = (html: string) => count(html, 'viewBox="0 0 100 100"');
    expect(outlines(render(nurse))).toBe(6);
    const broken = render(nurse, [violation({ role: 'killer', slotType: 'perk', slotIndex: 0 })]);
    expect(outlines(broken)).toBe(7);
    // The icon stays visible below it.
    expect(count(broken, 'stroke-rose-500 fill-none')).toBe(1);
    expect(broken).not.toContain('lucide-plus');
    expect(broken).not.toContain('group-hover');
  });

  it('have the size of their kind, on both sides and in both views', () => {
    const addons = (html: string) => count(html, 'build-slot-addon');
    expect(addons(render(team()))).toBe(4 * 2);
    expect(addons(render(nurse))).toBe(2);
    expect([count(render(team()), 'build-slot-item'), count(render(nurse), 'build-slot-item')]).toEqual([4, 0]);
    const equipped: BuildLoadout = {
      mode: 'solo_survivor',
      againstKillerSlug: null,
      survivor: { ...survivor(['bond']), item: 'commodious_toolbox', addons: ['wire_spool'] },
    };
    expect(addons(render(equipped, [], 'detailed'))).toBe(1);
  });

  it('leave out the empty ones next to names, unless they break a rule', () => {
    const detailed = render(team(), [], 'detailed');
    expect(slots(detailed)).toBe(2);
    expect(count(detailed, text('gallery.sheet.empty'))).toBe(2);
    expect(slots(render(team(), [violation(perk(3, 2))], 'detailed'))).toBe(3);
  });

  it('say each name once to screen readers', () => {
    for (const view of ['icons', 'detailed'] as const) expect(count(render(team(), [], view), 'Bond')).toBe(1);
  });

  it('tell a team of one from a Survivor checked alone', () => {
    const alone = survivor(['bond']);
    const number = text('crafter.survivor.heading', { index: 1 });
    expect(render({ mode: 'survivor_squad', againstKillerSlug: null, survivors: [alone] })).toContain(number);
    expect(render({ mode: 'solo_survivor', againstKillerSlug: null, survivor: alone })).not.toContain(number);
  });

  it('have one row per player, by name or, for screen readers only, by number', () => {
    const html = render(team());
    expect(count(html, 'class="build-player"')).toBe(4);
    expect(html).toContain('>Ada<');
    expect(html).not.toContain(text('crafter.survivor.heading', { index: 1 }));
    for (const index of [2, 3, 4]) expect(html).toContain(`<span class="sr-only">${text('crafter.survivor.heading', { index })}</span>`);
    // Nothing takes room for a name that is not there.
    expect(count(html, 'build-player-name')).toBe(1);
  });

  it('are buttons with a name where icons stand alone', () => {
    expect(count(render(team()), '<button')).toBe(2);
    expect(render(team())).toMatch(/<button.*?Bond.*?<\/button>/s);
    expect(render(team(), [], 'detailed')).not.toContain('<button');
    expect(render(team(), [], 'detailed')).toContain('Bond');
  });

  it('still show both sides of a full match saved earlier', () => {
    const html = render({ mode: 'full_squad', killer: (nurse as { killer: never }).killer, survivors: [survivor(['bond']), survivor()] });
    expect(slots(html)).toBe(7 + 2 * 8);
    expect(html).toContain(`>${text('watch.build.mode.full_squad')}<`);
    expect(html).toContain('>The Nurse<');
    expect(count(html, 'build-player-killer')).toBe(1);
  });
});

describe('the grid of cards', () => {
  it('takes the sizes of the slots, the gaps between them and the colors of the sides from the Build Sheet', () => {
    const html = page(createElement(SheetGrid, { kind: 'killer', children: null }));
    const kebab = (name: string) => name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
    for (const [name, ratio] of Object.entries(SLOT_SIZE_RATIOS)) expect(html).toContain(`--${kebab(name)}-ratio:${ratio}`);
    for (const [name, ratio] of Object.entries(SLOT_GAP_RATIOS)) expect(html).toContain(`--gap-${kebab(name)}:${ratio}`);
    for (const role of ['killer', 'survivor'] as const) expect(html).toContain(`--${role}-color:${ROLE_COLORS[role].solid}`);
  });
});

describe('the keyboard', () => {
  const tabStops = (html: string) => count(html, 'tabindex="0"');

  it('has one stop per build, for a group with its title', () => {
    const onKiller = violation({ role: 'killer', slotType: 'character' });
    const ofPlayer = violation({ role: 'survivor', survivorIndex: 1, slotType: 'character' });
    for (const html of [render(team()), render(nurse), render(team(null)), render(team(), [onKiller, ofPlayer, violation(perk(3, 2))])]) {
      expect(tabStops(html)).toBe(1);
      expect(count(html, '<button')).toBe(count(html, 'data-stop='));
      expect(html).toContain('role="toolbar" aria-label="My build"');
    }
    expect(render(team(), [onKiller])).toMatch(/<button[^>]*data-stop="face" tabindex="0"/i);
  });

  it('needs no group where names stand next to the icons, unless there is a reason to tell', () => {
    expect(render(team(), [], 'detailed')).not.toContain('toolbar');
    const broken = render(team(), [violation({ role: 'survivor', survivorIndex: 1, slotType: 'character' })], 'detailed');
    expect(broken).toContain('toolbar');
    expect(tabStops(broken)).toBe(1);
  });

  it('moves through all buttons, and between players by column', () => {
    const at = (key: string, row: number, column: number): Stop => ({ key, row, column });
    // The second player has a violation of their own and only two slots; the third has nothing.
    const stops = [at('face', -1, 0), at('a0', 0, 0), at('a5', 0, 5), at('b', 1, -1), at('b1', 1, 1), at('b7', 1, 7), at('d5', 3, 5)];
    const go = (from: string, key: string) => nextStop(stops, from, key)?.key;
    expect([go('face', 'ArrowRight'), go('a5', 'ArrowRight'), go('b', 'ArrowLeft')]).toEqual(['a0', 'b', 'a5']);
    expect([go('face', 'ArrowLeft'), go('d5', 'ArrowRight'), go('face', 'ArrowUp'), go('d5', 'ArrowDown')]).toEqual(Array(4).fill(undefined));
    expect([go('face', 'ArrowDown'), go('a5', 'ArrowDown'), go('b1', 'ArrowDown'), go('d5', 'ArrowUp'), go('a5', 'ArrowUp')]).toEqual(['a0', 'b7', 'd5', 'b7', 'face']);
    expect([go('a5', 'Home'), go('a5', 'End'), go('a5', 'Enter'), go('gone', 'End')]).toEqual(['face', 'd5', undefined, undefined]);
  });
});

describe('the reasons', () => {
  const lines = (build: BuildLoadout, violations: BuildViolation[]) =>
    [...page(createElement(ViolationList, { build, violations, rules: null, gameLocale: 'en' })).matchAll(/<li.*?<\/li>/gs)].map(([line]) =>
      line.replace(/<[^>]+>/g, ''),
    );
  const everyone = [0, 1, 2, 3];

  it('are one line for the same reason, with the players it concerns', () => {
    expect(lines(team(), [violation(perk(0, 0))])).toEqual(['Not allowed here Ada']);
    expect(lines(team(), [violation(perk(0, 0)), violation(perk(2, 1), { message: 'Other' }), violation(perk(1, 3))])).toEqual([
      'Not allowed here Ada and Survivor 2',
      'Other Survivor 3',
    ]);
    expect(lines(team(), everyone.map((index) => violation(perk(index, 0))))).toEqual([
      `Not allowed here ${text('watch.violation.allPlayers', { count: 4 })}`,
    ]);
  });

  it('stay apart if they come from different rules, and name the source last', () => {
    const provenance = { provenance: { layer: 'general' } } as Partial<BuildViolation>;
    expect(lines(team(), [violation(perk(0, 0)), violation(perk(1, 0), provenance)])).toEqual([
      'Not allowed here Ada',
      `Not allowed here Survivor 2 ${text('crafter.violationSource.label', { source: text('crafter.violationSource.general') })}`,
    ]);
  });

  it('name nobody for a build of one, for the opponent, and where the team is at fault', () => {
    expect(lines(nurse, [violation({ role: 'killer', slotType: 'perk', slotIndex: 0 })])).toEqual(['Not allowed here']);
    expect(lines({ mode: 'survivor_squad', againstKillerSlug: null, survivors: [survivor(['bond'], 'Ada')] }, [violation(perk(0, 0))])).toEqual(['Not allowed here']);
    expect(lines(team(), [violation({ role: 'killer', slotType: 'character' })])).toEqual(['Not allowed here']);
    const shared = violation(perk(0, 0), { code: 'perk_repetition_exceeded', relatedSlotRefs: [perk(0, 0), perk(1, 0)] });
    expect(lines(team(), [shared])).toEqual(['Not allowed here']);
  });
});

describe('violations', () => {
  it('mark related slots too, with a sign and the reason', () => {
    const related = violation(perk(0, 0), { relatedSlotRefs: [perk(0, 0), perk(1, 0), perk(2, 3)] });
    for (const view of ['icons', 'detailed'] as const) {
      const html = render(team(), [related], view);
      expect(count(html, 'stroke-rose-500')).toBe(3);
      expect(count(html, 'lucide-triangle-alert')).toBe(3);
    }
    // The empty slot has a reason to tell now.
    expect(count(render(team(), [related]), '<button')).toBe(3);
    expect(count(render(team(), [related]), 'Not allowed here')).toBe(3);
  });

  it('of the Killer are on the face, a button that tells the reason', () => {
    for (const build of [team(), nurse]) {
      for (const view of ['icons', 'detailed'] as const) {
        const html = render(build, [violation({ role: 'killer', slotType: 'character' })], view);
        expect(html).toMatch(/<button[^>]*build-face[^"]*ring-rose-500(?:(?!<\/button>).)*Not allowed here/s);
        expect(render(build, [], view)).not.toMatch(/<button[^>]*build-face/);
      }
    }
  });

  it('of the Killer show the face again below a heading that has it', () => {
    const below = (build: BuildLoadout, violations: BuildViolation[] = []) =>
      page(createElement(BuildOverview, { title: 'My build', build, violations, view: 'icons', gameLocale: 'en', underKiller: true }));
    for (const build of [team(), nurse, team(null)]) expect(below(build)).not.toContain('build-killer');
    expect(below(team(), [violation(perk(0, 0))])).not.toContain('build-killer');
    const marked = below(team(), [violation({ role: 'killer', slotType: 'character' })]);
    expect(marked).toMatch(/<button[^>]*build-face[^"]*ring-rose-500(?:(?!<\/button>).)*Not allowed here/s);
    expect(marked).toContain('>The Nurse<');
  });

  it('about something missing are on the player, not on the face', () => {
    const missing = { code: 'killer_required_missing' as const };
    const killer = render(nurse, [violation({ role: 'killer', slotType: 'character' }, missing)]);
    expect(killer).not.toMatch(/build-face[^"]*ring-rose-500/);
    expect(killer).toMatch(/build-player-name.*Not allowed here/s);
    const ofSurvivor = render(team(), [violation({ role: 'survivor', survivorIndex: 1, slotType: 'character' })]);
    expect(count(ofSurvivor, 'Not allowed here')).toBe(1);
    expect(ofSurvivor).toMatch(/Survivor 2.*Not allowed here.*Survivor 3/s);
  });

  it('about a team that is too small are not on its first Survivor', () => {
    const first: BuildSlotRef = { role: 'survivor', survivorIndex: 0, slotType: 'character' };
    for (const code of ['survivor_required_missing', 'survivor_required_any_missing'] as const) {
      const shortage = (equipped: number) =>
        render(team(), [violation(first, { code, relatedSlotRefs: [first], i18nParams: { count: equipped, required: 5 } })]);
      expect(shortage(4)).toBe(render(team()));
      // Here someone lacks it who has no room for it.
      expect(shortage(3)).toMatch(/>Ada<.*Not allowed here.*Survivor 2/s);
    }
    // Other violations stay.
    expect(render(team(), [violation(first, { i18nParams: { count: 4 } })])).toContain('Not allowed here');
  });
});

describe('a card in Watch', () => {
  const none = () => undefined;
  const card = (more: Partial<WatchBuild>, props: object = {}) =>
    page(
      createElement(WatchBuildCard, {
        listId: 'l',
        build: {
          id: 'x', title: 'T', build: team(), status: 'valid', violationCount: 0, violations: [],
          externalId: null, externalUrl: null, updatedBy: null, updatedAt: 0, revision: 1, ...more,
        } as unknown as WatchBuild,
        target: {} as WatchlistDetails['target'],
        rules: null, canEdit: true, onReload: async () => undefined, onHistory: none, onDownload: none, onDelete: none, ...props,
      }),
    );

  it('says how the build is, and shows the reasons without a click', () => {
    const broken = card({ status: 'invalid', violationCount: 1, violations: [violation(perk(0, 0))] });
    expect(broken).toContain(text('watch.build.violations', { count: 1 }));
    // Once at the slot, and once in the list.
    expect(count(broken, 'Not allowed here')).toBe(2);
    expect(card({})).toContain(text('watch.build.valid'));
    expect(card({ status: 'unchecked' })).toContain(text('watch.build.unchecked'));
  });

  it('has no visible stand-in for a title, only a name for screen readers', () => {
    expect(card({})).toMatch(/<h2 class="wrap-anywhere/);
    expect(card({ title: '' })).toMatch(/<h2 class="sr-only">.*?The Nurse.*?<\/h2>/);
  });

  it('offers to edit names only where that lasts', () => {
    const edit = text('watch.names.edit');
    expect(card({})).toContain(edit);
    expect(card({ externalId: 'a' })).not.toContain(edit);
    expect(card({}, { canEdit: false })).not.toContain(edit);
  });

  it('says that visitors still see an earlier version', () => {
    const changed = text('watch.gallery.sheet.changed');
    expect(card({}, { sheet: 'changed' })).toContain(changed);
    expect(card({}, { sheet: 'published' })).not.toContain(changed);
  });
});

describe('Watch and Gallery', () => {
  it('show the same build the same way', () => {
    const build = team();
    // Below a heading that names the Killer, the gallery leaves them out.
    const body = render(build).match(/<ul class="build-players">.*<\/ul>/s)![0];
    const sheet: PublicGallerySheet = { id: 'x', title: 'T', description: null, build, status: 'valid', violationCount: 0, violations: [], dates: null };
    const none = () => undefined;
    expect(page(createElement(GallerySheetCard, { sheet, rules: null, view: 'icons', crafterHref: null, onDownload: none }))).toContain(body);
    const watched = {
      id: 'x', title: 'T', build, status: 'valid', violationCount: 0, violations: [],
      externalId: null, externalUrl: null, updatedBy: null, updatedAt: 0, revision: 1,
    } as unknown as WatchBuild;
    expect(
      page(createElement(WatchBuildCard, { listId: 'l', build: watched, target: {} as WatchlistDetails['target'], rules: null, canEdit: false, onReload: async () => undefined, onHistory: none, onDownload: none, onDelete: none })),
    ).toContain(body);
  });
});
