import { createElement, type FunctionComponent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getCatalog } from '@rbd/catalog';
import {
  type BalancingFileMap,
  type HealthEntry,
  type HealthItem,
  mutateEntityRule,
  mutateKillerSettings,
  mutateRuleException,
  RULE_CATEGORIES,
  type RuleCategory,
} from '@rbd/core';
import { type PreviewInput, PreviewContext, usePreviewModel } from '../src/components/preview/context.js';
import { ChangeList, ChangesDialog, Unsaved } from '../src/components/preview/edit/DraftChanges.js';
import { ReviewLink } from '../src/components/preview/edit/DraftNotice.js';
import { createPendingInputs } from '../src/components/preview/edit/pending.js';
import { GroupsTab } from '../src/components/preview/GroupsTab.js';
import { HealthTab } from '../src/components/preview/HealthTab.js';
import { KillersTab } from '../src/components/preview/KillersTab.js';
import { createViewMemory, type ViewMemory, ViewMemoryContext } from '../src/components/preview/memory.js';
import { OverviewTab } from '../src/components/preview/OverviewTab.js';
import { PlaceButton, PlaceSidebar, PlaceTrail } from '../src/components/preview/PlaceNav.js';
import { PoolTab } from '../src/components/preview/PoolTab.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import { type ChangeScope, type ChangeSubject, type ChangeValue, type DraftChange, draftChanges, reasonsIn } from '../src/lib/draftChanges.js';
import { applyEdit, compileDraft, draftComparison, draftFiles } from '../src/lib/projectDraft.js';
import { authorPlace, changeTarget, comboCardId, healthTarget, leadsNowhere, noticeKillerTarget, type PreviewSearch } from '../src/lib/projectPreview.js';
import { foldKey } from '../src/lib/reveal.js';
import { sampleTrial, TRIAL_PROJECT, trialPreview } from '../src/lib/trial.js';

const { useApp } = vi.hoisted(() => ({ useApp: vi.fn() }));
vi.mock('../src/lib/context', () => ({ useApp }));
vi.mock('@tanstack/react-router', () => ({ Link: ({ children }: { children?: unknown }) => children ?? null, useRouter: () => null }));

const nothing = () => undefined;
const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll("'", '&#x27;').replaceAll('"', '&quot;');
const text = (key: string, params?: Record<string, string | number>) => escape(formatMessage('en', key, params));

beforeEach(() => {
  useApp.mockReturnValue({ gameLocale: 'en', showToast: nothing, auth: { authenticated: false }, human: { backendAvailable: true } });
});

const { draft: sample } = await sampleTrial('My League');
const ruleset = compileDraft(TRIAL_PROJECT, draftFiles(sample)).ruleset!;
const NURSE = { kind: 'killer', killerSlug: 'the_nurse' } as const;
const TIER = { kind: 'group', groupSlug: 'tier-5' } as const;
const GENERAL = { kind: 'general' } as const;
const POOL = { kind: 'pool' } as const;

type Mutation = (files: BalancingFileMap) => BalancingFileMap;
interface Options {
  mutate?: Mutation;
  editing?: boolean;
  trial?: boolean;
  compared?: boolean;
  change?: (input: PreviewInput) => PreviewInput;
  memory?: ViewMemory;
}

/** One component inside the editor, after an edit of the sample. */
function show<P extends object>(Component: FunctionComponent<P>, props: P, search: PreviewSearch, { mutate, editing = true, trial = false, compared = false, change = (input) => input, memory = createViewMemory() }: Options = {}): string {
  const draft = mutate ? applyEdit(sample, { label: 'edit', mutate }) : sample;
  const preview = trialPreview(draft)!;
  const files = draftFiles(draft);
  const input = change({
    project: TRIAL_PROJECT,
    preview,
    search,
    base: compared ? 'start' : null,
    comparison: compared ? draftComparison(preview, ruleset) : null,
    comparisonError: null,
    gameLocale: 'en',
    go: { tab: nothing, killer: nothing, group: nothing, entity: nothing, compareFrom: nothing, open: nothing, select: nothing },
    trial,
    editing: editing
      ? {
          catalog: getCatalog(),
          apply: () => true,
          compile: () => null,
          pending: createPendingInputs(async () => true, (key) => key),
          reasons: reasonsIn(files),
          changes: draftChanges(ruleset, preview.ruleset, { before: reasonsIn(draftFiles(sample)), after: reasonsIn(files) }),
          takeBack: async () => undefined,
        }
      : null,
  });
  const Page = () => createElement(PreviewContext.Provider, { value: usePreviewModel(input) }, createElement(Component, props));
  return renderToStaticMarkup(createElement(I18nProvider, null, createElement(ViewMemoryContext.Provider, { value: memory }, createElement(Page))));
}

const NONE: ChangeValue = { is: 'state', state: 'none' };
const change = (scope: ChangeScope, subject: ChangeSubject, after: ChangeValue = { is: 'state', state: 'banned' }): DraftChange => ({ id: 'x', scope, subject, before: NONE, after });
const buttons = (html: string) => html.match(/<button[^>]*>/g) ?? [];

describe('where a change is edited', () => {
  const to = (scope: ChangeScope, subject: ChangeSubject, after?: ChangeValue) => {
    const target = changeTarget(change(scope, subject, after), ruleset);
    // Links work from the player view as well.
    if (target) expect(Object.keys(target.search)).toContain('mode');
    return target && [authorPlace(target.search), target.card];
  };
  const category = 'survivor_perks';
  const combo = { kind: 'combo', perks: ['a', 'b'] } as const;
  const limit = { kind: 'limit', limit: { limit: 'max_perk_repetition' } } as const;

  it('is the part and the card of its file', () => {
    for (const [scope, place, id] of [
      [GENERAL, 'general|', 'general'],
      [TIER, 'groups|tier-5', 'group:tier-5'],
      [NURSE, 'killers|the_nurse', 'killer:the_nurse'],
    ] as const) {
      for (const subject of [{ kind: 'entry', category, slug: 'lithe' }, { kind: 'list', category }, { kind: 'rarity', category, rarity: 'rare' }] as const) {
        expect(to(scope, subject)).toEqual([`${place}|survivor`, `${id}:survivor_perks`]);
      }
      expect(to(scope, { kind: 'entry', category: 'killer_power_addons', slug: 'x' })).toEqual([`${place}|killer`, `${id}:killer_power_addons`]);
      expect(to(scope, { kind: 'entry', category: 'killer_offerings', slug: 'x' })).toEqual([`${place}|offerings`, `${id}:killer_offerings`]);
      expect(to(scope, { ...combo, combo: 'killerCombos' })).toEqual([`${place}|killer`, `combo:${id}:killerCombos`]);
      for (const kind of ['survivorCombos', 'survivorTeamCombos'] as const) expect(to(scope, { ...combo, combo: kind })).toEqual([`${place}|survivor`, `combo:${id}:survivorCombos`]);
      expect(to(scope, limit)).toEqual([`${place}|limits`, undefined]);
    }
    expect(comboCardId(TIER, 'survivor')).toBe('combo:group:tier-5:survivorCombos');
  });

  it('is the start of the page for what belongs to no part', () => {
    expect(to(GENERAL, { kind: 'notes' })).toEqual(['general||basics', undefined]);
    for (const kind of ['name', 'color', 'exclusive', 'notes'] as const) expect(to(TIER, { kind })).toEqual(['groups|tier-5|basics', undefined]);
    for (const kind of ['status', 'notes'] as const) expect(to(NURSE, { kind })).toEqual(['killers|the_nurse|basics', 'killer-head:the_nurse']);
    for (const kind of ['antiFacecamp', 'groups'] as const) expect(to(NURSE, { kind })).toEqual(['killers|the_nurse|basics', undefined]);
    for (const kind of ['entry', 'list'] as const) expect(to(NURSE, { kind, category: 'maps', slug: 'x' } as ChangeSubject)).toEqual(['killers|the_nurse|maps', 'killer:the_nurse:maps']);
  });

  it('is the part of the pool, or its conditions', () => {
    expect(to(POOL, { kind: 'poolEntry', category: 'killers', slug: 'the_nurse' })).toEqual(['pool||killers', undefined]);
    expect(to(POOL, { kind: 'poolEntry', category: 'addons', slug: 'x' })).toEqual(['pool||addons', undefined]);
    for (const kind of ['entry', 'list'] as const) expect(to(POOL, { kind, category: 'maps', slug: 'x' } as ChangeSubject)).toEqual(['pool||maps', undefined]);
    for (const subject of [{ kind: 'untilChapter' }, { kind: 'untilDate' }, { kind: 'chapter', slug: 'x' }] as const) expect(to(POOL, subject)).toEqual(['pool||killers', 'pool:conditions']);
    expect(to({ kind: 'project' }, { kind: 'catalog' })).toEqual(['pool||killers', 'pool:conditions']);
  });

  it('is nowhere once the group is gone', () => {
    expect(to(TIER, { kind: 'group' }, { is: 'state', state: 'created' })).toEqual(['groups|tier-5|basics', undefined]);
    expect(to(TIER, { kind: 'group' }, { is: 'state', state: 'deleted' })).toBeNull();
    expect(to({ kind: 'group', groupSlug: 'gone' }, { kind: 'name' })).toBeNull();
    expect(to({ kind: 'killer', killerSlug: 'gone' }, { kind: 'notes' })).toBeNull();
    expect(to({ kind: 'killer', killerSlug: 'constructor' }, { kind: 'notes' })).toBeNull();
  });

  it('names the default part too, so that another one that was open gives way', () => {
    const { search } = changeTarget(change(GENERAL, { kind: 'notes' }), ruleset)!;
    expect(authorPlace({ generalSection: 'offerings', mode: 'player', ...search })).toBe('general||basics');
    expect({ mode: 'player', ...search }.mode).toBeUndefined();
  });
});

describe('the list of changes', () => {
  const deleted = change({ kind: 'group', groupSlug: 'gone' }, { kind: 'group' }, { is: 'state', state: 'deleted' });
  const banned = change(GENERAL, { kind: 'entry', category: 'survivor_perks', slug: 'lithe' });
  const name = text('studio.edit.openNamed', { name: `${text('explorer.tab.general')}: Lithe` });

  it('leads to each change that can be edited, and still takes back the others', () => {
    const html = show(ChangeList, { changes: [banned, deleted], links: true }, {});
    expect(buttons(html).filter((tag) => tag.includes(`aria-label="${text('studio.edit.takeBack')}`))).toHaveLength(2);
    expect(buttons(html).filter((tag) => tag.includes('aria-label="Open in the editor'))).toHaveLength(1);
    expect(html).toContain(`aria-label="${name}"`);
    expect(show(ChangesDialog, { changes: [banned], onClose: nothing }, {})).toContain(`aria-label="${name}"`);
  });

  it('has no links beside the rules themselves, nor outside Edit Mode', () => {
    expect(show(ChangeList, { changes: [banned] }, {})).not.toContain(name);
    expect(show(ChangeList, { changes: [banned], links: true }, {}, { editing: false })).not.toContain('<button');
    const perk = ruleset.killers.the_nurse!.rules.survivor_perks.allowed[0]!;
    const html = show(Unsaved, { match: () => true }, {}, { mutate: ban(GENERAL, 'survivor_perks', perk) });
    expect(html).toContain(text('studio.edit.takeBack'));
    expect(html).not.toContain('Open in the editor');
  });
});

const ban = (scope: typeof GENERAL | typeof NURSE, category: RuleCategory, slug: string): Mutation => (files) => mutateEntityRule(files, { scope, category, action: 'ban', slugs: [slug] });
const twice = ruleset.general.rules.survivor_perks!.blacklist[0]!.slug;
/** An exception for the Nurse, whose own file bans the perk too: a warning about `general.yaml`. */
const warned: Mutation = (files) =>
  mutateRuleException(ban(NURSE, 'survivor_perks', twice)(files), { scope: GENERAL, category: 'survivor_perks', restriction: { kind: 'blacklist', slug: twice }, target: { killer: 'the_nurse' }, action: 'add' });

describe('where a finding is dealt with', () => {
  const item = (part: Partial<HealthItem>): HealthItem => ({ killers: [], entities: [], blockedBy: [], ...part });
  const to = (part: Partial<HealthItem>, code: HealthEntry['code'] = 'unknown_slug' as HealthEntry['code'], editing = true) => {
    const target = healthTarget(code, item(part), ruleset, editing);
    if (target) expect(Object.keys(target.search)).toContain('mode');
    return target && [authorPlace(target.search), target.card];
  };

  it('is the card of the file, or its start', () => {
    const category = 'survivor_items';
    expect(to({ scope: GENERAL, category })).toEqual(['general||survivor', 'general:survivor_items']);
    expect(to({ scope: GENERAL })).toEqual(['general||basics', undefined]);
    expect(to({ scope: { kind: 'group', slug: 'tier-5' }, category })).toEqual(['groups|tier-5|survivor', 'group:tier-5:survivor_items']);
    expect(to({ scope: { kind: 'group', slug: 'tier-5' } })).toEqual(['groups|tier-5|basics', undefined]);
    expect(to({ scope: { kind: 'killer', slug: 'the_nurse' }, category })).toEqual(['killers|the_nurse|survivor', 'killer:the_nurse:survivor_items']);
    expect(to({ scope: { kind: 'killer', slug: 'the_nurse' } })).toEqual(['killers|the_nurse|basics', undefined]);
    // Only editing are there cards to unfold.
    expect(to({ scope: GENERAL, category }, undefined, false)).toEqual(['general||survivor', undefined]);
  });

  it('is the part of the pool', () => {
    const sections = Object.fromEntries(RULE_CATEGORIES.map((category) => [category, to({ file: 'pool.yaml', category })![0]!.split('|')[2]]));
    expect(sections).toEqual({
      killer_perks: 'perks',
      survivor_perks: 'perks',
      survivor_items: 'items',
      survivor_item_addons: 'addons',
      killer_power_addons: 'addons',
      killer_offerings: 'offerings',
      survivor_offerings: 'offerings',
    });
    expect(to({ file: 'pool.yaml' })).toEqual(['pool||killers', undefined]);
    expect(to({ file: 'manifest.yaml' })).toEqual(['pool||killers', 'pool:conditions']);
    expect(to({ file: 'manifest.yaml' }, undefined, false)).toEqual(['pool||killers', undefined]);
  });

  it('is the killer that an assignment is about, or else the groups', () => {
    const file = 'groups/assignment.yaml';
    expect(to({ file, killers: ['the_nurse'] })).toEqual(['killers|the_nurse|basics', undefined]);
    for (const killers of [[], ['the_nurse', 'the_blight'], ['gone']]) expect(to({ file, killers })).toEqual(['groups||basics', undefined]);
  });

  it('is nowhere for other files, and for owners that are not on display', () => {
    for (const file of ['changelog/v1.md', 'README.md', undefined]) expect(to({ file })).toBeNull();
    expect(to({ scope: { kind: 'group', slug: 'gone' } })).toBeNull();
    expect(to({ scope: { kind: 'killer', slug: 'gone' } })).toBeNull();
  });

  it('is, for a notice, the killer: each has its own link when there are several', () => {
    const killers = ['the_nurse'];
    expect(to({ killers }, 'no_maps_allowed')).toEqual(['killers|the_nurse|maps', 'killer:the_nurse:maps']);
    expect(to({ killers, category: 'killer_perks' }, 'category_empty')).toEqual(['killers|the_nurse|killer', 'killer:the_nurse:killer_perks']);
    expect(to({ killers }, 'category_empty')).toEqual(['killers|the_nurse|basics', undefined]);
    expect(to({ killers }, 'killer_without_rules')).toEqual(['killers|the_nurse|basics', undefined]);
    expect(to({ killers }, 'no_maps_allowed', false)).toEqual(['killers|the_nurse|maps', undefined]);
    for (const several of [[], ['gone'], ['the_nurse', 'the_blight']]) expect(to({ killers: several }, 'no_maps_allowed')).toBeNull();
    const own = noticeKillerTarget('no_maps_allowed', undefined, 'the_blight', ruleset, true)!;
    expect([authorPlace(own.search), own.card]).toEqual(['killers|the_blight|maps', 'killer:the_blight:maps']);
  });

  it('is not offered where the author is already, unless a card is folded there', () => {
    const search: PreviewSearch = { tab: 'killers', killer: 'the_nurse', section: 'maps' };
    expect(leadsNowhere(search, { search })).toBe(true);
    expect(leadsNowhere(search, { search, card: 'x' })).toBe(false);
    expect(leadsNowhere({ ...search, mode: 'player' }, { search })).toBe(false);
    expect(leadsNowhere({ ...search, section: undefined }, { search })).toBe(false);
  });
});

describe('the findings', () => {
  const name = text('studio.health.openNamed', { label: formatMessage('en', 'studio.health.open.rule'), where: `${formatMessage('en', 'studio.place.general')} › ${formatMessage('en', 'explorer.category.survivor_perks')}` });

  it('lead to the rule by its name, with the file below', () => {
    const html = show(HealthTab, {}, { tab: 'health' }, { mutate: warned });
    expect(html).toContain(`aria-label="${name}"`);
    expect(html).toMatch(/File: <span[^>]*>general\.yaml:\d+:\d+<\/span>/);
    expect(html.match(/general\.yaml:\d+/g)).toHaveLength(1);
    // Also while the rules are only looked at.
    expect(show(HealthTab, {}, { tab: 'health' }, { mutate: warned, editing: false })).toContain(`aria-label="${name}"`);
    expect(show(KillersTab, {}, { tab: 'killers', killer: 'the_nurse' }, { mutate: warned })).toContain(`aria-label="${name}"`);
  });

  it('of the newest files, which are not on display, name only file and line', () => {
    const broken = (input: PreviewInput): PreviewInput => ({
      ...input,
      preview: {
        ...input.preview,
        sourceSnapshot: { ...input.preview.snapshot, valid: false, errorCount: 1 },
        sourceDiagnostics: [{ severity: 'error', code: 'unknown_slug', file: 'general.yaml', line: 3, column: 1, message: 'Broken' }],
      } as PreviewInput['preview'],
    });
    const html = show(HealthTab, {}, { tab: 'health' }, { change: broken });
    expect(html).toContain('general.yaml:3:1');
    const newest = html.slice(0, html.indexOf(text('studio.health.shownHeading')));
    expect(newest).toContain('general.yaml:3:1');
    expect(newest).not.toContain(text('studio.health.open.rule'));
    expect(newest).not.toContain(text('studio.health.file'));
  });

  it('link the notes of the compiler to their explanation', () => {
    const html = show(HealthTab, {}, { tab: 'health' });
    expect(html).toContain(text('studio.code.redundant_ban'));
    expect(html).toContain('#redundant_ban');
  });

  it('about the rules of a group are on its page', () => {
    for (const editing of [true, false]) {
      const page = (group: string) => show(GroupsTab, {}, { tab: 'groups', group }, { editing });
      expect(page('tier-5')).toContain(text('studio.groups.health', { count: 1 }));
      expect(page('tier-5')).toContain(text('studio.code.redundant_ban'));
      expect(page('tier-1')).not.toContain(text('studio.code.redundant_ban'));
    }
  });

  it('that no place is about show their file once, in front', () => {
    const odd = (input: PreviewInput): PreviewInput => ({ ...input, preview: { ...input.preview, diagnostics: [{ severity: 'warning', code: 'invalid_path', file: 'notes.txt', line: 2, message: 'Odd' }] } as PreviewInput['preview'] });
    const html = show(HealthTab, {}, { tab: 'health' }, { change: odd });
    expect(html.match(/notes\.txt:2/g)).toHaveLength(1);
    expect(html).not.toContain(text('studio.health.file'));
    expect(html).not.toContain('Open the');
  });
});

describe('what a link brings into view', () => {
  it('is marked at the head of a killer and at the conditions of the pool, while editing', () => {
    const nurse = { tab: 'killers', killer: 'the_nurse' } as const;
    expect(show(KillersTab, {}, nurse)).toContain('data-fold="killer-head:the_nurse"');
    expect(show(KillersTab, {}, nurse, { editing: false })).not.toContain('data-fold=');
    const conditions = (memory?: ViewMemory) => show(PoolTab, {}, { tab: 'pool' }, { memory }).match(/<details[^>]*data-fold="pool:conditions"[^>]*>/)![0];
    expect(conditions()).not.toContain('open=""');
    const memory = createViewMemory();
    memory.set(foldKey('pool:conditions'), true);
    expect(conditions(memory)).toContain('open=""');
  });
});

describe('the menu', () => {
  const nurseNotes: Mutation = (files) => mutateKillerSettings(files, 'the_nurse', { notes: 'Hello' });

  it('says "not saved" only where something is saved', () => {
    const [saved, made] = ['studio.place.unsaved', 'studio.edit.changedHere'].map((key) => text(key, { count: 1 }));
    const project = show(PlaceSidebar, {}, {}, { mutate: nurseNotes });
    expect(project).toContain(saved);
    expect(project).not.toContain(made);
    const trial = show(PlaceSidebar, {}, {}, { mutate: nurseNotes, trial: true });
    expect(trial).toContain(made);
    expect(trial).not.toContain(saved);
  });

  it('tells of problems while it is closed, on phones by a dot', () => {
    const fine = show(PlaceButton, {}, { tab: 'general' });
    expect(fine).not.toMatch(/bg-(amber-400|rose-500)/);
    const html = show(PlaceButton, {}, { tab: 'general' }, { mutate: warned });
    const issues = formatMessage('en', 'workspace.diagnostics', { errors: 0, warnings: 1 });
    const trail = ['studio.place.general', 'studio.section.basics'].map((key) => formatMessage('en', key)).join(' › ');
    expect(html).toContain(`aria-label="${text('studio.place.openIssues', { trail, issues })}"`);
    expect(html).toMatch(/class="absolute [^"]*sm:hidden bg-amber-400"/);
  });

  it('names the place on a phone where its part alone could be anywhere', () => {
    const trail = (search: PreviewSearch, editing = true) => show(PlaceTrail, {}, search, { editing });
    for (const [search, key] of [
      [{ tab: 'general' }, 'studio.place.general.short'],
      [{ tab: 'pool' }, 'studio.place.pool.short'],
      [{ tab: 'equipment', filter: 'maps' }, 'studio.place.equipment.short'],
    ] as const) {
      const html = trail(search);
      expect(html).toContain(`<span class="sm:hidden">${text(key)}</span>`);
      expect(html).not.toContain('<svg class="lucide lucide-scroll');
      expect(html).not.toContain('max-sm:sr-only');
      expect(html).toContain('max-sm:shrink-0');
    }
    for (const search of [{ tab: 'killers', killer: 'the_nurse' }, { tab: 'groups', group: 'tier-5' }, { tab: 'build', killer: 'the_nurse' }] as const) {
      expect(trail(search)).toContain('max-sm:sr-only');
      expect(trail(search, false)).toContain('max-sm:sr-only');
    }
    expect(trail({ tab: 'health' })).not.toMatch(/<svg|max-sm/);
  });
});

describe('the count in the bar of the draft', () => {
  const link = (short?: string) => renderToStaticMarkup(createElement(ReviewLink, { onClick: nothing, short, children: 'Unsaved changes: 2' }));
  it('is short on a phone if there is a short way to say it', () => {
    expect(link('Unsaved: 2')).toContain('<span class="sm:hidden">Unsaved: 2</span><span class="max-sm:hidden">Unsaved changes: 2</span>');
    expect(link()).toContain('<span>Unsaved changes: 2</span>');
  });
});

describe('the overview', () => {
  const overview = (options?: Options) => show(OverviewTab, {}, {}, options);
  const at = (html: string, label: string) => {
    const index = html.search(new RegExp(`<h2[^>]*>(<svg(?:(?!</h2>).)*</svg>)?${label}</h2>`));
    expect(index, label).toBeGreaterThan(-1);
    return index;
  };
  const [health, changes, tasks] = ['studio.place.health', 'studio.place.changes', 'studio.overview.tasks'].map((key) => text(key)) as [string, string, string];
  const lines = (html: string) => html.match(/<section aria-label="[^"]*" class="flex min-h-10/g) ?? [];
  const without = { diagnostics: [] };
  const PAIR = 'grid gap-3 xl:grid-cols-2';

  it('puts errors and warnings first, and what is fine in one line after the tasks', () => {
    const fine = overview({ change: (input) => ({ ...input, preview: { ...input.preview, ...without } as PreviewInput['preview'] }) });
    expect(at(fine, tasks)).toBeLessThan(at(fine, health));
    expect(lines(fine)).toHaveLength(2);
    expect(fine).toContain(PAIR);
    expect(fine).toContain(text('studio.health.clean'));
    expect(fine).not.toContain(text('studio.overview.openHealth'));
    const bad = overview({ mutate: warned });
    expect(at(bad, health)).toBeLessThan(at(bad, tasks));
    expect(at(bad, tasks)).toBeLessThan(at(bad, changes));
    expect(bad).toContain(text('studio.overview.openHealth'));
    expect(bad).not.toContain(text('studio.health.clean'));
    expect(bad).not.toContain(PAIR);
    expect(bad).not.toContain(text('studio.health.shownHeading'));
    const older = overview({ mutate: warned, change: (input) => ({ ...input, project: { ...input.project, sourceErrorCode: 'gone' } as PreviewInput['project'] }) });
    expect(older).toContain(text('studio.health.shownHeading'));
  });

  it('only counts notices', () => {
    // A killer in no group without rules of its own.
    const plain = (input: PreviewInput): PreviewInput => {
      const nurse = { ...input.preview.ruleset.killers.the_nurse!, groupSlugs: [], overrides: undefined, mapsRestricted: false };
      return { ...input, preview: { ...input.preview, ...without, ruleset: { ...input.preview.ruleset, killers: { ...input.preview.ruleset.killers, the_nurse: nurse } } } as PreviewInput['preview'] };
    };
    const html = overview({ change: plain });
    expect(html).toContain(text('studio.overview.noticesOnly', { count: 1 }));
    expect(html).toContain(text('studio.overview.openHealth'));
    expect(html).not.toContain(text('studio.code.killer_without_rules'));
    expect(lines(html)).toHaveLength(2);
  });

  it('says in one line that nothing changed, or only explanations did', () => {
    const none = overview({ compared: true });
    expect(none).toContain(text('diff.none'));
    expect(none).not.toContain(text('studio.overview.openChanges'));
    const notes = overview({ compared: true, mutate: (files) => mutateKillerSettings(files, 'the_nurse', { notes: 'Hello' }) });
    expect(notes).toContain(text('studio.explanation.summary', { count: 1 }));
    expect(notes).toContain(text('studio.overview.openChanges'));
    // The files differ, but nothing that can be counted.
    expect(notes).toContain(text('studio.badge.noImpact'));
    expect(notes).not.toContain('<dl');
    const same = overview({
      compared: true,
      mutate: (files) => mutateKillerSettings(files, 'the_nurse', { notes: 'Hello' }),
      change: (input) => ({ ...input, comparison: draftComparison({ ...input.preview, ruleset }, ruleset) }),
    });
    expect(same).toContain(text('studio.explanation.summary', { count: 1 }));
    expect(same).toContain(text('studio.overview.openChanges'));
    expect(lines(same)).toHaveLength(2);
    const loading = overview({ compared: true, change: (input) => ({ ...input, comparison: null }) });
    expect(loading).toContain(text('common.loading'));
    const failed = overview({ compared: true, change: (input) => ({ ...input, comparisonError: 'No luck' }) });
    expect(failed).toContain('No luck');
    expect(failed).not.toContain(PAIR);
  });

  it('lists only the kinds of changes that there are', () => {
    const perk = ruleset.killers.the_nurse!.rules.survivor_perks.allowed[0]!;
    const html = overview({ compared: true, mutate: ban(NURSE, 'survivor_perks', perk) });
    const [list] = html.match(/<dl.*?<\/dl>/)!;
    expect(list).toContain(text('studio.changes.matchups'));
    expect(list).toContain(text('studio.changes.newlyProhibited'));
    for (const key of ['killersBanned', 'killersUnbanned', 'newlyAllowed', 'groups', 'pool']) expect(list).not.toContain(text(`studio.changes.${key}`));
    expect(list).not.toMatch(/<dd[^>]*>0</);
    expect(html).not.toContain(PAIR);
    // Each place says how much of it changed.
    expect(html).toContain(`title="${text('studio.edit.unsavedHere', { count: 1 })}"`);
    expect(overview()).not.toContain('bg-amber-400');
  });

  it('folds the killers that nobody can play, and leaves out what is empty', () => {
    const html = overview({ mutate: (files) => mutateKillerSettings(files, 'the_nurse', { disabled: true }) });
    const folded = html.match(/<details.*?<\/details>/g)!;
    expect(folded.map((part) => part.includes(text('studio.membership.banned')))).toEqual([true, false]);
    expect(folded.every((part) => !part.includes('open=""'))).toBe(true);
    expect(overview()).not.toContain(text('studio.membership.banned'));
  });
});
