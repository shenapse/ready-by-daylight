import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type BuildLoadout, type BuildSlotRef, compileRuleset, composeGroupEffect, createStarterWorkspace, type RuleCategory, RULE_CATEGORIES } from '@rbd/core';
import { getCatalog } from '@rbd/catalog';
import { RuleSectionsPanel, type RuleSectionsPanelProps } from '../src/components/RuleSectionsPanel.js';
import { SlotPickerModal } from '../src/components/SlotPickerModal.js';
import { useSlotPicker } from '../src/components/useSlotPicker.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import { createInitialBuild, normalizeRoster, setSurvivorCount } from '../src/lib/buildState.js';
import { setSlot } from '../src/lib/loadout.js';
import { scopeMaxSurvivors } from '../src/lib/buildState.js';
import { getBuildRequirements, markersBySlug, requiredDescription, requiredGroups, requiredLabel, requiredLegend, type RequiredMarker, splitRequired } from '../src/lib/requiredMarkers.js';
import { memoryStorage } from './memory-storage.js';
import { setEntityView } from '../src/lib/entityView.js';

afterEach(() => vi.unstubAllGlobals());

const t = (key: string, values?: Record<string, string | number>) => formatMessage('en', key, values);
const render = (element: ReactElement) => renderToStaticMarkup(createElement(I18nProvider, null, element));
const ignore = () => undefined;

const compile = (files: Record<string, string>) => {
  const { ruleset } = compileRuleset({ 'manifest.yaml': createStarterWorkspace({ slug: 'cup' })['manifest.yaml']!, ...files });
  if (!ruleset) throw new Error('expected a ruleset');
  return ruleset;
};
const perk = (survivorIndex: number, slotIndex = 0): BuildSlotRef => ({ role: 'survivor', survivorIndex, slotType: 'perk', slotIndex });
const killerPerk = (slotIndex: number): BuildSlotRef => ({ role: 'killer', slotType: 'perk', slotIndex });
const squad = (count = 4): BuildLoadout => setSurvivorCount(createInitialBuild('survivor_squad'), normalizeRoster(null), count).build;

/** Requires what it bans against the Nurse. */
const contradictory = compile({
  'general.yaml': 'survivor: { perks: { require: [bond] } }\n',
  'groups/assignment.yaml': 'groups: [{ slug: strict, name: Strict }]\nassignments: { strict: [the_nurse] }\n',
  'groups/strict.yaml': 'survivor: { perks: { blacklist: [bond] } }\n',
});
const againstNurse = (build: BuildLoadout) => ({ ...build, againstKillerSlug: 'the_nurse' }) as BuildLoadout;

const twoBonds = compile({ 'general.yaml': 'survivor: { perks: { require: [{ slug: bond, count: 2 }] } }\n' });
const killerRules = compile({
  'general.yaml': `killer:
  perks: { require: [{ any_of: [agitation, enduring, lightborn], count: 2 }, brutal_strength] }
survivor: { perks: { require: [bond] } }
`,
});

describe('the marker of a requirement', () => {
  const full = { maxSurvivors: 4 };
  const single = { slugs: ['bond'], count: 2 };
  const anyOf = { slugs: ['lithe', 'sprint_burst'], count: 1 };
  const tierOf = (category: RuleCategory, slugs: string[], count: number, maxSurvivors = 4) =>
    requiredGroups(category, [{ slugs, count }], { maxSurvivors })[0]!.marker.tier;

  it('has a tier by how much is left open', () => {
    expect(tierOf('survivor_perks', ['bond'], 4)).toBe('strict');
    expect(tierOf('survivor_perks', ['bond'], 3)).toBe('counted');
    expect(tierOf('survivor_perks', ['bond'], 1)).toBe('counted');
    // Everyone of a smaller team.
    expect(tierOf('survivor_perks', ['bond'], 2, 2)).toBe('strict');
    expect(tierOf('survivor_perks', ['bond', 'lithe'], 4)).toBe('any_of');
    expect(tierOf('killer_perks', ['enduring'], 1)).toBe('strict');
    expect(tierOf('killer_perks', ['enduring', 'agitation'], 2)).toBe('any_of');
  });

  it('comes from the strongest requirement, and ties the candidates of one together', () => {
    const markers = markersBySlug(requiredGroups('survivor_perks', [anyOf, { slugs: ['bond', 'kindred'], count: 3 }, single], full));
    expect([...markers.keys()]).toEqual(['bond', 'kindred', 'lithe', 'sprint_burst']);
    expect(markers.get('bond')).toEqual({ tier: 'counted', count: 2, unit: 'survivors', status: 'info' });
    expect(markers.get('kindred')!.tier).toBe('any_of');
    expect(markers.get('lithe')!.groupId).toBe(markers.get('sprint_burst')!.groupId);
  });

  it('sorts by strength, whatever a group changes', () => {
    const requirements = [
      { slugs: ['a1', 'a2', 'a3'], count: 1 },
      { slugs: ['b1', 'b2'], count: 1 },
      { slugs: ['c1', 'c2', 'c3'], count: 2 },
      { slugs: ['d'], count: 1 },
      { slugs: ['e'], count: 3 },
      { slugs: ['f'], count: 4 },
      { slugs: ['g'], count: 1 },
      { slugs: ['h'], count: 4 },
    ];
    const groups = requiredGroups('survivor_perks', requirements, {
      ...full,
      deltas: [{ slugs: ['x'], before: 4, after: 0 }, { slugs: ['a1', 'a2', 'a3'], before: 0, after: 1 }],
    });
    expect(groups.map(({ slugs }) => slugs[0])).toEqual(['f', 'h', 'e', 'd', 'g', 'c1', 'b1', 'a1', 'x']);
    expect(groups.at(-1)!.marker).toMatchObject({ tier: 'lifted', status: 'lifted' });
    expect(groups.filter(({ change }) => change).map(({ slugs }) => slugs[0])).toEqual(['a1', 'x']);
  });

  it('is in conflict with a ban, unless it is lifted', () => {
    const groups = requiredGroups('survivor_perks', [single], { ...full, deltas: [{ slugs: ['kindred'], before: 1, after: 0 }] });
    const markers = markersBySlug(groups, () => true);
    expect(markers.get('bond')!.conflict).toBe(true);
    expect(markers.get('kindred')!.conflict).toBeUndefined();
  });

  it('has a wording for each tier', () => {
    const label = (marker: Partial<RequiredMarker>, locale: 'en' | 'ja' = 'en') =>
      requiredLabel((key, values) => formatMessage(locale, key, values), { tier: 'strict', count: 1, unit: 'survivors', status: 'info', ...marker });
    expect(label({ unit: 'equipped' })).toBe('Required');
    expect(label({ count: 4 })).toBe('Everyone');
    expect(label({ count: 4 }, 'ja')).toBe('全員必須');
    expect(label({ tier: 'counted' })).toBe('1+ Survivors');
    expect(label({ tier: 'counted' }, 'ja')).toBe('1人以上');
    expect(label({ tier: 'any_of' })).toBe('1 of these');
    expect(label({ tier: 'any_of', count: 2, unit: 'equipped' })).toBe('2+ of these');
    expect(label({ tier: 'any_of', count: 2 })).toBe('2+ Survivors');
    expect(label({ tier: 'lifted', status: 'lifted' })).toBe('Not required');
    expect(requiredDescription(t, { tier: 'lifted', count: 1, unit: 'survivors', status: 'lifted' })).toBe('Not required in this group');
  });

  it('has a legend with the number only where it is the same', () => {
    const legend = (...counts: number[]) =>
      requiredLegend(t, requiredGroups('survivor_perks', [anyOf, ...counts.map((count, i) => ({ slugs: [`p${i}`], count }))], full));
    expect(legend(4, 2)).toEqual([
      { tier: 'strict', label: 'Everyone' },
      { tier: 'counted', label: '2+ Survivors' },
      { tier: 'any_of', label: 'Any of' },
    ]);
    expect(legend(1, 2)[0]).toEqual({ tier: 'counted', label: 'Set number of Survivors' });
  });

  it('pins entries by requirement, each once, and leaves the rest alone', () => {
    const items = ['a', 'lithe', 'b', 'bond'].map((slug) => ({ slug }));
    const groups = requiredGroups('survivor_perks', [anyOf, { slugs: ['bond', 'lithe'], count: 1 }, single], full);
    const { pinned, rest } = splitRequired(items, groups);
    const slugs = (list: { slug: string }[]) => list.map(({ slug }) => slug);
    expect(pinned.map((each) => [slugs(each.items), slugs(each.listedAbove)])).toEqual([[['bond'], []], [['lithe'], []]]);
    expect(slugs(rest)).toEqual(['a', 'b']);
    const [, choice] = splitRequired(items, requiredGroups('survivor_perks', [{ slugs: ['bond', 'lithe'], count: 1 }, single], full)).pinned;
    expect([slugs(choice!.items), slugs(choice!.listedAbove)]).toEqual([['lithe'], ['bond']]);
    expect(splitRequired(items, undefined)).toEqual({ pinned: [], rest: items });
  });
});

describe('the requirements of a build', () => {
  it('are those of its own side', () => {
    expect(Object.keys(getBuildRequirements(createInitialBuild('solo_killer'), killerRules)!)).toEqual(['killer_perks']);
    expect(Object.keys(getBuildRequirements(squad(), killerRules)!)).toEqual(['survivor_perks']);
    expect(getBuildRequirements(squad(), null)).toBeNull();
  });

  it('do not depend on what is equipped, and warn about what is banned', () => {
    const empty = getBuildRequirements(squad(), twoBonds);
    expect(getBuildRequirements(setSlot(squad(), perk(0), 'bond'), twoBonds)).toEqual(empty);
    expect(empty!.survivor_perks!.markers.get('bond')).toEqual({ tier: 'counted', count: 2, unit: 'survivors', status: 'info' });
    expect(getBuildRequirements(againstNurse(squad(2)), contradictory)!.survivor_perks!.markers.get('bond')!.conflict).toBe(true);
  });

  it('are strict for as many Survivors as a team may have', () => {
    const duo = compile({ 'general.yaml': 'team_constraints: { max_survivors: 2 }\nsurvivor: { perks: { require: [{ slug: bond, count: 2 }] } }\n' });
    expect(scopeMaxSurvivors(duo.baseline)).toBe(2);
    expect(getBuildRequirements(squad(2), duo)!.survivor_perks!.markers.get('bond')!.tier).toBe('strict');
  });
});

describe('the picker of the Build Crafter', () => {
  const mixed = compile({
    'general.yaml': `survivor:
  perks: { require: [{ any_of: [lithe, sprint_burst], count: 1 }, { slug: kindred, count: 1 }, { slug: bond, count: 4 }] }
`,
  });
  const picker = (build: BuildLoadout, slot: BuildSlotRef, ruleset = twoBonds) => {
    const View = () => {
      const { config, activeSlot, setActiveSlot, close } = useSlotPicker({
        build, onBuild: ignore, violations: [], gameLocale: 'en', ruleset, requirements: getBuildRequirements(build, ruleset),
      });
      if (!activeSlot) setActiveSlot(slot);
      return createElement(SlotPickerModal, { config, ruleset, gameLocale: 'en', hideBanned: false, onToggleHideBanned: ignore, onClose: close });
    };
    return render(createElement(View));
  };
  const options = (html: string) => [...html.matchAll(/data-picker-option="([^"]+)"/g)].map(([, slug]) => slug);
  const legend = (html: string) => [...html.matchAll(/data-legend="([^"]+)"/g)].map(([, tier]) => tier);
  const withIcons = (html: () => string) => {
    vi.stubGlobal('window', { localStorage: memoryStorage(), matchMedia: () => ({ matches: false }) });
    setEntityView('crafter', 'icons');
    try {
      return html();
    } finally {
      setEntityView('crafter', 'detailed');
    }
  };

  it('lists what is required by strength, also once it is equipped', () => {
    const html = picker(squad(), perk(0), mixed);
    expect(options(html).slice(0, 2)).toEqual(['bond', 'kindred']);
    expect(options(html).slice(2, 4).sort()).toEqual(['lithe', 'sprint_burst']);
    expect(new Set(options(html)).size).toBe(options(html).length);
    expect(options(picker(setSlot(squad(), perk(0), 'bond'), perk(0, 1), mixed))).toEqual(options(html));
    expect(options(picker(createInitialBuild('solo_killer'), killerPerk(0), killerRules))[0]).toBe('brutal_strength');
  });

  it('marks it by color, and holds the candidates of a choice together', () => {
    const html = picker(squad(), perk(0), mixed);
    expect(legend(html)).toEqual(['strict', 'counted', 'any_of']);
    expect(html).toContain('border-orange-400/60');
    expect(html).toContain('border-yellow-300/50');
    // Inside the capsule, its header says it for all.
    expect(html).not.toContain('border-teal-300/50');
    expect(html.match(/data-required="any_of"/g)).toHaveLength(1);
    expect(html).toMatch(/data-required-capsule="any_of"[^>]*--n:2/);
    expect(html).toContain('2 candidates');
    expect(html).not.toContain('lucide-asterisk');
  });

  it('puts a glyph on icons', () => {
    const html = withIcons(() => picker(squad(), perk(0), mixed));
    expect(html).toMatch(/data-required="strict"[^>]*-left-1 -top-1[^>]*><svg[^>]*lucide-chevrons-up/);
    expect(html).toMatch(/data-required="counted"[^>]*-left-1 -top-1[^>]*>1\+</);
    expect(html).not.toContain('border-orange-400/60');
  });

  it('has no legend where nothing is required', () => {
    expect(legend(picker(squad(), { role: 'survivor', survivorIndex: 0, slotType: 'offering' }))).toEqual([]);
  });

  it('assigns nothing to the slots above the list', () => {
    const html = picker(setSlot(squad(), perk(0), 'bond'), perk(0), mixed);
    const tray = html.slice(html.indexOf('data-tray-slot'), html.indexOf('type="search"'));
    expect(tray).toContain('Bond');
    expect(tray).not.toContain('data-required');
  });
});

describe('the balancing rules', () => {
  const rules = compile({
    'groups/assignment.yaml': 'groups: [{ slug: loose, name: Loose }]\nassignments: { loose: [the_nurse] }\n',
    'general.yaml': `survivor:
  perks:
    blacklist: [adrenaline, lithe]
    require: [{ slug: bond, except: [{ group: loose }] }, { any_of: [kindred, lithe], count: 2 }]
`,
  });
  const panel = (props: Partial<RuleSectionsPanelProps> = {}) =>
    render(
      createElement(RuleSectionsPanel, {
        scope: rules.baseline, categories: RULE_CATEGORIES as readonly RuleCategory[], view: 'survivor', onViewChange: ignore, mode: 'banned', onModeChange: ignore,
        query: '', onQueryChange: ignore, scale: 100, onScaleChange: ignore, entityView: 'detailed', onEntityViewChange: ignore, gameLocale: 'en', ...props,
      }),
    );
  const names = (html: string) => [...html.matchAll(/<div class="rule-name[^>]*>([^<]*)<\/div>/g)].map(([, name]) => name);

  it('pin what is required in both lists, once', () => {
    for (const mode of ['banned', 'allowed'] as const) {
      const listed = names(panel({ mode }));
      expect(listed[0]).toBe('Bond');
      expect(listed.slice(1, 3).sort()).toEqual(['Kindred', 'Lithe']);
      for (const name of ['Bond', 'Kindred', 'Lithe']) expect(listed.filter((each) => each === name)).toHaveLength(1);
    }
    expect(panel()).toMatch(/data-required-capsule="any_of"[^>]*choice-capsule-rule/);
    expect(panel()).toContain('2+ Survivors');
  });

  it('color loose entries, but leave the border of a banned one', () => {
    expect(panel()).toContain('border-yellow-300/50');
    const banned = panel({ scope: composeGroupEffect(contradictory, 'strict').scope });
    expect(banned).toContain('data-required="counted"');
    expect(banned).not.toContain('border-yellow-300/50');
    expect(banned).toContain(t('required.conflict'));
  });

  it('warn about candidates that are banned', () => {
    const html = panel({ entityView: 'icons' });
    expect(html).toContain(t('required.conflict'));
    expect(html).toContain('lucide-ban');
  });

  it('show what a group lifts, even among its changes only', () => {
    const { scope, delta } = composeGroupEffect(rules, 'loose');
    const comparison = { name: 'Loose', delta };
    for (const changesOnly of [false, true]) {
      const html = panel({ scope, comparison, changesOnly, entityView: 'icons' });
      expect(html).toContain('data-required="lifted"');
      expect(html).toContain('data-change="required"');
      expect(html).toContain(t('required.lifted'));
      expect(html).toContain('General: 1 → Loose: Not required');
      // Unchanged, and still on display.
      expect(html).toContain('Kindred');
    }
  });

  it('follow the search', () => {
    expect(names(panel({ query: 'bond' }))).toEqual(['Bond']);
    expect(panel({ query: 'adrenaline' })).not.toContain('data-required-entries');
  });

  it('keep required equipment with its item type, or above when it is of several', () => {
    const { items } = getCatalog();
    const itemOf = (type: string) => Object.values(items).find(({ itemType }) => itemType === type)!.slug;
    const html = (require: string) =>
      panel({ scope: compile({ 'general.yaml': `survivor: { items: { require: [${require}] } }\n` }).baseline, mode: 'allowed' });
    const heading = t('explorer.equipment.items');
    const at = (text: string) => text.indexOf('data-required-entries="survivor_items"');
    const one = html(itemOf('toolbox'));
    expect(at(one)).toBeGreaterThan(one.indexOf(`>${heading} (`));
    const several = html(`{ any_of: [${itemOf('toolbox')}, ${itemOf('med_kit')}], count: 1 }`);
    expect(at(several)).toBeGreaterThan(-1);
    expect(at(several)).toBeLessThan(several.indexOf(`>${heading} (`));
  });
});
