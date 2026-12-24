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
import { killerMapRule, poolMapRule } from '../src/lib/mapRules.js';

vi.mock('../src/lib/context', () => ({ useApp: () => ({ gameLocale: 'en' }) }));

const files = createStarterWorkspace({ slug: 'memo' });
const compile = (workspace: BalancingFileMap, hotfix?: HotfixOverlay) => compileRuleset(workspace, { hotfix }).ruleset!;
const nurse = (workspace: BalancingFileMap, hotfix?: HotfixOverlay) => killerMapRule(compile(workspace, hotfix).killers.the_nurse!);
const [one, two] = ['coal_tower_1', 'dead_dawg_saloon'] as const;
const text = (key: string) => formatMessage('en', key);

describe('map rules for participants', () => {
  it('names the shorter side of a killer rule', () => {
    expect(nurse(files)).toEqual({ kind: 'all', slugs: [] });
    expect(nurse(mutateKillerSettings(files, 'the_nurse', { maps: [one] }))).toEqual({ kind: 'only', slugs: [one] });
    expect(nurse(mutateKillerSettings(files, 'the_nurse', { maps: { blacklist: [one] } }))).toEqual({ kind: 'except', slugs: [one] });
    expect(nurse(mutateKillerSettings(files, 'the_nurse', { maps: { whitelist: [] } }))).toEqual({ kind: 'only', slugs: [] });
    expect(nurse(files, { bannedMaps: [two] })).toEqual({ kind: 'except', slugs: [two] });
  });

  it('names what the pool lists', () => {
    expect(poolMapRule(compile(files).pool)).toBeUndefined();
    expect(poolMapRule(compile(mutatePoolCutoff(files, { maps: { whitelist: [one] } })).pool)).toEqual({ kind: 'only', slugs: [one] });
    expect(poolMapRule(compile(mutatePoolCutoff(files, { disabledMaps: [one] })).pool)).toEqual({ kind: 'except', slugs: [one] });
  });

  it('shows both on the rules page', () => {
    const ruleset = projectPublicRuleset(
      compile(mutateKillerSettings(mutatePoolCutoff(files, { maps: { blacklist: [one] } }), 'the_nurse', { maps: { blacklist: [two] } })),
    );
    const View = () => {
      const state = useExplorerState();
      return createElement(RulesetExplorerView, { state: { ...state, activeTab: 'killers', selectedKillerSlug: 'the_nurse' }, ruleset, changelog: [] });
    };
    const html = renderToStaticMarkup(createElement(I18nProvider, null, createElement(View)));
    for (const key of ['explorer.maps.except', 'explorer.pool.maps']) expect(html).toContain(text(key));
    for (const map of [one, two]) expect(html).toContain(entityName(getCatalog(), 'map', map));
    expect(html).not.toContain(text('explorer.killer.allMaps'));
  });
});
