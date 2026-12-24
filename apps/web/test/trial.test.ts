import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getCatalog } from '@rbd/catalog';
import { type BalancingFileMap, mutateEntityRule, packBundleZip, unpackBundleZip } from '@rbd/core';
import { createTestBuild } from '../src/components/preview/BuildTester.js';
import { createPendingInputs } from '../src/components/preview/edit/pending.js';
import { TrialBar, type TrialBarProps } from '../src/components/try/TrialBar.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import { DEMO_EXAMPLE } from '../src/lib/demoSandbox.js';
import { applyEdit, compileDraft, draftComparison, draftFiles, type FileMutation, isServerBase, redoEdit, undoEdit, withoutEdits } from '../src/lib/projectDraft.js';
import { GENERAL_ONLY, parseTrySearch, pickCompareBase, PREVIEW_TABS, type PreviewSearch } from '../src/lib/projectPreview.js';
import {
  createTrial,
  decodeTrial,
  encodeTrial,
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
import { LoadedPreview } from '../src/pages/ProjectPreviewPage.js';

const { useApp } = vi.hoisted(() => ({ useApp: vi.fn() }));
vi.mock('../src/lib/context', () => ({ useApp }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: unknown }) => children ?? null,
  useBlocker: () => undefined,
  useNavigate: () => () => undefined,
  useParams: () => ({}),
  useSearch: () => ({}),
}));

const ban = (files: BalancingFileMap) =>
  mutateEntityRule(files, { scope: { kind: 'general' }, category: 'survivor_perks', action: 'ban', slugs: [DEMO_EXAMPLE.bannedPerk] });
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
    const allowed = (rules: typeof after) => Object.values(rules.killers).filter((killer) => killer.rules.survivor_perks.allowed.includes(DEMO_EXAMPLE.bannedPerk)).length;
    expect(allowed(ruleset!)).toBeGreaterThan(0);
    expect(allowed(after)).toBe(0);
  });

  it('survives a reload with every step, so that each can still be undone', async () => {
    const trial = edited(await sampleTrial('My League'), ban, addNote, dropNote);
    const restored = decodeTrial(encodeTrial(trial))!;
    expect(restored.origin).toBe('sample');
    expect(restored.draft.base).toEqual(trial.draft.base);
    expect(restored.draft.steps.map(({ label, files }) => ({ label, files }))).toEqual(trial.draft.steps.map(({ label, files }) => ({ label, files })));
    expect(draftFiles(undoEdit(restored.draft))).toEqual(addNote(ban(trial.draft.base)));
    expect(encodeTrial(restored)).toBe(encodeTrial(trial));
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
    const other: FileMutation = (files) => mutateEntityRule(files, { scope: { kind: 'group', groupSlug: 'tier-1' }, category: 'survivor_perks', action: 'ban', slugs: [DEMO_EXAMPLE.bannedPerk] });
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
      expect(storeTrial(edited(sample, ban))).toBe(true);
      expect(items.has(TRIAL_STORAGE_KEY)).toBe(true);
      expect(loadTrial()!.draft.steps).toHaveLength(1);
      full = true;
      expect(storeTrial(edited(sample, ban))).toBe(false);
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
    expect(parseTrySearch({ tab: 'equipment', save: '1', snapshot: 'source', base: 'published', edit: 1 })).toEqual({ tab: 'equipment', save: 1 });
    expect(pickCompareBase(undefined, ['start'])).toBe('start');
    expect(isServerBase('start')).toBe(false);
  });
});

describe('the trial page', () => {
  async function page(search: PreviewSearch) {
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
            go: { tab: nothing, killer: nothing, group: nothing, entity: nothing, compareFrom: nothing, select: nothing },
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
        }),
      ),
    );
  }

  it.each(PREVIEW_TABS)('renders the %s tab without the controls of a project', async (tab) => {
    const html = await page({ tab });
    expect(html).toContain(text('try.badge'));
    for (const key of ['preview.back', 'studio.edit.stop', 'studio.base']) expect(html).not.toContain(`>${text(key)}<`);
    expect(html).not.toMatch(/(studio|try)\.[a-z]/);
  });

  it('renders the player view', async () => {
    expect(await page({ mode: 'player' })).toContain(text('studio.player.note'));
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
    expect(bar()).toContain(text('try.edits', { count: 1 }));
    expect(bar()).toContain(text('try.save'));
    expect(bar({ stored: false })).toContain(text('try.notStored'));
    useApp.mockReturnValue({ human: { backendAvailable: false } });
    expect(bar()).not.toContain(text('try.save'));
    expect(bar()).toContain(text('try.download'));
  });
});
