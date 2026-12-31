import { afterEach, describe, expect, it } from 'vitest';
import {
  findClosestEntitySlugs,
  type GameCatalog,
  getCatalog,
  LOCALE_ALIASES,
  LOCALE_READINGS,
  type LocaleAliases,
  type LocaleReadings,
  OFFERING_CATEGORIES,
  resolveLegacyBbdSlug,
  searchCatalog,
} from '../src/index.js';

const catalog = getCatalog();
const first = (query: string, options?: Parameters<typeof searchCatalog>[1]) => searchCatalog(query, options)[0];

/** Registers data the way new files under `data/` would be, for an index built afterwards. */
const aliases = LOCALE_ALIASES as Record<string, LocaleAliases>;
const readings = LOCALE_READINGS as Record<string, LocaleReadings>;
afterEach(() => {
  for (const locale of ['ru', 'th', 'zh-Hans']) {
    delete aliases[locale];
    delete readings[locale];
  }
});
const freshCatalog = (): GameCatalog => ({ ...catalog });

describe('searching by what players write', () => {
  it.each([
    ['a Japanese nickname', '貞子', 'the_onryo'],
    ['a Japanese short form, in hiragana', 'でっは', 'dead_hard'],
    ['a word of a reading', 'はめつ', 'hex_ruin'],
    ['a whole reading without punctuation', 'じゅじゅつはめつ', 'hex_ruin'],
    ['an English abbreviation', 'BL', 'balanced_landing'],
    ['an English abbreviation in lower case', 'noed', 'hex_no_one_escapes_death'],
    ['a former slug', 'the_wesker', 'the_mastermind'],
  ])('finds %s', (_what, query, slug) => {
    expect(first(query)?.slug).toBe(slug);
    expect(findClosestEntitySlugs(query)[0]).toBe(slug);
  });

  it('says how it matched', () => {
    expect(first('はめつ')).toMatchObject({ matchedLocale: 'ja' });
    expect(first('BL')).toMatchObject({ matchedLocale: 'alias' });
    expect(first('Macmillan', { category: 'map' })).toMatchObject({ matchedLocale: 'metadata' });
  });

  it('uses aliases and readings of any language once they are registered', () => {
    aliases.ru = { killer: { the_hag: ['Ведьма'] } };
    aliases.th = { killer: { the_nurse: ['พยาบาล'] } };
    readings['zh-Hans'] = { [catalog.killers.the_nurse!.names['zh-Hans']!]: 'hushi' };
    const added = freshCatalog();
    expect(first('ведьма', { catalog: added })?.slug).toBe('the_hag');
    expect(first('พยาบาล', { catalog: added })?.slug).toBe('the_nurse');
    expect(first('hushi', { catalog: added })).toMatchObject({ slug: 'the_nurse', matchedLocale: 'zh-Hans' });
    expect(findClosestEntitySlugs('ведма', 'killer', 1, added)).toEqual(['the_hag']);
  });

  it('prefers the aliases of the requested language, also for a region', () => {
    aliases.ru = { killer: { the_hag: ['xyzzy'] } };
    aliases.th = { killer: { the_nurse: ['xyzzy'] } };
    const added = freshCatalog();
    expect(first('xyzzy', { catalog: added, locale: 'ru-RU' })?.slug).toBe('the_hag');
    expect(first('xyzzy', { catalog: added, locale: 'th' })?.slug).toBe('the_nurse');
  });
});

// Every alias in Balanced by Daylight's `public/Perks/dbdperks.json`, with the perk it names there.
describe('perk aliases of Balanced by Daylight', () => {
  it.each([
    ['BL', 'balanced_landing', 'survivor'],
    ['CoH', 'boon_circle_of_healing', 'survivor'],
    ['BT', 'borrowed_time', 'survivor'],
    ['DH', 'dead_hard', 'survivor'],
    ['Decisive Strike', 'will_to_live', 'survivor'],
    ['DS', 'will_to_live', 'survivor'],
    ['Pebble', 'diversion', 'survivor'],
    ['FTP', 'for_the_people', 'survivor'],
    ['Guardian', 'babysitter', 'survivor'],
    ['Inner Healing', 'inner_strength', 'survivor'],
    ['Kinship', 'camaraderie', 'survivor'],
    ['MFT', 'made_for_this', 'survivor'],
    ['Object of Obsession', 'bound_by_obsession', 'survivor'],
    ['OOO', 'bound_by_obsession', 'survivor'],
    ['OTR', 'off_the_record', 'survivor'],
    ['Renewal', 'second_wind', 'survivor'],
    ['Self Aware', 'fixated', 'survivor'],
    ['Situational Awareness', 'better_together', 'survivor'],
    ['Sole Survivor', 'down_to_the_last', 'survivor'],
    ['SB', 'sprint_burst', 'survivor'],
    ['UB', 'unbreakable', 'survivor'],
    ['Run to Yellow', 'windows_of_opportunity', 'survivor'],
    ['Claustrophobia', 'cruel_limits', 'killer'],
    ['DMS', 'dead_man_s_switch', 'killer'],
    ['Deadlock', 'no_holds_barred', 'killer'],
    ['Dying Light', 'cull_the_weak', 'killer'],
    ['Mindbreaker', 'mindbreaker', 'killer'],
    ['NOED', 'hex_no_one_escapes_death', 'killer'],
    ['Hex: Plaything', 'hex_fortune_s_fool', 'killer'],
    ['Jolt', 'surge', 'killer'],
    ['KO', 'knock_out', 'killer'],
    ['NWtH', 'nowhere_to_hide', 'killer'],
    ['Play With Your Food', 'see_how_they_run', 'killer'],
    ['PWYF', 'see_how_they_run', 'killer'],
    ['Save The Best For Last', 'keep_them_waiting', 'killer'],
    ['STBFL', 'keep_them_waiting', 'killer'],
    ['Scourge Hook: Gift of Pain', 'scourge_hook_weeping_wounds', 'killer'],
  ] as const)('%s finds %s first and imports as it', (alias, slug, role) => {
    expect(first(alias, { category: 'perk', role })?.slug).toBe(slug);
    expect(resolveLegacyBbdSlug('perk', alias, { role })).toBe(slug);
  });
});

describe('searching by what an entity belongs to', () => {
  const slugs = (query: string, options: Parameters<typeof searchCatalog>[1]) =>
    searchCatalog(query, { limit: Infinity, ...options }).map(({ slug }) => slug);

  it('finds maps by realm, killers by power and code name, and perks by owner', () => {
    expect(slugs('マクミラン', { category: 'map' })).toContain('coal_tower_1');
    expect(slugs('macmillan_estate', { category: 'map' })).toContain('coal_tower_1');
    expect(slugs('トラバサミ', { category: 'killer' })[0]).toBe('the_trapper');
    expect(slugs('Chuckles', { category: 'killer' })[0]).toBe('the_trapper');
    const owned = Object.values(catalog.perks).filter(({ ownerSlug }) => ownerSlug === 'the_mastermind');
    expect(slugs('wesker', { category: 'perk' })).toEqual(expect.arrayContaining(owned.map(({ slug }) => slug)));
  });

  it('ranks them below every match on the name, and above guesses', () => {
    const results = searchCatalog('nurse', { category: 'perk', limit: Infinity });
    expect(results[0]?.slug).toBe('a_nurse_s_calling');
    const kinds = results.map(({ matchedLocale }) => matchedLocale === 'metadata');
    expect(kinds.indexOf(true)).toBeGreaterThan(0);
    // The site's lists treat 520 and below as less than a proper match.
    for (const { matchedLocale, score } of results) {
      if (matchedLocale === 'metadata') expect(score).toBeLessThanOrEqual(520);
    }
    expect(first('the nurse')).toMatchObject({ category: 'killer', slug: 'the_nurse' });
    expect(findClosestEntitySlugs('macmillan', 'map')).not.toContain('coal_tower_1');
  });
});

describe('filters and facts', () => {
  const list = (options: Parameters<typeof searchCatalog>[1]) => searchCatalog('', { limit: Infinity, ...options });

  it('filters by owner, offering category, chapter and realm', () => {
    const owned = list({ ownerSlug: 'the_nurse' });
    expect(owned.map(({ slug }) => slug)).toContain('a_nurse_s_calling');
    expect(owned.every(({ category, ownerSlug }) => category === 'perk' && ownerSlug === 'the_nurse')).toBe(true);

    for (const offeringCategory of OFFERING_CATEGORIES) {
      const expected = Object.values(catalog.offerings).filter(({ category }) => category === offeringCategory);
      expect(list({ offeringCategory }).map(({ slug }) => slug).sort()).toEqual(expected.map(({ slug }) => slug).sort());
    }

    const chapter = list({ chapterSlug: 'chapter_1' });
    expect(chapter.map(({ category }) => category)).toEqual(expect.arrayContaining(['killer', 'survivor', 'perk', 'power_addon', 'map']));
    expect(chapter.every(({ chapterSlug }) => chapterSlug === 'chapter_1')).toBe(true);

    expect(list({ realmSlug: 'ormond' }).every(({ category, realmSlug }) => category === 'map' && realmSlug === 'ormond')).toBe(true);
    expect(list({ realmSlug: 'nowhere' })).toEqual([]);
  });

  it('returns what the catalog knows, in the requested language', () => {
    expect(first('coal_tower_1', { locale: 'ja' })).toMatchObject({ realmSlug: 'macmillan_estate', realmName: 'マクミラン・エステート', chapterSlug: 'base_game' });
    expect(first('the_trapper', { locale: 'ja-JP' })).toMatchObject({ powerName: 'トラバサミ', releaseDate: catalog.killers.the_trapper!.releaseDate });
    expect(first('the_trapper', { locale: 'fr' })).toMatchObject({ powerName: 'Bear Trap' });
    expect(first('a_nurse_s_calling')).toMatchObject({ ownerSlug: 'the_nurse' });
    expect(first('ebony_memento_mori')).toMatchObject({ offeringCategory: 'mori' });
    expect(first('the_trapper')).not.toHaveProperty('realmName');
  });

  it('lists chapters in order of release', () => {
    const chapters = list({ category: 'chapter' });
    expect(chapters[0]).toMatchObject({ slug: 'base_game', order: 0, releaseDate: catalog.chapters.base_game!.releaseDate });
    const order = chapters.map((chapter) => chapter.order!);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order).toHaveLength(Object.keys(catalog.chapters).length);
  });

  it('searches the catalog it is given', () => {
    const { dead_hard: _, ...perks } = catalog.perks;
    const older = { ...catalog, perks };
    expect(searchCatalog('dead hard', { catalog: older, limit: Infinity }).map(({ slug }) => slug)).not.toContain('dead_hard');
    expect(findClosestEntitySlugs('dead_hard', 'perk', 5, older)).not.toContain('dead_hard');
    expect(first('dead hard')?.slug).toBe('dead_hard');
  });
});
