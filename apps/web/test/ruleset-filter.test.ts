import { describe, expect, it } from 'vitest';
import {
  countRulesetsByStatus,
  filterPublicRulesets,
  orderPublicOrgs,
  parseRulesetParam,
} from '../src/lib/rulesetFilter';
import type { PublicRulesetListItem } from '../src/lib/types';

function makeRuleset(overrides: Partial<PublicRulesetListItem> = {}): PublicRulesetListItem {
  return {
    id: 'rs-1',
    slug: 'season-1',
    name: { en: 'Season 1', ja: 'シーズン1' },
    description: { en: 'Standard competitive rules', ja: '標準競技ルール' },
    isListed: true,
    allowDataDownload: false,
    visibility: {
      showGeneralRules: true,
      showGroups: true,
      showKillerOverrides: true,
      allowDataDownload: false,
    },
    lifecycleMode: 'permanent',
    endsAt: null,
    archivedAt: null,
    effectiveStatus: 'active',
    createdAt: 1000,
    updatedAt: 2000,
    latestVersionTag: 'v1.0.0',
    org: {
      slug: 'alpha-league',
      name: 'Alpha League',
      avatarUrl: null,
    },
    ...overrides,
  };
}

describe('rulesetFilter', () => {
  const sample: PublicRulesetListItem[] = [
    makeRuleset({
      id: '1',
      slug: 'standard',
      name: { en: 'Standard Rules', ja: 'スタンダード' },
      org: { slug: 'alpha', name: 'Alpha League', avatarUrl: null },
      effectiveStatus: 'active',
    }),
    makeRuleset({
      id: '2',
      slug: 'winter-cup',
      name: { en: 'Winter Cup', ja: 'ウィンターカップ' },
      org: { slug: 'alpha', name: 'Alpha League', avatarUrl: null },
      lifecycleMode: 'event',
      effectiveStatus: 'archived',
    }),
    makeRuleset({
      id: '3',
      slug: 'jp-open',
      name: { en: 'JP Open', ja: '日本オープン' },
      org: { slug: 'beta', name: 'Beta Cup', avatarUrl: null },
      effectiveStatus: 'active',
    }),
  ];

  it('filters by effective status and verified organization', () => {
    const activeAll = filterPublicRulesets(sample, {
      status: 'active',
      orgSlug: '',
      query: '',
      locale: 'en',
    });
    expect(activeAll.map((r) => r.slug)).toEqual(['standard', 'jp-open']);

    const archivedAll = filterPublicRulesets(sample, {
      status: 'archived',
      orgSlug: '',
      query: '',
      locale: 'en',
    });
    expect(archivedAll.map((r) => r.slug)).toEqual(['winter-cup']);

    const activeBeta = filterPublicRulesets(sample, {
      status: 'active',
      orgSlug: 'beta',
      query: '',
      locale: 'en',
    });
    expect(activeBeta.map((r) => r.slug)).toEqual(['jp-open']);
  });

  it('filters by localized keyword query across name, org, and slug', () => {
    const jaMatch = filterPublicRulesets(sample, {
      status: 'active',
      orgSlug: '',
      query: '日本',
      locale: 'ja',
    });
    expect(jaMatch.map((r) => r.slug)).toEqual(['jp-open']);

    const orgMatch = filterPublicRulesets(sample, {
      status: 'archived',
      orgSlug: '',
      query: 'alpha',
      locale: 'en',
    });
    expect(orgMatch.map((r) => r.slug)).toEqual(['winter-cup']);
  });

  it('counts active and archived rulesets globally and per organization', () => {
    expect(countRulesetsByStatus(sample)).toEqual({ active: 2, archived: 1 });
    expect(countRulesetsByStatus(sample, 'alpha')).toEqual({ active: 1, archived: 1 });
    expect(countRulesetsByStatus(sample, 'beta')).toEqual({ active: 1, archived: 0 });
  });

  it('parses ?ruleset=org/slug query parameter safely', () => {
    expect(parseRulesetParam('alpha/standard')).toEqual({
      orgSlug: 'alpha',
      rulesetSlug: 'standard',
    });
    expect(parseRulesetParam('invalid')).toBeNull();
    expect(parseRulesetParam('a/b/c')).toBeNull();
    expect(parseRulesetParam('')).toBeNull();
    expect(parseRulesetParam(undefined)).toBeNull();
  });

  it('puts organizations with only archived rulesets last and keeps the order otherwise', () => {
    const org = (slug: string, activeCount: number) => ({ slug, name: slug, avatarUrl: null, activeCount, archivedCount: 1 });
    expect(orderPublicOrgs([org('a', 0), org('b', 2), org('c', 0), org('d', 1)]).map(({ slug }) => slug)).toEqual([
      'b',
      'd',
      'a',
      'c',
    ]);
  });
});
