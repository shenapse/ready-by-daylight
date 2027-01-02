import { readdirSync, readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getCatalog, resolveEntityName } from '@rbd/catalog';
import {
  type BalancingFileMap,
  buildHealthReport,
  type CompareTarget,
  compileRuleset,
  diffCompiledRulesets,
  killerDelta,
  projectPublicRuleset,
  reviewPublication,
  RULE_CATEGORIES,
  validateBuild,
} from '@rbd/core';
import { PreviewContext, type PreviewContextValue, previewNavigation } from '../src/components/preview/context.js';
import { KillerLimits, Rulings } from '../src/components/preview/KillersTab.js';
import { createTestBuild } from '../src/components/preview/BuildTester.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import en from '../src/i18n/locales/en.json';
import ja from '../src/i18n/locales/ja.json';
import { summarizeImpact } from '../src/lib/changeImpact.js';
import type { ChangeScope } from '../src/lib/draftChanges.js';
import { compareBuildValidity } from '../src/lib/buildCheck.js';
import { createInitialBuild } from '../src/lib/buildState.js';
import { SAMPLE_EDIT, sampleFiles } from './sample-review.js';
import { type EntityStyle, parseEntityStyle, setPreviewDisplay } from '../src/lib/previewDisplay.js';
import {
  addCompareTarget,
  blockedGroups,
  changedCount,
  changedStatus,
  compareFromTarget,
  type CompareSelection,
  GENERAL_ONLY,
  indexChanges,
  entityPlace,
  inheritedBans,
  isExistingStack,
  KILLER_SECTIONS,
  liveHotfixes,
  LOOKUP_CATEGORIES,
  loadSameVersion,
  membershipMap,
  parsePreviewSearch,
  pickCompareBase,
  PLACE_GROUPS,
  placeOfChange,
  PREVIEW_TABS,
  type PreviewSearch,
  pruneCompareSelection,
  snapshotLabel,
  summarizeChanges,
  swapCompareBase,
} from '../src/lib/projectPreview.js';
import type { HistorySnapshot, ProjectComparison, ProjectDetail, ProjectPreviewResponse } from '../src/lib/types.js';
import { LoadedPreview, type LoadedPreviewProps } from '../src/pages/ProjectPreviewPage.js';

const { useApp } = vi.hoisted(() => ({ useApp: vi.fn() }));
vi.mock('../src/lib/context', () => ({ useApp }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: unknown }) => children ?? null,
  useNavigate: () => () => undefined,
  useParams: () => ({}),
  useRouter: () => null,
  useSearch: () => ({}),
}));

const compile = (files: BalancingFileMap) => {
  const { ruleset, diagnostics } = compileRuleset({ ...files });
  if (!ruleset) throw new Error(JSON.stringify(diagnostics));
  return { ruleset, diagnostics };
};
const files = sampleFiles;
const before = compile(files.before);
const after = compile(files.after);
const killer = (slug: string) => ({ kind: 'killer', killerSlug: slug }) as const;
const stack = (...groupSlugs: string[]) => ({ kind: 'groups', groupSlugs }) as const;
const groupSlugs = after.ruleset.groups.map(({ slug }) => slug);

const VERSION = '3f0c2b1a-1111-4222-8333-444455556666';

describe('the address of the preview', () => {
  it('keeps what it understands and drops the rest', () => {
    const search: PreviewSearch = {
      snapshot: 'source',
      base: 'published',
      mode: 'player',
      tab: 'equipment',
      killer: 'the_nurse',
      section: 'maps',
      group: 's-tier',
      generalSection: 'offerings',
      groupSection: 'exceptions',
      poolSection: 'addons',
      filter: 'offerings',
      category: 'maps',
      entity: 'dead_hard',
    };
    expect(parsePreviewSearch({ ...search, other: 1 })).toEqual(search);
    const dropped = parsePreviewSearch({ snapshot: 'x', base: 1, mode: 'author', tab: 'x', killer: '<b>', group: {}, category: 'x', entity: '' });
    expect(Object.values(dropped).every((value) => value === undefined)).toBe(true);
  });

  it('still finds the build check, which was a part of the killer\'s page', () => {
    expect(parsePreviewSearch({ tab: 'killers', killer: 'the_nurse', section: 'build' })).toMatchObject({ tab: 'build', killer: 'the_nurse', section: undefined });
    expect(parsePreviewSearch({ tab: 'groups', section: 'build' }).tab).toBe('groups');
  });

  it('has every place once in its menu, the overview above the groups', () => {
    const grouped = PLACE_GROUPS.flatMap(({ places }) => places);
    expect(['overview', ...grouped]).toEqual([...PREVIEW_TABS]);
  });

  it('counts an unsaved change in the place where it is made', () => {
    const place = (scope: ChangeScope) => placeOfChange({ scope });
    expect(place({ kind: 'general' })).toBe('general');
    expect(place({ kind: 'killer', killerSlug: 'the_nurse' })).toBe('killers');
    expect(place({ kind: 'group', groupSlug: 's-tier' })).toBe('groups');
    expect(place({ kind: 'pool' })).toBe('pool');
    // The version of the game data is set beside the pool.
    expect(place({ kind: 'project' })).toBe('pool');
  });

  it('opens places as new entries of the history, and changes a selection in place', () => {
    const moves: unknown[] = [];
    const compared: CompareTarget[] = [];
    const to = previewNavigation(
      (next, options) => {
        moves.push([next, options.replace]);
        // The editor scrolls by itself: the router would show the top of the site.
        expect(options.resetScroll).toBe(false);
      },
      (target) => compared.push(target),
    );
    to.tab('overview');
    to.tab('pool');
    to.killer('the_nurse');
    to.select({ section: 'maps' });
    to.open({ mode: 'player' });
    to.compareFrom(GENERAL_ONLY);
    expect(moves).toEqual([
      [{ tab: undefined }, false],
      [{ tab: 'pool' }, false],
      [{ tab: 'killers', killer: 'the_nurse' }, false],
      [{ section: 'maps' }, true],
      [{ mode: 'player' }, false],
      [{ tab: 'compare' }, false],
    ]);
    expect(compared).toEqual([GENERAL_ONLY]);
    const chosen: CompareSelection = { base: GENERAL_ONLY, targets: [{ kind: 'killer', killerSlug: 'the_nurse' }, { kind: 'killer', killerSlug: 'the_blight' }] };
    expect(compareFromTarget(chosen, { kind: 'killer', killerSlug: 'the_nurse' })).toEqual({
      base: { kind: 'killer', killerSlug: 'the_nurse' },
      targets: [{ kind: 'killer', killerSlug: 'the_blight' }],
    });
  });

  it('compares with the chosen version if there is one, else with the live one', () => {
    expect(pickCompareBase('baseline', ['baseline', 'published'])).toBe('baseline');
    expect(pickCompareBase('baseline', ['published', 'previous_good'])).toBe('published');
    expect(pickCompareBase(undefined, ['previous_good'])).toBe('previous_good');
    expect(pickCompareBase('baseline', [])).toBeNull();
    // The server knows whether a version is still in the history.
    expect(pickCompareBase(VERSION, ['published'])).toBe(VERSION);
  });

  it('names versions of the history by their ID', () => {
    expect(parsePreviewSearch({ snapshot: VERSION, base: VERSION })).toMatchObject({ snapshot: VERSION, base: VERSION });
    for (const wrong of ['x', `${VERSION}0`, VERSION.toUpperCase(), 12]) {
      expect(parsePreviewSearch({ snapshot: wrong, base: wrong })).toMatchObject({ snapshot: undefined, base: undefined });
    }
    const t = (key: string, params?: Record<string, string | number>) => formatMessage('en', key, params);
    expect(snapshotLabel(t, VERSION, [{ id: VERSION, revision: 7 }])).toBe('Revision 7');
    expect(snapshotLabel(t, VERSION, null)).toBe(t('workspace.history.version'));
    expect(snapshotLabel(t, 'baseline', null)).toBe(t('workspace.snapshot.baseline'));
  });
});

describe('loading the preview and its comparison', () => {
  const version = (id: string) => ({ snapshot: { id } });

  it('loads again when the files changed between the two requests', async () => {
    const versions = ['s42', 's43'];
    const loadPreview = vi.fn(async () => ({ preview: version(versions.shift()!) }));
    const result = await loadSameVersion(loadPreview, async () => ({ data: version('s43') }));
    expect(loadPreview).toHaveBeenCalledTimes(2);
    expect(result).toEqual({ loaded: { preview: version('s43') }, comparison: { data: version('s43') } });
  });

  it('gives up rather than show two versions as one', async () => {
    expect(await loadSameVersion(async () => ({ preview: version('s1') }), async () => ({ data: version('s2') }))).toBeNull();
  });

  it('accepts a preview without a comparison, and none at all', async () => {
    const failed = { data: null, error: 'x' };
    expect(await loadSameVersion(async () => ({ preview: version('s1') }), async () => failed)).toMatchObject({ comparison: failed });
    expect(await loadSameVersion(async () => ({ preview: null }), async () => null)).toEqual({ loaded: { preview: null }, comparison: null });
  });
});

describe('the membership map', () => {
  it('places every killer once, under exactly its groups', () => {
    const { ruleset } = after;
    const { patterns, unassigned, banned, outOfPool } = membershipMap(ruleset);
    const all = [...patterns.flatMap(({ killers }) => killers), ...unassigned, ...banned, ...outOfPool];
    expect([...all].sort()).toEqual(Object.keys(ruleset.killers).sort());
    for (const { groupSlugs: own, killers } of patterns) {
      for (const slug of killers) expect(ruleset.killers[slug]!.groupSlugs).toEqual(own);
      expect(isExistingStack(membershipMap(ruleset), own)).toBe(true);
    }
    expect(isExistingStack(membershipMap(ruleset), groupSlugs)).toBe(patterns.some(({ groupSlugs: own }) => own.length === groupSlugs.length));
  });
});

describe('the page of a killer', () => {
  it('has the bans of other files once each, apart from its own', () => {
    for (const shown of Object.values(after.ruleset.killers)) {
      for (const category of RULE_CATEGORIES) {
        const { banned, provenance } = shown.rules[category];
        const sources = inheritedBans(shown, category);
        const slugs = sources.flatMap((source) => source.slugs);
        expect(new Set(slugs).size).toBe(slugs.length);
        expect(sources.map(({ layer }) => layer)).not.toContain('killer');
        const own = banned.filter((slug) => provenance![slug]!.checks!.some(({ layer, outcome }) => layer === 'killer' && outcome === 'banned'));
        expect([...slugs, ...own].sort()).toEqual([...banned].sort());
      }
    }
  });

  it('is where a power add-on leads, while anything else is looked up', () => {
    const addon = Object.values(getCatalog().powerAddons)[0]!;
    expect(entityPlace('killer_power_addons', addon.slug)).toEqual({ tab: 'killers', killer: addon.killerSlug, section: 'killer' });
    expect(entityPlace('maps', 'coal_tower')).toEqual({ tab: 'equipment', category: 'maps', entity: 'coal_tower' });
  });
});

describe('how entries are shown', () => {
  beforeEach(() => {
    useApp.mockReturnValue({ gameLocale: 'en', showToast: nothing, auth: { authenticated: true } });
  });
  afterEach(() => setPreviewDisplay({ style: 'both', scale: 100 }));

  it('is with icons, names or both on every tab, at one size', () => {
    const perk = getCatalog().perks.dead_hard!;
    const shown = (style: EntityStyle) => {
      setPreviewDisplay({ style, scale: 150 });
      const html = page({ tab: 'equipment', category: 'survivor_perks' });
      const chip = html.slice(0, html.indexOf(perk.names.en!)).split('<button').at(-1)!;
      expect(html).toContain('--chip-scale:1.5');
      // The name is there in any case: an icon alone has it in its tooltip.
      return { icon: chip.includes('<img'), name: chip.includes('chip-name'), tooltip: chip.includes('sr-only') };
    };
    expect(shown('both')).toEqual({ icon: true, name: true, tooltip: false });
    expect(shown('names')).toEqual({ icon: false, name: true, tooltip: false });
    expect(shown('icons')).toEqual({ icon: true, name: false, tooltip: true });
    // Maps have no icon.
    expect(page({ tab: 'equipment', category: 'maps' })).toContain('chip-name');
  });

  it('falls back to both for anything else that is stored', () => {
    expect(['names', 'icons', 'x', null].map(parseEntityStyle)).toEqual(['names', 'icons', 'both', 'both']);
  });
});

describe('choosing what to compare', () => {
  const selection: CompareSelection = { base: GENERAL_ONLY, targets: [killer('the_nurse')] };

  it('adds up to three targets, each once', () => {
    expect(addCompareTarget(selection, killer('the_nurse')).targets).toHaveLength(1);
    expect(addCompareTarget(selection, stack()).targets).toHaveLength(1);
    let full = selection;
    for (const slug of ['the_blight', 'the_trapper', 'the_wraith']) full = addCompareTarget(full, killer(slug));
    expect(full.targets.map((target) => target.kind === 'killer' && target.killerSlug)).toEqual(['the_nurse', 'the_blight', 'the_trapper']);
  });

  it('swaps a target with the base', () => {
    expect(swapCompareBase(selection, 0)).toEqual({ base: killer('the_nurse'), targets: [GENERAL_ONLY] });
    expect(swapCompareBase(selection, 5)).toEqual(selection);
  });

  it('forgets what the ruleset no longer has, and keeps the same object otherwise', () => {
    const { ruleset } = after;
    expect(pruneCompareSelection(ruleset, { base: stack('gone'), targets: [stack(groupSlugs[0]!), killer('nobody')] })).toEqual({
      base: GENERAL_ONLY,
      targets: [stack(groupSlugs[0]!)],
    });
    const { base, targets } = pruneCompareSelection(ruleset, selection);
    expect(base).toBe(selection.base);
    expect(targets).toBe(selection.targets);
  });

  it('blocks groups that exclude a chosen one', () => {
    const [first, second] = groupSlugs as [string, string];
    const exclusive = { ...after.ruleset, exclusiveGroups: [[first, second]] };
    expect([...blockedGroups(exclusive, [first])]).toEqual([second]);
    expect(blockedGroups(exclusive, []).size).toBe(0);
    expect(pruneCompareSelection(exclusive, { base: GENERAL_ONLY, targets: [stack(first, second)] }).targets).toEqual([]);
  });
});

const diff = diffCompiledRulesets(before.ruleset, after.ruleset);
const review = reviewPublication(before.ruleset, after.ruleset, { diagnostics: after.diagnostics });

describe('changes since the reference', () => {
  it('are found by killer and entity', () => {
    const index = indexChanges(diff);
    const { allowedAgainst, allowedPerk, bannedPerk } = SAMPLE_EDIT;
    expect(changedStatus(index, allowedAgainst, 'survivor_perks', allowedPerk)).toBe('allowed');
    expect(changedStatus(index, allowedAgainst, 'survivor_perks', bannedPerk)).toBe('banned');
    expect(changedStatus(index, allowedAgainst, 'survivor_items', bannedPerk)).toBeUndefined();
    expect(indexChanges(null).size).toBe(0);
  });

  it('are summed up', () => {
    const summary = summarizeChanges(diff, review);
    expect(summary.killers).toBe(diff.killers.length);
    expect(summary.newlyAllowed).toBe(review.newlyAllowed.length);
    expect(summary.newlyProhibited).toBeGreaterThan(0);
  });

  it('tell whether a build stopped being legal', () => {
    const build = createInitialBuild('solo_survivor');
    if (!('survivor' in build)) throw new Error('unexpected build');
    const withPerk = (perk: string) => {
      const next = structuredClone(build);
      next.survivor.perks[0] = perk;
      return { ...next, againstKillerSlug: SAMPLE_EDIT.allowedAgainst };
    };
    const check = (perk: string) => {
      const loadout = withPerk(perk) as Parameters<typeof validateBuild>[0];
      return compareBuildValidity(loadout, validateBuild(loadout, after.ruleset, getCatalog()).violations, before.ruleset);
    };
    expect(check(SAMPLE_EDIT.bannedPerk)).toMatchObject({ newlyInvalid: true, newlyValid: false, added: [{ entitySlugs: [SAMPLE_EDIT.bannedPerk] }] });
    expect(check(SAMPLE_EDIT.allowedPerk)).toMatchObject({ newlyInvalid: false, newlyValid: true, added: [] });
  });
});

// --- Rendering -----------------------------------------------------------------

const snapshot = (revision: number, valid = true) => ({
  id: `s${revision}`,
  revision,
  valid,
  errorCount: valid ? 0 : 2,
  warningCount: 0,
  createdAt: 0,
  diagnostics: [],
});
const project = {
  id: 'p1',
  name: 'My league',
  owner: { kind: 'user' },
  source: snapshot(43, false),
  good: snapshot(42),
  previousGood: null,
  baseline: snapshot(1),
  sourceErrorCode: null,
  published: null,
  events: [],
  liveEvents: [],
} as unknown as ProjectDetail;
const preview = {
  snapshot: snapshot(42),
  isLatest: false,
  projection: projectPublicRuleset(after.ruleset, after.ruleset.visibility),
  ruleset: after.ruleset,
  diagnostics: after.diagnostics,
  sourceSnapshot: snapshot(43, false),
  sourceDiagnostics: [{ severity: 'error', code: 'unknown_slug', file: 'general.yaml', line: 7, message: 'No such perk' }],
  availableCompareBases: ['baseline'],
} as unknown as ProjectPreviewResponse;
const comparison = { snapshot: snapshot(42), diff, review, before: before.ruleset } as unknown as ProjectComparison;
const nothing = () => undefined;
const go = { tab: nothing, killer: nothing, group: nothing, entity: nothing, compareFrom: nothing, open: nothing, select: nothing };

const escape = (text: string) => text.replaceAll('&', '&amp;').replaceAll("'", '&#x27;');
const text = (key: string, params?: Record<string, string | number>) => escape(formatMessage('en', key, params));

function page(search: PreviewSearch, input: Partial<LoadedPreviewProps['input']> = {}, selection: CompareSelection = { base: GENERAL_ONLY, targets: [] }) {
  return renderToStaticMarkup(
    createElement(
      I18nProvider,
      null,
      createElement(LoadedPreview, {
        input: { project, preview, search, base: 'baseline', comparison, comparisonError: null, gameLocale: 'en', go, ...input },
        loading: false,
        onRefresh: nothing,
        selection,
        onSelection: nothing,
        build: createTestBuild(),
        onBuild: nothing,
      }),
    ),
  );
}

describe('the preview page', () => {
  beforeEach(() => {
    useApp.mockReturnValue({ gameLocale: 'en', showToast: nothing, auth: { authenticated: true } });
  });
  const name = (slug: string) => escape(resolveEntityName(getCatalog().killers[slug]!, 'en'));

  it.each(PREVIEW_TABS)('renders the %s tab under the same header', (tab) => {
    const html = page({ tab });
    expect(html).toContain('My league');
    expect(html).toContain(`${text('workspace.snapshot.good')} #42`);
    expect(html).toContain(text('studio.source.badge', { revision: 43 }));
    const { matchups } = summarizeImpact(diff, before.ruleset, after.ruleset);
    expect(html).toContain(text('studio.badge.changes', { count: matchups.length }));
    for (const id of PREVIEW_TABS) expect(html).toContain(text(`studio.place.${id}`));
    expect(html).not.toMatch(/studio\.[a-z]/);
  });

  it('enables only the references that exist', () => {
    const html = page({ tab: 'changes' });
    expect(html).toMatch(/<option value="published" disabled="">/);
    expect(html).toMatch(/<option value="baseline" selected="">/);
  });

  it('offers the versions of the history as a reference', () => {
    const history = [{ id: VERSION, revision: 7, createdAt: 0 }, { ...snapshot(42), id: 's42' }] as unknown as HistorySnapshot[];
    const closed = page({ tab: 'changes' }, { history });
    expect(closed).toContain(`<option value="history">${text('workspace.history.choose')}</option>`);
    expect(closed).not.toContain(VERSION);
    const html = page({ tab: 'changes', base: VERSION }, { history, base: VERSION });
    expect(html).toContain('<option value="history" selected="">');
    expect(html).toContain(`<option value="${VERSION}" selected="">Revision 7`);
    // Not the one on display.
    expect(html).not.toContain('<option value="s42"');
    expect(html).toContain(text('studio.changes.against', { base: 'Revision 7' }));
    expect(page({ tab: 'changes' })).toContain('<option value="history" disabled="">');
  });

  it('starts with the errors of the newest files', () => {
    const html = page({});
    expect(html).toContain(text('studio.source.invalid', { newest: 43, count: 2, shown: 42 }));
    expect(page({ tab: 'health' })).toContain('No such perk');
    const latest = { ...preview, isLatest: true, sourceSnapshot: null, sourceDiagnostics: [] };
    expect(page({}, { preview: latest })).not.toContain(text('workspace.sourceInvalid'));
  });

  it('compares targets, marks hypothetical stacks and names what it leaves out', () => {
    const { exclusiveGroups: _, ...ruleset } = after.ruleset;
    const existing = membershipMap(ruleset);
    const pair = groupSlugs.flatMap((a, i) => groupSlugs.slice(i + 1).map((b) => [a, b])).find((slugs) => !isExistingStack(existing, slugs));
    const html = page({ tab: 'compare' }, { preview: { ...preview, ruleset } }, { base: GENERAL_ONLY, targets: [killer('the_nurse'), stack(...pair!)] });
    expect(html).toContain(text('studio.compare.leftOut'));
    expect(html).toContain(text('studio.compare.stackNote'));
    expect(html).toContain(name('the_nurse'));
    expect(html).toContain(text('studio.compare.hypothetical'));
    expect(page({ tab: 'compare' }, {}, { base: killer('the_nurse'), targets: [killer('the_blight')] })).not.toContain(text('studio.compare.stackNote'));
  });

  it('explains a killer and an entity, with what changed', () => {
    const { allowedAgainst, allowedPerk } = SAMPLE_EDIT;
    const ofKiller = page({ tab: 'killers', killer: allowedAgainst, section: 'survivor' });
    expect(ofKiller).toContain(name(allowedAgainst));
    expect(ofKiller).toContain(text('studio.killers.changed', { count: changedCount(indexChanges(diff), allowedAgainst, 'survivor_perks') }));
    // The reasons are a long list, which is there only once it was opened.
    expect(ofKiller).not.toContain(text('studio.changed.allowed'));
    const { ruleset } = after;
    const value = { ruleset, comparison, changes: indexChanges(diff), editing: null, gameLocale: 'en', nameOf: (_: unknown, slug: string) => slug, killerName: String, groupName: String } as unknown as PreviewContextValue;
    const rulings = createElement(Rulings, { killer: ruleset.killers[allowedAgainst]!, category: 'survivor_perks', delta: killerDelta(ruleset, allowedAgainst) });
    const reasons = renderToStaticMarkup(createElement(I18nProvider, null, createElement(PreviewContext.Provider, { value }, rulings)));
    expect(reasons).toContain(text('studio.changed.allowed'));
    expect(reasons).toContain(text('studio.killers.own'));
    const ofPerk = page({ tab: 'equipment', category: 'survivor_perks', entity: allowedPerk });
    expect(ofPerk).toContain(text('studio.changed.allowed'));
    expect(ofPerk).toContain(text('studio.equipment.combos'));
    for (const section of KILLER_SECTIONS) expect(page({ tab: 'killers', section })).not.toMatch(/studio\.[a-z]/);
    for (const category of LOOKUP_CATEGORIES) expect(page({ tab: 'equipment', category })).not.toMatch(/studio\.[a-z]/);
  });

  it('lists the team limits of a killer, lifted ones included', () => {
    const shown = after.ruleset.killers.the_nurse!;
    const old = structuredClone(after.ruleset);
    old.killers.the_nurse!.teamConstraints.itemTypeCaps = { ...shown.teamConstraints.itemTypeCaps, key: 1 };
    const constraints = { ...shown.teamConstraints, itemTypeCaps: { ...shown.teamConstraints.itemTypeCaps } };
    delete constraints.itemTypeCaps.key;
    const now = { ...after.ruleset, killers: { ...after.ruleset.killers, the_nurse: { ...shown, teamConstraints: constraints } } };
    const value = { comparison: { ...comparison, diff: diffCompiledRulesets(old, now) }, nameOf: (_: unknown, slug: string) => slug } as unknown as PreviewContextValue;
    const html = renderToStaticMarkup(
      createElement(I18nProvider, null, createElement(PreviewContext.Provider, { value }, createElement(KillerLimits, { killer: now.killers.the_nurse! }))),
    );
    expect(html).toContain(text('review.limit.item_type_cap', { name: text('explorer.itemType.key') }));
    expect(html).toContain(text('studio.limitChanged', { before: 1 }));
  });

  it('keeps the changes in the files apart from their effect', () => {
    const html = page({ tab: 'changes' });
    expect(html).toContain(text('studio.changes.authoredNote'));
    expect(html).toContain(text('studio.changes.effectiveNote'));
    expect(html).toContain(text('studio.impact.newlyBanned'));
    expect(page({ tab: 'changes' }, { base: null, comparison: null })).toContain(text('workspace.compare.none'));
  });

  it('names where the author is, and marks what needs attention in the menu', () => {
    const html = page({ tab: 'killers', killer: 'the_nurse', section: 'survivor' });
    expect(html).toContain('aria-current="page"');
    // The place, the killer and the part of its page: once in the header, once on the button that opens the menu.
    const trail = [text('studio.place.killers'), name('the_nurse'), text('studio.section.survivor')].map((part) => `>${part}</span>`);
    for (const part of trail) expect(html.split(part).length).toBeGreaterThan(2);
    const { matchups } = summarizeImpact(diff, before.ruleset, after.ruleset);
    expect(html).toContain(`<span aria-hidden="true">${matchups.length}</span>`);
    // Not editing, the places show the rules as they are written.
    expect(html).toContain(text('studio.placeGroup.view'));
    expect(html).not.toContain(text('studio.placeGroup.edit'));
    expect(page({ tab: 'general' })).not.toContain(text('studio.edit.generalHeading'));
    expect(page({ tab: 'pool' })).toContain(text('manage.pool.cutoffTitle'));
    expect(page({})).toContain(text('studio.overview.readOnly'));
    expect(page({}, { editBlocker: 'github' })).not.toContain(text('studio.overview.readOnly'));
  });

  it('checks a build against the killer that the other places have open', () => {
    const html = page({ tab: 'build', killer: 'the_nurse' });
    expect(html).toContain(text('studio.build.noteBase', { killer: name('the_nurse'), base: text('workspace.snapshot.baseline') }));
    expect(page({ tab: 'killers', killer: 'the_nurse' })).toContain(text('studio.killers.openBuild'));
  });

  it('says that a live hotfix is not part of the preview', () => {
    const hotfix = { bannedSurvivorPerks: ['dead_hard'], reason: 'Broken perk' };
    const published = { ...project, published: { version: { hotfix } } } as unknown as ProjectDetail;
    const event = (effectiveStatus: string) => ({ ...project, events: [{ effectiveStatus, hotfix }] }) as unknown as ProjectDetail;
    expect(liveHotfixes(project)).toEqual([]);
    expect(liveHotfixes(event('active'))).toEqual([hotfix]);
    expect(liveHotfixes(event('archived'))).toEqual([]);

    const note = text('studio.hotfix.note');
    expect(page({})).not.toContain(note);
    const author = page({}, { project: published, base: 'published' });
    expect(author).toContain(note);
    expect(author).toContain('Broken perk');
    expect(page({ mode: 'player' }, { project: published, base: 'published' })).toContain(note);
  });

  it('lists edits of the assignment, the maps, the killer and the pool', () => {
    const base = { ...files.after };
    const killerFile = Object.keys(base).find((path) => path.startsWith('killers/'))!;
    const owner = killerFile.slice('killers/'.length, -'.yaml'.length);
    const edited = compile({ ...base, [killerFile]: `disabled: true\n${base[killerFile]!.replace(/^disabled:.*\n/m, '')}`, 'pool.yaml': 'disabled_items: [toolbox]\n' });
    // Before, one killer was not in its group yet.
    const [joined] = after.ruleset.groups[0]!.killerSlugs;
    const old = compile({ ...base, 'groups/assignment.yaml': base['groups/assignment.yaml']!.replace(new RegExp(`^\\s*- ${joined}\\b.*\\n`, 'm'), '') }).ruleset;
    expect(old.groups[0]!.killerSlugs).not.toContain(joined);
    const html = page(
      { tab: 'changes' },
      { preview: { ...preview, ruleset: edited.ruleset }, comparison: { ...comparison, before: old } },
    );
    expect(html).toContain(text('studio.rule.killerDisabled'));
    expect(html).toContain(name(owner));
    expect(html).toContain(text('studio.rule.pool', { category: text('manage.poolCategory.items') }));
    expect(html).toContain(text('studio.pool.removed'));
    expect(html).toContain(text('studio.assignment.added'));
    // The exceptions for the group make the matchup looser.
    expect(html).toContain(text('studio.impact.loosened'));
    expect(html).not.toMatch(/studio\.[a-z]/);
  });

  it('shows players nothing the published page would hide', () => {
    const [group] = after.ruleset.groups;
    const secret = {
      ...after.ruleset,
      groups: after.ruleset.groups.map((other) => (other === group ? { ...other, name: 'Secret circle' } : other)),
    };
    const projection = projectPublicRuleset(secret, { ...secret.visibility, showGroups: false });
    const input = { preview: { ...preview, ruleset: secret, projection } };
    expect(page({ tab: 'groups' }, input)).toContain('Secret circle');
    const html = page({ mode: 'player', killer: group!.killerSlugs[0] }, input);
    expect(html).not.toContain('Secret circle');
    expect(html).not.toContain(text('studio.place.health'));
    expect(html).toContain(text('studio.player.note'));
    expect(html).toContain(text('explorer.scope.label'));
  });
});

describe('translations of the preview', () => {
  it('exist for everything the page asks for', () => {
    const folder = new URL('../src/components/preview/', import.meta.url);
    const sources = [
      ...readdirSync(folder, { recursive: true, encoding: 'utf8' })
        .filter((file) => file.endsWith('.tsx'))
        .map((file) => new URL(file, folder)),
      new URL('../src/pages/ProjectPreviewPage.tsx', import.meta.url),
    ].map((url) => readFileSync(url, 'utf8'));
    const keys = new Set(sources.flatMap((source) => [...source.matchAll(/'((?:studio|workspace|review|manage|explorer|crafter|preview|common|diff)\.[\w.]+)'/g)].map((match) => match[1]!)));
    expect(keys.size).toBeGreaterThan(100);
    expect([...keys].filter((key) => !(key in en) || !(key in ja))).toEqual([]);
  });

  it('cover every kind of finding', () => {
    const types = readFileSync(new URL('../../../packages/core/src/types.ts', import.meta.url), 'utf8');
    const union = /export type DiagnosticCode =([^;]+);/.exec(types)![1]!;
    const codes = [...union.matchAll(/'(\w+)'/g)].map((match) => match[1]!);
    expect(codes.length).toBeGreaterThan(20);
    const notices = ['killer_without_rules', 'no_maps_allowed', 'category_empty', ...buildHealthReport(after.ruleset, []).entries.map(({ code }) => code)];
    expect([...codes, ...notices].filter((code) => !(`studio.code.${code}` in en))).toEqual([]);
  });
});
