import { describe, expect, it } from 'vitest';
import { compareNames, getCatalog, getFormerPerkNames, getLocaleReadings, PERK_FORMER_NAMES, searchCatalog } from '../src/index.js';

const KANJI = /[\p{Script=Han}]/u;

describe('ordering names', () => {
  it('orders Japanese by reading, whatever the script', () => {
    const names = ['闇の感覚', 'ナースの使命', '禁じ手なし', 'きっとやり遂げる', 'アドレナリン', '圧倒的存在感', '希望'];
    expect([...names].sort((a, b) => compareNames(a, b, 'ja'))).toEqual([
      '圧倒的存在感',
      'アドレナリン',
      'きっとやり遂げる',
      '希望',
      '禁じ手なし',
      'ナースの使命',
      '闇の感覚',
    ]);
  });

  it('knows how every Japanese perk and killer name is read', () => {
    const { perks, killers } = getCatalog();
    const readings = getLocaleReadings('ja')!;
    const names = [...Object.values(perks), ...Object.values(killers)].map((entity) => entity.names.ja ?? '');
    expect(names.filter((name) => KANJI.test(name) && !Object.hasOwn(readings, name))).toEqual([]);
    expect(Object.values(readings).filter((reading) => KANJI.test(reading))).toEqual([]);
  });

  it('uses the readings of the base language for a region', () => {
    expect(getLocaleReadings('ja-JP')).toBe(getLocaleReadings('ja'));
    expect(getLocaleReadings('de')).toBeUndefined();
    expect(compareNames('希望', 'きっとやり遂げる', 'ja-JP')).toBeGreaterThan(0);
  });

  it('follows the rules of the language', () => {
    expect(['Zorn', 'Übung', 'Uhr'].sort((a, b) => compareNames(a, b, 'de'))).toEqual(['Übung', 'Uhr', 'Zorn']);
    expect(['中', '安', '白'].sort((a, b) => compareNames(a, b, 'zh-Hans'))).toEqual(['安', '白', '中']);
  });
});

describe('former perk names', () => {
  it('belong to perks of the catalog and differ from the current name', () => {
    const { perks } = getCatalog();
    for (const [slug, byLocale] of Object.entries(PERK_FORMER_NAMES)) {
      expect(perks[slug], slug).toBeDefined();
      for (const [locale, names] of Object.entries(byLocale)) {
        expect(names, `${slug} ${locale}`).not.toContain(perks[slug]!.names[locale]);
      }
    }
  });

  it('come in the language on display, else in English', () => {
    expect(getFormerPerkNames('no_holds_barred', 'ja')).toEqual(['デッドロック']);
    expect(getFormerPerkNames('no_holds_barred', 'fr')).toEqual(['Deadlock']);
    expect(getFormerPerkNames('adrenaline', 'ja')).toEqual([]);
  });

  it('find the perk in a search', () => {
    expect(searchCatalog('デッドロック', { category: 'perk', locale: 'ja' })[0]?.slug).toBe('no_holds_barred');
  });
});
