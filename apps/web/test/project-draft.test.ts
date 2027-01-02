import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Children, createElement, isValidElement, type ReactElement, type ReactNode, useState } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { getCatalog, resolveLocalizedText } from '@rbd/catalog';
import {
  type BalancingFileMap,
  type CompiledRuleset,
  deleteGroup,
  entityName,
  type MutationScope,
  mutateComboRule,
  mutateEntityRule,
  mutateGeneralNotes,
  mutateGroup,
  mutateKillerGroups,
  mutateKillerSettings,
  mutatePoolCutoff,
  mutatePoolEntries,
  mutateRarityBan,
  mutateReason,
  mutateRuleException,
  mutateRuleList,
  mutateTeamConstraints,
  type ReasonedEntry,
  type ReasonScope,
  RULE_CATEGORIES,
} from '@rbd/core';
import { createTestBuild } from '../src/components/preview/BuildTester.js';
import { ChangesDialog } from '../src/components/preview/edit/DraftChanges.js';
import { ReviewLink } from '../src/components/preview/edit/DraftNotice.js';
import { EditBar } from '../src/components/preview/edit/EditBar.js';
import { closesForms, createPendingInputs } from '../src/components/preview/edit/pending.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import { type DraftChange, draftChanges, reasonsIn, takeBackChange } from '../src/lib/draftChanges.js';
import { type DraftOperation, editOf, runOperations } from '../src/lib/draftOperations.js';
import { loadProjectDraft, projectDraftKey, storeProjectDraft } from '../src/lib/draftStorage.js';
import {
  applyEdit,
  compileDraft,
  createDraft,
  draftComparison,
  draftFiles,
  draftPreview,
  type FileMutation,
  isDirty,
  type ProjectDraft,
  rebaseDraft,
  redoEdit,
  undoEdit,
} from '../src/lib/projectDraft.js';
import {
  GENERAL_ONLY,
  KILLER_SECTIONS,
  PLACE_GROUPS,
  type KillerSection,
  LOOKUP_CATEGORIES,
  GENERAL_SECTIONS,
  GROUP_SECTIONS,
  parsePreviewSearch,
  pickCompareBase,
  PREVIEW_TABS,
  type PreviewSearch,
  sectionOfChange,
} from '../src/lib/projectPreview.js';
import { editBlocker } from '../src/lib/projects.js';
import {
  authoredCombos,
  authoredVerdict,
  broaderLimit,
  catalogChoices,
  cleanText,
  COMBO_TARGETS,
  convertRuleList,
  exclusiveWithOf,
  hasCombo,
  isFarReaching,
  killerMapListEdit,
  limitPatch,
  listableMaps,
  listableSlugs,
  mapListState,
  poolMapListEdit,
  poolEntry,
  poolMapListState,
  poolListed,
  poolPatch,
  poolPatches,
  poolShifts,
  poolState,
  previewRuleList,
  ruleListEdit,
  ruleListState,
  type RuleListState,
  rulesOfScope,
  sameRuleList,
  sameText,
  type TeamLimit,
} from '../src/lib/ruleEditing.js';
import { RULE_VIEWS, VIEW_CATEGORIES } from '../src/lib/ruleViews.js';
import { SAMPLE_LEAGUE_FILES } from '../src/lib/sampleLeagueFiles.js';
import { effectiveTemplate, sampleStarterFiles, starterTemplates } from '../src/lib/starters.js';
import type { AuthMeResponse, ProjectDetail, ProjectPreviewResponse } from '../src/lib/types.js';
import type { DraftController } from '../src/lib/useProjectDraft.js';
import { LoadedPreview } from '../src/pages/ProjectPreviewPage.js';

const { useApp } = vi.hoisted(() => ({ useApp: vi.fn() }));
vi.mock('../src/lib/context', () => ({ useApp }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: unknown }) => children ?? null,
  useBlocker: () => undefined,
  useNavigate: () => () => undefined,
  useParams: () => ({}),
  useRouter: () => null,
  useSearch: () => ({}),
}));

const base: BalancingFileMap = { ...SAMPLE_LEAGUE_FILES };
const project = {
  id: 'p1',
  slug: 'my-cup',
  name: 'My cup',
  owner: { kind: 'personal' },
  management: 'rbd',
  revision: 7,
  sourceErrorCode: null,
  published: null,
  events: [],
  liveEvents: [],
} as unknown as ProjectDetail;

const banPerk = (perk: string): FileMutation => (files) =>
  mutateEntityRule(files, { scope: { kind: 'general' }, category: 'survivor_perks', action: 'ban', slugs: [perk] });
const unbanPerk = (perk: string): FileMutation => (files) =>
  mutateEntityRule(files, { scope: { kind: 'general' }, category: 'survivor_perks', action: 'unban', slugs: [perk] });
const edit = (draft: ProjectDraft, ...mutations: FileMutation[]) =>
  mutations.reduce((current, mutate, index) => applyEdit(current, { label: `edit ${index + 1}`, mutate }), draft);
const running = (operations: readonly DraftOperation[]): FileMutation => (files) => runOperations(files, operations);
const compile = (files: BalancingFileMap): CompiledRuleset => {
  const { ruleset, diagnostics } = compileDraft(project, files);
  if (!ruleset) throw new Error(JSON.stringify(diagnostics));
  return ruleset;
};
const saved = compile(base);
const server = {
  snapshot: { id: 's7', revision: 7, valid: true },
  isLatest: true,
  ruleset: saved,
  projection: { visibility: { ...saved.visibility, showGroups: false } },
  diagnostics: [],
  sourceSnapshot: null,
  sourceDiagnostics: [],
  availableCompareBases: ['baseline'],
} as unknown as ProjectPreviewResponse;
/** Not banned in the sample's General rules. */
const free = Object.values(getCatalog().perks)
  .filter(({ slug, role }) => role === 'survivor' && !authoredVerdict(saved.general, 'survivor_perks', slug).banned)
  .map(({ slug }) => slug);
const [first, second] = free as [string, string];

describe('a draft', () => {
  it('collects edits, undoes them one by one and keeps the comments', () => {
    const clean = createDraft(base, 7);
    expect(isDirty(clean)).toBe(false);
    const draft = edit(clean, banPerk(first), banPerk(second));
    expect(draft.steps).toHaveLength(2);
    expect(isDirty(draft)).toBe(true);
    const text = draftFiles(draft)['general.yaml']!;
    for (const comment of base['general.yaml']!.match(/#.*$/gm) ?? []) expect(text).toContain(comment);
    expect(draftFiles(undoEdit(draft))).toEqual(banPerk(first)(base));
    expect(isDirty(undoEdit(undoEdit(draft)))).toBe(false);
    expect(base).toEqual(SAMPLE_LEAGUE_FILES);
  });

  it('ignores edits that change nothing, and has nothing to save when edits cancel out', () => {
    const draft = createDraft(base, 7);
    expect(edit(draft, unbanPerk(first))).toBe(draft);
    const pool = (action: 'disable' | 'enable'): FileMutation => (files) => mutatePoolEntries(files, poolPatch('perks', first, action));
    const back = edit(draft, pool('disable'), pool('enable'));
    expect(back.steps).toHaveLength(2);
    expect(isDirty(back)).toBe(false);
  });

  it('is applied again to files that somebody else changed, without undoing their work', () => {
    const temporary: FileMutation = (files) => mutateGroup(files, { groupSlug: 'extra', action: 'create', name: 'Extra' });
    const withGroup = edit(createDraft(base, 7), temporary);
    const intoGroup: FileMutation = (files) => mutateKillerGroups(files, 'the_nurse', { add: ['tier-5'] });
    const draft = edit(withGroup, banPerk(first), intoGroup, (files) => mutatePoolEntries(files, poolPatch('maps', 'family_residence', 'disable')));
    // The other person banned another perk, disabled another map and created the same group.
    const theirs = [banPerk(second), temporary, (files: BalancingFileMap) => mutatePoolEntries(files, poolPatch('maps', 'dead_dawg_saloon', 'disable'))].reduce(
      (files, mutate) => mutate(files),
      base,
    );
    const { draft: next, failed } = rebaseDraft(draft, theirs, 9);
    expect(next).toMatchObject({ revision: 9, base: theirs });
    expect(failed).toEqual([{ label: 'edit 1', reason: expect.stringContaining('already exists') }]);
    const ruleset = compile(draftFiles(next));
    for (const perk of [first, second]) expect(authoredVerdict(ruleset.general, 'survivor_perks', perk).banned).toBe(true);
    expect(ruleset.pool.disabled.maps).toEqual(expect.arrayContaining(['family_residence', 'dead_dawg_saloon']));
    expect(ruleset.killers.the_nurse!.groupSlugs).toEqual(['tier-5']);
  });

  it('keeps the rarities and exclusive groups that somebody else set meanwhile', () => {
    const rarity = (value: 'very_rare' | 'ultra_rare'): FileMutation => (files) =>
      mutateRarityBan(files, { scope: { kind: 'killer', killerSlug: 'the_nurse' }, category: 'killer_power_addons', action: 'ban', rarities: [value] });
    const start = ['x', 'y', 'z'].reduce<BalancingFileMap>((files, groupSlug) => mutateGroup(files, { groupSlug, action: 'create' }), base);
    const exclude = (other: string): FileMutation => (files) => mutateGroup(files, { groupSlug: 'x', action: 'update', exclusiveWith: { add: [other] } });
    const { draft, failed } = rebaseDraft(edit(createDraft(start, 7), rarity('very_rare'), exclude('y')), exclude('z')(rarity('ultra_rare')(start)), 8);
    expect(failed).toEqual([]);
    const ruleset = compile(draftFiles(draft));
    const rarities = ruleset.killers.the_nurse!.overrides!.rules.killer_power_addons!.banRarities.map((ban) => ban.rarity);
    expect(rarities).toEqual(expect.arrayContaining(['very_rare', 'ultra_rare']));
    expect(exclusiveWithOf(ruleset, 'x').toSorted()).toEqual(['y', 'z']);
  });

  it('does not lift a map restriction when both sides removed a different map', () => {
    const start = mutateKillerSettings(base, 'the_nurse', { maps: ['family_residence', 'dead_dawg_saloon'] });
    const remove = (map: string): FileMutation => (files) => mutateKillerSettings(files, 'the_nurse', { removeMaps: [map] });
    const { draft, failed } = rebaseDraft(edit(createDraft(start, 7), remove('family_residence')), remove('dead_dawg_saloon')(start), 8);
    expect(failed).toHaveLength(1);
    expect(compile(draftFiles(draft)).killers.the_nurse!).toMatchObject({ mapsRestricted: true, maps: { allowed: ['family_residence'] } });
  });

  it('is empty after its own save was applied but the answer got lost', () => {
    const draft = edit(createDraft(base, 7), banPerk(first));
    const { draft: next, failed } = rebaseDraft(draft, draftFiles(draft), 8);
    expect(failed).toEqual([]);
    expect(isDirty(next)).toBe(false);
  });
});

describe('the preview of a draft', () => {
  it('shows the edited rules, under the visibility of the published page', () => {
    const preview = draftPreview(project, edit(createDraft(base, 7), banPerk(first)), server);
    expect(preview).toMatchObject({ isLatest: true, sourceSnapshot: null, snapshot: { revision: 7, valid: true } });
    expect(preview.ruleset.slug).toBe('my-cup');
    expect(preview.ruleset.baseline.rules.survivor_perks.banned).toContain(first);
    expect(preview.projection.groups).toBeUndefined();
    const { diff, review, before } = draftComparison(preview, saved);
    expect(diff.hasChanges).toBe(true);
    expect(review.newlyProhibited.length).toBeGreaterThan(0);
    expect(before.baseline.rules.survivor_perks.provenance).toBeUndefined();
  });

  it('keeps the last state without errors on display and lists the errors', () => {
    const breaking: FileMutation = (files) => ({ ...files, 'general.yaml': 'survivor: [' });
    const preview = draftPreview(project, edit(createDraft(base, 7), banPerk(first), breaking), server);
    expect(preview.isLatest).toBe(false);
    expect(preview.sourceSnapshot).toMatchObject({ valid: false });
    expect(preview.sourceDiagnostics.length).toBeGreaterThan(0);
    expect(preview.ruleset.baseline.rules.survivor_perks.banned).toContain(first);
    // The saved files had errors from the start: the server's version stays.
    expect(draftPreview(project, createDraft(breaking(base), 7), server).ruleset).toBe(saved);
  });

  it('is compared with the saved files first', () => {
    expect(pickCompareBase(undefined, ['saved', 'published'])).toBe('saved');
    expect(pickCompareBase('published', ['saved', 'published'])).toBe('published');
    expect(pickCompareBase('saved', ['published', 'baseline'])).toBe('published');
    expect(parsePreviewSearch({ edit: '1', base: 'saved' })).toMatchObject({ edit: 1, base: 'saved' });
    expect(parsePreviewSearch({ edit: 0 }).edit).toBeUndefined();
  });
});

describe('a draft kept in the browser', () => {
  const items = new Map<string, string>();
  let full = false;
  beforeEach(() => {
    items.clear();
    full = false;
    vi.stubGlobal('window', {
      localStorage: {
        getItem: (key: string) => items.get(key) ?? null,
        setItem: (key: string, value: string) => {
          if (full) throw new Error('QuotaExceededError');
          items.set(key, value);
        },
        removeItem: (key: string) => items.delete(key),
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());
  const draft = edit(createDraft(base, 7), banPerk(first), (files) => deleteGroup(files, 'tier-1'));

  it('is back after a reload with its steps and revision, for the same account and project only', () => {
    expect(storeProjectDraft('u1', 'p1', draft)).toBe(true);
    const kept = loadProjectDraft('u1', 'p1')!;
    expect(kept.draft.revision).toBe(7);
    expect(kept.draft.steps.map(({ label }) => label)).toEqual(['edit 1', 'edit 2']);
    expect(draftFiles(kept.draft)).toEqual(draftFiles(draft));
    expect(draftFiles(undoEdit(kept.draft))).toEqual(banPerk(first)(base));
    expect([loadProjectDraft('u2', 'p1'), loadProjectDraft('u1', 'p2')]).toEqual([null, null]);
  });

  it('fits newer files only where nobody changed the same ones, when just its files are known', () => {
    storeProjectDraft('u1', 'p1', draft);
    const { draft: back } = loadProjectDraft('u1', 'p1')!;
    const elsewhere = mutateKillerSettings(base, 'the_nurse', { notes: 'Theirs' });
    const merged = rebaseDraft(back, elsewhere, 8);
    expect(merged.failed).toEqual([]);
    expect(draftFiles(merged.draft)['killers/the_nurse.yaml']).toBe(elsewhere['killers/the_nurse.yaml']);
    // The second edit changed the same file as the first, which did not fit.
    const clash = rebaseDraft(back, banPerk(second)(base), 8);
    expect(clash.failed.map(({ label }) => label)).toContain('edit 1');
    expect(clash.draft.base).toEqual(banPerk(second)(base));
  });

  describe('with what its edits do', () => {
    const banOf = (slug: string): DraftOperation => ({ op: 'entityRule', args: { scope: { kind: 'general' }, category: 'survivor_perks', action: 'ban', slugs: [slug] } });
    const made = (...edits: DraftOperation[][]) => edits.reduce((current, operations, index) => applyEdit(current, editOf(`edit ${index + 1}`, operations)), createDraft(base, 7));
    /** Stored, changed by `rewrite` as an older or newer version of the site would have written it, and loaded. */
    const reload = (made: ProjectDraft, rewrite: (steps: { operations?: unknown }[]) => void = () => undefined) => {
      const key = projectDraftKey('u1', 'p1');
      expect(storeProjectDraft('u1', 'p1', made)).toBe(true);
      const stored = JSON.parse(items.get(key)!) as { steps: { operations?: unknown }[] };
      rewrite(stored.steps);
      items.set(key, JSON.stringify(stored));
      return loadProjectDraft('u1', 'p1')!.draft;
    };
    const both = made([banOf(first)], [banOf(second)]);

    it('gives up one edit from under a later one in the same file, also after another visit', () => {
      const back = reload(reload(both));
      expect(draftFiles(back)).toEqual(draftFiles(both));
      const change = draftChanges(saved, compile(draftFiles(back))).find(({ subject }) => subject.kind === 'entry' && subject.slug === first)!;
      const taken = takeBackChange(project, back, change.id)!;
      expect(taken).toMatchObject({ labels: ['edit 1'], others: 0 });
      expect(draftFiles(taken.draft)).toEqual(banPerk(second)(base));
      expect(compile(draftFiles(redoEdit(taken.draft))).baseline.rules.survivor_perks.banned).toEqual(expect.arrayContaining([first, second]));
    });

    it('fits newer files in which somebody else changed the same one', () => {
      const [third] = free.slice(2) as [string];
      const theirs = banPerk(third)(base);
      const { draft: next, failed } = rebaseDraft(reload(both), theirs, 8);
      expect(failed).toEqual([]);
      expect(draftFiles(next)).toEqual(banPerk(second)(banPerk(first)(theirs)));
      // Still refused where the two really disagree.
      const group = made([{ op: 'group', args: { groupSlug: 'tier-1', action: 'update', notes: 'Ours' } }]);
      expect(rebaseDraft(reload(group), deleteGroup(base, 'tier-1'), 8).failed).toHaveLength(1);
    });

    it('trusts the stored files over operations that are missing, unknown or do something else by now', () => {
      const rewrites: ((steps: { operations?: unknown }[]) => void)[] = [
        ([step]) => delete step!.operations,
        ([step]) => (step!.operations = [{ op: 'toString', args: {} }]),
        ([step]) => (step!.operations = [banOf('no_such_perk')]),
        ([step]) => (step!.operations = [banOf(second)]),
      ];
      for (const rewrite of rewrites) {
        const back = reload(both, rewrite);
        expect(draftFiles(back)).toEqual(draftFiles(both));
        expect(draftFiles(redoEdit(redoEdit(undoEdit(undoEdit(back)))))).toEqual(draftFiles(both));
        // The second edit is known, so it still fits by itself.
        const { draft: next, failed } = rebaseDraft(back, banPerk('lithe')(base), 8);
        expect(failed.map(({ label }) => label)).toEqual(['edit 1']);
        expect(draftFiles(next)).toEqual(banPerk(second)(banPerk('lithe')(base)));
      }
    });

    it('can keep and repeat every kind of edit', () => {
      const NURSE_FILE: MutationScope = { kind: 'killer', killerSlug: 'the_nurse' };
      const operations: { [Name in DraftOperation['op']]: Extract<DraftOperation, { op: Name }>['args'] } = {
        poolCutoff: { untilDate: '2024-01-01' },
        poolEntries: { add: { disabledMaps: ['family_residence'] } },
        group: { groupSlug: 'extra', action: 'create', name: { en: 'Extra', ja: '追加' }, color: null, addKillers: ['the_nurse'] },
        deleteGroup: { groupSlug: 'tier-1' },
        generalNotes: { notes: 'Line 1\nLine 2' },
        killerGroups: { killerSlug: 'the_nurse', add: ['tier-5'] },
        killerSettings: { killerSlug: 'the_nurse', disabled: true },
        catalogVersion: { version: getCatalog().version },
        entityRule: { scope: NURSE_FILE, category: 'survivor_perks', action: 'ban', slugs: [first] },
        rarityBan: { scope: NURSE_FILE, category: 'survivor_item_addons', action: 'ban', rarities: ['ultra_rare'] },
        ruleList: { scope: NURSE_FILE, category: 'survivor_perks', list: 'whitelist', slugs: [first] },
        ruleException: { scope: { kind: 'general' }, category: 'survivor_perks', restriction: { kind: 'blacklist', slug: 'alert' }, target: { killer: 'the_nurse', group: undefined }, action: 'add' },
        comboRule: { scope: NURSE_FILE, role: 'survivor', action: 'add', combo: [first, second], target: undefined },
        teamConstraints: { scope: NURSE_FILE, patch: { maxPerkRepetition: 2 } },
        reason: { scope: { kind: 'general' }, entry: { kind: 'entry', category: 'survivor_perks', slug: 'alert' }, reason: 'Why' },
      };
      const elsewhere: BalancingFileMap = { ...base, 'changelog/v9.9.9.md': 'New' };
      for (const [op, args] of Object.entries(operations)) {
        const operation = { op, args } as DraftOperation;
        // The sample is locked to the newest version already.
        if (op === 'catalogVersion') {
          expect(runOperations(base, [operation])).toEqual(base);
          continue;
        }
        const done = made([operation]);
        expect(done.steps, op).toHaveLength(1);
        const back = reload(done);
        const [step] = back.steps;
        // A change to one of the same files, so that the stored files alone would not do.
        const touched = Object.fromEntries(Object.entries(elsewhere).map(([path, text]) => [path, path.endsWith('.yaml') ? `${text}# theirs\n` : text]));
        expect(step!.mutate(touched), op).toEqual(runOperations(touched, [operation]));
        expect(draftFiles(rebaseDraft(back, touched, 8).draft), op).not.toEqual(touched);
      }
    });
  });

  it('is forgotten once there is nothing to save, and says when the browser refuses', () => {
    storeProjectDraft('u1', 'p1', draft);
    expect(storeProjectDraft('u1', 'p1', createDraft(base, 8))).toBe(true);
    expect(items.size).toBe(0);
    full = true;
    expect(storeProjectDraft('u1', 'p1', draft)).toBe(false);
    expect(storeProjectDraft('u1', 'p1', null)).toBe(true);
    items.set(projectDraftKey('u1', 'p1'), '{"v":1,"revision":7,"savedAt":1,"base":[],"steps":[]}');
    expect(loadProjectDraft('u1', 'p1')).toBeNull();
    items.set(projectDraftKey('u1', 'p1'), 'nonsense');
    expect(loadProjectDraft('u1', 'p1')).toBeNull();
  });
});

describe('who may edit', () => {
  const auth = (eligible: boolean) =>
    ({ eligibility: { personalProject: { eligible }, personalGithub: { eligible }, orgCollaborator: { eligible } } }) as unknown as AuthMeResponse;
  const of = (changes: object) => editBlocker({ ...project, inactivity: null, ...changes } as ProjectDetail, auth(true));

  it('depends on the management, the activity, the organization and the person', () => {
    expect(of({})).toBeNull();
    expect(of({ management: 'github' })).toBe('github');
    expect(of({ inactivity: { inactive: true } })).toBe('inactive');
    expect(of({ owner: { kind: 'org', role: 'editor', suspended: true } })).toBe('suspended');
    expect(of({ owner: { kind: 'personal', suspended: true } })).toBe('ownerSuspended');
    expect(of({ owner: { kind: 'personal', suspended: false } })).toBeNull();
    expect(editBlocker({ ...project, inactivity: null }, auth(false))).toBe('requirements');
  });
});

describe('reading the authored rules', () => {
  it('tells what one scope says, with its exceptions', () => {
    const banned = banPerk(first)(base);
    const excepted = mutateRuleException(banned, {
      scope: { kind: 'general' },
      category: 'survivor_perks',
      restriction: { kind: 'blacklist', slug: first },
      target: { killer: 'the_nurse' },
      action: 'add',
    });
    expect(authoredVerdict(compile(excepted).general, 'survivor_perks', first)).toMatchObject({ list: 'blacklist', banned: true, exceptions: [{ killer: 'the_nurse' }] });
    expect(authoredVerdict(undefined, 'survivor_perks', first)).toEqual({ list: undefined, banned: false, exceptions: [] });
  });

  it('treats a whitelist as a ban of everything else', () => {
    const files = { ...base, 'general.yaml': `survivor:\n  perks:\n    whitelist: [${first}]\n    except:\n      - { slug: ${second}, killer: the_nurse }\n` };
    const { general } = compile(files);
    expect(authoredVerdict(general, 'survivor_perks', first)).toMatchObject({ list: 'whitelist', banned: false });
    expect(authoredVerdict(general, 'survivor_perks', second)).toMatchObject({ banned: true, exceptions: [{ killer: 'the_nurse' }] });
  });

  it('finds the ban of an add-on by its rarity', () => {
    const addon = Object.values(getCatalog().powerAddons).find(({ killerSlug, rarity }) => killerSlug === 'the_nurse' && rarity === 'ultra_rare')!;
    const { killers } = compile(mutateKillerSettings(base, 'the_nurse', { powerAddonBanRarities: ['ultra_rare'] }));
    expect(authoredVerdict(killers.the_nurse!.overrides, 'killer_power_addons', addon.slug).rarity).toEqual({ rarity: 'ultra_rare', except: [] });
  });

  it('moves entries in and out of the pool', () => {
    const state = (files: BalancingFileMap) => poolState(compile(files), 'perks', first);
    expect(state(base)).toBe('in');
    const off = mutatePoolEntries(base, poolPatch('perks', first, 'disable'));
    expect(state(off)).toBe('disabled');
    expect(state(mutatePoolEntries(off, poolPatch('perks', first, 'enable')))).toBe('in');
    const cut = mutatePoolCutoff(base, { untilDate: '2016-06-14' });
    const late = saved.baseline.rules.survivor_perks.allowed.find((slug) => poolState(compile(cut), 'perks', slug) === 'cutoff')!;
    const adopted = mutatePoolEntries(cut, poolPatch('perks', late, 'adopt'));
    expect(poolState(compile(adopted), 'perks', late)).toBe('included');
    expect(poolState(compile(mutatePoolEntries(adopted, poolPatch('perks', late, 'withdraw'))), 'perks', late)).toBe('cutoff');
  });

  it('knows the groups that exclude each other, and texts without content', () => {
    expect(exclusiveWithOf(saved, 'tier-1')).toEqual(['tier-2', 'tier-3', 'tier-4', 'tier-5']);
    expect(cleanText({ en: 'x', ja: ' ' })).toEqual({ en: 'x' });
    expect(cleanText({ en: '' })).toBeNull();
    expect(sameText('', undefined)).toBe(true);
  });
});

const GENERAL: MutationScope = { kind: 'general' };
const TIER_5: MutationScope = { kind: 'group', groupSlug: 'tier-5' };
const WRAITH: MutationScope = { kind: 'killer', killerSlug: 'the_wraith' };

describe('whole lists', () => {
  const category = 'survivor_perks';
  const listOf = (files: BalancingFileMap, scope = GENERAL) => ruleListState(rulesOfScope(compile(files), scope)?.rules[category]);
  const universe = listableSlugs(saved, getCatalog(), GENERAL, category);
  const bannedNow = (files: BalancingFileMap) => compile(files).baseline.rules.survivor_perks.banned.toSorted();

  it('change their kind without changing what is allowed, and keep comments and exceptions', () => {
    const except = { scope: GENERAL, category, restriction: { kind: 'blacklist', slug: 'alert' }, target: { killer: 'the_nurse' }, action: 'add' } as const;
    const start = mutateRuleException(base, except);
    const before = listOf(start);
    const whitelist = convertRuleList(before, 'whitelist', universe);
    const block = compile(start).general.rules[category];
    expect(previewRuleList(block, whitelist, universe)).toEqual({ banned: [], lifted: [], keptExceptions: 1, endedExceptions: 0 });
    const files = runOperations(start, ruleListEdit(GENERAL, category, before, whitelist));
    expect(listOf(files)).toEqual(whitelist);
    expect(bannedNow(files)).toEqual(bannedNow(start));
    expect(files['general.yaml']).toContain('# Each perk once per team');
    expect(authoredVerdict(compile(files).general, category, 'alert').exceptions).toEqual([{ slug: 'alert', killer: 'the_nurse' }]);
    const back = runOperations(files, ruleListEdit(GENERAL, category, whitelist, convertRuleList(whitelist, 'blacklist', universe)));
    expect(sameRuleList(listOf(back), before)).toBe(true);
    expect(authoredVerdict(compile(back).general, category, 'alert').exceptions).toEqual([{ killer: 'the_nurse' }]);
  });

  it('say beforehand what becomes banned or allowed', () => {
    const block = saved.general.rules[category];
    const before = ruleListState(block);
    expect(previewRuleList(block, { list: null, slugs: [] }, universe)).toMatchObject({ banned: [], lifted: expect.arrayContaining(before.slugs) });
    expect(previewRuleList(block, { list: 'whitelist', slugs: [] }, universe).banned.toSorted()).toEqual(free.filter((slug) => universe.includes(slug)).toSorted());
    const cleared = runOperations(base, ruleListEdit(GENERAL, category, before, { list: null, slugs: [] }));
    expect(listOf(cleared)).toEqual({ list: null, slugs: [] });
    expect(bannedNow(cleared)).toEqual([]);
  });

  it('are merged with entries that somebody else added, but never replace a list unseen', () => {
    const before = listOf(base);
    const extended: RuleListState = { list: 'blacklist', slugs: [...before.slugs.slice(1), first] };
    const switched = convertRuleList(before, 'whitelist', universe);
    const theirs = banPerk(second)(base);
    const bulk = rebaseDraft(edit(createDraft(base, 7), running(ruleListEdit(GENERAL, category, before, extended))), theirs, 8);
    expect(bulk.failed).toEqual([]);
    expect(sameRuleList(listOf(draftFiles(bulk.draft)), { list: 'blacklist', slugs: [...extended.slugs, second] })).toBe(true);
    const replacing = rebaseDraft(edit(createDraft(base, 7), running(ruleListEdit(GENERAL, category, before, switched))), theirs, 8);
    expect(replacing.failed).toHaveLength(1);
    expect(draftFiles(replacing.draft)).toEqual(theirs);
  });

  it('edit a whitelist by its entries', () => {
    const before = ruleListState(saved.general.rules.survivor_items);
    expect(before.list).toBe('whitelist');
    const after: RuleListState = { list: 'whitelist', slugs: [...before.slugs.slice(1), 'camping_aid_kit'] };
    const files = runOperations(base, ruleListEdit(GENERAL, 'survivor_items', before, after));
    expect(sameRuleList(ruleListState(compile(files).general.rules.survivor_items), after)).toBe(true);
  });

  it('keep the effect of rarities on a whitelist, and show their changes', () => {
    const addons = 'survivor_item_addons';
    const start = mutateRuleList(base, { scope: GENERAL, category: addons, list: 'whitelist', slugs: [], rarities: [{ rarity: 'common' }] });
    const all = listableSlugs(saved, getCatalog(), GENERAL, addons);
    const common = all.filter((slug) => getCatalog().itemAddons[slug]!.rarity === 'common');
    const block = compile(start).general.rules[addons];
    const before = ruleListState(block);
    expect(before).toEqual({ list: 'whitelist', slugs: [], rarities: [{ rarity: 'common' }] });
    expect(authoredVerdict(compile(start).general, addons, common[0]!)).toMatchObject({ banned: false, allowedBy: { rarity: 'common' } });
    const blacklist = convertRuleList(before, 'blacklist', all);
    expect(blacklist).toEqual({ list: 'blacklist', slugs: all.filter((slug) => !common.includes(slug)) });
    expect(previewRuleList(block, blacklist, all)).toMatchObject({ banned: [], lifted: [] });
    const switched = runOperations(start, ruleListEdit(GENERAL, addons, before, blacklist));
    expect(compile(switched).baseline.rules[addons].allowed).toEqual(compile(start).baseline.rules[addons].allowed);

    const wider: RuleListState = { ...before, rarities: [{ rarity: 'common' }, { rarity: 'event', itemType: 'med_kit' }] };
    expect(sameRuleList(before, wider)).toBe(false);
    const files = runOperations(start, ruleListEdit(GENERAL, addons, before, wider));
    expect(ruleListState(compile(files).general.rules[addons])).toEqual(wider);
    const cleared = runOperations(files, ruleListEdit(GENERAL, addons, wider, { list: 'whitelist', slugs: [common[0]!] }));
    expect(ruleListState(compile(cleared).general.rules[addons])).toEqual({ list: 'whitelist', slugs: [common[0]] });
    // The name goes, although the rarity still allows the add-on.
    const both: RuleListState = { ...before, slugs: [common[0]!] };
    const named = mutateRuleList(start, { scope: GENERAL, category: addons, ...both, list: 'whitelist' });
    expect(ruleListState(compile(named).general.rules[addons])).toEqual(both);
    const unnamed = runOperations(named, ruleListEdit(GENERAL, addons, both, before));
    expect(ruleListState(compile(unnamed).general.rules[addons])).toEqual(before);
  });

  it('offer power add-ons of the scope only, and never in the General rules', () => {
    const own = listableSlugs(saved, getCatalog(), WRAITH, 'killer_power_addons');
    expect(own.length).toBeGreaterThan(0);
    expect(own.every((slug) => getCatalog().powerAddons[slug]!.killerSlug === 'the_wraith')).toBe(true);
    const group = listableSlugs(saved, getCatalog(), TIER_5, 'killer_power_addons');
    expect(group).toEqual(expect.arrayContaining(own));
    expect(group.some((slug) => getCatalog().powerAddons[slug]!.killerSlug === 'the_trapper')).toBe(false);
    const none: RuleListState = { list: null, slugs: [] };
    expect(() => runOperations(base, ruleListEdit(GENERAL, 'killer_power_addons', none, { list: 'blacklist', slugs: own }))).toThrow(/group or killer scope/);
  });
});

describe('changes that are asked about first', () => {
  it('names what an edit moves out of the pool and into it', () => {
    const off = compile(mutatePoolEntries(base, poolPatch('killers', 'the_nurse', 'disable')));
    expect(poolShifts(saved, off).find(({ category }) => category === 'killers')).toEqual({ category: 'killers', left: ['the_nurse'], joined: [] });
    expect(poolShifts(off, saved).find(({ category }) => category === 'killers')).toEqual({ category: 'killers', left: [], joined: ['the_nurse'] });
    expect(poolShifts(saved, saved)).toEqual([]);
    const cut = poolShifts(saved, compile(mutatePoolCutoff(base, { untilDate: '2016-06-14' })));
    expect(cut.map(({ category }) => category)).toEqual(expect.arrayContaining(['killers', 'perks', 'maps']));
  });

  it('are lists of another kind, long changes and empty whitelists, but not single entries', () => {
    const slugs = Array.from({ length: 12 }, (_, index) => `perk_${index}`);
    const list = (kind: 'whitelist' | 'blacklist' | null, count: number): RuleListState => ({ list: kind, slugs: slugs.slice(0, count) });
    const none = { banned: [], lifted: [] };
    expect(isFarReaching(list('blacklist', 3), list('blacklist', 4), { banned: [slugs[3]!], lifted: [] })).toBe(false);
    expect(isFarReaching(list('blacklist', 1), list('blacklist', 11), { banned: slugs.slice(1, 11), lifted: [] })).toBe(true);
    expect(isFarReaching(list('blacklist', 3), list('whitelist', 3), none)).toBe(true);
    expect(isFarReaching(list('whitelist', 1), list('whitelist', 0), { banned: [slugs[0]!], lifted: [] })).toBe(true);
  });

  it('leave no trace when a new ban of a killer is lifted again', () => {
    const banned = mutateKillerSettings(base, 'the_nurse', { disabled: true });
    expect(compile(banned).killers.the_nurse!.status).toBe('banned');
    expect(mutateKillerSettings(banned, 'the_nurse', { disabled: null })).toEqual(base);
  });
});

describe('what a draft changes', () => {
  const NURSE = { kind: 'killer', killerSlug: 'the_nurse' } as const;
  const changed = (...mutations: FileMutation[]) => draftChanges(saved, compile(draftFiles(edit(createDraft(base, 7), ...mutations))));
  const status = (disabled: true | null): FileMutation => (files) => mutateKillerSettings(files, 'the_nurse', { disabled });

  it('is empty at first, and once an edit was reversed', () => {
    expect(draftChanges(saved, saved)).toEqual([]);
    expect(changed(status(true), status(null))).toEqual([]);
    expect(changed(banPerk(first), unbanPerk(first))).toEqual([]);
  });

  it('names a rarity that a whitelist came to allow', () => {
    const scope = { kind: 'killer', killerSlug: 'the_wraith' } as const;
    const list = (...rarities: { rarity: 'common' | 'event' }[]): FileMutation => (files) =>
      mutateRuleList(files, { scope, category: 'killer_power_addons', list: 'whitelist', slugs: [], rarities });
    const before = compile(draftFiles(edit(createDraft(base, 7), list({ rarity: 'common' }))));
    const after = compile(draftFiles(edit(createDraft(base, 7), list({ rarity: 'common' }, { rarity: 'event' }))));
    expect(draftChanges(before, after)).toMatchObject([
      { subject: { kind: 'allowedRarity', category: 'killer_power_addons', allowance: { rarity: 'event' } }, before: { state: 'unlisted' }, after: { state: 'listed' } },
    ]);
  });

  it('names each entry with its state before and after', () => {
    expect(changed(banPerk(first))).toEqual([
      {
        id: `general|entry:survivor_perks:${first}`,
        scope: { kind: 'general' },
        subject: { kind: 'entry', category: 'survivor_perks', slug: first },
        before: { is: 'state', state: 'none' },
        after: { is: 'state', state: 'banned' },
      },
    ]);
    expect(changed(status(true))).toMatchObject([{ scope: NURSE, subject: { kind: 'status' }, before: { state: 'allowed' }, after: { state: 'banned' } }]);
    const exempt: FileMutation = (files) =>
      mutateRuleException(files, { scope: { kind: 'general' }, category: 'survivor_perks', restriction: { kind: 'blacklist', slug: first }, target: { killer: 'the_nurse' }, action: 'add' });
    expect(changed(banPerk(first), exempt)).toMatchObject([{ after: { state: 'banned', except: [{ killer: 'the_nurse' }] } }]);
  });

  it('is one change for a move between groups, for a list of another kind, and for a new group', () => {
    const [group] = saved.killers.the_nurse!.groupSlugs!;
    const other = exclusiveWithOf(saved, group!)[0]!;
    expect(changed((files) => mutateKillerGroups(files, 'the_nurse', { add: [other] }))).toMatchObject([{ scope: NURSE, subject: { kind: 'groups' }, before: { slugs: [group] }, after: { slugs: [other] } }]);
    const whitelist: FileMutation = (files) => mutateRuleList(files, { scope: NURSE, category: 'survivor_perks', list: 'whitelist', slugs: [first, second] });
    expect(changed(whitelist).filter(({ subject }) => 'category' in subject && subject.category === 'survivor_perks')).toMatchObject([{ subject: { kind: 'list' }, after: { list: 'whitelist', count: 2 } }]);
    expect(changed((files) => mutateGroup(files, { groupSlug: 'extra', action: 'create', name: 'Extra' }))).toMatchObject([{ scope: { kind: 'group', groupSlug: 'extra' }, subject: { kind: 'group' }, after: { state: 'created' } }]);
  });

  it('covers settings, notes, maps, limits and the pool, but not what a cutoff takes along', () => {
    const kinds = (...mutations: FileMutation[]) => changed(...mutations).map(({ scope, subject }) => `${scope.kind}:${subject.kind}`);
    expect(kinds((files) => mutateKillerSettings(files, 'the_nurse', { notes: 'New', antiFacecampPermitted: !saved.killers.the_nurse!.antiFacecampPermitted || null }))).toEqual(
      expect.arrayContaining(['killer:antiFacecamp', 'killer:notes']),
    );
    expect(kinds((files) => mutateKillerSettings(files, 'the_wraith', { maps: { blacklist: ['family_residence'] } }))).toHaveLength(1);
    expect(kinds((files) => mutateTeamConstraints(files, { scope: WRAITH, patch: { itemTypeCaps: { med_kit: 1 } } }))).toEqual(['killer:limit']);
    expect(kinds((files) => mutatePoolEntries(files, poolPatch('killers', 'the_nurse', 'disable')))).toEqual(['pool:poolEntry']);
    expect(kinds((files) => mutatePoolCutoff(files, { untilDate: '2016-06-14' }))).toEqual(['pool:untilDate']);
  });

  describe('in notes, reasons and deleted groups', () => {
    const GENERAL: MutationScope = { kind: 'general' };
    const reasoned = (slug: string, reason: string | null): FileMutation => (files) =>
      mutateReason(files, { scope: GENERAL, entry: { kind: 'entry', category: 'survivor_perks', slug }, reason });
    const changesOf = (draft: ProjectDraft) => {
      const files = draftFiles(draft);
      return draftChanges(compile(draft.base), compile(files), { before: reasonsIn(draft.base), after: reasonsIn(files) });
    };
    const start = createDraft(base, 7);

    it('covers the notes of the General rules', () => {
      expect(changesOf(edit(start, (files) => mutateGeneralNotes(files, 'Be on time')))).toMatchObject([{ id: 'general|notes', after: { is: 'text', text: 'Be on time' } }]);
    });

    it('makes the reason a part of its ban, which is taken back with it', () => {
      const draft = edit(start, banPerk(first), reasoned(first, 'Too strong'), banPerk(second));
      const id = `general|entry:survivor_perks:${first}`;
      expect(changesOf(draft).find((change) => change.id === id)).toMatchObject({ before: { state: 'none' }, after: { state: 'banned', reason: 'Too strong' } });
      const taken = takeBackChange(project, draft, id)!;
      expect(taken).toMatchObject({ labels: ['edit 1', 'edit 2'], others: 0 });
      expect(draftFiles(taken.draft)).toEqual(banPerk(second)(base));
    });

    it('covers the reasons of the pool and of whitelists', () => {
      const pool: ReasonScope = { kind: 'pool' };
      const why = (scope: ReasonScope, entry: ReasonedEntry): FileMutation => (files) => mutateReason(files, { scope, entry, reason: 'Why' });
      const saved = createDraft(
        [
          (files: BalancingFileMap) => mutatePoolEntries(files, { add: { excludeChapters: ['chapter_1'], disabledKillers: ['the_nurse'], includePerks: [first] } }),
          (files: BalancingFileMap) => mutatePoolCutoff(files, { maps: { whitelist: ['family_residence', 'dead_dawg_saloon'] } }),
          (files: BalancingFileMap) => mutateRuleList(files, { scope: GENERAL, category: 'survivor_items', list: 'whitelist', slugs: ['chinese_firecracker'] }),
        ].reduce((files, change) => change(files), base),
        7,
      );
      const reasons: [string, string, FileMutation][] = [
        ['pool|chapter:chapter_1', 'excluded', why(pool, { kind: 'pool', list: 'excludeChapters', slug: 'chapter_1' })],
        ['pool|entry:maps:family_residence', 'listed', why(pool, { kind: 'entry', category: 'maps', slug: 'family_residence' })],
        ['pool|pool:killers:the_nurse', 'disabled', why(pool, poolListed('killers', 'disabled', 'the_nurse'))],
        [`pool|pool:perks:${first}`, 'included', why(pool, poolListed('perks', 'included', first))],
        ['general|entry:survivor_items:chinese_firecracker', 'listed', why(GENERAL, { kind: 'entry', category: 'survivor_items', slug: 'chinese_firecracker' })],
      ];
      const draft = edit(saved, ...reasons.map(([, , write]) => write));
      const changes = changesOf(draft);
      expect(changes.map(({ id }) => id).sort()).toEqual(reasons.map(([id]) => id).sort());
      for (const [id, state] of reasons) expect(changes.find((change) => change.id === id)).toMatchObject({ before: { state }, after: { state, reason: 'Why' } });
      expect(takeBackChange(project, draft, reasons[0]![0])).toMatchObject({ others: 0 });
    });

    it('takes back a reason alone where the ban was saved before', () => {
      const banned = createDraft(banPerk(first)(base), 7);
      const draft = edit(banned, reasoned(first, 'Too strong'));
      const [change, ...others] = changesOf(draft);
      expect(others).toEqual([]);
      expect(change).toMatchObject({ before: { state: 'banned' }, after: { state: 'banned', reason: 'Too strong' } });
      expect(draftFiles(takeBackChange(project, draft, change!.id)!.draft)).toEqual(banned.base);
      expect(changesOf(edit(draft, reasoned(first, null)))).toEqual([]);
    });

    it('is one change for a deleted group, and comes back with everything that went with it', () => {
      const draft = edit(start, (files) => deleteGroup(files, 'tier-1'), banPerk(first));
      const own = changesOf(draft).filter(({ scope }) => scope.kind === 'group' && scope.groupSlug === 'tier-1');
      expect(own).toMatchObject([{ id: 'group:tier-1|group', before: { is: 'text' }, after: { is: 'state', state: 'deleted' } }]);
      expect(draftFiles(takeBackChange(project, draft, own[0]!.id)!.draft)).toEqual(banPerk(first)(base));
    });
  });

  describe('taking one change back', () => {
    const idOf = (perk: string) => `general|entry:survivor_perks:${perk}`;

    it('leaves the other edits, also later ones in the same file', () => {
      const draft = edit(createDraft(base, 7), banPerk(first), banPerk(second), status(true));
      const taken = takeBackChange(project, draft, idOf(first))!;
      expect(taken).toMatchObject({ labels: ['edit 1'], others: 0 });
      expect(draftFiles(taken.draft)).toEqual(draftFiles(edit(createDraft(base, 7), banPerk(second), status(true))));
      // It can be done again.
      expect(draftChanges(saved, compile(draftFiles(redoEdit(taken.draft))))).toHaveLength(3);
    });

    it('restores a lifted ban with its exceptions and comments', () => {
      const entry = saved.general.rules.survivor_perks!.blacklist[0]!.slug;
      const draft = edit(createDraft(base, 7), unbanPerk(entry), banPerk(first));
      expect(draftFiles(takeBackChange(project, draft, idOf(entry))!.draft)).toEqual(banPerk(first)(base));
    });

    it('says how many other changes the same edit made', () => {
      const both: FileMutation = (files) => banPerk(second)(banPerk(first)(files));
      const taken = takeBackChange(project, edit(createDraft(base, 7), both), idOf(first))!;
      expect(taken.others).toBe(1);
      expect(draftFiles(taken.draft)).toEqual(base);
    });

    it('is refused when a later edit builds on it', () => {
      const create: FileMutation = (files) => mutateGroup(files, { groupSlug: 'extra', action: 'create', name: 'Extra' });
      const join: FileMutation = (files) => mutateKillerGroups(files, 'the_nurse', { add: ['extra'] });
      const draft = edit(createDraft(base, 7), create, join);
      expect(takeBackChange(project, draft, 'group:extra|group')).toBeNull();
      expect(takeBackChange(project, draft, 'nothing|of:the:kind')).toBeNull();
    });
  });

  it('can be redone after an undo, until there is a new edit', () => {
    const draft = edit(createDraft(base, 7), banPerk(first), banPerk(second));
    const undone = undoEdit(undoEdit(draft));
    expect(draftFiles(redoEdit(undone))).toEqual(draftFiles(edit(createDraft(base, 7), banPerk(first))));
    expect(draftFiles(redoEdit(redoEdit(undone)))).toEqual(draftFiles(draft));
    expect(redoEdit(draft)).toBe(draft);
    expect(edit(undone, status(true)).undone).toEqual([]);
  });

  it('moves several entries in and out of the pool at once', () => {
    const [one, two] = ['the_nurse', 'the_wraith'];
    const off = mutatePoolEntries(base, poolPatches('killers', [one, two].map((slug) => ({ slug: slug!, action: 'disable' }))));
    for (const slug of [one, two]) expect(poolState(compile(off), 'killers', slug!)).toBe('disabled');
    const on = mutatePoolEntries(off, poolPatches('killers', [one, two].map((slug) => ({ slug: slug!, action: poolEntry('disabled') }))));
    expect(draftChanges(saved, compile(on))).toEqual([]);
  });
});

describe('input that is not in the draft yet', () => {
  const inputs = (answer: boolean) => {
    const confirm = vi.fn(async () => answer);
    return { confirm, pending: createPendingInputs(confirm, (key) => key) };
  };

  it('is asked about only while there is some, and kept when the person stays', async () => {
    const { confirm, pending } = inputs(false);
    expect(await pending.confirmLoss()).toBe(true);
    expect(await pending.confirmOmission()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    const withdraw = pending.add('a', 'Notes');
    expect(await pending.confirmLoss()).toBe(false);
    expect(await pending.confirmOmission()).toBe(false);
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ effects: [{ text: 'Notes' }] }));
    expect(pending.labels()).toEqual(['Notes']);
    withdraw();
    expect(pending.labels()).toEqual([]);
  });

  it('is asked about once, and one form alone where only that one closes', async () => {
    const { confirm, pending } = inputs(true);
    pending.add('a', 'Notes');
    pending.add('b', 'List');
    expect(await pending.confirmLoss('Other')).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
    expect(await pending.confirmLoss('List')).toBe(true);
    expect(pending.labels()).toEqual(['Notes']);
    // Saving goes on without the input, which stays in its form.
    expect(await pending.confirmOmission()).toBe(true);
    expect(pending.labels()).toEqual(['Notes']);
    expect(await pending.confirmLoss()).toBe(true);
    expect(await pending.confirmLoss()).toBe(true);
    expect(confirm).toHaveBeenCalledTimes(3);
  });

  it('is closed by another tab, killer, part of a killer or group, but not by a filter', () => {
    const killers = { tab: 'killers', killer: 'the_nurse', edit: 1 };
    for (const next of [{ ...killers, tab: 'health' }, { ...killers, killer: 'the_blight' }, { ...killers, section: 'maps' }, { ...killers, edit: undefined }, { ...killers, mode: 'player' }]) {
      expect(closesForms(killers, next)).toBe(true);
    }
    expect(closesForms(killers, { ...killers, category: 'maps', base: 'saved' })).toBe(false);
    // Each page has parts of its own, and a filter of the search closes nothing.
    expect(closesForms({ tab: 'general' }, { tab: 'general', generalSection: 'offerings' })).toBe(true);
    expect(closesForms({ tab: 'groups' }, { tab: 'groups', groupSection: 'limits' })).toBe(true);
    expect(closesForms({ tab: 'pool' }, { tab: 'pool', poolSection: 'maps' })).toBe(true);
    expect(closesForms({ tab: 'general' }, { tab: 'general', poolSection: 'maps' })).toBe(false);
    expect(closesForms({ tab: 'equipment', entity: 'dead_hard' }, { tab: 'equipment', entity: 'dead_hard', filter: 'offerings' })).toBe(false);
    expect(closesForms({ tab: 'equipment', entity: 'dead_hard' }, { tab: 'equipment', entity: 'lithe' })).toBe(true);
  });
});

describe('combination bans', () => {
  const combo = [first, second] as const;
  const ban = (scope: MutationScope, kind: keyof typeof COMBO_TARGETS, perks: readonly [string, string]): FileMutation => (files) =>
    mutateComboRule(files, { scope, ...COMBO_TARGETS[kind], action: 'add', combo: perks });

  it('are found in the file that sets them, in any order of the perks', () => {
    const draft = edit(createDraft(base, 7), ban(GENERAL, 'survivorTeamCombos', [first, second]), ban(WRAITH, 'killerCombos', ['agitation', 'hex_ruin']));
    const ruleset = compile(draftFiles(draft));
    expect(hasCombo(ruleset.general, 'survivorTeamCombos', [second, first])).toBe(true);
    expect(hasCombo(ruleset.general, 'survivorCombos', combo)).toBe(false);
    expect(hasCombo(ruleset.general, 'survivorTeamCombos', [first])).toBe(false);
    expect(authoredCombos(ruleset.general, first)).toEqual([{ kind: 'survivorTeamCombos', perks: [first, second], except: [] }]);
    expect(authoredCombos(rulesOfScope(ruleset, WRAITH), 'agitation')).toMatchObject([{ kind: 'killerCombos' }]);
    expect(draftFiles(undoEdit(undoEdit(draft)))).toEqual(base);
  });

  it('take exceptions, except in a killer file and for the group itself', () => {
    const except = (scope: MutationScope, target: { killer: string } | { group: string }): FileMutation => (files) =>
      mutateComboRule(files, { scope, ...COMBO_TARGETS.survivorCombos, action: 'add_exception', combo, target });
    const files = except(GENERAL, { group: 'tier-5' })(ban(GENERAL, 'survivorCombos', [first, second])(base));
    expect(authoredCombos(compile(files).general, first)[0]!.except).toEqual([{ group: 'tier-5' }]);
    expect(() => except(TIER_5, { group: 'tier-5' })(ban(TIER_5, 'survivorCombos', [first, second])(base))).toThrow(/exempting the whole group/);
    expect(() => except(WRAITH, { killer: 'the_wraith' })(ban(WRAITH, 'survivorCombos', [first, second])(base))).toThrow(/one killer only/);
    // The ban is gone from the newer files: the exception no longer fits.
    expect(rebaseDraft(edit(createDraft(files, 7), except(GENERAL, { killer: 'the_nurse' })), base, 8).failed).toHaveLength(1);
  });
});

describe('lists of maps', () => {
  const catalog = getCatalog();
  const [one, two, three] = ['family_residence', 'dead_dawg_saloon', 'coal_tower_1'] as const;
  const NONE: RuleListState = { list: null, slugs: [] };
  const nurse = (files: BalancingFileMap) => compile(files).killers.the_nurse!;

  it('switch the pool between kinds with the same effect', () => {
    const blacklist = runOperations(base, poolMapListEdit(poolMapListState(saved), { list: 'blacklist', slugs: [one] }));
    const banned = compile(blacklist);
    expect(poolMapListState(banned)).toEqual({ list: 'blacklist', slugs: [one] });
    const current = poolMapListState(banned);
    const next = convertRuleList(current, 'whitelist', listableMaps(banned, catalog, 'pool'));
    const listed = compile(runOperations(blacklist, poolMapListEdit(current, next)));
    expect(listed.pool.mapList!.list).toBe('whitelist');
    expect(listed.pool.outOfPool.maps).toEqual(banned.pool.outOfPool.maps);
    expect(poolState(listed, 'maps', one)).toBe('unlisted');
    expect(poolState(listed, 'maps', two)).toBe('in');
    expect(listableMaps(listed, catalog, 'pool')).toContain(one);
    expect(listableMaps(listed, catalog, 'killer')).not.toContain(one);
  });

  it('switch single maps of the pool off and on next to a whitelist', () => {
    const files = runOperations(base, poolMapListEdit(NONE, { list: 'whitelist', slugs: [one, two] }));
    const off = mutatePoolEntries(files, poolPatch('maps', one, 'disable'));
    expect(poolMapListState(compile(off))).toEqual({ list: 'whitelist', slugs: [two] });
    expect(poolState(compile(off), 'maps', one)).toBe('unlisted');
    expect(poolState(compile(mutatePoolEntries(off, poolPatch('maps', one, 'enable'))), 'maps', one)).toBe('in');
  });

  it('withdraw the adoption of maps that the new list leaves out', () => {
    const adopted = mutatePoolEntries(base, poolPatch('maps', one, 'adopt'));
    for (const after of [{ list: 'whitelist', slugs: [two] }, { list: 'blacklist', slugs: [one] }] as const) {
      expect(compile(runOperations(adopted, poolMapListEdit(NONE, { ...after, slugs: [...after.slugs] }))).pool.included.maps).toEqual([]);
    }
  });

  it('write only the entries that differ, so that they fit a list somebody else extended', () => {
    const start = mutateKillerSettings(base, 'the_nurse', { maps: { blacklist: [one] } });
    const change = running(killerMapListEdit('the_nurse', mapListState(nurse(start).mapList), { list: 'blacklist', slugs: [two] }));
    const theirs = mutateKillerSettings(start, 'the_nurse', { removeMaps: [three] });
    const { draft, failed } = rebaseDraft(edit(createDraft(start, 7), change), theirs, 8);
    expect(failed).toEqual([]);
    expect(nurse(draftFiles(draft)).mapList!.slugs.toSorted()).toEqual([three, two].toSorted());
  });

  it('do not replace another kind of list that somebody else changed', () => {
    const start = mutateKillerSettings(base, 'the_nurse', { maps: [one, two] });
    const change = running(killerMapListEdit('the_nurse', mapListState(nurse(start).mapList), { list: 'blacklist', slugs: [three] }));
    const { failed } = rebaseDraft(edit(createDraft(start, 7), change), mutateKillerSettings(start, 'the_nurse', { addMaps: [three] }), 8);
    expect(failed).toHaveLength(1);
  });

  it('ban every map when a killer whitelist is emptied, also a plain one', () => {
    const start = mutateKillerSettings(base, 'the_nurse', { maps: [one, two] });
    const emptied = runOperations(start, killerMapListEdit('the_nurse', mapListState(nurse(start).mapList), { list: 'whitelist', slugs: [] }));
    expect(nurse(emptied).maps.allowed).toEqual([]);
    expect(nurse(runOperations(emptied, killerMapListEdit('the_nurse', mapListState(nurse(emptied).mapList), NONE))).mapsRestricted).toBe(false);
  });
});

describe('team limits', () => {
  const set = (files: BalancingFileMap, scope: MutationScope, limit: TeamLimit, value: number | null) =>
    mutateTeamConstraints(files, { scope, patch: limitPatch(limit, value) });
  const medKits: TeamLimit = { limit: 'item_type_cap', key: 'med_kit' };
  const copies: TeamLimit = { limit: 'max_perk_repetition' };
  const perk: TeamLimit = { limit: 'perk_repetition', key: first };

  it('come from the strictest broader file', () => {
    expect(broaderLimit(saved, GENERAL, medKits)).toBeUndefined();
    expect(broaderLimit(saved, TIER_5, medKits)).toEqual({ value: 1, scope: GENERAL });
    expect(broaderLimit(saved, WRAITH, medKits)).toEqual({ value: 0, scope: TIER_5 });
    // A perk without a limit of its own follows the number of copies of its file.
    expect(broaderLimit(saved, TIER_5, perk)).toEqual({ value: 1, scope: GENERAL });
    const raised = compile(set(base, GENERAL, perk, 2));
    expect(broaderLimit(raised, TIER_5, perk)).toEqual({ value: 2, scope: GENERAL });
  });

  it('agree with the compiler about a looser value without effect', () => {
    const files = set(base, WRAITH, medKits, 3);
    const { ruleset, diagnostics } = compileDraft(project, files);
    expect(diagnostics.filter(({ code, file }) => code === 'overruled_team_limit' && file === 'killers/the_wraith.yaml')).toHaveLength(1);
    expect(ruleset!.killers.the_wraith!.teamConstraints.itemTypeCaps.med_kit).toBe(broaderLimit(ruleset!, WRAITH, medKits)!.value);
  });

  it('are set and cleared one by one', () => {
    const files = set(set(base, GENERAL, perk, 0), GENERAL, copies, 2);
    expect(compile(files).general.teamConstraints).toMatchObject({ maxPerkRepetition: 2, perkRepetitionOverrides: { [first]: 0 }, itemTypeCaps: { med_kit: 1 } });
    const cleared = compile(set(set(files, GENERAL, perk, null), GENERAL, copies, null)).general.teamConstraints!;
    expect(cleared.maxPerkRepetition).toBeUndefined();
    expect(cleared.perkRepetitionOverrides).toEqual({});
  });
});

describe('the catalog version', () => {
  it('can be any known one that the pool selection allows, newest first', () => {
    const catalog = { ...getCatalog(), version: '2026.12.10', versions: ['2026.1.1', '2026.9.30', '2026.12.10'] };
    expect(catalogChoices(catalog, saved)).toEqual([
      { version: '2026.12.10', available: true },
      { version: '2026.9.30', available: true },
      { version: '2026.1.1', available: false },
    ]);
  });
});

describe('the ways to start a project', () => {
  it('offers the live version only for a published slug, and then first', () => {
    expect(starterTemplates(false)).toEqual(['empty', 'published', 'sample', 'zip']);
    expect(effectiveTemplate(null, false)).toBe('empty');
    expect(effectiveTemplate(null, true)).toBe('live');
    expect(effectiveTemplate('published', true)).toBe('published');
    // The slug was changed to one that is not published.
    expect(effectiveTemplate('live', false)).toBe('empty');
  });

  it('offers GitHub only where it is set up, and uses it only for those who may', () => {
    expect(starterTemplates(true, true)).toEqual(['live', 'empty', 'published', 'sample', 'zip', 'github']);
    expect(effectiveTemplate('github', false, true)).toBe('github');
    expect(effectiveTemplate('github', false, false)).toBe('empty');
  });
});

describe('the sample league as a starter', () => {
  it('takes the name and slug of the project and still compiles', async () => {
    const files = await sampleStarterFiles('Friday "Night": Cup', 'friday');
    const { ruleset, diagnostics } = compileDraft({ slug: 'friday', owner: { kind: 'org' } as ProjectDetail['owner'] }, files);
    expect(ruleset).toMatchObject({ slug: 'friday', name: 'Friday "Night": Cup' });
    // True of the public example only.
    expect(ruleset!.description).toBeUndefined();
    expect(ruleset!.visibility.allowDataDownload).toBe(false);
    expect(files['manifest.yaml']).not.toContain('public example');
    expect(diagnostics.map(({ code }) => code)).not.toContain('file_name_mismatch');
    // A name without Latin letters gives no slug: the sample's stays, which personal projects may do.
    expect((await sampleStarterFiles('金曜カップ'))['manifest.yaml']).toContain('slug: sample-league');
  });
});

// --- Rendering -------------------------------------------------------------------

const nothing = () => undefined;
const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll("'", '&#x27;').replaceAll('"', '&quot;');
const text = (key: string, params?: Record<string, string | number>) => escape(formatMessage('en', key, params));
const go = { tab: nothing, killer: nothing, group: nothing, entity: nothing, compareFrom: nothing, open: nothing, select: nothing };

function page(search: PreviewSearch, files = base, blocker: 'github' | null = null) {
  const preview = draftPreview(project, createDraft(files, 7), server);
  return renderToStaticMarkup(
    createElement(
      I18nProvider,
      null,
      createElement(LoadedPreview, {
        input: {
          project,
          preview,
          search: { edit: 1, ...search },
          base: 'saved',
          comparison: draftComparison(preview, saved),
          comparisonError: null,
          gameLocale: 'en',
          go,
          editing: blocker ? null : { catalog: getCatalog(), apply: () => true, compile: () => null, pending: createPendingInputs(async () => true, (key) => key), reasons: reasonsIn(files), changes: draftChanges(saved, preview.ruleset, { before: reasonsIn(base), after: reasonsIn(files) }), takeBack: async () => undefined },
          editBlocker: blocker,
        },
        compareBases: ['saved', 'baseline'],
        loading: false,
        onRefresh: nothing,
        selection: { base: GENERAL_ONLY, targets: [] },
        onSelection: nothing,
        build: createTestBuild(),
        onBuild: nothing,
      }),
    ),
  );
}

describe('the preview in Edit Mode', () => {
  beforeEach(() => {
    useApp.mockReturnValue({ gameLocale: 'en', showToast: nothing, auth: { authenticated: true } });
  });

  it.each(PREVIEW_TABS)('renders the %s tab of the draft', (tab) => {
    const html = page({ tab });
    expect(html).toContain(text('studio.edit.badge', { revision: 7 }));
    expect(html).toContain(text('workspace.snapshot.saved'));
    expect(html).not.toMatch(/studio\.[a-z]/);
  });

  it('offers the edits of each tab', () => {
    // The overview leads to the places where rules are set, and holds none of their forms.
    const overview = page({});
    for (const place of PLACE_GROUPS[0].places) expect(overview).toContain(text(`studio.place.${place}.note`));
    expect(overview).not.toContain(text('studio.edit.generalHeading'));
    expect(page({ tab: 'general' })).toContain(text('studio.edit.generalHeading'));
    expect(page({ tab: 'pool' })).toContain(text('studio.edit.poolHeading'));
    const groups = page({ tab: 'groups', group: 'tier-1' });
    expect(groups).toContain(text('studio.edit.newGroup'));
    expect(groups).toContain(text('studio.edit.groupHeading'));
    const killer = (section?: KillerSection) => page({ tab: 'killers', killer: 'the_nurse', section });
    for (const key of ['studio.edit.antiFacecamp', 'studio.edit.notes.add']) expect(killer()).toContain(text(key));
    expect(killer('killer')).toContain(text('studio.edit.rarities', { category: text('explorer.category.killer_power_addons') }));
    for (const side of RULE_VIEWS) {
      for (const category of VIEW_CATEGORIES[side]) expect(killer(side)).toContain(`<section aria-label="${text(`explorer.category.${category}`)}"`);
    }
    for (const section of KILLER_SECTIONS) {
      expect(killer(section)).toContain(text('studio.edit.availability'));
      expect(killer(section)).not.toMatch(/studio\.[a-z]/);
    }
    // A power add-on is found here, but has its place on the page of its killer.
    const [addon] = Object.keys(getCatalog().powerAddons);
    expect(page({ tab: 'equipment', category: 'killer_power_addons' })).toContain(text('studio.equipment.powerNote'));
    expect(page({ tab: 'equipment', category: 'killer_power_addons', entity: addon })).toContain(text('studio.equipment.choose'));
    for (const category of LOOKUP_CATEGORIES) {
      const slug = (category === 'maps' ? saved.killers.the_nurse!.maps : saved.killers.the_nurse!.rules[category]).allowed[0]!;
      const html = page({ tab: 'equipment', category, entity: slug });
      expect(html).toContain(text('studio.edit.poolState.in'));
      expect(html).not.toMatch(/studio\.[a-z]/);
    }
    expect(LOOKUP_CATEGORIES).toHaveLength(RULE_CATEGORIES.length);
  });

  it('offers lists, combinations and team limits in every scope, and the catalog version', () => {
    const wraith = KILLER_SECTIONS.map((section) => page({ tab: 'killers', killer: 'the_wraith', section })).join('');
    const tabs = [
      GENERAL_SECTIONS.map((generalSection) => page({ tab: 'general', generalSection })).join(''),
      GROUP_SECTIONS.map((groupSection) => page({ tab: 'groups', group: 'tier-5', groupSection })).join(''),
      wraith,
    ];
    for (const html of tabs) {
      // Every scope offers the limits section (its nav label) and the per-perk repetition editor inside it.
      for (const key of ['studio.edit.list.open', 'studio.edit.combo.new', 'studio.section.limits', 'explorer.constraints.repetitionOverrides']) expect(html).toContain(text(key));
    }
    const pool = page({ tab: 'pool' });
    expect(pool).toContain(text('studio.edit.catalog.note'));
    expect(pool).toContain(text('studio.edit.catalog.newest', { version: getCatalog().version }));
    const perk = page({ tab: 'equipment', category: 'survivor_perks', entity: 'will_to_live' });
    expect(perk).toContain(text('studio.edit.combo.heading', { name: getCatalog().perks.will_to_live!.names.en! }));
    expect(page({ tab: 'equipment', category: 'survivor_items', entity: 'ranger_med_kit' })).not.toContain(text('studio.edit.combo.note'));
  });

  it('marks what is not saved next to its rule, also a ban that was lifted', () => {
    const entry = saved.general.rules.survivor_perks!.blacklist[0]!.slug;
    const mark = text('studio.edit.unsavedHere', { count: 1 });
    const inMenu = text('studio.place.unsaved', { count: 1 });
    expect(page({ tab: 'general' })).not.toContain(mark);
    expect(page({ tab: 'general' })).not.toContain(inMenu);
    const lifted = page({ tab: 'general', generalSection: 'survivor' }, unbanPerk(entry)(base));
    expect(lifted).toContain(mark);
    // The menu says where it is, from every place.
    expect(page({ tab: 'compare' }, unbanPerk(entry)(base))).toContain(inMenu);
    expect(lifted).toContain(`${text('studio.edit.takeBack')}: ${text('explorer.tab.general')}: ${escape(entityName(getCatalog(), 'perk', entry))}`);
    const nurse = page({ tab: 'killers', killer: 'the_nurse' }, mutateKillerSettings(base, 'the_nurse', { disabled: true }));
    expect(nurse).toContain(mark);
    expect(nurse).toContain(text('studio.edit.availability.banned'));
    expect(page({ tab: 'killers', killer: 'the_wraith' }, mutateKillerSettings(base, 'the_nurse', { disabled: true }))).not.toContain(mark);
  });

  it('counts what is not saved on each part of a killer, which shows only its own', () => {
    const slug = saved.killers.the_nurse!.rules.survivor_perks.allowed[0]!;
    const files = mutateKillerSettings(mutateEntityRule(base, { scope: { kind: 'killer', killerSlug: 'the_nurse' }, category: 'survivor_perks', action: 'ban', slugs: [slug] }), 'the_nurse', { notes: 'Hello' });
    const marks = (section?: KillerSection) => page({ tab: 'killers', killer: 'the_nurse', section }, files).split(`title="${text('studio.edit.unsavedHere', { count: 1 })}"`).length - 1;
    // The notes are above the parts, and marked there.
    expect(marks()).toBe(1);
    expect(page({ tab: 'killers', killer: 'the_nurse' }, files)).toContain(`${text('studio.edit.subject.notes')}:`);
    const entry = (section?: KillerSection) => page({ tab: 'killers', killer: 'the_nurse', section }, files).includes(text('studio.edit.liftBan', { name: entityName(getCatalog(), 'survivor_perks', slug) }));
    expect([entry(), entry('killer'), entry('survivor')]).toEqual([false, false, true]);
    const change = (subject: DraftChange['subject'], killerSlug = 'the_nurse') => sectionOfChange({ scope: { kind: 'killer', killerSlug }, subject } as DraftChange, { kind: 'killer', killerSlug: 'the_nurse' });
    expect(change({ kind: 'list', category: 'maps' })).toBe('maps');
    expect(change({ kind: 'rarity', category: 'killer_power_addons', rarity: 'rare' })).toBe('killer');
    expect(change({ kind: 'combo', combo: 'survivorTeamCombos', perks: [] })).toBe('survivor');
    for (const category of ['killer_offerings', 'survivor_offerings'] as const) expect(change({ kind: 'entry', category, slug: 'x' })).toBe('offerings');
    // Above the parts, and another killer's.
    expect(change({ kind: 'status' })).toBeUndefined();
    expect(change({ kind: 'notes' }, 'the_blight')).toBeUndefined();
  });

  it('has the notes at the top of the General rules, a group and a killer', () => {
    const places: [PreviewSearch, FileMutation][] = [
      [{ tab: 'general' }, (files) => mutateGeneralNotes(files, 'Hello')],
      [{ tab: 'groups', group: 'tier-5' }, (files) => mutateGroup(files, { groupSlug: 'tier-5', action: 'update', notes: 'Hello' })],
      [{ tab: 'killers', killer: 'the_nurse', section: 'maps' }, (files) => mutateKillerSettings(files, 'the_nurse', { notes: 'Hello' })],
    ];
    for (const [search, write] of places) {
      const html = page(search, write(base));
      expect(html).toContain('Hello');
      expect(html).toContain(text('studio.edit.notes.change'));
    }
  });

  it('shows the reason beside a ban, or a way to give one', () => {
    const name = (slug: string) => escape(entityName(getCatalog(), 'perk', slug));
    const files = mutateReason(banPerk(second)(banPerk(first)(base)), { scope: { kind: 'general' }, entry: { kind: 'entry', category: 'survivor_perks', slug: first }, reason: 'Too strong' });
    for (const html of [page({ tab: 'general', generalSection: 'survivor' }, files), page({ tab: 'equipment', category: 'survivor_perks', entity: first }, files)]) {
      expect(html).toContain('Too strong');
      expect(html).toContain(`aria-label="${text('studio.edit.reason.change')}: ${name(first)}"`);
    }
    expect(page({ tab: 'general', generalSection: 'survivor' }, files)).toContain(`aria-label="${text('studio.edit.reason.add')}: ${name(second)}"`);
    expect(page({ tab: 'general', generalSection: 'survivor' }, files)).toContain(text('studio.edit.value.reason', { state: text('studio.edit.value.banned'), reason: 'Too strong' }));
    const banned = page({ tab: 'killers', killer: 'the_nurse' }, mutateKillerSettings(base, 'the_nurse', { disabled: true }));
    expect(banned).toContain(`${text('studio.edit.reason.add')}…`);
  });

  it('offers a reason beside the entries of whitelists and of the pool', () => {
    const files = mutateReason(
      mutatePoolEntries(mutateRuleList(base, { scope: { kind: 'general' }, category: 'survivor_items', list: 'whitelist', slugs: ['chinese_firecracker'] }), {
        add: { disabledKillers: ['the_nurse'], excludeChapters: ['chapter_1'], includePerks: [first] },
      }),
      { scope: { kind: 'pool' }, entry: poolListed('killers', 'disabled', 'the_nurse'), reason: 'Not this time' },
    );
    const label = (key: string, name: string) => `aria-label="${text(key)}: ${escape(name)}"`;
    const nurse = label('studio.edit.reason.change', entityName(getCatalog(), 'killer', 'the_nurse'));
    const pool = page({ tab: 'pool' }, files);
    expect(pool).toContain(nurse);
    expect(page({ tab: 'general', generalSection: 'survivor' }, files)).toContain(label('studio.edit.reason.add', entityName(getCatalog(), 'item', 'chinese_firecracker')));
    expect(page({ tab: 'pool', poolSection: 'perks' }, files)).toContain(label('studio.edit.reason.add', entityName(getCatalog(), 'perk', first)));
    const killer = page({ tab: 'killers', killer: 'the_nurse' }, files);
    expect(killer).toContain(nurse);
    expect(killer).toContain('Not this time');
    expect(page({ tab: 'equipment', category: 'survivor_perks', entity: first }, files)).toContain(label('studio.edit.reason.add', entityName(getCatalog(), 'perk', first)));
  });

  it('bans whole rarities of item add-ons in every file, and lifts them where they are listed', () => {
    // Each names whom the rule of its file is for.
    const reached = (label: string, reach = text('studio.edit.reach.general')) => text('studio.edit.withReach', { label, reach });
    const tier = text('studio.edit.reach.group', { name: 'Tier 1' });
    const nurse = text('studio.edit.reach.killer', { name: entityName(getCatalog(), 'killer', 'the_nurse') });
    const toggles = (reach?: string) => `aria-label="${reached(text('studio.edit.rarities', { category: text('explorer.category.survivor_item_addons') }), reach)}"`;
    const lift = (rarity: string, reach?: string) => `aria-label="${reached(text('studio.edit.liftBan', { name: text(`studio.rarity.${rarity}`) }), reach)}"`;
    const general = page({ tab: 'general', generalSection: 'survivor' });
    expect(general).toContain(toggles());
    expect(general).toContain(lift('uncommon'));
    expect(general).not.toContain(lift('common'));
    expect(page({ tab: 'groups', group: 'tier-1', groupSection: 'survivor' })).toContain(toggles(tier));
    expect(page({ tab: 'killers', killer: 'the_nurse', section: 'survivor' })).toContain(toggles(nurse));
    // Power add-ons in a group's file can only be lifted.
    const power = text('studio.edit.rarities', { category: text('explorer.category.killer_power_addons') });
    const files = mutateRarityBan(base, { scope: { kind: 'group', groupSlug: 'tier-1' }, category: 'killer_power_addons', action: 'ban', rarities: ['event'] });
    const group = page({ tab: 'groups', group: 'tier-1', groupSection: 'killer' }, files);
    expect(group).toContain(lift('event', tier));
    expect(group).not.toContain(power);
  });

  it('has the offerings of both sides in one part of every page, apart from the sides', () => {
    const card = (side: 'killer' | 'survivor') => `<section aria-label="${text(`explorer.category.${side}_offerings`)}"`;
    const pages: [string, (section?: 'killer' | 'survivor' | 'offerings') => string][] = [
      ['general', (generalSection) => page({ tab: 'general', generalSection })],
      ['group', (groupSection) => page({ tab: 'groups', group: 'tier-1', groupSection })],
      ['killer', (section) => page({ tab: 'killers', killer: 'the_nurse', section })],
    ];
    for (const [scope, open] of pages) {
      const offerings = open('offerings');
      for (const side of ['killer', 'survivor'] as const) {
        expect(offerings).toContain(card(side));
        // Whom the rules are for: against one killer, the Survivors' offerings are easily taken for its own.
        expect(offerings).toContain(text(`studio.offerings.${scope}.${side}`));
        expect(open(side)).not.toContain(card('killer'));
        expect(open(side)).not.toContain(card('survivor'));
      }
      expect(offerings).not.toContain(text('studio.edit.combo.new'));
      expect(offerings).not.toMatch(/studio\.[a-z]/);
    }
  });

  it('shows an offering that both sides can use once, with rules and a verdict for each', () => {
    const slug = 'annotated_blueprint';
    const html = page({ tab: 'equipment', category: 'survivor_offerings', entity: slug });
    // A link that names either side, such as an older one, leads to the same page.
    expect(page({ tab: 'equipment', category: 'killer_offerings', entity: slug })).toBe(html.replaceAll('category=survivor_offerings', 'category=killer_offerings'));
    for (const side of ['killer', 'survivor'] as const) expect(html).toContain(`<section aria-label="${text(`studio.offerings.general.${side}`)}"`);
    expect(html.split(text('studio.edit.poolState.in')).length - 1).toBe(1);
    // One result, which tells the two sides apart.
    const results = page({ tab: 'equipment', filter: 'offerings' });
    const name = escape(entityName(getCatalog(), 'survivor_offerings', slug));
    expect(results.split(`>${name}</span>`).length - 1).toBe(1);
    const row = results.slice(results.indexOf(`>${name}</span>`)).split('</li>')[0]!;
    expect(row).toContain(`${text('studio.offerings.side.killer')}: ${text('studio.offerings.state.none')}`);
    expect(row).toContain(`${text('studio.offerings.side.survivor')}: `);
    expect(row.split(text('studio.offerings.state.none')).length - 1).toBe(1);
    // An edit of one side leaves the other as it is.
    const unlisted = mutateEntityRule(base, { scope: GENERAL, category: 'survivor_offerings', action: 'ban', slugs: [slug] });
    expect(compile(unlisted).baseline.rules.killer_offerings).toEqual(saved.baseline.rules.killer_offerings);
    const changes = draftChanges(saved, compile(unlisted));
    expect(changes.map((change) => sectionOfChange(change, { kind: 'general' }))).toEqual(['offerings']);
  });

  it('takes an offering out of the pool as one entry, and says whose it is', () => {
    const html = page({ tab: 'pool', poolSection: 'offerings' }, mutatePoolEntries(base, poolPatch('offerings', 'annotated_blueprint', 'disable')));
    expect(html).toContain(text('studio.offerings.side.both'));
    expect(html).toContain(text('studio.offerings.poolNote'));
    expect(html).toContain(text('studio.edit.add.poolOut', { category: text('explorer.view.offerings') }));
    expect(html).not.toContain(text('explorer.category.killer_offerings'));
  });

  it('counts a change on the part of the page that shows it', () => {
    const group = { kind: 'group', groupSlug: 'tier-1' } as const;
    const moved = draftChanges(saved, compile(mutateGroup(base, { groupSlug: 'tier-1', action: 'update', color: '#123456', notes: 'Hello' })));
    expect(moved.map((change) => sectionOfChange(change, group))).toEqual(['basics', 'basics']);
    const member = { id: 'x', scope: { kind: 'killer', killerSlug: 'the_nurse' }, subject: { kind: 'groups' }, before: { is: 'groups', slugs: [] }, after: { is: 'groups', slugs: ['tier-1'] } } as const;
    expect(sectionOfChange(member, group)).toBe('basics');
    expect(sectionOfChange(member, { kind: 'group', groupSlug: 'tier-2' })).toBeUndefined();
    const pool = draftChanges(saved, compile(mutatePoolEntries(base, poolPatch('perks', first, 'disable'))));
    expect(pool.map((change) => sectionOfChange(change, { kind: 'pool' }))).toEqual(['perks']);
  });

  it('says which edit the effect is foretold for', () => {
    const at = { tab: 'equipment', category: 'survivor_perks', entity: first } as const;
    const label = (action: 'ban' | 'unban') => text('studio.edit.withReach', { label: text(`studio.edit.impact.check.${action}`), reach: text('studio.edit.reach.general') });
    expect(page(at)).toContain(label('ban'));
    expect(page(at, banPerk(first)(base))).toContain(label('unban'));
    expect(page(at, banPerk(first)(base))).not.toContain(label('ban'));
  });

  it('offers to delete a group, and says that one is gone', () => {
    expect(page({ tab: 'groups', group: 'tier-1' })).toContain(`${text('studio.edit.deleteGroup')}…`);
    const html = page({ tab: 'groups', group: 'tier-1' }, deleteGroup(base, 'tier-1'));
    expect(html).toContain(text('studio.edit.value.deleted'));
    expect(html).not.toContain('groups/tier-1.yaml');
    const all = page({ tab: 'groups' }, saved.groups.reduce((files, { slug }) => deleteGroup(files, slug), base));
    expect(all).toContain(text('studio.groups.none'));
    expect(all).toContain(text('studio.edit.value.deleted'));
  });

  it('lets a group ban power add-ons only as far as its file does already', () => {
    const addon = Object.keys(getCatalog().powerAddons)[0]!;
    const card = `<section aria-label="${text('explorer.category.killer_power_addons')}"`;
    expect(page({ tab: 'groups', group: 'tier-1', groupSection: 'killer' })).not.toContain(card);
    const html = page({ tab: 'groups', group: 'tier-1', groupSection: 'killer' }, mutateEntityRule(base, { scope: { kind: 'group', groupSlug: 'tier-1' }, category: 'killer_power_addons', action: 'ban', slugs: [addon] }));
    expect(html).toContain(card);
    expect(html).toContain(text('studio.edit.liftBan', { name: entityName(getCatalog(), 'killer_power_addons', addon) }));
    expect(html).not.toContain(text('studio.edit.add.bans', { category: text('explorer.category.killer_power_addons') }));
  });

  it('tells a state from what changes it', () => {
    const html = page({ tab: 'killers', killer: 'the_nurse' });
    const around = (key: string) => html.slice(0, html.indexOf(text(key))).split('<').at(-1)!;
    const tagBefore = (key: string) => html.slice(0, html.indexOf(`>${text(key)}`));
    expect(tagBefore('studio.edit.availability.allowed').lastIndexOf('<button')).toBeLessThan(tagBefore('studio.edit.availability.allowed').lastIndexOf('</button>'));
    expect(around('studio.edit.availability.change')).toContain('span');
    expect(html).toContain(`${text('studio.edit.availability.change')}…`);
    // One way to rule a killer out, which then asks how.
    expect(html).not.toContain(text('studio.edit.poolAction.disable'));
  });

  it('keeps killers outside the pool within reach', () => {
    const files = mutatePoolEntries(base, poolPatch('killers', 'the_nurse', 'disable'));
    const html = page({ tab: 'killers', killer: 'the_blight' }, files);
    expect(html).toMatch(new RegExp(`<optgroup label="${text('studio.membership.outOfPool')}">.*value="the_nurse"`));
  });

  it('marks a team limit that a broader file overrules', () => {
    const files = mutateTeamConstraints(base, { scope: WRAITH, patch: { itemTypeCaps: { med_kit: 3 } } });
    const overruled = text('studio.edit.limit.overruled', { scope: resolveLocalizedText(saved.groups.find(({ slug }) => slug === 'tier-5')!.name, 'en'), value: 0 });
    expect(page({ tab: 'killers', killer: 'the_wraith', section: 'limits' }, files)).toContain(overruled);
    expect(page({ tab: 'killers', killer: 'the_wraith', section: 'limits' })).not.toContain(overruled);
  });

  it('offers no button to remove the last allowed map', () => {
    const maps = ['family_residence', 'dead_dawg_saloon'];
    const killer = (allowed: string[]) => page({ tab: 'killers', killer: 'the_nurse', section: 'maps' }, mutateKillerSettings(base, 'the_nurse', { maps: allowed }));
    const unlist = (map: string) => text('studio.edit.unlist', { name: entityName(getCatalog(), 'map', map) });
    for (const map of maps) expect(killer(maps)).toContain(unlist(map));
    expect(killer(maps)).not.toContain(text('studio.edit.mapsLast'));
    expect(killer([maps[0]!])).not.toContain(unlist(maps[0]!));
    for (const key of ['studio.edit.mapsLast', 'studio.edit.mapsAll']) expect(killer([maps[0]!])).toContain(text(key));
  });

  it('edits blacklists of maps, for a killer and for the pool', () => {
    const maps = ['family_residence', 'dead_dawg_saloon'];
    const takeOff = (map: string) => text('studio.edit.list.removeEntry', { name: entityName(getCatalog(), 'map', map) });
    const killer = (patch: { whitelist?: string[]; blacklist?: string[] }) => page({ tab: 'killers', killer: 'the_nurse', section: 'maps' }, mutateKillerSettings(base, 'the_nurse', { maps: patch }));
    const banned = killer({ blacklist: [maps[0]!] });
    for (const shown of [takeOff(maps[0]!), text('studio.edit.mapList.killer.blacklist'), text('studio.edit.mapsAll')]) expect(banned).toContain(shown);
    expect(banned).not.toContain(text('studio.edit.mapsLast'));
    expect(killer({ whitelist: [] })).toContain(text('studio.edit.mapList.killer.empty'));
    expect(killer({ blacklist: [] })).toContain(text('studio.edit.mapsAnyBlacklist'));

    const pool = (patch: { whitelist?: string[]; blacklist?: string[] } | null) => page({ tab: 'pool', poolSection: 'maps' }, mutatePoolCutoff(base, { maps: patch }));
    expect(pool(null)).toContain(text('studio.edit.mapList.pool.none'));
    expect(pool({ blacklist: maps })).toContain(text('studio.edit.mapList.pool.blacklist'));
    expect(pool({ whitelist: [] })).toContain(text('studio.edit.mapList.pool.empty'));
    const listed = pool({ whitelist: maps });
    for (const map of maps) expect(listed).toContain(text('studio.edit.unlist', { name: entityName(getCatalog(), 'map', map) }));
    for (const html of [banned, listed]) expect(html).not.toMatch(/(studio|explorer)\.[a-z]/);
  });

  it('explains why a project managed by GitHub is read-only, without any edit', () => {
    const html = page({ tab: 'general' }, base, 'github');
    expect(html).toContain(text('studio.edit.blocked.github'));
    expect(html).toContain(text('studio.edit.readOnly'));
    expect(html).not.toContain(text('studio.edit.generalHeading'));
  });
});

describe('the draft toolbar', () => {
  const controllerOf = (changes: Partial<DraftController>): DraftController => ({
    draft: edit(createDraft(base, 7), banPerk(first)),
    dirty: true,
    kept: true,
    restoredAt: null,
    dismissRestored: nothing,
    loadError: null,
    busy: null,
    conflict: false,
    failed: [],
    dismissFailed: nothing,
    notice: null,
    remark: nothing,
    dismissNotice: nothing,
    apply: () => true,
    undo: nothing,
    redo: nothing,
    takeBack: async () => undefined,
    discard: nothing,
    save: async () => undefined,
    rebase: async () => undefined,
    retry: nothing,
    ...changes,
  });
  const bar = (changes: Partial<DraftController>, props: { editing?: boolean; editable?: boolean; errors?: number; changes?: DraftChange[] } = {}) =>
    renderToStaticMarkup(
      createElement(I18nProvider, null, createElement(EditBar, { controller: controllerOf(changes), fileName: 'my-cup', editing: true, editable: true, onEdit: nothing, ...props })),
    );
  /** The opening tag of the save button, which has its full name also where only a short one shows. */
  const saveButton = (html: string) => html.match(/<button[^>]*>/g)!.find((tag) => tag.includes(`aria-label="${text('studio.edit.review')}…"`))!;

  it('counts the changes, and saves only when there are any', () => {
    const html = bar({});
    expect(html).toContain(text('studio.edit.unsaved', { count: 1 }));
    expect(html).toContain('edit 1');
    expect(saveButton(html)).not.toContain('disabled=""');
    const clean = bar({ draft: createDraft(base, 7), dirty: false });
    expect(clean).toContain(text('studio.edit.clean'));
    // Nothing to save, undo or discard: the bar only says so.
    for (const key of ['studio.edit.review', 'studio.edit.undo', 'studio.edit.discard']) expect(clean).not.toContain(text(key));
  });

  it('counts what differs, not how many edits it took, unless the draft has errors', () => {
    const draft = edit(createDraft(base, 7), banPerk(first), unbanPerk(first), banPerk(second));
    const changes = draftChanges(saved, compile(draftFiles(draft)));
    expect(bar({ draft }, { changes })).toContain(text('studio.edit.unsaved', { count: 1 }));
    expect(bar({ draft }, { changes, errors: 1 })).toContain(text('studio.edit.unsaved', { count: 3 }));
  });

  it('offers to redo only what was undone', () => {
    expect(bar({})).not.toContain(text('studio.edit.redo'));
    expect(bar({ draft: undoEdit(edit(createDraft(base, 7), banPerk(first))), dirty: false })).toContain(text('studio.edit.redo'));
  });

  it('holds back the save while somebody else has changed the project, and offers what to do', () => {
    const html = bar({ conflict: true, failed: [{ label: 'Create group X', reason: 'exists' }] });
    for (const key of ['studio.edit.conflict', 'studio.edit.rebase', 'studio.edit.download', 'studio.edit.discard']) expect(html).toContain(text(key));
    expect(html).toContain('Create group X');
    expect(saveButton(html)).toContain('disabled=""');
  });

  it('announces what each edit did, with a way back, and what was undone', () => {
    const done = bar({ notice: { id: 1, label: 'Ban the killer X', undone: false } });
    expect(done).toContain(text('studio.edit.notice.done', { label: 'Ban the killer X' }));
    const undone = bar({ notice: { id: 2, label: 'Ban the killer X', undone: true } });
    expect(undone).toContain(text('studio.edit.notice.undone', { label: 'Ban the killer X' }));
    // In the bar the label is one element deeper: a phone shows the icon alone.
    const undoButtons = (html: string) => html.match(new RegExp(`>${text('studio.edit.undo')}(</span>)+</button>`, 'g'))?.length ?? 0;
    expect([undoButtons(done), undoButtons(undone)]).toEqual([2, 1]);
  });

  it('says whether the browser keeps the edits, and when they are back from an earlier visit', () => {
    expect(bar({})).toContain(text('studio.edit.kept'));
    expect(bar({ kept: false })).toContain(text('studio.edit.notKept'));
    const back = text('studio.edit.restored', { date: '|' }).split('|')[0]!;
    expect(bar({})).not.toContain(back);
    expect(bar({ restoredAt: 0 })).toContain(back);
    expect(bar({ restoredAt: 0, draft: createDraft(base, 7), dirty: false })).not.toContain(back);
  });

  it('says on every tab that the page does not show a draft with errors', () => {
    expect(bar({}, { errors: 2 })).toContain(text('studio.edit.invalidBar', { count: 2 }));
    expect(bar({})).not.toContain('role="alert"');
  });

  it('reminds of unsaved edits outside Edit Mode, and keeps them reachable once editing is refused', () => {
    expect(bar({}, { editing: false })).toContain(text('studio.edit.resume'));
    expect(bar({ dirty: false }, { editing: false })).toBe('');
    const refused = bar({}, { editing: false, editable: false });
    expect(refused).toContain(text('studio.edit.download'));
    expect(refused).not.toContain(text('studio.edit.review'));
  });

  /** Every element that the bar itself puts on the page, whether or not it is a component. */
  const elementsIn = (node: ReactNode): ReactElement<{ children?: ReactNode }>[] =>
    Children.toArray(node).flatMap((child) => (isValidElement<{ children?: ReactNode }>(child) ? [child, ...elementsIn(child.props.children)] : []));

  /** Whether the list of changes is open, as the same bar goes from one draft to the next. */
  function reviewed(moments: readonly { draft: ProjectDraft | null; does?: 'open' | 'close' }[]): boolean[] {
    const seen: boolean[] = [];
    function Page() {
      const [{ at, done }, setMoment] = useState({ at: 0, done: false });
      const { draft, does } = moments[at]!;
      // Called rather than rendered: its state is that of this component, and its handlers are within reach.
      const elements = elementsIn(EditBar({ controller: controllerOf({ draft, dirty: isDirty(draft) }), fileName: 'my-cup', editing: true, editable: true, onEdit: nothing }));
      const dialog = elements.find((element): element is ReactElement<Parameters<typeof ChangesDialog>[0]> => element.type === ChangesDialog);
      const link = elements.find((element): element is ReactElement<Parameters<typeof ReviewLink>[0]> => element.type === ReviewLink);
      seen[at] = dialog !== undefined;
      if (does && !done) {
        if (does === 'open') link!.props.onClick();
        else dialog!.props.onClose();
        setMoment({ at, done: true });
      } else if (at < moments.length - 1) setMoment({ at: at + 1, done: false });
      return null;
    }
    renderToStaticMarkup(createElement(I18nProvider, null, createElement(Page)));
    return seen;
  }

  /** The page after the list of changes was opened and the draft then became `next`. */
  function afterwards(next: Partial<DraftController>, editing = true): string {
    function Page() {
      const [step, setStep] = useState(0);
      const controller = step < 2 ? controllerOf({ draft: one }) : controllerOf(next);
      const node = EditBar({ controller, fileName: 'my-cup', editing, editable: true, onEdit: nothing });
      if (step === 0) elementsIn(node).find((element): element is ReactElement<Parameters<typeof ReviewLink>[0]> => element.type === ReviewLink)!.props.onClick();
      if (step < 2) setStep(step + 1);
      return node;
    }
    return renderToStaticMarkup(createElement(I18nProvider, null, createElement(Page)));
  }
  /** The opening tag of the bar, which takes the focus of a control that is gone. */
  const focusable = `<section tabindex="-1" aria-label="${text('studio.edit.bar')}"`;

  const clean = createDraft(base, 7);
  const one = edit(clean, banPerk(first));
  const other = edit(clean, banPerk(second));

  it.each([
    ['the last edit was undone', undoEdit(one)],
    ['everything was discarded, saved or dropped by an update', clean],
    ['another tab saved or discarded the draft', null],
  ])('does not open the list of changes by itself after %s', (_, emptied) => {
    expect(reviewed([{ draft: one, does: 'open' }, { draft: emptied }, { draft: other }])).toEqual([true, false, false]);
    // It still opens when asked to.
    expect(reviewed([{ draft: one, does: 'open' }, { draft: emptied }, { draft: other, does: 'open' }])).toEqual([true, false, true]);
  });

  it('does not open the list of changes when the undone edit is made again', () => {
    expect(reviewed([{ draft: one, does: 'open' }, { draft: undoEdit(one) }, { draft: redoEdit(undoEdit(one)) }])).toEqual([true, false, false]);
  });

  it('keeps the list of changes open while any are left, until it is closed', () => {
    const two = edit(one, banPerk(second));
    expect(reviewed([{ draft: two, does: 'open' }, { draft: undoEdit(two) }, { draft: undoEdit(two), does: 'close' }, { draft: two }])).toEqual([true, true, false, false]);
  });

  const notice = { id: 1, label: null, undone: true, remark: text('editor.reviewEmptied') };

  it.each([
    ['here', undoEdit(one)],
    ['in another tab, while the files load again', null],
  ])('keeps a named bar for the focus and the reason once the last edit is gone %s', (_, draft) => {
    for (const editing of [true, false]) {
      const html = afterwards({ draft, dirty: false, notice }, editing);
      expect(html).toContain(focusable);
      expect(html).toContain(notice.remark);
    }
  });

  it('leaves outside Edit Mode as before when a save closed the list', () => {
    expect(afterwards({ draft: clean, dirty: false, busy: 'save' }, false)).toBe('');
  });
});
