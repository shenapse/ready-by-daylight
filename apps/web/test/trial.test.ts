import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getCatalog } from '@rbd/catalog';
import { type BalancingFileMap, mutateEntityRule, packBundleZip, unpackBundleZip } from '@rbd/core';
import { createTestBuild } from '../src/components/preview/BuildTester.js';
import { createPendingInputs } from '../src/components/preview/edit/pending.js';
import { TrialBar, type TrialBarProps } from '../src/components/try/TrialBar.js';
import { FileActions } from '../src/components/try/FileActions.js';
import { type DraftOperation, runOperations } from '../src/lib/draftOperations.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import { editedEntry, editedSide, followEdits, playerTarget, rulingByKiller, targetStatus } from '../src/lib/editingTarget.js';
import { SAMPLE_EDIT } from './sample-review.js';
import { applyEdit, compileDraft, draftComparison, draftFiles, type FileMutation, isServerBase, redoEdit, undoEdit, withoutEdits } from '../src/lib/projectDraft.js';
import { GENERAL_ONLY, parseEditorSearch, pickCompareBase, PREVIEW_TABS, type PreviewSearch } from '../src/lib/projectPreview.js';
import {
  blankTrial,
  createTrial,
  decodeTrial,
  encodeTrial,
  hasTrialEdits,
  isWorthKeeping,
  loadTrial,
  sampleTrial,
  storeTrial,
  type Trial,
  TRIAL_PROJECT,
  TRIAL_STORAGE_KEY,
  trialPreview,
  trialProjectFiles,
} from '../src/lib/trial.js';
import { LoadedPreview, type LoadedPreviewProps } from '../src/pages/ProjectPreviewPage.js';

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

const ban = (files: BalancingFileMap) =>
  mutateEntityRule(files, { scope: { kind: 'general' }, category: 'survivor_perks', action: 'ban', slugs: [SAMPLE_EDIT.bannedPerk] });
const addNote = (files: BalancingFileMap): BalancingFileMap => ({ ...files, 'changelog/v9.9.9.md': 'New' });
const dropNote = ({ 'changelog/v9.9.9.md': _dropped, ...files }: BalancingFileMap): BalancingFileMap => files;
const edited = (trial: Trial, ...mutations: ((files: BalancingFileMap) => BalancingFileMap)[]): Trial => ({
  ...trial,
  draft: mutations.reduce((draft, mutate, index) => applyEdit(draft, { label: `edit ${index + 1}`, mutate }), trial.draft),
});

const nothing = () => undefined;
const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll("'", '&#x27;').replaceAll('"', '&quot;');
const text = (key: string, params?: Record<string, string | number>) => escape(formatMessage('en', key, params));

beforeEach(() => {
  useApp.mockReturnValue({ gameLocale: 'en', showToast: nothing, auth: { authenticated: false }, human: { backendAvailable: true } });
});

describe('a trial', () => {
  it('starts from the sample under a name of its own, where the suggested perk is still allowed', async () => {
    const trial = await sampleTrial('My League');
    const { ruleset } = compileDraft(TRIAL_PROJECT, trial.draft.base);
    expect(ruleset).toMatchObject({ name: 'My League', visibility: { allowDataDownload: false } });
    expect(isWorthKeeping(trial)).toBe(false);
    const after = compileDraft(TRIAL_PROJECT, draftFiles(edited(trial, ban).draft)).ruleset!;
    const allowed = (rules: typeof after) => Object.values(rules.killers).filter((killer) => killer.rules.survivor_perks.allowed.includes(SAMPLE_EDIT.bannedPerk)).length;
    expect(allowed(ruleset!)).toBeGreaterThan(0);
    expect(allowed(after)).toBe(0);
  });

  it('starts from a small ruleset, whatever the script of its name', () => {
    for (const [name, slug] of [['My League', 'my-league'], ['マイリーグ', 'my-balancing']] as const) {
      const trial = blankTrial(name);
      expect(trial).toMatchObject({ origin: 'blank', draft: { steps: [] } });
      expect(trial.draft.base['manifest.yaml']).toContain(`slug: "${slug}"`);
      expect(compileDraft(TRIAL_PROJECT, trial.draft.base).ruleset).toMatchObject({ name });
      expect(trialPreview(trial.draft)).toMatchObject({ isLatest: true });
      expect([isWorthKeeping(trial), hasTrialEdits(trial)]).toEqual([false, false]);
      expect([isWorthKeeping(edited(trial, ban)), hasTrialEdits(edited(trial, ban))]).toEqual([true, true]);
    }
  });

  it('survives a reload with every step, so that each can still be undone', async () => {
    const trial = edited(await sampleTrial('My League'), ban, addNote, dropNote);
    const restored = decodeTrial(encodeTrial(trial))!;
    expect(restored.origin).toBe('sample');
    expect(restored.draft.base).toEqual(trial.draft.base);
    expect(restored.draft.steps.map(({ label, files }) => ({ label, files }))).toEqual(trial.draft.steps.map(({ label, files }) => ({ label, files })));
    expect(draftFiles(undoEdit(restored.draft))).toEqual(addNote(ban(trial.draft.base)));
    expect(encodeTrial(restored)).toBe(encodeTrial(trial));
    const blank = edited(blankTrial('My League'), ban);
    expect(decodeTrial(encodeTrial(blank))).toMatchObject({ origin: 'blank', draft: { base: blank.draft.base } });
  });

  it('ignores stored data of another form', () => {
    const valid = { v: 1, origin: 'zip', base: { 'manifest.yaml': '' }, steps: [] };
    expect(decodeTrial(JSON.stringify(valid))).not.toBeNull();
    for (const raw of [null, '', '{', '[]', 'null']) expect(decodeTrial(raw)).toBeNull();
    for (const change of [{ v: 2 }, { origin: 'x' }, { base: { a: 1 } }, { steps: [{ label: 'x' }] }, { steps: [{ label: 'x', changed: { a: 1 } }] }]) {
      expect(decodeTrial(JSON.stringify({ ...valid, ...change }))).toBeNull();
    }
  });

  it('can take a stored edit back and redo it, but not from under a later one in the same file', async () => {
    const other: FileMutation = (files) => mutateEntityRule(files, { scope: { kind: 'group', groupSlug: 'tier-1' }, category: 'survivor_perks', action: 'ban', slugs: [SAMPLE_EDIT.bannedPerk] });
    const again: FileMutation = (files) => mutateEntityRule(files, { scope: { kind: 'general' }, category: 'survivor_perks', action: 'ban', slugs: ['will_to_live'] });
    const trial = await sampleTrial('My League');
    const restored = (...edits: FileMutation[]) => decodeTrial(encodeTrial(edited(trial, ...edits)))!.draft;
    const draft = restored(ban, other);
    expect(draftFiles(redoEdit(undoEdit(draft)))).toEqual(draftFiles(draft));
    expect(draftFiles(withoutEdits(draft, new Set([0]))!)).toEqual(other(trial.draft.base));
    expect(withoutEdits(restored(ban, again), new Set([0]))).toBeNull();
  });

  it('stores only what is worth keeping, and says when the browser refuses', async () => {
    const items = new Map<string, string>();
    let full = false;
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
    try {
      const sample = await sampleTrial('My League');
      expect(storeTrial(sample)).toBe(true);
      expect(items.size).toBe(0);
      const blank = blankTrial('My League');
      expect(storeTrial(blank)).toBe(true);
      expect(items.size).toBe(0);
      // Before the login, which leaves the page.
      expect(storeTrial(blank, { untouched: true })).toBe(true);
      expect(loadTrial()).toMatchObject({ origin: 'blank' });
      expect(storeTrial(edited(sample, ban))).toBe(true);
      expect(items.has(TRIAL_STORAGE_KEY)).toBe(true);
      expect(loadTrial()!.draft.steps).toHaveLength(1);
      full = true;
      expect(storeTrial(edited(sample, ban))).toBe(false);
      expect(storeTrial(blank, { untouched: true })).toBe(false);
      expect(storeTrial(null)).toBe(true);
      expect(loadTrial()).toBeNull();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reopens what it wrote to a .zip', async () => {
    const files = draftFiles(edited(await sampleTrial('My League'), ban).draft);
    const reopened = createTrial('zip', unpackBundleZip(packBundleZip(files)));
    expect(reopened.draft.base).toEqual(files);
    expect(isWorthKeeping(reopened)).toBe(true);
  });

  it('gives a project its name, and leaves the files of a .zip alone unless the name was changed', async () => {
    const sample = edited(await sampleTrial('My League'), ban);
    expect(compileDraft(TRIAL_PROJECT, trialProjectFiles(sample, 'Friday Cup', 'My League')).ruleset).toMatchObject({ name: 'Friday Cup' });
    expect(trialProjectFiles(sample, 'Friday Cup', 'My League')['manifest.yaml']).toContain('slug: friday-cup');
    const blank = trialProjectFiles(blankTrial('My League'), 'Friday Cup', 'My League');
    expect(blank['manifest.yaml']).toMatch(/slug: "?friday-cup/);
    expect(compileDraft(TRIAL_PROJECT, blank).ruleset).toMatchObject({ name: 'Friday Cup' });
    const zip = createTrial('zip', sample.draft.base);
    expect(trialProjectFiles(zip, 'My League', 'My League')).toBe(zip.draft.base);
    expect(compileDraft(TRIAL_PROJECT, trialProjectFiles(zip, 'Friday Cup', 'My League')).ruleset).toMatchObject({ name: 'Friday Cup' });
  });

  it('shows the last state without errors, and nothing when the starting files have some', async () => {
    const sample = await sampleTrial('My League');
    const broken = edited(sample, ban, (files) => ({ ...files, 'general.yaml': 'survivor: [' }));
    expect(trialPreview(broken.draft)).toMatchObject({ isLatest: false, ruleset: { slug: 'trial' } });
    expect(trialPreview(broken.draft)!.sourceSnapshot!.errorCount).toBeGreaterThan(0);
    expect(trialPreview(createTrial('zip', { 'manifest.yaml': 'slug: [' }).draft)).toBeNull();
  });

  it('keeps its place in the address, without what only a project has', () => {
    expect(parseEditorSearch({ tab: 'equipment', save: '1', snapshot: 'source', base: 'published', edit: 1 })).toEqual({ tab: 'equipment', save: 1 });
    expect(pickCompareBase(undefined, ['start'])).toBe('start');
    expect(isServerBase('start')).toBe(false);
  });
});

describe('the trial page', () => {
  async function page(search: PreviewSearch, props: Partial<LoadedPreviewProps> = {}) {
    const { draft } = edited(await sampleTrial('My League'), ban);
    const preview = trialPreview(draft)!;
    return renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(LoadedPreview, {
          input: {
            project: { ...TRIAL_PROJECT, name: 'My League' },
            preview,
            search: { ...search, edit: 1 },
            base: 'start',
            comparison: draftComparison(preview, compileDraft(TRIAL_PROJECT, draft.base).ruleset!),
            comparisonError: null,
            gameLocale: 'en',
            go: { tab: nothing, killer: nothing, group: nothing, entity: nothing, compareFrom: nothing, open: nothing, select: nothing },
            editing: { catalog: getCatalog(), apply: () => true, compile: () => null, pending: createPendingInputs(async () => true, (key) => key), reasons: new Map(), changes: [], takeBack: async () => undefined },
            trial: true,
          },
          compareBases: ['start'],
          loading: false,
          onRefresh: nothing,
          selection: { base: GENERAL_ONLY, targets: [] },
          onSelection: nothing,
          build: createTestBuild(),
          onBuild: nothing,
          ...props,
        }),
      ),
    );
  }

  it.each(PREVIEW_TABS)('renders the %s tab without the controls of a project', async (tab) => {
    const html = await page({ tab });
    expect(html).toContain(text('editor.badge.stored'));
    for (const key of ['preview.back', 'studio.edit.stop', 'studio.base']) expect(html).not.toContain(`>${text(key)}<`);
    expect(html).not.toMatch(/(studio|editor)\.[a-z]/);
  });

  it('says in the head when nothing is kept, and holds what the caller puts there', async () => {
    const html = await page({}, { stored: false, headerActions: createElement('i', null, 'files') });
    const head = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
    expect(head).toContain(text('editor.badge.notStored'));
    expect(head).not.toContain(text('editor.badge.stored'));
    expect(head).toContain('<i>files</i>');
  });

  it('offers other files as buttons, and as one menu where there is no room', () => {
    const html = renderToStaticMarkup(createElement(I18nProvider, null, createElement(FileActions, { onNew: nothing, onSample: nothing, onOpen: nothing })));
    for (const key of ['editor.new', 'editor.sample', 'editor.open', 'editor.tutorial']) expect(html).toContain(`<span>${text(key)}</span>`);
    expect(html).toMatch(new RegExp(`aria-expanded="false"[^>]*>.*<span>${text('editor.file')}</span>`));
  });

  it('renders the player view', async () => {
    expect(await page({ mode: 'player' })).toContain(text('studio.player.note'));
  });

  it('opens the player view on what the author is changing', async () => {
    const html = await page({ mode: 'player', tab: 'equipment', category: 'survivor_perks', entity: SAMPLE_EDIT.bannedPerk });
    expect(html).toContain(text('studio.player.target'));
    expect(html).toContain('value="Iron Will"');
    expect(await page({ mode: 'player' })).not.toContain(text('studio.player.target'));
  });

  it('shows a power add-on on its killer\'s page, not on the General tab', async () => {
    const [slug, addon] = Object.entries(getCatalog().powerAddons).find(([, entry]) => entry.killerSlug === 'the_wraith')!;
    const { draft } = await sampleTrial('My League');
    const projection = trialPreview(draft)!.projection;
    const target = playerTarget({ tab: 'equipment', category: 'killer_power_addons', entity: slug, killer: 'the_trapper' }, projection, 'en')!;
    expect(target).toMatchObject({ killerSlug: addon.killerSlug, owner: addon.killerSlug });
    expect(targetStatus(projection, target, target.killerSlug)).not.toBeNull();
    expect(playerTarget({ tab: 'equipment', category: 'survivor_perks', entity: SAMPLE_EDIT.bannedPerk }, projection, 'en')).toMatchObject({ killerSlug: null });
  });

  it('counts the killers that ban an entry that the General rules allow, and follows the last edit', async () => {
    const trial = await sampleTrial('My League');
    const perk = SAMPLE_EDIT.bannedPerk;
    const operations = [{ op: 'entityRule', args: { scope: { kind: 'killer', killerSlug: 'the_nurse' }, category: 'survivor_perks', action: 'ban', slugs: [perk] } }] as const;
    const projection = trialPreview(edited(trial, (files) => runOperations(files, operations)).draft)!.projection;
    const entry = editedEntry(operations);
    expect(entry).toEqual({ category: 'survivor_perks', slug: perk, killerSlug: 'the_nurse' });
    const target = playerTarget({ tab: 'killers', killer: 'the_nurse' }, projection, 'en', entry)!;
    expect(target.killerSlug).toBe('the_nurse');
    expect(targetStatus(projection, target, null)).toBe('allowed');
    expect(targetStatus(projection, target, 'the_nurse')).toBe('banned');
    expect(rulingByKiller(projection, target).banned).toContain('the_nurse');
    expect(rulingByKiller(projection, target).allowed).not.toContain('the_nurse');
  });

  it('opens on an edit only while it is new and the author stays with it', async () => {
    const trial = await sampleTrial('My League');
    const first = edited(trial, ban).draft;
    const second = applyEdit(first, { label: 'note', mutate: addNote });
    const open = followEdits(null, trial.draft.steps, 'overview', false);
    const made = followEdits(open, first.steps, 'overview', false)!;
    expect(made.current).toBe(true);
    expect(followEdits(made, first.steps, 'killers', true)!.current).toBe(true);
    const left = followEdits(made, first.steps, 'killers', false);
    expect(followEdits(left, first.steps, 'overview', false)!.current).toBe(false);
    // Starting over, or other files; a restored draft; an Undo.
    expect(followEdits(made, trial.draft.steps, 'overview', false)!.current).toBe(false);
    expect(followEdits(null, first.steps, 'overview', false)!.current).toBe(false);
    expect(followEdits(followEdits(made, second.steps, 'overview', false), undoEdit(second).steps, 'overview', false)!.current).toBe(false);
    // Another kind of edit is the newest one, and names no entry.
    expect(editedEntry(followEdits(made, second.steps, 'overview', false)!.step?.operations)).toBeNull();
  });

  describe('on an offering that both sides can use', () => {
    const SHARED = 'annotated_blueprint';
    const rule = (category: 'killer_offerings' | 'survivor_offerings', action: 'ban' | 'unban', scope: { kind: 'general' } | { kind: 'killer'; killerSlug: string } = { kind: 'general' }): DraftOperation => ({
      op: 'entityRule',
      args: { scope, category, action, slugs: [SHARED] },
    });
    const poolEdit: DraftOperation = { op: 'poolEntries', args: { add: { disabledMaps: [] } } };
    const search = (category: 'killer_offerings' | 'survivor_offerings'): PreviewSearch => ({ mode: 'player', tab: 'equipment', category, entity: SHARED });

    it('names both sides with the ruling of each, whichever side the link names', async () => {
      for (const category of ['killer_offerings', 'survivor_offerings'] as const) {
        const html = await page(search(category));
        const summary = html.slice(html.indexOf(text('studio.player.target')));
        const [killer, survivor] = (['killer', 'survivor'] as const).map((side) => summary.indexOf(`>${text(`studio.offerings.side.${side}`)}<`));
        expect(killer).toBeGreaterThan(0);
        expect(survivor).toBeGreaterThan(killer!);
        expect(summary.slice(killer, survivor)).toContain(text('review.status.banned'));
        expect(summary.slice(killer, survivor)).toContain(text('studio.player.byKiller.killer', { banned: 16, allowed: 0 }));
        expect(summary.slice(survivor)).toContain(text('studio.player.byKiller.survivor', { banned: 0, allowed: 16 }));
        expect(html).not.toContain(text('studio.player.byKiller', { banned: 16, allowed: 0 }));
      }
    });

    it('leaves what only one side can use as it was', async () => {
      const html = await page({ mode: 'player', tab: 'equipment', category: 'survivor_perks', entity: SAMPLE_EDIT.bannedPerk });
      expect(html).toContain(text('studio.player.byKiller', { banned: 16, allowed: 0 }));
      expect(html).not.toContain(`>${text('studio.offerings.side.survivor')}<`);
    });

    it('opens on the side edited last, else on the one that the link names', async () => {
      const projection = trialPreview((await sampleTrial('My League')).draft)!.projection;
      const opened = (category: 'killer_offerings' | 'survivor_offerings', ...steps: DraftOperation[][]) =>
        playerTarget(search(category), projection, 'en', null, editedSide(steps.map((operations) => ({ operations })), SHARED))!;
      expect(opened('killer_offerings').category).toBe('killer_offerings');
      expect(opened('survivor_offerings').category).toBe('survivor_offerings');
      const survivor = opened('killer_offerings', [rule('killer_offerings', 'unban')], [rule('survivor_offerings', 'ban')]);
      expect(survivor).toMatchObject({ category: 'survivor_offerings', sides: ['killer_offerings', 'survivor_offerings'] });
      expect(targetStatus(projection, survivor, null)).toBe('allowed');
      expect(opened('survivor_offerings', [rule('survivor_offerings', 'ban')], [rule('killer_offerings', 'unban')]).category).toBe('killer_offerings');
      // The pool is the same for both sides, and another entry says nothing about this one.
      expect(opened('killer_offerings', [rule('survivor_offerings', 'ban')], [poolEdit]).category).toBe('survivor_offerings');
      expect(editedSide([{ operations: [rule('survivor_offerings', 'ban')] }], 'another')).toBeUndefined();
      expect(
        editedSide([{ operations: [{ op: 'reason', args: { scope: { kind: 'general' }, entry: { kind: 'entry', category: 'survivor_offerings', slug: SHARED }, reason: 'Why' } }] }], SHARED),
      ).toBe('survivor_offerings');
    });

    it('tells what one side is refused from the published rules alone', async () => {
      const trial = await sampleTrial('My League');
      const operations = [rule('survivor_offerings', 'ban', { kind: 'killer', killerSlug: 'the_nurse' })];
      const projection = trialPreview(edited(trial, (files) => runOperations(files, operations)).draft)!.projection;
      const hidden = { ...projection, visibility: { ...projection.visibility, showGeneralRules: false }, general: null, baseline: null } as unknown as typeof projection;
      const target = playerTarget(search('killer_offerings'), hidden, 'en', null, 'survivor_offerings')!;
      expect(target.killerSlug).not.toBeNull();
      expect(targetStatus(hidden, target, null)).toBeNull();
      expect(rulingByKiller(hidden, target).banned).toEqual(['the_nurse']);
      expect(rulingByKiller(hidden, { ...target, category: 'killer_offerings' }).allowed).toEqual([]);
    });
  });

  it('offers the project only where there is a server, and warns when nothing is kept', async () => {
    const { draft } = edited(await sampleTrial('My League'), ban);
    const bar = (props: Partial<TrialBarProps> = {}) =>
      renderToStaticMarkup(
        createElement(
          I18nProvider,
          null,
          createElement(TrialBar, { draft, dirty: true, stored: true, onErrors: nothing, onUndo: nothing, onReset: nothing, onDownload: nothing, onSave: nothing, ...props }),
        ),
      );
    expect(bar()).toContain(text('editor.edits', { count: 1 }));
    expect(bar()).toContain(text('editor.save'));
    expect(bar({ stored: false })).toContain(text('editor.notStored'));
    // Why the list of edits closed stands beside what closed it, or alone after another tab did, and never over the buttons.
    const remark = text('editor.reviewEmptied');
    expect(bar({ notice: { id: 1, label: 'Ban', undone: true, remark } })).toMatch(new RegExp(`${text('studio.edit.notice.undone', { label: 'Ban' })}.*${remark}`));
    const alone = bar({ notice: { id: 1, label: null, undone: true, remark } });
    expect(alone).toContain(remark);
    expect(alone).not.toContain(text('studio.edit.notice.undone', { label: '' }).trim());
    useApp.mockReturnValue({ human: { backendAvailable: false } });
    expect(bar()).not.toContain(text('editor.save'));
    expect(bar()).toContain(text('editor.download'));
  });
});
