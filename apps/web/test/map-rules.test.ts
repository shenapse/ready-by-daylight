import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { getCatalog } from '@rbd/catalog';
import {
  type BalancingFileMap,
  compileRuleset,
  createStarterWorkspace,
  entityName,
  type HotfixOverlay,
  mutateKillerSettings,
  mutatePoolCutoff,
  projectPublicRuleset,
} from '@rbd/core';
import { RulesetExplorerView, useExplorerState } from '../src/components/RulesetExplorerView.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import { killerMaps } from '../src/lib/mapRules.js';

vi.mock('../src/lib/context', () => ({ useApp: () => ({ gameLocale: 'en' }) }));

const files = createStarterWorkspace({ slug: 'memo' });
const compile = (workspace: BalancingFileMap, hotfix?: HotfixOverlay) => compileRuleset(workspace, { hotfix }).ruleset!;
const nurse = (workspace: BalancingFileMap, hotfix?: HotfixOverlay) => killerMaps(compile(workspace, hotfix).killers.the_nurse!);
const [one, two, three] = ['coal_tower_1', 'dead_dawg_saloon', 'mount_ormond_resort'] as const;
const all = Object.keys(getCatalog().maps);
const withMaps = (maps: Parameters<typeof mutateKillerSettings>[2]['maps'], base = files) => mutateKillerSettings(base, 'the_nurse', { maps });
const text = (key: string, values?: Record<string, string | number>) => formatMessage('en', key, values);
const name = (slug: string) => entityName(getCatalog(), 'map', slug);

/** The rules page of The Nurse, as participants get it. */
function page(workspace: BalancingFileMap, hotfix?: HotfixOverlay): string {
  const ruleset = projectPublicRuleset(compile(workspace, hotfix));
  const View = () => {
    const state = useExplorerState();
    return createElement(RulesetExplorerView, { state: { ...state, scope: { kind: 'killer', slug: 'the_nurse' } }, ruleset, changelog: [] });
  };
  return renderToStaticMarkup(createElement(I18nProvider, null, createElement(View)));
}
const chips = (html: string) => [...html.matchAll(/<li class="[^"]*emerald[^"]*">([^<]*)<\/li>/g)].map(([, label]) => label);

describe('killerMaps', () => {
  it('tells an unrestricted killer from one with a list', () => {
    expect(nurse(files)).toMatchObject({ unrestricted: true, hotfixed: [] });
    expect(nurse(withMaps([one]))).toEqual({ unrestricted: false, allowed: [one], hotfixed: [] });
    expect(nurse(withMaps({ whitelist: [] }))).toEqual({ unrestricted: false, allowed: [], hotfixed: [] });
    const blacklisted = nurse(withMaps({ blacklist: [one] }));
    expect(blacklisted.unrestricted).toBe(false);
    expect(blacklisted.allowed).toHaveLength(all.length - 1);
  });

  it('blames the hotfix only for maps the killer could otherwise play', () => {
    expect(nurse(files, { bannedMaps: [two] })).toMatchObject({ unrestricted: false, hotfixed: [two] });
    expect(nurse(withMaps([one, two]), { bannedMaps: [two, three] })).toEqual({ unrestricted: false, allowed: [one], hotfixed: [two] });
    expect(nurse(withMaps({ blacklist: [two] }), { bannedMaps: [two] }).hotfixed).toEqual([]);
    expect(nurse(mutatePoolCutoff(files, { disabledMaps: [two] }), { bannedMaps: [two] })).toMatchObject({ unrestricted: true, hotfixed: [] });
  });
});

describe('the maps on the page of a killer', () => {
  it('sums up an unrestricted killer in one button', () => {
    const html = page(files);
    expect(html).toContain(text('explorer.killer.allMaps', { count: all.length }));
    expect(html).toMatch(/<button[^>]*aria-expanded="false"[^>]*>All in-pool maps/);
    expect(chips(html)).toEqual([]);
  });

  it('names permitted maps only, and says nothing about the pool', () => {
    const html = page(withMaps([two, three], mutatePoolCutoff(files, { maps: { blacklist: [one] } })));
    expect(chips(html)).toEqual([two, three].map(name).sort());
    expect(html).not.toContain(name(one));
    expect(html).not.toMatch(/Map pool|except:/);
    expect(html).not.toContain('explorer.');
  });

  it('folds a long list', () => {
    const html = page(withMaps({ blacklist: [one] }));
    expect(chips(html)).toHaveLength(12);
    expect(html).toContain(text('explorer.maps.showAll', { count: all.length - 1 }));
    expect(chips(html)).not.toContain(name(one));
    expect(page(withMaps(all.slice(0, 12)))).not.toContain('Show all');
  });

  it('says when no map is left', () => {
    expect(page(withMaps({ whitelist: [] }))).toContain(text('explorer.maps.none'));
  });

  it('mentions a hotfix only when it affects this killer', () => {
    const notice = (slug: string) => text('explorer.maps.hotfix', { maps: name(slug) });
    expect(page(withMaps([one, two]), { bannedMaps: [two] })).toContain(notice(two));
    const taken = page(withMaps([two]), { bannedMaps: [two] });
    expect(taken).toContain(notice(two));
    expect(taken).toContain(text('explorer.maps.none'));
    for (const unaffected of [page(withMaps([one]), { bannedMaps: [two] }), page(withMaps([one, two]))]) {
      expect(unaffected).not.toContain(text('explorer.maps.hotfix', { maps: '' }));
    }
  });
});
