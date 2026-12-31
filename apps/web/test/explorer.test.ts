import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getCatalog, ITEM_TYPES } from '@rbd/catalog';
import { type EffectiveScope, RULE_CATEGORIES, type RulesetDiff } from '@rbd/core';
import { Markdown } from '../src/components/Markdown.js';
import { getDemoRuleset } from '../src/lib/buildState.js';
import {
  buildChangelogPayload,
  chooseLanguage,
  mergeChangelog,
  nativeLanguageName,
  textLanguages,
} from '../src/lib/changelog.js';
import { loadDisplayScale, parseDisplayScale } from '../src/lib/displayScale.js';
import { searchDiff } from '../src/lib/diffSearch.js';
import { createSlugFilter } from '../src/lib/entitySearch.js';
import { groupByItemType, ITEM_TYPE_ICON_SLUGS, sortByKiller, sortKillerSlugs, sortPickerItems } from '../src/lib/entityOrder.js';
import { formatMessage, UI_LOCALES } from '../src/i18n/index.js';
import {
  ADDON_ITEM_TYPES,
  comboGroups,
  filterAddonSlugsByItemType,
  DEFAULT_RULE_CATEGORY,
  GENERAL_RULE_CATEGORIES,
  groupRuleSlugsByItemType,
  searchRules,
  sortRuleSlugs,
} from '../src/lib/ruleCategories.js';

describe('display scale', () => {
  it.each([
    ['125', 125],
    [100, 100],
    ['101', 100],
    ['9999', 200],
    ['-5', 75],
    ['', 100],
    [null, 100],
    ['large', 100],
    ['Infinity', 100],
  ])('parses %j as %i', (value, expected) => {
    expect(parseDisplayScale(value)).toBe(expected);
  });

  it('falls back to the default when storage is unavailable', () => {
    expect(loadDisplayScale('explorer')).toBe(100);
  });
});

describe('changelog languages', () => {
  it('lists only languages that have text', () => {
    expect(textLanguages({ en: 'Hi', ja: '  ', ko: '안녕' })).toEqual(['en', 'ko']);
    expect(textLanguages('plain')).toEqual([]);
    expect(textLanguages(undefined)).toEqual([]);
  });

  it('prefers the reader languages, then English, then the first one', () => {
    expect(chooseLanguage(['en', 'ja'], ['ja', 'en'])).toBe('ja');
    expect(chooseLanguage(['en', 'ja'], ['ko', 'ja'])).toBe('ja');
    expect(chooseLanguage(['de', 'en'], ['ko'])).toBe('en');
    expect(chooseLanguage(['de', 'fr'], ['ko'])).toBe('de');
    expect(chooseLanguage([], ['en'])).toBeUndefined();
  });

  it('matches regional variants by base language, preferring an exact match', () => {
    expect(chooseLanguage(['en', 'pt'], ['pt-BR'])).toBe('pt');
    expect(chooseLanguage(['en', 'pt-BR'], ['pt'])).toBe('pt-BR');
    expect(chooseLanguage(['zh-Hans', 'zh-Hant'], ['zh-Hant'])).toBe('zh-Hant');
  });

  it('names languages natively and tolerates unknown codes', () => {
    expect(nativeLanguageName('ja')).toBe('日本語');
    expect(nativeLanguageName('not a locale')).toBe('not a locale');
  });
});

describe('mergeChangelog', () => {
  const entries = [
    { version: 'v2', title: 'Second', date: '2026-02-01', body: 'bundle', file: 'changelog/v2.md' },
    { version: 'v1', body: 'first', file: 'changelog/v1.md' },
  ];

  it('replaces the body of the matching version and keeps its title and date', () => {
    const merged = mergeChangelog(entries, 'v2', { en: 'published', ja: '公開' });
    expect(merged).toHaveLength(2);
    expect(merged[0]).toEqual({ ...entries[0], body: { en: 'published', ja: '公開' } });
    expect(merged[1]).toEqual(entries[1]);
  });

  it('adds a card for a version the bundle does not mention', () => {
    expect(mergeChangelog(entries, 'v2-hotfix.1', 'fix').map((e) => e.version)).toEqual([
      'v2-hotfix.1',
      'v2',
      'v1',
    ]);
  });

  it.each(['', '  ', {}, { en: ' ' }, null, undefined])('ignores blank notes %j', (blank) => {
    expect(mergeChangelog(entries, 'v2', blank)).toEqual(entries);
  });
});

describe('buildChangelogPayload', () => {
  it('keeps only non-blank languages', () => {
    expect(buildChangelogPayload({ en: '\n- a\n  - b\n\n', ja: ' \n' })).toEqual({
      en: '- a\n  - b',
    });
  });

  it('returns nothing when every language is blank', () => {
    expect(buildChangelogPayload({})).toBeUndefined();
    expect(buildChangelogPayload({ en: ' ', ja: '' })).toBeUndefined();
  });
});

describe('rule categories', () => {
  it('lists perks, equipment and offerings with the killer side first, opening on the first', () => {
    expect(RULE_CATEGORIES).toEqual([
      'killer_perks',
      'killer_power_addons',
      'survivor_perks',
      'survivor_items',
      'survivor_item_addons',
      'killer_offerings',
      'survivor_offerings',
    ]);
    expect(DEFAULT_RULE_CATEGORY).toBe('killer_perks');
  });

  it('leaves killer power add-ons out of the general rules', () => {
    expect(GENERAL_RULE_CATEGORIES).toHaveLength(6);
    expect(GENERAL_RULE_CATEGORIES).not.toContain('killer_power_addons');
  });

  it('attaches combos to the perk category they restrict', () => {
    const scope: EffectiveScope = {
      ...getDemoRuleset().baseline,
      survivorCombos: [],
      survivorTeamCombos: [{ perks: ['lithe', 'dead_hard'] }],
      killerCombos: [{ perks: ['a', 'b'] }],
    };
    expect(comboGroups(scope, 'survivor_perks').map((g) => g.kind)).toEqual(['survivorTeamCombos']);
    expect(comboGroups(scope, 'killer_perks').map((g) => g.kind)).toEqual(['killerCombos']);
    expect(comboGroups(scope, 'survivor_items')).toEqual([]);
  });
});

describe('createSlugFilter', () => {
  const perks = ['dead_hard', 'lithe', 'borrowed_time', 'dead_man_s_switch', 'hex_ruin'];
  const search = (query: string, locale = 'en') =>
    perks.filter(createSlugFilter(query, 'perk', perks, locale) ?? (() => true));

  it('does not filter on a blank query', () => {
    expect(createSlugFilter('  ', 'perk', perks, 'en')).toBeNull();
  });

  it.each([
    ['lithe', 'en', ['lithe']],
    ['しなやか', 'ja', ['lithe']],
    ['しなやか', 'en', ['lithe']],
    ['Lithe', 'ja', ['lithe']],
    ['borrowed_time', 'ja', ['borrowed_time']],
    ['time borrowed', 'en', ['borrowed_time']],
    ['ruin', 'en', ['hex_ruin']],
    ['dead', 'en', ['dead_hard', 'dead_man_s_switch']],
    ['zzzzzz', 'en', []],
  ])('finds %j with locale %s', (query, locale, expected) => {
    expect(search(query, locale)).toEqual(expected);
  });

  it('guesses typos only when nothing matches properly', () => {
    expect(search('borowed time')).toEqual(['borrowed_time']);
    expect(search('deadmans swich')).toEqual(['dead_man_s_switch']);
    expect(search('dead man s switch')).toEqual(['dead_man_s_switch']);
  });
});

describe('searchRules', () => {
  const base = getDemoRuleset().baseline;
  const scope: EffectiveScope = {
    ...base,
    rules: {
      ...base.rules,
      survivor_perks: {
        banned: ['adrenaline'],
        allowed: ['dead_hard', 'lithe', 'borrowed_time'],
        outOfPool: ['sprint_burst'],
      },
    },
    survivorCombos: [{ perks: ['decisive_strike', 'dead_hard'] }],
    survivorTeamCombos: [],
  };
  const search = (query: string) => searchRules(scope, 'survivor_perks', query, 'en');

  it('returns everything for a blank query', () => {
    expect(search('').banned.count).toBe(2);
    expect(search('').allowed.count).toBe(3);
  });

  it('matches a combo by any of its perks and reports both lists', () => {
    const result = search('dead hard');
    expect(result.banned).toMatchObject({ slugs: [], count: 1 });
    expect(result.banned.combos).toEqual([
      { kind: 'survivorCombos', combos: [{ perks: ['dead_hard', 'decisive_strike'] }] },
    ]);
    expect(result.allowed).toMatchObject({ slugs: ['dead_hard'], count: 1 });
  });

  it('sorts perks and combos by the name shown, in the order of that language', () => {
    const slugs = ['dead_hard', 'adrenaline', 'borrowed_time'];
    expect(sortRuleSlugs('survivor_perks', slugs, 'en')).toEqual(['adrenaline', 'borrowed_time', 'dead_hard']);
    // アドレナリン, デッド・ハード, 与えられた猶予 (あたえられたゆうよ)
    expect(sortRuleSlugs('survivor_perks', slugs, 'ja')).toEqual(['borrowed_time', 'adrenaline', 'dead_hard']);
    const combos = [{ perks: ['lithe', 'dead_hard'] }, { perks: ['sprint_burst', 'adrenaline'] }];
    const sorted = searchRules({ ...scope, survivorCombos: combos }, 'survivor_perks', '', 'en').banned.combos;
    expect(sorted[0]!.combos.map(({ perks }) => perks)).toEqual([
      ['adrenaline', 'sprint_burst'],
      ['dead_hard', 'lithe'],
    ]);
  });

  it('separates out-of-pool entities from banned ones', () => {
    expect(search('sprint burst')).toMatchObject({
      banned: { count: 0 },
      allowed: { count: 0 },
      outOfPool: ['sprint_burst'],
    });
  });

  it('groups items and item add-ons by item type and sorts by rarity descending', () => {
    const equipmentScope: EffectiveScope = {
      ...base,
      rules: {
        ...base.rules,
        survivor_items: {
          banned: ['skeleton_key', 'chinese_firecracker'],
          allowed: ['camping_aid_kit', 'toolbox', 'ranger_med_kit', 'alex_s_toolbox', 'flashlight'],
          outOfPool: [],
        },
        survivor_item_addons: {
          banned: ['rubber_gloves', 'brand_new_part', 'anti_hemorrhagic_syringe', 'refined_serum'],
          allowed: ['scraps', 'wire_spool', 'styptic_agent', 'sponge'],
          outOfPool: [],
        },
        survivor_offerings: {
          banned: [],
          allowed: ['chalk_pouch', 'escape_cake', 'bloody_party_streamers', 'shroud_of_binding'],
          outOfPool: [],
        },
      },
    };

    const items = searchRules(equipmentScope, 'survivor_items', '', 'en');
    expect(groupRuleSlugsByItemType('survivor_items', items.allowed.slugs)).toEqual([
      { itemType: 'med_kit', items: ['ranger_med_kit', 'camping_aid_kit'] },
      { itemType: 'toolbox', items: ['alex_s_toolbox', 'toolbox'] },
      { itemType: 'flashlight', items: ['flashlight'] },
    ]);
    expect(groupRuleSlugsByItemType('survivor_items', items.banned.slugs)).toEqual([
      { itemType: 'key', items: ['skeleton_key'] },
      { itemType: 'firecracker', items: ['chinese_firecracker'] },
    ]);

    const addons = searchRules(equipmentScope, 'survivor_item_addons', '', 'en');
    expect(groupRuleSlugsByItemType('survivor_item_addons', addons.banned.slugs)).toEqual([
      {
        itemType: 'med_kit',
        items: ['anti_hemorrhagic_syringe', 'rubber_gloves', 'refined_serum'],
      },
      { itemType: 'toolbox', items: ['brand_new_part'] },
    ]);
    expect(groupRuleSlugsByItemType('survivor_item_addons', addons.allowed.slugs)).toEqual([
      { itemType: 'med_kit', items: ['styptic_agent', 'sponge'] },
      { itemType: 'toolbox', items: ['wire_spool', 'scraps'] },
    ]);

    expect(ADDON_ITEM_TYPES).toEqual(['med_kit', 'toolbox', 'flashlight', 'key', 'map']);
    const toolboxOnly = searchRules(equipmentScope, 'survivor_item_addons', '', 'en', {
      itemType: 'toolbox',
    });
    expect(toolboxOnly.banned.slugs).toEqual(['brand_new_part']);
    expect(toolboxOnly.allowed.slugs).toEqual(['wire_spool', 'scraps']);
    expect(
      filterAddonSlugsByItemType(equipmentScope.rules.survivor_item_addons.banned, 'med_kit'),
    ).toHaveLength(3);

    const offerings = searchRules(equipmentScope, 'survivor_offerings', '', 'en');
    expect(groupRuleSlugsByItemType('survivor_offerings', offerings.allowed.slugs)).toBeNull();
    expect(offerings.allowed.slugs).toEqual([
      'shroud_of_binding',
      'bloody_party_streamers',
      'escape_cake',
      'chalk_pouch',
    ]);
  });
});

describe('picker ordering and grouping', () => {
  it('sorts Killers by the name shown, in the order of that language', () => {
    const slugs = ['the_wraith', 'the_oni', 'the_nurse', 'the_artist', 'the_animatronic'];
    expect(sortKillerSlugs(slugs, 'en')).toEqual(['the_animatronic', 'the_artist', 'the_nurse', 'the_oni', 'the_wraith']);
    // アーティスト, アニマトロニック, 鬼 (おに), ナース, レイス
    const japanese = ['the_artist', 'the_animatronic', 'the_oni', 'the_nurse', 'the_wraith'];
    expect(sortKillerSlugs(slugs, 'ja')).toEqual(japanese);
    expect(sortByKiller(slugs.map((killerSlug) => ({ killerSlug })), 'ja').map(({ killerSlug }) => killerSlug)).toEqual(japanese);
  });

  it('groups items by item type and orders add-ons/items/offerings by rarity descending', () => {
    const entries = [
      {
        slug: 'camping_aid_kit',
        displayName: 'Camping Aid Kit',
        score: 100,
        status: 'allowed' as const,
        rarity: 'common' as const,
        itemType: 'med_kit' as const,
      },
      {
        slug: 'alex_s_toolbox',
        displayName: "Alex's Toolbox",
        score: 100,
        status: 'allowed' as const,
        rarity: 'very_rare' as const,
        itemType: 'toolbox' as const,
      },
      {
        slug: 'ranger_med_kit',
        displayName: 'Ranger Med-Kit',
        score: 100,
        status: 'allowed' as const,
        rarity: 'very_rare' as const,
        itemType: 'med_kit' as const,
      },
      {
        slug: 'skeleton_key',
        displayName: 'Skeleton Key',
        score: 100,
        status: 'banned' as const,
        rarity: 'ultra_rare' as const,
        itemType: 'key' as const,
      },
      {
        slug: 'broken_key',
        displayName: 'Broken Key',
        score: 100,
        status: 'allowed' as const,
        rarity: 'rare' as const,
        itemType: 'key' as const,
      },
    ];
    const sorted = sortPickerItems(entries, false);
    expect(groupByItemType(sorted, (e) => e.itemType)).toEqual([
      { itemType: 'med_kit', items: [entries[2], entries[0]] },
      { itemType: 'toolbox', items: [entries[1]] },
      { itemType: 'key', items: [entries[4], entries[3]] },
    ]);
  });

  it('maps every item type to a valid representative catalog item icon', () => {
    const { items } = getCatalog();
    for (const type of ITEM_TYPES) {
      const slug = ITEM_TYPE_ICON_SLUGS[type];
      expect(items[slug]?.itemType).toBe(type);
    }
  });
});

describe('searchDiff', () => {
  const empty = { rules: {}, constraints: [] };
  const banned = (...slugs: string[]) => ({ nowAllowed: [], nowBanned: slugs, nowOutOfPool: [] });
  const diff: RulesetDiff = {
    hasChanges: true,
    metadata: {},
    pool: { outOfPool: {} },
    general: {
      rules: { survivor_perks: banned('lithe', 'adrenaline') },
      constraints: [
        { key: 'perk_repetition_overrides.lithe', before: 1, after: 2 },
        { key: 'item_type_caps.key', before: 1, after: 0 },
      ],
    },
    groups: { added: [], removed: [], changed: [] },
    groupChanges: [{ killerSlug: 'the_nurse', added: ['s'], removed: ['a'] }],
    availabilityChanges: [],
    killers: [
      {
        ...empty,
        killerSlug: 'the_nurse',
        killerName: 'The Nurse',
        rules: { survivor_perks: banned('adrenaline') },
      },
      {
        ...empty,
        killerSlug: 'the_trapper',
        killerName: 'The Trapper',
        killerCombos: { added: [['hex_ruin', 'deadlock']], removed: [] },
      },
    ],
  };

  it('returns the same diff for a blank query', () => {
    expect(searchDiff(diff, ' ', 'en')).toBe(diff);
  });

  it('filters group definitions by slug and localized name', () => {
    const changed = { slug: 'stealth', name: { before: 'Quiet', after: { ja: '隠密' } } };
    const changes = { ...diff, groups: { added: ['new-group'], removed: ['old-group'], changed: [changed] } };
    expect(searchDiff(changes, 'GROUP', 'en').groups).toEqual({ ...changes.groups, changed: [] });
    expect(searchDiff(changes, '隠密', 'ja')).toMatchObject({
      hasChanges: true, groups: { added: [], removed: [], changed: [changed] },
    });
    expect(searchDiff(changes, 'zzzzzz', 'en')).toMatchObject({
      hasChanges: false, groups: { added: [], removed: [], changed: [] },
    });
  });

  it('keeps everything about a matching killer', () => {
    const result = searchDiff(diff, 'nurse', 'en');
    expect(result.killers).toEqual([diff.killers[0]]);
    expect(result.groupChanges).toHaveLength(1);
    expect(result.general).toMatchObject(empty);
  });

  it('keeps only the changes that mention a matching entity', () => {
    const result = searchDiff(diff, 'lithe', 'en');
    expect(result.general.rules).toEqual({ survivor_perks: banned('lithe') });
    expect(result.general.constraints.map((c) => c.key)).toEqual([
      'perk_repetition_overrides.lithe',
    ]);
    expect(result.killers).toEqual([]);
    expect(searchDiff(diff, 'ruin', 'en').killers.map((k) => k.killerSlug)).toEqual([
      'the_trapper',
    ]);
  });

  it('reports no changes when nothing matches', () => {
    expect(searchDiff(diff, 'zzzzzz', 'en').hasChanges).toBe(false);
  });
});

describe('constraint names', () => {
  const keys = ITEM_TYPES.map((type) => `explorer.itemType.${type}`);
  it.each(UI_LOCALES.map((l) => l.code))('has a name for every item type in %s', (code) => {
    expect(keys.filter((key) => formatMessage(code, key) === key)).toEqual([]);
  });
});

describe('Markdown', () => {
  const render = (text: string) => renderToStaticMarkup(createElement(Markdown, { text }));

  it('renders GFM and opens links safely in a new tab', () => {
    const html = render('| a |\n| - |\n| b |\n\n[site](https://example.com)');
    expect(html).toContain('<table>');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
  });

  it('never emits raw HTML, remote images or script URLs', () => {
    const html = render(
      '<script>alert(1)</script>\n\n![logo](https://example.com/x.png)\n\n[x](javascript:alert(1))',
    );
    expect(html).not.toContain('<script');
    expect(html).not.toContain('<img');
    expect(html).not.toContain('example.com');
    expect(html).toContain('logo');
    expect(html).not.toContain('javascript:');
  });
});

describe('entity view', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it('remembers one view per area', async () => {
    const store = new Map([['rbd:explorer:entityView', 'tampered']]);
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => store.set(key, value),
      },
    });
    const load = () => import('../src/lib/entityView.js');
    let views = await load();
    expect(views.getEntityView('explorer')).toBe('detailed');
    views.setEntityView('crafter', 'icons');

    vi.resetModules();
    views = await load();
    expect(views.getEntityView('crafter')).toBe('icons');
    expect(views.getEntityView('explorer')).toBe('detailed');
  });

  it('starts with icons on a phone, but only in the rule list and only until the user chooses', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: () => {} },
      matchMedia: () => ({ matches: true }),
    });
    let views = await import('../src/lib/entityView.js');
    expect(views.getEntityView('explorer')).toBe('icons');
    expect(views.getEntityView('crafter')).toBe('detailed');
    expect(views.getEntityView('gallery')).toBe('icons');

    store.set('rbd:explorer:entityView', 'detailed');
    vi.resetModules();
    views = await import('../src/lib/entityView.js');
    expect(views.getEntityView('explorer')).toBe('detailed');
  });

  it('starts the gallery with icons on any screen, unless the visitor saved a view', async () => {
    const store = new Map<string, string>();
    vi.stubGlobal('window', {
      localStorage: { getItem: (key: string) => store.get(key) ?? null, setItem: () => {} },
      matchMedia: () => ({ matches: false }),
    });
    expect((await import('../src/lib/entityView.js')).getEntityView('gallery')).toBe('icons');
    for (const saved of ['detailed', 'icons']) {
      store.set('rbd:gallery:entityView', saved);
      vi.resetModules();
      expect((await import('../src/lib/entityView.js')).getEntityView('gallery')).toBe(saved);
    }
  });

  it('keeps the view for the visit when storage is unavailable', async () => {
    const views = await import('../src/lib/entityView.js');
    expect(views.getEntityView('explorer')).toBe('detailed');
    views.setEntityView('explorer', 'icons');
    expect(views.getEntityView('explorer')).toBe('icons');
  });
});
