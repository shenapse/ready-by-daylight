import { describe, expect, it } from 'vitest';
import {
  ENTITY_ALIASES,
  getAllEntityAliases,
  getCatalog,
  getLocaleAliases,
  getLocaleDictionary,
  LOCALE_ALIASES,
  lookupLocale,
} from '../src/index.js';
import { type LocaleAliases, validateLocaleAliases, validateLocaleReadings } from '../src/locales/index.js';

describe('looking up a language', () => {
  const record = { en: 1, ja: 2, 'pt-BR': 3 };

  it('takes the exact code, then the base language, whatever the case', () => {
    expect(lookupLocale(record, 'pt-BR')).toBe(3);
    expect(lookupLocale(record, 'PT-br')).toBe(3);
    expect(lookupLocale(record, 'ja-JP')).toBe(2);
    expect(lookupLocale(record, 'fr')).toBeUndefined();
  });

  it('never finds members of the prototype', () => {
    expect(lookupLocale(record, 'constructor')).toBeUndefined();
    expect(getLocaleDictionary('constructor')).toBeUndefined();
  });
});

describe('aliases per language', () => {
  it('are collected from every registered language', () => {
    expect(getAllEntityAliases('killer', 'the_mastermind')).toEqual(
      expect.arrayContaining([
        { locale: 'en', alias: 'wesker' },
        { locale: 'ja', alias: 'ウェスカー' },
      ]),
    );
    expect(getAllEntityAliases('perk', 'dead_hard')).toContainEqual({ locale: 'ja', alias: 'デッハ' });
    expect(getAllEntityAliases('killer', 'constructor')).toEqual([]);
    expect(getLocaleAliases('ja-JP')).toBe(LOCALE_ALIASES.ja);
    expect(getLocaleAliases('fr')).toEqual({});
    expect(getLocaleAliases('xx')).toBeUndefined();
  });

  it('keep the English table of alias to slug', () => {
    expect(ENTITY_ALIASES.killer.wesker).toBe('the_mastermind');
    expect(ENTITY_ALIASES.perk.ds).toBe('will_to_live');
    expect(ENTITY_ALIASES.map.rcps_east_wing).toBe('rpd_east_wing');
  });
});

describe('validation of the files per language', () => {
  const catalog = getCatalog();
  const aliasErrors = (aliases: unknown) => validateLocaleAliases(catalog, { ko: aliases as LocaleAliases });

  it('accepts the registered files and aliases in any script', () => {
    expect(validateLocaleAliases(catalog)).toEqual([]);
    expect(validateLocaleReadings(catalog)).toEqual([]);
    expect(aliasErrors({ killer: { the_nurse: ['너스'], the_hag: ['Ведьма', 'แม่มด'] } })).toEqual([]);
  });

  it.each([
    ['an unknown category', { killers: { the_nurse: ['x'] } }, 'Unknown category'],
    ['an unknown slug', { killer: { the_nobody: ['x'] } }, 'Unknown entity slug'],
    ['a slug of another category', { perk: { the_nurse: ['x'] } }, 'Unknown entity slug'],
    ['an empty alias', { killer: { the_nurse: [' '] } }, 'Empty or non-string alias'],
    ['no aliases', { killer: { the_nurse: [] } }, 'Expected a list'],
    ['a string instead of a list', { killer: { the_nurse: 'x' } }, 'Expected a list'],
    ['a repeated alias', { killer: { the_nurse: ['x', 'x'] } }, 'Repeated alias'],
    ['an ambiguous alias', { killer: { the_nurse: ['A B'], the_hag: ['a-b'] } }, 'names both killer.the_nurse and killer.the_hag'],
  ])('reports %s', (_what, aliases, message) => {
    expect(aliasErrors(aliases)).toEqual([expect.stringContaining(message)]);
  });

  it('reports readings of unknown names and empty readings', () => {
    expect(validateLocaleReadings(catalog, { ja: { 存在しない名前: 'そんざいしないなまえ' } })).toEqual([
      expect.stringContaining('unknown name'),
    ]);
    expect(validateLocaleReadings(catalog, { ja: { 鬼: '' } })).toEqual([expect.stringContaining('Empty')]);
  });
});
