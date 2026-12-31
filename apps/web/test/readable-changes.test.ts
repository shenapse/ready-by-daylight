import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getCatalog } from '@rbd/catalog';
import { buildHealthReport, compileRuleset, createStarterWorkspace, diffCompiledRulesets, type KillerDiff, reviewPublication, type ReviewEntry, type ValidationDiagnostic } from '@rbd/core';
import { Diagnostics } from '../src/components/Diagnostics.js';
import { PreviewContext, type PreviewContextValue } from '../src/components/preview/context.js';
import { FinalVerdict } from '../src/components/preview/edit/FinalVerdict.js';
import { HealthCard } from '../src/components/preview/HealthTab.js';
import { createViewMemory, ViewMemoryContext } from '../src/components/preview/memory.js';
import { PublicationReviewPanel } from '../src/components/PublicationReview.js';
import { RulesetDiffView } from '../src/components/RulesetDiffView.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import en from '../src/i18n/locales/en.json';
import ja from '../src/i18n/locales/ja.json';
import { searchDiff } from '../src/lib/diffSearch.js';
import { summarizeFinding } from '../src/lib/findings.js';
import { groupKillerDiffs } from '../src/lib/killerDiffGroups.js';
import { type EntityStyle, setPreviewDisplay } from '../src/lib/previewDisplay.js';
import { groupCauses, groupRuleSources, ruleName } from '../src/lib/ruleSources.js';

const catalog = getCatalog();
const text = (key: string, params?: Record<string, string | number>, locale = 'en') => formatMessage(locale, key, params);
const render = (element: React.ReactElement) => renderToStaticMarkup(createElement(I18nProvider, null, element));
const words = (html: string) => html.replace(/<[^>]+>/g, ' ').replaceAll('&#x27;', "'").replace(/\s+/g, ' ');
const count = (html: string, part: string) => html.split(part).length - 1;

const files = createStarterWorkspace({ slug: 'cup' });
const before = compileRuleset(files).ruleset!;
const banned = compileRuleset({ ...files, 'general.yaml': 'killer:\n  perks:\n    blacklist: [alien_instinct]\n' }).ruleset!;
const slugs = Object.keys(before.killers);

const inPreview = (element: React.ReactElement, ruleset = before) => {
  const value = {
    ruleset, gameLocale: 'en', search: {}, editing: null, go: {},
    nameOf: (_: unknown, slug: string) => catalog.perks[slug]?.names.en ?? slug,
    killerName: (slug: string) => slug, groupName: (slug: string) => slug, groupColor: () => undefined,
  } as unknown as PreviewContextValue;
  return render(createElement(PreviewContext.Provider, { value }, element));
};

afterEach(() => {
  setPreviewDisplay({ style: 'both' });
  vi.unstubAllGlobals();
});

describe('the rules behind a finding', () => {
  it('are grouped by what they are, with each file once', () => {
    expect(
      groupRuleSources(['general.yaml survivor.perks.whitelist', 'groups/a.yaml survivor.perks.whitelist', 'general.yaml survivor.perks.whitelist', 'groups/a.yaml survivor.perks.blacklist', 'pool.yaml', 'the emergency hotfix']),
    ).toEqual([
      { rule: 'survivor.perks.whitelist', files: ['general.yaml', 'groups/a.yaml'] },
      { rule: 'survivor.perks.blacklist', files: ['groups/a.yaml'] },
      { rule: '', files: ['pool.yaml'] },
      { rule: 'the emergency hotfix', files: [] },
    ]);
  });

  it('are named where they are known, and by their path otherwise', () => {
    expect(ruleName('killer.power_addons.ban_rarities')).toEqual({ kind: 'list', list: 'ban_rarities', category: 'killer_power_addons' });
    expect(ruleName('team_constraints.perk_repetition_overrides.bond')).toEqual({ kind: 'limit', limit: 'perk_repetition', perk: 'bond' });
    expect(ruleName('maps.whitelist')).toEqual({ kind: 'path', path: 'maps.whitelist' });
  });

  it('keep causes of another kind or target apart', () => {
    const exception = { kind: 'exception', where: 'general.yaml survivor.perks.blacklist' } as const;
    const grouped = groupCauses([
      { kind: 'was_banned', where: 'a.yaml x' },
      { kind: 'was_banned', where: 'b.yaml x' },
      { ...exception, killer: 'the_nurse' },
      { ...exception, killer: 'the_blight' },
      { kind: 'hotfix' },
    ]);
    expect(grouped.map(({ sources }) => sources.length)).toEqual([2, 1, 1, 0]);
  });
});

describe('a finding', () => {
  const rule = (file: string) => `${file} survivor.perks.whitelist`;
  const sources = ['general.yaml', ...Array.from({ length: 23 }, (_, i) => `groups/tier-${i}.yaml`)].map(rule);
  const entities = Object.values(catalog.perks).filter(({ role }) => role === 'survivor').slice(0, 74).map(({ slug }) => slug);
  const narrowed: ValidationDiagnostic = {
    severity: 'info', code: 'whitelist_narrowed', file: 'general.yaml', line: 3,
    message: `Other rules ban 74 entries of this whitelist: "${entities[0]}" and 73 more.`,
    affected: { killers: slugs.slice(0, 20), entities, category: 'survivor_perks', blockedBy: sources },
  };
  const card = (diagnostic: ValidationDiagnostic) => inPreview(createElement(HealthCard, { entry: buildHealthReport(null, [diagnostic]).entries[0]! }));

  it('sums up a long list, and counts what it folds', () => {
    for (const html of [card(narrowed), render(createElement(Diagnostics, { items: [narrowed] }))]) {
      const said = words(html);
      expect(said).toContain('Entries banned for some killers: 74');
      expect(said).not.toContain('Other rules ban');
      expect(html).toContain('aria-expanded="false"');
      expect(said).toContain('+66 more'); // 74 entries, 8 in view
      expect(said).toContain('+20 more'); // 24 files, 4 in view
      expect(count(html, text('finding.rule.whitelist', { category: text('explorer.category.survivor_perks') }))).toBe(1);
    }
  });

  it('says the outcome before its entries, and a killer once in the file of its own', () => {
    const said = words(card(narrowed));
    expect(said.indexOf('Entries banned for some killers')).toBeLessThan(said.indexOf(catalog.perks[entities[0]!]!.names.en!));
    const own = (killers: string[]) =>
      card({ severity: 'warning', code: 'whitelist_entry_banned', file: 'killers/the_nurse.yaml', message: '', affected: { killers, entities: ['bond'], category: 'survivor_perks', blockedBy: [rule('general.yaml')] } });
    expect(words(own(['the_nurse']))).not.toContain(text('studio.health.affected'));
    expect(words(own(['the_nurse', 'the_blight']))).toContain(text('studio.health.affected'));
  });

  it('stays unfolded when a check after an edit finds other lines, entries and rules', () => {
    const memory = createViewMemory();
    const again = (diagnostic: ValidationDiagnostic) =>
      inPreview(createElement(ViewMemoryContext.Provider, { value: memory }, createElement(HealthCard, { entry: buildHealthReport(null, [diagnostic]).entries[0]! })));
    expect(words(again(narrowed))).toContain('+66 more');
    // What the button of the entries records; it is found under the same name afterwards.
    memory.set('more:health:whitelist_narrowed|general.yaml|survivor_perks||0:entities', true);
    const edited = again({ ...narrowed, line: 9, affected: { ...narrowed.affected, entities: entities.slice(1), blockedBy: sources.slice(1) } });
    expect(edited).toContain('aria-expanded="true"');
    expect(words(edited)).toContain(catalog.perks[entities[73]!]!.names.en!);
    expect(words(edited)).toContain('+19 more'); // The files were never unfolded.
  });

  it('names each rule once when a whole category is banned', () => {
    const three = sources.slice(0, 3);
    const html = card({
      severity: 'warning', code: 'category_fully_banned', file: 'groups/tier-1.yaml', message: `No survivor perks are left: ${three.join('; ')} together prohibit every one.`,
      affected: { killers: ['the_nurse'], category: 'survivor_perks', blockedBy: three },
    });
    expect(words(html)).toContain(text('finding.nothingLeft', { category: text('explorer.category.survivor_perks') }));
    expect(count(html, 'general.yaml')).toBe(1);
    expect(html).not.toContain('survivor.perks.whitelist');
  });

  it('keeps the message where only that has the details', () => {
    const limit = { message: 'This team limit (3) is looser than general.yaml team_constraints.max_perk_repetition (1).', entities: ['bond'], category: 'survivor_perks', blockedBy: ['general.yaml team_constraints.max_perk_repetition'] } as const;
    const of = (code: 'overruled_team_limit' | 'ineffective_exception') => summarizeFinding(code, { ...limit, blockedBy: [...limit.blockedBy] , entities: [...limit.entities] });
    for (const code of ['overruled_team_limit', 'ineffective_exception'] as const) expect(of(code)).toEqual({ message: limit.message, sources: [], structured: false });
    expect(summarizeFinding('unknown_slug', { message: 'No such perk', entities: [], blockedBy: [] }).message).toBe('No such perk');
  });
});

describe('the name in a heading', () => {
  const verdict = () => inPreview(createElement(FinalVerdict, { category: 'killer_perks', slug: 'alien_instinct' }));
  const heading = (html: string) => html.slice(html.indexOf('role="status"'), html.indexOf('<ul'));

  it.each<[EntityStyle, boolean]>([['both', true], ['icons', true], ['names', false]])('stands out, and with "%s" has an icon: %s', (style, icon) => {
    setPreviewDisplay({ style });
    const html = heading(verdict());
    expect(html).toMatch(/<strong[^>]*>.*Alien Instinct.*<\/strong>/);
    expect(html.includes('<img')).toBe(icon);
  });

  it('follows the word order of the language', () => {
    vi.stubGlobal('window', { navigator: { language: 'ja' }, localStorage: { getItem: () => null, setItem: () => undefined }, location: { pathname: '/' } });
    expect(words(heading(verdict()))).toMatch(/Alien Instinct\s*の最終判定/);
  });
});

describe('the publication review', () => {
  const review = reviewPublication(banned, before);
  const panel = () => render(createElement(PublicationReviewPanel, { review, locale: 'en' }));

  it('tells killers apart, folds a long list and keeps builds without an opponent', () => {
    const entry: ReviewEntry = review.newlyAllowed.find(({ slug }) => slug === 'alien_instinct')!;
    expect(entry.baseline).toBe(true);
    const said = words(panel());
    expect(said).toContain('Alien Instinct');
    expect(said).toContain(`+${entry.killers.length - 8} more`);
    expect(said).toContain(text('review.withoutOpponent'));
    expect(said).toContain('general.yaml');
  });

  it('shows icons unless names alone were chosen, and always says what a row is about', () => {
    expect(panel()).toContain('<img');
    setPreviewDisplay({ style: 'names' });
    expect(panel()).not.toContain('<img');
    setPreviewDisplay({ style: 'icons' });
    expect(panel()).toMatch(/chip-name[^>]*>Alien Instinct/);
  });
});

describe('killers with the same changes', () => {
  const diff = diffCompiledRulesets(before, banned);

  it('share one entry, whose heading still counts every killer', () => {
    expect(diff.killers.length).toBeGreaterThan(20);
    expect(groupKillerDiffs(diff.killers)).toHaveLength(1);
    const said = words(render(createElement(RulesetDiffView, { diff, locale: 'en' })));
    expect(said).toContain(`${text('studio.changes.killers')} ( ${diff.killers.length} )`.replace(/\( (\d+) \)/, '($1)'));
    expect(said).toContain(text('studio.changes.sameFor', { count: diff.killers.length }));
  });

  it('are kept apart by any difference, but not by the order of entries', () => {
    const base = diff.killers[0]!;
    const with_ = (killerSlug: string, nowBanned: string[], more: Partial<KillerDiff> = {}): KillerDiff => ({ ...base, killerSlug, killerName: killerSlug, rules: { survivor_perks: { nowAllowed: [], nowBanned, nowOutOfPool: [] } }, ...more });
    const groups = groupKillerDiffs(
      [with_('a', ['bond', 'lithe']), with_('b', ['lithe', 'bond']), with_('c', ['bond']), with_('d', ['bond', 'lithe'], { groups: { added: ['s'], removed: [] } }), with_('e', ['bond', 'lithe'])],
      ['e'],
    );
    expect(groups.map(({ killers }) => killers)).toEqual([['a', 'b'], ['c'], ['d'], ['e']]);
  });

  it('can still be looked up one by one', () => {
    expect(searchDiff(diff, catalog.killers.the_nurse!.names.en!, 'en').killers.map(({ killerSlug }) => killerSlug)).toEqual(['the_nurse']);
  });
});

it('has every message of findings in each language', () => {
  const keys = Object.keys(en).filter((key) => key.startsWith('finding.'));
  expect(keys).toHaveLength(8);
  expect(keys.filter((key) => !(key in ja))).toEqual([]);
});
