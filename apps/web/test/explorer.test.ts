import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ITEM_TYPES, PERK_TAGS } from '@rbd/catalog';
import type { EffectiveScope } from '@rbd/core';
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
import { formatMessage, UI_LOCALES } from '../src/i18n/index.js';
import { comboGroups, GENERAL_RULE_CATEGORIES } from '../src/lib/ruleCategories.js';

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

describe('constraint names', () => {
  const keys = [
    ...ITEM_TYPES.map((type) => `explorer.itemType.${type}`),
    ...PERK_TAGS.map((tag) => `explorer.perkTag.${tag}`),
  ];
  it.each(UI_LOCALES.map((l) => l.code))('has a name for every item type and tag in %s', (code) => {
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
