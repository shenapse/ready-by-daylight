import { createElement, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { type AnyRuleset, compileRuleset, createStarterWorkspace, diffCompiledRulesets, mutateKillerSettings, projectPublicRuleset } from '@rbd/core';
import type { GroupDeltaSummary } from '../src/components/GroupDeltaSummary.js';
import { RulesetDiffView } from '../src/components/RulesetDiffView.js';
import { type ExplorerStart, RulesetExplorerView, useExplorerState } from '../src/components/RulesetExplorerView.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import { type DeltaItem, summarizeDelta } from '../src/lib/groupDelta.js';
import { loadChangesOnly, saveChangesOnly } from '../src/lib/ruleViews.js';

vi.mock('../src/lib/context', () => ({ useApp: () => ({ gameLocale: 'en' }) }));
const summary = vi.hoisted(() => ({ open: undefined as ((item: DeltaItem) => void) | undefined }));
vi.mock('../src/components/GroupDeltaSummary', async (original) => {
  const real = await original<{ GroupDeltaSummary: typeof GroupDeltaSummary }>();
  return {
    GroupDeltaSummary: (props: Parameters<typeof GroupDeltaSummary>[0]) => {
      summary.open = props.onOpen;
      return real.GroupDeltaSummary(props);
    },
  };
});

const text = (key: string, values?: Record<string, string | number>) => formatMessage('en', key, values);
const render = (element: ReactElement) => renderToStaticMarkup(createElement(I18nProvider, null, element));
const COLOR = '#123456';
const { 'manifest.yaml': manifest } = createStarterWorkspace({ slug: 'tiers' });
const files = {
  'manifest.yaml': manifest!,
  'groups/assignment.yaml': `groups:
  - { slug: strict, name: Strict, color: "${COLOR}" }
  - { slug: loose, name: Loose }
  - { slug: same, name: Same }
assignments: { strict: [the_nurse], loose: [the_trapper], same: [the_wraith] }
`,
  'general.yaml': `survivor:
  perks:
    blacklist: [adrenaline, { slug: dead_hard, except: [{ group: loose }] }]
  combo_perks_ban: [{ perks: [lithe, sprint_burst], except: [{ group: loose }] }, [bond, kindred]]
team_constraints: { max_perk_repetition: 3, perk_repetition_overrides: { bond: { limit: 1, except: [{ group: loose, limit: 3 }] } } }
`,
  'groups/strict.yaml': `survivor:
  perks: { blacklist: [adrenaline, windows_of_opportunity], require: [kindred] }
  team_combo_perks_ban: [[alert, bond]]
killer: { perks: { blacklist: [corrupt_intervention] } }
team_constraints: { max_perk_repetition: 2, item_type_caps: { med_kit: 0 } }
`,
  'groups/same.yaml': 'survivor: { perks: { blacklist: [adrenaline] } }\n',
};
const compiled = compileRuleset(files).ruleset!;
const open = projectPublicRuleset(compiled, { showGeneralRules: true, showGroups: true });

function group(slug: string, start: ExplorerStart = {}, ruleset: AnyRuleset = open, spies: Partial<ReturnType<typeof useExplorerState>> = {}): string {
  const View = () => {
    const state = useExplorerState({ scope: { kind: 'group', slug }, ruleView: 'survivor', changesOnly: false, ...start });
    return createElement(RulesetExplorerView, { state: { ...state, entityView: 'detailed', ...spies }, ruleset, changelog: [] });
  };
  return render(createElement(View));
}
/** The names on the rule lists, without the combinations. */
const names = (html: string) => [...html.matchAll(/<div class="rule-name[^>]*>([^<]*)<\/div>/g)].map(([, name]) => name);
const FILTER = text('explorer.diff.filter.label');

afterEach(() => vi.unstubAllGlobals());

describe('summarizeDelta', () => {
  it('has a row per side with changes, and one for everything else', () => {
    const rows = summarizeDelta(open.groupEffects!.strict!.delta);
    expect(rows.map(({ key }) => key)).toEqual(['killer', 'survivor', 'other']);
    expect(rows[0]!.items).toEqual([{ kind: 'banned', count: 1, view: 'killer', mode: 'banned' }]);
    expect(rows[2]!.items.map(({ kind, count }) => [kind, count])).toEqual([['combos', 1], ['limits', 2], ['required', 1]]);
    expect(summarizeDelta(open.groupEffects!.loose!.delta).flatMap(({ items }) => items.map(({ kind, mode }) => [kind, mode]))).toEqual([
      ['allowed', 'allowed'],
      ['combosLifted', 'allowed'],
      ['limits', undefined],
    ]);
    expect(summarizeDelta(open.groupEffects!.same!.delta)).toEqual([]);
  });
});

describe('the rules of a group', () => {
  it('are its effective rules, changes first and marked in its color', () => {
    const html = group('strict');
    for (const label of ['+1 banned', 'Combos: 1', 'Limits: 2', 'Required: 1', FILTER]) expect(html).toContain(label);
    expect(html).toContain(text('explorer.diff.disclaimer', { group: 'Strict' }).replace("'", '&#x27;'));
    expect(names(html).slice(0, 3)).toEqual(['Kindred', 'Windows of Opportunity', 'Adrenaline']);
    expect(html).toContain(`color-mix(in srgb, ${COLOR} 25%, transparent)`);
    expect(html).toContain('General: 3 → Strict: 2');
    expect(html).toContain('General: No limit → Strict: 0');
    expect(html).toContain('General: Not required → Strict: 1');
    expect(html).not.toContain(text('explorer.group.delta'));
  });

  it('can be narrowed down to the changes', () => {
    const html = group('strict', { changesOnly: true });
    expect(names(html)).not.toContain('Adrenaline');
    expect(names(html).slice(0, 2)).toEqual(['Kindred', 'Windows of Opportunity']);
    const { survivor_perks, survivor_items, survivor_item_addons } = open.groupEffects!.strict!.delta.rules;
    const count = survivor_perks!.banned.length + survivor_items!.banned.length + (survivor_item_addons?.banned.length ?? 0);
    expect(html).toContain(`>${text('explorer.killer.bannedCount', { count })}<`);
    expect(html).toContain(text('explorer.rules.survivorTeamCombos'));
    expect(html).not.toContain(text('explorer.rules.survivorCombos'));
    expect(group('strict', { changesOnly: true, ruleView: 'offerings' })).toContain(text('explorer.diff.viewUnchanged', { group: 'Strict' }));
  });

  it('put a dot on icons, and say on hover what changed', () => {
    const html = group('strict', {}, open, { entityView: 'icons' });
    expect(html).toMatch(new RegExp(`data-change="banned"[^>]*background-color:${COLOR}`));
    expect(html).toContain(text('explorer.diff.bannedHere', { group: 'Strict' }));
  });

  it('show what is allowed again', () => {
    const html = group('loose', { showListMode: 'allowed', changesOnly: true });
    expect(names(html)).toEqual(['Dead Hard']);
    expect(html).toContain('lucide-undo');
    expect(html).toContain(`title="${text('explorer.diff.allowedHere', { group: 'Loose' })}"`);
    expect(html).toContain(text('explorer.diff.liftedCombos'));
    expect(html).toContain('Sprint Burst');
    expect(html).not.toContain('Kindred');
    // Bond has no limit of its own any more, which is the change.
    expect(html).toContain('General: 1 → Loose: 3');
    expect(names(group('loose', { showListMode: 'allowed' }))[0]).toBe('Dead Hard');
  });

  it('say so when they are the General rules, and still list them', () => {
    const html = group('same', { changesOnly: true });
    expect(html).toContain(text('explorer.diff.same', { group: 'Same' }));
    expect(html).not.toContain(FILTER);
    expect(names(html)).toEqual(expect.arrayContaining(['Adrenaline', 'Dead Hard']));
  });

  it('lead from a search to matches that are no change', () => {
    const hidden = text('explorer.diff.showUnchanged', { count: 1 });
    const html = group('strict', { changesOnly: true, ruleQuery: 'adrenaline' });
    expect(html).toContain(hidden);
    expect(html).toContain(formatMessage('en', 'explorer.diff.noMatch', { query: 'adrenaline' }));
    expect(group('strict', { ruleQuery: 'adrenaline' })).not.toContain(hidden);
    expect(group('strict', { changesOnly: true, ruleQuery: 'windows of' })).not.toContain(hidden);
    // It is in the other list, among the unchanged.
    expect(group('strict', { changesOnly: true, showListMode: 'allowed', ruleQuery: 'adrenaline' })).toContain(hidden);
  });

  it('open from the summary with side, list and filter in one step', () => {
    const spies = { setRuleView: vi.fn(), setShowListMode: vi.fn(), setChangesOnly: vi.fn(), setRuleQuery: vi.fn() };
    group('strict', { ruleQuery: 'x' }, open, spies);
    summary.open!({ kind: 'banned', count: 1, view: 'killer', mode: 'banned' });
    expect(spies.setRuleView).toHaveBeenCalledWith('killer');
    expect(spies.setShowListMode).toHaveBeenCalledWith('banned');
    expect(spies.setChangesOnly).toHaveBeenCalledWith(true);
    expect(spies.setRuleQuery).toHaveBeenCalledWith('');
  });

  it('are only what the group sets while the General rules are hidden, and in older projections', () => {
    const hidden = projectPublicRuleset(compiled, { showGeneralRules: false, showGroups: true });
    const { groupEffects: _, ...older } = open;
    for (const ruleset of [hidden, older]) {
      const html = group('strict', {}, ruleset);
      expect(html).toContain(text('explorer.group.delta'));
      expect(html).toContain('Windows of Opportunity');
      expect(html).not.toContain(text('explorer.diff.title'));
      expect(html).not.toContain('Dead Hard');
    }
  });

  it('remember the filter, which starts with all rules', () => {
    const stored = new Map<string, string>();
    vi.stubGlobal('window', { localStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) } });
    expect(loadChangesOnly()).toBe(false);
    saveChangesOnly(true);
    expect(loadChangesOnly()).toBe(true);
    saveChangesOnly(false);
    expect(loadChangesOnly()).toBe(false);
  });
});

describe('the Anti-Facecamp Meter', () => {
  const permitted = compileRuleset(mutateKillerSettings(files, 'the_nurse', { antiFacecampPermitted: true })).ruleset!;
  const nurse = (ruleset: AnyRuleset) => group('', { scope: { kind: 'killer', slug: 'the_nurse' } }, ruleset);

  it('is short on the page and spelled out for those who ask', () => {
    for (const [ruleset, state, tone] of [[permitted, 'ON', 'emerald'], [compiled, 'OFF', 'slate']] as const) {
      const badge = /<span role="img"[^>]*>AFC [^<]*<\/span>/.exec(nurse(ruleset))![0];
      expect(badge).toContain(`>AFC ${state}<`);
      expect(badge).toContain(`title="Anti-Facecamp Meter: ${state}"`);
      expect(badge).toContain(`aria-label="Anti-Facecamp Meter: ${state}"`);
      expect(badge).toContain(`text-${tone}-`);
    }
    expect(nurse(compiled)).toContain(text('explorer.killer.permitted'));
    expect(formatMessage('ja', 'explorer.killer.antiFacecamp')).toBe('AFC');
  });

  it('reads the same in a comparison', () => {
    const html = render(createElement(RulesetDiffView, { diff: diffCompiledRulesets(compiled, permitted), locale: 'en' }));
    expect(html).toContain('>AFC OFF → ON<');
    expect(html).toContain('title="Anti-Facecamp Meter: OFF → ON"');
  });
});
