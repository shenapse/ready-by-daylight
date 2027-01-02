import { type BuildLoadout, compileRuleset, createStarterWorkspace, projectPublicRuleset } from '@rbd/core';
import { type CanvasLike, createPngChunk, extractBuildMetadataFromPng, renderBuildSheetPng, serializePngChunks } from '@rbd/sheet';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GalleryView } from '../src/components/gallery/GalleryView.js';
import { GalleryShareDialog } from '../src/components/gallery/GalleryShareDialog.js';
import { GallerySheetCard } from '../src/components/gallery/GallerySheetCard.js';
import { detectInitialLocale, formatMessage, I18nProvider } from '../src/i18n/index.js';
import { getPublicGallery, getPublicRuleset } from '../src/lib/api.js';
import { parseEmbedSearch } from '../src/lib/embed.js';
import {
  type CandidateFilter,
  countDraftChanges,
  countSheets,
  draftContent,
  embedCode,
  embedHeight,
  filterSheets,
  galleryDeletionNotes,
  galleryCandidates,
  galleryEmbedUrl,
  type GalleryLocks,
  galleryLocks,
  type GallerySearch,
  gallerySheetPng,
  galleryName,
  galleryUrl,
  headingBlocks,
  groupSheets,
  initialDraft,
  isDiscordInvite,
  isNarrowed,
  isPersonalName,
  isWebsiteUrl,
  killerName,
  listKillers,
  matchesFilter,
  parseGalleryEmbedSearch,
  parseGallerySearch,
  pendingChanges,
  galleryMove,
  galleryVersion,
  rebaseAfterWithdrawal,
  rebaseOnAutoPublish,
  shownCopy,
  takeGroups,
  viewSummary,
  withLocks,
} from '../src/lib/gallery.js';
import {
  addedNote,
  autoPublishFor,
  autoPublishForNew,
  autoPublishInto,
  autoPublishTerms,
  editedNote,
  hasPendingChange,
  mayPublish,
  withNote,
} from '../src/lib/autoPublish.js';
import type { AutoPublishPause, GallerySettings, PublicGallery, PublicGallerySheet, WatchBuild, WatchGallery, WatchWebhook } from '../src/lib/types.js';
import { topKiller } from '../src/lib/useTopKiller.js';
import { rulesOfVersion, type WatchRules } from '../src/lib/useWatchRules.js';

const { useApp } = vi.hoisted(() => ({ useApp: vi.fn() }));
vi.mock('../src/lib/context', () => ({ useApp }));

const survivor = (perks: string[] = [], playerLabel?: string) => ({ perks, item: null, addons: [], offering: null, ...(playerLabel && { playerLabel }) });
const nurse = (perks: string[] = []): BuildLoadout => ({ mode: 'solo_killer', killer: { killerSlug: 'the_nurse', perks, addons: [] } });
const solo = (againstKillerSlug: string | null, perks: string[] = [], label?: string): BuildLoadout => ({
  mode: 'solo_survivor',
  againstKillerSlug,
  survivor: survivor(perks, label),
});
const team = (againstKillerSlug: string | null, size = 4): BuildLoadout => ({
  mode: 'survivor_squad',
  againstKillerSlug,
  survivors: Array.from({ length: size }, () => survivor(['bond'])),
});
const sheet = (id: string, build: BuildLoadout, more: Partial<PublicGallerySheet> = {}): PublicGallerySheet => ({
  id,
  title: `Title ${id}`,
  description: null,
  build,
  status: 'valid',
  violationCount: 0,
  violations: [],
  dates: null,
  ...more,
});
const broken = {
  code: 'banned_perk',
  slotRef: { role: 'survivor', survivorIndex: 0, slotType: 'perk', slotIndex: 0 },
  entitySlugs: ['dead_hard'],
  i18nKey: 'violation.unknown_to_the_page',
  i18nParams: {},
  message: 'Dead Hard is banned',
};
const SHEETS = [
  sheet('general', solo(null, ['dead_hard'], 'Ada')),
  sheet('versus', team('the_nurse')),
  sheet('killer', nurse(['a_nurse_s_calling']), { description: 'For open maps' }),
  sheet('alone', team('the_trapper', 1)),
];
const ids = (sheets: readonly { id: string }[]) => sheets.map(({ id }) => id);
const find = (view: GallerySearch, locale = 'en') => ids(filterSheets(SHEETS, view, locale));

describe('the view in the address', () => {
  it('keeps what it knows', () => {
    // Views are grouped in one way only, also from a link that names another.
    expect(parseGallerySearch({ group: 'side', kind: 'survivor', killer: 'the_nurse', q: 9, other: 1 })).toEqual({
      kind: 'survivor',
      killer: 'the_nurse',
      q: '9',
    });
    expect(parseGallerySearch({ group: 'x', kind: 'full_squad', killer: '<b>', q: ' ' })).toEqual({});
  });

  it('is in shared links, and in the embed code only if it is asked for', () => {
    expect(galleryUrl('https://x.test', 'abc', { kind: 'survivor', q: 'デッド', killer: undefined })).toBe(
      'https://x.test/gallery/abc?kind=survivor&q=%E3%83%87%E3%83%83%E3%83%89',
    );
    expect(embedCode('https://x.test', 'abc', 'A "B" <c>', { lang: 'ja' })).toContain('src="https://x.test/embed/gallery/abc?lang=ja" title="A &quot;B&quot; &lt;c&gt;"');
    expect(embedCode('https://x.test', 'abc', 'A', { lang: 'en', view: { kind: 'killer', q: '"x" & y' } })).toContain(
      'src="https://x.test/embed/gallery/abc?kind=killer&amp;q=%22x%22+%26+y&amp;lang=en"',
    );
  });
});

describe('a fixed embed', () => {
  const read = (address: string) => parseGalleryEmbedSearch(Object.fromEntries(new URL(address).searchParams));
  const url = (view: GallerySearch) => galleryEmbedUrl('https://x.test', 'abc', { lang: 'en', view, fixed: true });

  it('fixes what its address names, and nothing else', () => {
    expect(url({ killer: 'the_nurse', q: 'bond' })).toBe('https://x.test/embed/gallery/abc?killer=the_nurse&q=bond&lang=en&fixed=1');
    expect(galleryLocks(read(url({ killer: 'the_nurse', q: 'bond' })))).toEqual({ killer: 'the_nurse' });
    expect(galleryLocks(read(url({ kind: 'survivor' })))).toEqual({ kind: 'survivor' });
    expect(galleryLocks(read(url({ kind: 'killer', killer: 'the_nurse' })))).toEqual({ kind: 'killer', killer: 'the_nurse' });
    expect(galleryLocks(read(url({ killer: 'none' })))).toEqual({ killer: 'none' });
  });

  it('needs something to fix', () => {
    expect(url({ q: 'bond' })).toBe('https://x.test/embed/gallery/abc?q=bond&lang=en');
    expect(parseGalleryEmbedSearch({ fixed: 1, q: 'bond' })).toEqual({ kind: undefined, killer: undefined, q: 'bond' });
  });

  it('is asked for by its address only, which the router may read as a number', () => {
    expect(parseGalleryEmbedSearch({ fixed: 1, killer: 'the_nurse' }).fixed).toBe(1);
    for (const fixed of [undefined, 0, true, 'yes']) expect(galleryLocks(parseGalleryEmbedSearch({ fixed, killer: 'the_nurse' }))).toEqual({});
    // The page itself has no locks.
    expect(parseGallerySearch({ fixed: 1, killer: 'the_nurse' })).not.toHaveProperty('fixed');
  });

  it('never shows other builds in place of a Killer that is not there', () => {
    // The router reads JSON in an address, so that a value may be of any type.
    for (const killer of ['the_blight', 'constructor', 'The Nurse', ' ', 9, true, false, null, ['the_nurse'], { a: 1 }]) {
      const search = parseGalleryEmbedSearch({ fixed: 1, killer });
      expect(search.fixed).toBe(1);
      expect(galleryLocks(search).killer).toBeTruthy();
      expect(find(galleryLocks(search))).toEqual([]);
      // Another language writes the address anew.
      expect(parseGalleryEmbedSearch({ ...search })).toEqual(search);
    }
    expect(parseGalleryEmbedSearch({ killer: 'The Nurse' }).killer).toBeUndefined();
    // Nobody was named.
    expect(parseGalleryEmbedSearch({ fixed: 1, killer: '' })).not.toHaveProperty('fixed');
  });

  it('keeps its locks whatever a visitor chooses, and locks no choice', () => {
    const locks = galleryLocks(parseGalleryEmbedSearch({ fixed: 1, killer: 'the_nurse', q: 'bond' }));
    expect(withLocks({ kind: 'survivor' }, locks)).toEqual({ kind: 'survivor', killer: 'the_nurse' });
    expect(withLocks({ killer: 'the_blight', q: 'x' }, locks)).toEqual({ killer: 'the_nurse', q: 'x' });
    expect(withLocks({}, locks)).toEqual({ killer: 'the_nurse' });
  });

  it('survives a word that every object knows', () => {
    expect(killerName('constructor', 'en')).toBe('constructor');
  });

  it('has a height within limits, and less of it at first', () => {
    expect([embedHeight('', false), embedHeight('', true), embedHeight('5', true), embedHeight('99999', false), embedHeight('700.4', false)]).toEqual([800, 600, 320, 2000, 700]);
    expect(embedCode('https://x.test', 'abc', 'A', { lang: 'en', height: 600 })).toContain('height="600"');
    expect(embedCode('https://x.test', 'abc', 'A', { lang: 'en' })).toContain('height="800"');
  });

  it('tells what a visitor can clear', () => {
    expect(isNarrowed({ killer: 'the_nurse' }, { killer: 'the_nurse' })).toBe(false);
    expect(isNarrowed({ killer: 'the_nurse', kind: 'killer' }, { killer: 'the_nurse' })).toBe(true);
    expect(isNarrowed({ killer: 'the_nurse', q: 'x' }, { killer: 'the_nurse' })).toBe(true);
    expect(isNarrowed({ kind: 'killer' })).toBe(true);
  });
});

describe('filters and groups', () => {
  it('tells kinds and Killers apart', () => {
    expect(find({})).toEqual(['general', 'versus', 'killer', 'alone']);
    expect(find({ kind: 'survivor' })).toEqual(['general', 'versus', 'alone']);
    expect(find({ kind: 'killer' })).toEqual(['killer']);
    for (const kind of ['solo', 'team']) {
      expect(parseGallerySearch({ kind }).kind).toBe('survivor');
    }
    expect(find({ killer: 'the_nurse' })).toEqual(['versus', 'killer']);
    expect(find({ killer: 'none' })).toEqual(['general']);
  });

  it('searches texts, player names and entities in either language', () => {
    expect(find({ q: 'open MAPS' })).toEqual(['killer']);
    expect(find({ q: 'ada' })).toEqual(['general']);
    expect(find({ q: 'dead hard' })).toEqual(['general']);
    expect(find({ q: 'デッド' })).toEqual(['general']);
    expect(find({ q: 'dead hard' }, 'ja')).toEqual(['general']);
    expect(find({ q: 'nurse' })).toEqual(['versus', 'killer']);
    expect(find({ q: 'zzzz' })).toEqual([]);
  });

  it('groups by Killer, with common rules last', () => {
    expect(listKillers(SHEETS, 'en')).toEqual(['the_nurse', 'the_trapper', 'none']);
    const parts = (sheets = SHEETS) =>
      groupSheets(sheets, 'en').map(({ key, sections }) => [key, sections.map(({ kind, killer, sheets }) => [kind, killer, ids(sheets)])]);
    expect(parts()).toEqual([
      ['the_nurse', [['killer', 'the_nurse', ['killer']], ['survivor', 'the_nurse', ['versus']]]],
      ['the_trapper', [['survivor', 'the_trapper', ['alone']]]],
      ['none', [['survivor', 'none', ['general']]]],
    ]);
    expect(parts([])).toEqual([]);
  });

  it('puts larger teams first and otherwise keeps the order', () => {
    const builds = [sheet('solo', solo('the_nurse')), sheet('four', team('the_nurse', 4)), sheet('one', team('the_nurse', 1)), sheet('four too', team('the_nurse', 4))];
    expect(ids(groupSheets(builds, 'en')[0]!.sections[0]!.sheets)).toEqual(['four', 'four too', 'solo', 'one']);
  });

  it('gives Killers with one build no heading, whatever a filter leaves', () => {
    const blocks = (sheets: typeof SHEETS, isFolded?: (entry: (typeof SHEETS)[number]) => boolean) =>
      headingBlocks(groupSheets(sheets, 'en'), SHEETS, isFolded).map(({ alone, sections }) => [alone, sections.flatMap((entry) => ids(entry.sheets))]);
    // Those next to each other share a block.
    expect(blocks(SHEETS)).toEqual([[false, ['killer', 'versus']], [true, ['alone', 'general']]]);
    expect(blocks(SHEETS.filter(({ id }) => id !== 'versus'))).toEqual([[false, ['killer']], [true, ['alone', 'general']]]);
    // A folded one needs the heading that says it is there.
    expect(blocks(SHEETS, ({ id }) => id === 'alone')).toEqual([[false, ['killer', 'versus']], [false, ['alone']], [true, ['general']]]);
  });

  it('pages by whole groups', () => {
    const groups = groupSheets(SHEETS, 'en');
    const sizes = (minimum: number) => takeGroups(groups, minimum).map(({ sections }) => countSheets(sections));
    expect(sizes(1)).toEqual([2]);
    expect(sizes(2)).toEqual([2]);
    expect(sizes(3)).toEqual([2, 1]);
    expect(sizes(50)).toEqual([2, 1, 1]);
    expect(takeGroups([], 50)).toEqual([]);
  });
});

const settings: GallerySettings = {
  teamName: null,
  logo: null,
  introduction: null,
  websiteUrl: null,
  discordUrl: null,
  showPlayerNames: false,
  showDates: false,
  violationDisplay: 'collapse',
};
const watched = (id: string, build: BuildLoadout, revision = 1, title = id) => ({ id, title, build, revision }) as WatchBuild;
const published = (entries: Array<[id: string, build: BuildLoadout, revision: number]>, isPublished = true) =>
  ({
    revision: 3,
    epoch: 1,
    autoPublish: { enabled: false, status: 'off', pauseReason: null },
    canAutoPublish: true,
    isPublished,
    settings,
    sheets: entries.map(([buildId, build, revision]) => ({ buildId, title: buildId, description: 'Text', build, revision })),
  }) as unknown as WatchGallery;

describe('preparing a gallery', () => {
  it('starts empty', () => {
    const details = { gallery: null, builds: [watched('a', nurse())] };
    expect(galleryCandidates(details).map(({ build, state }) => [build.id, state])).toEqual([['a', 'unpublished']]);
    expect(initialDraft(details).sheets).toEqual({});
  });

  it('never publishes a change that nobody chose', () => {
    const details = {
      gallery: published([
        ['same', nurse(), 1],
        ['edited', nurse(), 1],
        ['gone', nurse(), 1],
      ]),
      // The revision also counts changes that visitors cannot see.
      builds: [watched('same', nurse(), 2), watched('edited', nurse(['stridor']), 2), watched('new', nurse())],
    };
    const candidates = galleryCandidates(details);
    expect(candidates.map(({ state }) => state)).toEqual(['published', 'changed', 'unpublished']);
    expect(pendingChanges(details)).toBe(1);
    expect(pendingChanges({ ...details, gallery: { ...details.gallery, isPublished: false } })).toBe(0);

    const draft = initialDraft(details);
    const revisions = () => draftContent(draft, candidates).sheets.map(({ buildId, revision }) => [buildId, revision]);
    expect(revisions()).toEqual([
      ['same', 2],
      ['edited', 1],
    ]);
    draft.sheets.edited!.update = true;
    expect(revisions()).toEqual([
      ['same', 2],
      ['edited', 2],
    ]);
  });

  describe('with a nickname that changed', () => {
    const named = (label?: string, perks = ['bond']) => solo('the_nurse', perks, label);
    const details = (showPlayerNames: boolean, current = watched('a', named('New'), 2)) => {
      const gallery = published([['a', named('Old'), 1]]);
      return { gallery: { ...gallery, settings: { ...settings, showPlayerNames } }, builds: [current] };
    };
    const states = (...args: Parameters<typeof galleryCandidates>) => galleryCandidates(...args).map(({ state }) => state);

    it('has nothing to publish while names are not shown', () => {
      const hidden = details(false);
      expect(states(hidden)).toEqual(['published']);
      expect(pendingChanges(hidden)).toBe(0);
      const [candidate] = galleryCandidates(hidden);
      expect(matchesFilter(candidate!, 'attention', initialDraft(hidden))).toBe(false);
      expect(JSON.stringify([candidate!.build, candidate!.published])).not.toMatch(/playerLabel|Old|New/);
      // Nobody chose the new name, so that the copy stays, also after a choice that no longer applies.
      const draft = initialDraft(hidden);
      expect(draftContent(draft, [candidate!]).sheets[0]!.revision).toBe(1);
      draft.sheets.a!.update = true;
      expect(draftContent(draft, [candidate!]).sheets[0]!.revision).toBe(1);
      // An added or a removed name is no different.
      expect(states(details(false, watched('a', named(), 2)))).toEqual(['published']);
    });

    it('is a change where names are shown', () => {
      expect(states(details(true))).toEqual(['changed']);
      expect(pendingChanges(details(true))).toBe(1);
    });

    it('follows the setting of the draft, but counts by what is public', () => {
      const hidden = details(false);
      const candidates = galleryCandidates(hidden, { showPlayerNames: true });
      expect(candidates.map(({ state }) => state)).toEqual(['changed']);
      const draft = initialDraft(hidden);
      expect(draftContent(draft, candidates).sheets[0]!.revision).toBe(1);
      draft.sheets.a!.update = true;
      expect(draftContent(draft, candidates).sheets[0]!.revision).toBe(2);
      expect(pendingChanges(hidden)).toBe(0);
      expect(states(details(true), { showPlayerNames: false })).toEqual(['published']);
    });

    it('does not cover any other change', () => {
      for (const current of [watched('a', named('New', ['kindred']), 2), watched('a', named('New'), 2, 'Title'), watched('a', solo(null, ['bond'], 'New'), 2)]) {
        expect(states(details(false, current))).toEqual(['changed']);
        expect(pendingChanges(details(false, current))).toBe(1);
      }
    });

    it('leaves out the names of whole teams and Killers as well', () => {
      const label = <T extends BuildLoadout>(build: T, playerLabel: string) =>
        JSON.parse(JSON.stringify(build), (_, value) => (value && typeof value === 'object' && 'perks' in value ? { ...value, playerLabel } : value)) as T;
      for (const build of [nurse(), team('the_nurse')]) {
        const gallery = published([['a', label(build, 'Old'), 1]]);
        const [candidate] = galleryCandidates({ gallery, builds: [watched('a', label(build, 'New'), 2)] });
        expect(candidate).toMatchObject({ state: 'published', defaultRevision: 1 });
        expect(candidate!.build.build).toEqual(build);
      }
    });
  });

  it('names the ways to show violations by what they do', () => {
    for (const [locale, old] of [['en', /show the details/i], ['ja', /詳細を表示/]] as const) {
      const labels = ['collapse', 'warn', 'hide'].map((value) => formatMessage(locale, `watch.gallery.violations.${value}`));
      expect(new Set(labels).size).toBe(3);
      expect(labels.join()).not.toMatch(old);
    }
  });

  it('shows what the choice would publish', () => {
    const details = {
      gallery: published([['same', nurse(), 1], ['moved', solo('the_nurse'), 1]]),
      builds: [watched('new', nurse()), watched('same', nurse()), watched('moved', solo('the_trapper'), 2)],
    };
    const shown = (isPublished: boolean, update: boolean) =>
      galleryCandidates({ ...details, gallery: { ...details.gallery, isPublished } }).map((candidate) =>
        shownCopy(candidate, update) === candidate.build ? 'build' : 'copy',
      );
    expect(shown(true, false)).toEqual(['build', 'copy', 'copy']);
    expect(shown(true, true)).toEqual(['build', 'copy', 'build']);
    // Copies of a withdrawn gallery are not checked again, so an equal build knows better.
    expect(shown(false, false)).toEqual(['build', 'build', 'copy']);
  });

  it('counts what a draft changes, whatever the order of its sheets', () => {
    const settings = { showPlayerNames: false, showDates: false } as GallerySettings;
    const one = { description: '', update: false };
    const base = { settings, sheets: { a: one, b: one } };
    expect(countDraftChanges(base, { settings, sheets: { b: { ...one }, a: one } })).toBe(0);
    expect(countDraftChanges(base, { settings: { ...settings, showDates: true }, sheets: { a: { ...one, update: true }, c: one } })).toBe(4);
  });

  it('filters the chosen builds, and those that need attention', () => {
    const invalid = { status: 'invalid' as const };
    const gallery = published([['fine', nurse(), 1], ['broken', nurse(), 1], ['fixed', nurse(), 1]]);
    gallery.sheets = gallery.sheets.map((entry) => (entry.buildId === 'fine' ? entry : { ...entry, ...invalid }));
    const builds = [
      watched('fine', nurse()),
      watched('broken', nurse()),
      watched('fixed', nurse(['stridor']), 2),
      watched('new', nurse()),
      { ...watched('new_broken', nurse()), ...invalid },
    ];
    const candidates = galleryCandidates({ gallery, builds });
    const draft = initialDraft({ gallery });
    const filtered = (filter: CandidateFilter) =>
      candidates.filter((candidate) => matchesFilter(candidate, filter, draft)).map(({ build }) => build.id);
    expect(filtered('all')).toHaveLength(5);
    expect(filtered('chosen')).toEqual(['fine', 'broken', 'fixed']);
    expect(filtered('attention')).toEqual(['broken', 'fixed', 'new_broken']);
    draft.sheets.fixed!.update = true;
    expect(filtered('attention')).toContain('fixed');
  });

  it('keeps the draft over one\'s own withdrawal, but not over a change by somebody else', () => {
    const at = (epoch: number, revision: number) => ({ epoch, revision });
    const base = { ...at(1, 3), draft: initialDraft({ gallery: null }) };
    expect(rebaseAfterWithdrawal(base, at(1, 3), at(2, 4))).toEqual({ ...base, ...at(2, 4) });
    // Somebody published in between, or before without the person having looked at it.
    expect(rebaseAfterWithdrawal(base, at(1, 3), at(3, 5))).toBe(base);
    expect(rebaseAfterWithdrawal(base, at(2, 4), at(3, 5))).toBe(base);
    // It was withdrawn already.
    expect(rebaseAfterWithdrawal(base, at(1, 3), at(1, 3))).toBe(base);
    // Auto-publish wrote in between, which is still to be merged.
    const behind = rebaseAfterWithdrawal(base, at(1, 3), at(2, 5));
    expect(galleryMove(behind, at(2, 5))).toBe('auto');
  });

  it('tells auto-publish from what people decide', () => {
    const seen = galleryVersion(published([]));
    expect(galleryMove(seen, { epoch: 1, revision: 3 })).toBe('none');
    expect(galleryMove(seen, { epoch: 1, revision: 4 })).toBe('auto');
    expect(galleryMove(seen, { epoch: 2, revision: 4 })).toBe('decision');
    // Moderation raises the epoch alone.
    expect(galleryMove(seen, { epoch: 2, revision: 3 })).toBe('decision');
    // The first publication starts at epoch 0, and is a decision too.
    expect(galleryMove(galleryVersion(null), { epoch: 0, revision: 1 })).toBe('decision');
  });

  describe('a draft that auto-publish overtakes', () => {
    const before = {
      gallery: published([['a', nurse(), 1], ['b', nurse(), 1], ['c', nurse(), 1]]),
      builds: [watched('a', nurse()), watched('b', nurse(), 2, 'B2'), watched('c', nurse()), watched('d', nurse()), watched('e', nurse())],
    };
    const base = { ...galleryVersion(before.gallery), draft: initialDraft(before) };
    /** "b" was updated, "d", "e" and "f" were added. */
    const after = {
      gallery: {
        ...published([['a', nurse(), 1], ['b', nurse(), 2], ['c', nurse(), 1], ['d', nurse(), 1], ['e', nurse(), 1], ['f', nurse(), 1]]),
        revision: 5,
      },
      builds: [...before.builds, watched('f', nurse())],
    };
    after.gallery.sheets[1]!.title = 'B2';
    const text = { description: 'Text', update: false };

    it('without changes is the gallery as it is now', () => {
      const merged = rebaseOnAutoPublish(base, base.draft, after);
      expect(JSON.stringify(merged.draft)).toBe(JSON.stringify(initialDraft(after)));
      expect(merged.base).toEqual({ epoch: 1, revision: 5, draft: initialDraft(after) });
    });

    it('keeps settings, choices and descriptions, and takes the new sheets', () => {
      const { a: _, ...others } = base.draft.sheets;
      const draft = {
        settings: { ...settings, showDates: true },
        sheets: { ...others, b: { description: 'Text', update: true }, c: { description: 'Mine', update: false }, d: { description: 'My own', update: false } },
      };
      const merged = rebaseOnAutoPublish(base, draft, after);
      expect(merged.draft.settings).toEqual(draft.settings);
      expect(merged.draft.sheets).toEqual({
        // "a" stays out. "b" has nothing left to update.
        b: text,
        c: { description: 'Mine', update: false },
        d: { description: 'My own', update: false },
        e: text,
        f: text,
      });
      expect(merged.base.draft).toEqual(initialDraft(after));
    });

    it('still updates builds that are changed, and forgets deleted ones', () => {
      const draft = { settings, sheets: { ...base.draft.sheets, b: { description: 'Text', update: true }, d: { description: '', update: false } } };
      const gallery = { ...published([['a', nurse(), 1], ['b', nurse(), 1]]), revision: 4 };
      const builds = before.builds.filter(({ id }) => id !== 'c' && id !== 'd');
      expect(rebaseOnAutoPublish(base, draft, { gallery, builds }).draft.sheets).toEqual({ a: text, b: { description: 'Text', update: true } });
    });
  });

  describe('auto-publish', () => {
    const t = (key: string, params: Record<string, string | number> = {}) => [key, ...Object.values(params)].join('|');
    const withState = (status: 'active' | 'paused' | 'off', pauseReason: AutoPublishPause | null = null, canAutoPublish = true) => ({
      builds: [watched('a', nurse(), 2, 'A2'), watched('b', nurse())],
      gallery: { ...published([['a', nurse(), 1]]), autoPublish: { enabled: status !== 'off', status, pauseReason }, canAutoPublish },
    });

    it('expects an update only of what is published, by those who may', () => {
      expect(autoPublishFor(withState('active'), 'a')).toBe('will_update');
      expect(autoPublishFor(withState('active'), 'b')).toBe('none');
      expect(autoPublishFor(withState('paused', 'representative'), 'a')).toBe('paused:representative');
      expect(autoPublishFor(withState('off'), 'a')).toBe('none');
      expect(autoPublishFor(withState('active', null, false), 'a')).toBe('none');
      expect(autoPublishFor({ gallery: null }, 'a')).toBe('none');
      expect(autoPublishForNew(withState('active'))).toBe('will_update');
      expect(autoPublishForNew(withState('active', null, false))).toBe('none');
      const list = { gallery: { autoPublish: 'active' as const, pauseReason: null, showPlayerNames: false, canAutoPublish: false } };
      expect(autoPublishInto(list)).toBe('none');
      expect(autoPublishInto({ gallery: { ...list.gallery, canAutoPublish: true } })).toBe('will_update');
      expect([autoPublishInto(null), autoPublishInto({ gallery: null })]).toEqual(['none', 'none']);
      expect(hasPendingChange(withState('active'), 'a')).toBe(true);
      expect(hasPendingChange(withState('active'), 'b')).toBe(false);
    });

    it('asks the server to publish only what was announced', () => {
      expect(mayPublish('will_update', false)).toBe(true);
      expect(mayPublish('will_update', true)).toBe(false);
      expect(mayPublish('none', false)).toBe(false);
      // The answer then names the reason of the pause.
      expect(mayPublish('paused:hidden', false)).toBe(true);
    });

    it('says what became of a save', () => {
      expect(addedNote(t, { added: 2, skipped: 0 })).toBe('watch.auto.added.published|2');
      expect(addedNote(t, { added: 0, skipped: 1, reason: 'off' })).toBeNull();
      expect(addedNote(t, { added: 0, skipped: 1, reason: 'opted_out' })).toBe('watch.auto.added.opted_out');
      expect(addedNote(t, { added: 0, skipped: 1, reason: 'hidden' })).toBe('watch.auto.added.paused|watch.auto.pause.hidden');
      expect(editedNote(t, { outcome: 'updated' })).toBe('watch.auto.edited.published');
      for (const outcome of ['none', 'unchanged'] as const) expect(editedNote(t, { outcome })).toBeNull();
      expect(editedNote(t, { outcome: 'skipped', reason: 'off' })).toBe('watch.names.savedPublished');
      expect(editedNote(t, { outcome: 'skipped', reason: 'guest' })).toBe('watch.auto.edited.guest');
      expect(editedNote(t, { outcome: 'skipped', reason: 'withdrawn' })).toBe('watch.auto.edited.paused|watch.auto.pause.withdrawn');
    });

    it('keeps the note apart from what it follows', () => {
      expect(withNote('Saved.', 'Gallery.')).toBe('Saved. Gallery.');
      expect(withNote('保存しました。', '反映しました。')).toBe('保存しました。 反映しました。');
      expect(withNote('Updated · rev 2', 'Gallery.')).toBe('Updated · rev 2 · Gallery.');
      expect(withNote('Updated · rev 2', null)).toBe('Updated · rev 2');
    });

    it('has a text in every language for whatever it says', () => {
      const reasons = ['hidden', 'withdrawn', 'target_unavailable', 'representative', 'enabler_lost', 'off', 'guest', 'opted_out'] as const;
      for (const locale of ['en', 'ja']) {
        const used: string[] = [];
        const say = (key: string, params?: Record<string, string | number>) => {
          used.push(key);
          return formatMessage(locale, key, params);
        };
        for (const reason of reasons) {
          addedNote(say, { added: 0, skipped: 1, reason });
          editedNote(say, { outcome: 'skipped', reason });
        }
        for (const names of [true, false]) autoPublishTerms(say, withState('off'), { ...settings, showPlayerNames: names });
        expect(used.length).toBeGreaterThan(25);
        for (const key of used) expect(formatMessage(locale, key), key).not.toBe(key);
      }
    });

    it('names the display settings and what stays as it is before it is turned on', () => {
      const terms = (details: Parameters<typeof autoPublishTerms>[1], showPlayerNames = false) =>
        autoPublishTerms(t, details, { showPlayerNames, violationDisplay: 'hide' });
      expect(terms(withState('off'))).toContain('watch.auto.terms.namesOff');
      expect(terms(withState('off'), true)).toContain('watch.auto.terms.namesOn');
      expect(terms(withState('off'))).toContain('watch.auto.terms.violations|watch.gallery.violations.hide');
    });

    it('counts only what there is before it is turned on', () => {
      const state = withState('off');
      const [changed, unpublished] = state.builds;
      const settled = watched('a', nurse());
      const last = (builds: WatchBuild[], locale: string) =>
        autoPublishTerms((key, params) => formatMessage(locale, key, params), { ...state, builds }, { showPlayerNames: false, violationDisplay: 'hide' }).at(-1);
      const cases = [
        { builds: [changed, unpublished], en: '1 unpublished build(s), 1 build(s) with unpublished changes.', ja: '未公開のビルド 1 件、未反映の変更があるビルド 1 件。' },
        { builds: [settled, unpublished], en: '1 unpublished build(s).', ja: '未公開のビルド 1 件。' },
        { builds: [changed], en: '1 build(s) with unpublished changes.', ja: '未反映の変更があるビルド 1 件。' },
      ];
      for (const { builds, en, ja } of cases) {
        expect(last(builds, 'en')).toBe(`What is there now stays as it is: ${en}`);
        expect(last(builds, 'ja')).toBe(`今あるものはそのままです：${ja}`);
      }
      for (const locale of ['en', 'ja']) expect(last([settled], locale)).toBe(formatMessage(locale, 'watch.auto.terms.optOut'));
    });
  });

  it('says before a deletion what the public and the webhooks notice', () => {
    const hook = (more: object = {}) => ({ enabled: true, pausedAt: null, ...more }) as WatchWebhook;
    const notes = (gallery: WatchGallery | null, webhooks: WatchWebhook[], id = 'a') => galleryDeletionNotes({ gallery, webhooks }, id);
    const gallery = published([['a', nurse(), 1]]);
    const [ended, told] = ['watch.build.deleteGalleryNote', 'watch.build.deleteWebhookNote'];
    expect(notes(gallery, [hook({ enabled: false }), hook()])).toEqual([ended, told]);
    // Nobody is told without a webhook that works.
    expect(notes(gallery, [])).toEqual([ended]);
    expect(notes(gallery, [hook({ enabled: false }), hook({ pausedAt: 1 })])).toEqual([ended]);
    // Nothing public ends.
    expect(notes(gallery, [hook()], 'other')).toEqual([]);
    expect(notes(published([['a', nurse(), 1]], false), [hook()])).toEqual([]);
    expect(notes(null, [hook()])).toEqual([]);
  });

  it('accepts no name, or one that the API accepts', () => {
    expect([null, '', '  ', ' Fog Squad '].map(isPersonalName)).toEqual([true, true, true, true]);
    expect(['\u200b', 'discord.gg/fog'].map(isPersonalName)).toEqual([false, false]);
  });

  it('accepts only the links that the API accepts', () => {
    expect([null, '', 'https://a.test/x'].map(isWebsiteUrl)).toEqual([true, true, true]);
    expect(['http://a.test', 'a.test', 'javascript:alert(1)', 'https://u:p@a.test'].map(isWebsiteUrl)).toEqual([false, false, false, false]);
    expect(['https://discord.gg/abc', 'https://discord.com/invite/abc'].map(isDiscordInvite)).toEqual([true, true]);
    expect(['https://discord.gg.evil.test/abc', 'https://discord.com/channels/1'].map(isDiscordInvite)).toEqual([false, false]);
  });
});

const GALLERY: PublicGallery = {
  gallery: {
    id: 'g1',
    teamName: null,
    publisherType: 'anonymous',
    logo: null,
    introduction: null,
    websiteUrl: null,
    discordUrl: null,
    collapseViolations: true,
    updatedAt: null,
  },
  ruleset: { name: { en: 'Main Rules' }, orgName: 'League', path: '/rules/league/main', versionLabel: 'v1.2.0' },
  sheets: SHEETS,
};

const NAMED: PublicGallery = { ...GALLERY, gallery: { ...GALLERY.gallery, teamName: 'Fog Squad', publisherType: 'unverified' } };

describe('the PNG', () => {
  const t = (key: string) => key;
  const png = (from: PublicGallerySheet) =>
    gallerySheetPng(from, GALLERY.ruleset, from.violations, { t, gameLocale: 'en', rulesetName: 'Main Rules' });

  it('carries the public sheet and its rules only', () => {
    expect(png(SHEETS[0]!)).toMatchObject({
      build: SHEETS[0]!.build,
      title: 'Title general',
      balancing: { orgSlug: 'league', rulesetSlug: 'main', versionTag: 'v1.2.0' },
      compliance: { status: 'compliant', violationCount: 0 },
    });
  });

  it('has nothing else in its data once it is decoded', async () => {
    const pixel = serializePngChunks([createPngChunk('IHDR', new Uint8Array(13)), createPngChunk('IDAT', new Uint8Array(1)), createPngChunk('IEND', new Uint8Array())]);
    const context: unknown = new Proxy({}, {
      get: (_, name) => (name === 'measureText' ? (text: string) => ({ width: text.length * 8 }) : () => ({ addColorStop: () => undefined })),
      set: () => true,
    });
    const createCanvas = (width: number, height: number): CanvasLike => ({
      width,
      height,
      getContext: () => context as never,
      toBlob: (done) => done(new Blob([new Uint8Array(pixel)], { type: 'image/png' })),
    });
    // As the API answers when player names are not shown; the internal fields must not even be looked for.
    const withInternals = { ...sheet('x', solo('the_nurse', ['dead_hard'])), buildId: 'SECRET-ID', note: 'SECRET-NOTE', description: 'SECRET-TEXT' } as PublicGallerySheet;
    const { bytes } = await renderBuildSheetPng({ ...png(withInternals)!, createCanvas });
    const data = extractBuildMetadataFromPng(bytes)!;
    expect(data).toEqual({
      schemaVersion: 1,
      createdAt: expect.any(String),
      locale: 'en',
      title: 'Title x',
      build: withInternals.build,
      balancing: { orgSlug: 'league', orgName: 'League', rulesetSlug: 'main', rulesetName: 'Main Rules', versionTag: 'v1.2.0' },
      compliance: { status: 'compliant', violationCount: 0 },
    });
    expect(JSON.stringify(data)).not.toMatch(/SECRET|playerLabel/);
  });

  it('tells about violations, and waits for a check', () => {
    const invalid = { status: 'invalid', violationCount: 1, violations: [broken] } as unknown as PublicGallerySheet;
    expect(png({ ...SHEETS[0]!, ...invalid })?.compliance).toMatchObject({ status: 'violations', violationCount: 1 });
    expect(png({ ...SHEETS[0]!, status: 'checking' })).toBeNull();
  });
});

describe('the page', () => {
  const render = (surface: 'page' | 'embed' | 'preview', data: PublicGallery = GALLERY, view: GallerySearch = {}, watchlistId?: string) => {
    useApp.mockReturnValue({ gameLocale: 'en', showToast: () => undefined });
    return renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(GalleryView, { data, view, onView: () => undefined, surface, watchlistId, onReport: surface === 'page' ? () => undefined : undefined }),
      ),
    );
  };
  const text = (key: string) => formatMessage('en', key);

  it('opens every link in a new tab, and has no login', () => {
    const website = { ...GALLERY, gallery: { ...GALLERY.gallery, websiteUrl: 'https://team.test/', discordUrl: 'https://discord.gg/abc' } };
    for (const surface of ['page', 'embed'] as const) {
      const links = render(surface, website).match(/<a [^>]+>/g)!;
      expect(links.length).toBeGreaterThan(5);
      for (const link of links) expect(link).toMatch(/target="_blank" rel="noopener noreferrer"/);
      expect(links.join()).not.toContain('/api/auth');
    }
    expect(render('embed')).toContain('href="/gallery/g1"');
    expect(render('page')).toContain(text('report.button'));
    expect(render('embed')).not.toContain(text('report.button'));
    // The preview shows sheets that have no address yet.
    expect(render('preview')).not.toContain('sheet=');
  });

  describe('as a fixed embed', () => {
    const fixed = (locks: GalleryLocks, view: GallerySearch = locks, data: PublicGallery = GALLERY) => {
      useApp.mockReturnValue({ gameLocale: 'en', showToast: () => undefined });
      return renderToStaticMarkup(
        createElement(
          I18nProvider,
          null,
          createElement(GalleryView, { data, view, locks, onView: () => undefined, surface: 'embed', languageSwitch: 'LANGUAGES' }),
        ),
      );
    };
    const kinds = `aria-label="${text('gallery.filter.kind')}"`;
    const killers = 'aria-haspopup="dialog"';

    it('has controls for what is not locked only', () => {
      expect(fixed({ killer: 'the_nurse' })).toContain(kinds);
      expect(fixed({ killer: 'the_nurse' })).not.toContain(killers);
      expect(fixed({ kind: 'survivor' })).toContain(killers);
      expect(fixed({ kind: 'survivor' })).not.toContain(kinds);
      const both = fixed({ killer: 'the_nurse', kind: 'survivor' }, { killer: 'the_nurse', kind: 'survivor', q: 'bond' });
      expect(both).not.toContain(kinds);
      expect(both).not.toContain(killers);
      expect(both).toContain(`aria-label="${text('common.clearSearch')}"`);
      // The only build is against the Trapper, so there is no side to choose.
      expect(fixed({ killer: 'the_trapper' })).not.toContain(kinds);
    });

    it('has the badge before the name of the publisher', () => {
      for (const locks of [{ killer: 'the_nurse' }, { kind: 'survivor' }] as const) {
        expect(fixed(locks, locks, NAMED)).toMatch(new RegExp(`>${text('gallery.publisherStatus.unverified')}</span> <bdi[^>]*>Fog Squad</bdi>`));
        const organization = { ...NAMED, gallery: { ...NAMED.gallery, publisherType: 'organization' } } as const;
        expect(fixed(locks, locks, organization)).toMatch(new RegExp(`>${text('gallery.publisherStatus.organization')}</span> <bdi[^>]*>Fog Squad</bdi>`));
      }
    });

    it('names what is locked once, with the publisher, the rules and the notice', () => {
      const html = fixed({ killer: 'the_nurse' });
      expect(html.match(/<h1.*?<\/h1>/gs)).toHaveLength(1);
      expect(html).toMatch(/<h1[^>]*>The Nurse<\/h1>/);
      // Only the bar stays in view. It names the Killer too, without a choice.
      expect(html.match(/class="[^"]*\bsticky\b[^"]*"/g)).toHaveLength(1);
      expect(html).not.toContain(text('gallery.filter.clearKiller'));
      for (const part of [GALLERY.ruleset.versionLabel, GALLERY.ruleset.orgName, text('gallery.organizer'), text('gallery.publisher'), text('gallery.publisherNote.anonymous'), 'LANGUAGES']) {
        expect(html).toContain(part);
      }
      expect(html).toContain('Title versus');
      expect(html).not.toContain('Title alone');
      expect(fixed({ killer: 'none' })).toContain(text('gallery.commonRulesNote'));
    });

    it('leads to the whole gallery, and counts its own part only', () => {
      const html = fixed({ killer: 'the_nurse' }, { killer: 'the_nurse', q: 'bond' });
      expect(html).toContain('href="/gallery/g1"');
      expect(html).not.toContain('href="/gallery/g1?');
      expect(html).toContain(formatMessage('en', 'gallery.count.filtered', { shown: 1, count: 2 }));
    });

    it('stays empty without a match, and offers to clear the search alone', () => {
      for (const killer of ['the_blight', 'constructor', 'invalid']) {
        const html = fixed({ killer });
        expect(html).toContain(text('gallery.fixed.empty'));
        expect(html).not.toContain('<article');
        expect(html).not.toContain(text('gallery.filter.clear'));
      }
      const searched = fixed({ killer: 'the_nurse' }, { killer: 'the_nurse', q: 'zzzz' });
      expect(searched).toContain(text('gallery.noMatches'));
      expect(searched).toContain(`>${text('gallery.filter.clearSearch')}<`);
      expect(searched).not.toContain(text('gallery.filter.clear'));
    });
  });

  it('is shared from the page only, by anybody', () => {
    const share = `>${text('gallery.share')}<`;
    expect(render('page')).toContain(share);
    for (const surface of ['embed', 'preview'] as const) expect(render(surface)).not.toContain(share);
    expect(render('embed')).toContain(text('gallery.copyLink'));

    vi.stubGlobal('window', { location: { origin: 'https://x.test', pathname: '/gallery/g1', search: '' }, navigator: { language: 'en' } });
    const dialog = (view: GallerySearch) =>
      renderToStaticMarkup(
        createElement(
          I18nProvider,
          null,
          createElement(GalleryShareDialog, { galleryId: 'g1', gallery: GALLERY.gallery, sheets: SHEETS, view, onClose: () => undefined }),
        ),
      );
    expect(dialog({ killer: 'the_nurse', kind: 'survivor' })).toContain('https://x.test/gallery/g1?kind=survivor&amp;killer=the_nurse<');
    expect(dialog({ killer: 'the_nurse', kind: 'survivor' })).toContain('Survivor builds against The Nurse');
    expect(dialog({ killer: 'the_blight' })).toContain(text('gallery.share.none'));
    expect(dialog({})).not.toContain(text('gallery.share.includeFilters'));
    vi.unstubAllGlobals();
  });

  it('has words for every view in each language', () => {
    for (const locale of ['en', 'ja']) {
      const t = (key: string, params?: Record<string, string | number>) => formatMessage(locale, key, params);
      for (const killer of [undefined, 'none', 'the_nurse']) {
        for (const kind of [undefined, 'killer', 'survivor'] as const) {
          expect(viewSummary(t, { killer, kind, q: 'x' }, locale)).not.toMatch(/gallery\.|\{\{/);
        }
      }
    }
  });

  it('marks builds without an opponent', () => {
    const only = (build: BuildLoadout) => render('page', { ...GALLERY, sheets: [sheet('x', build)] });
    expect(only(solo(null))).toContain(text('gallery.commonRulesNote'));
    expect(only(solo('the_nurse'))).not.toContain(text('gallery.commonRulesNote'));
  });

  it('folds violations where the publisher wants it', () => {
    const invalid = sheet('x', solo('the_nurse', ['dead_hard']), { status: 'invalid', violationCount: 1, violations: [broken] as never });
    const own = sheet('y', nurse());
    const page = (collapseViolations: boolean, sheets = [invalid, own]) =>
      render('page', { ...GALLERY, gallery: { ...GALLERY.gallery, collapseViolations }, sheets });
    const folded = `>${formatMessage('en', 'gallery.folded', { count: 1 })}</summary>`;
    const inTotal = formatMessage('en', 'gallery.count.folded', { count: 1 });
    // In the part of the Survivors against the Nurse, not in that of the Nurse.
    const [, killers, survivors] = page(true).split('<h3');
    expect(killers).toContain('Title y');
    expect(killers).not.toContain(folded);
    expect(survivors).toMatch(/<details[^>]*><summary.*Dead Hard is banned.*<\/details>/s);
    expect(survivors).toContain(folded);
    // Also with nothing else to show, it stays closed and says how many there are.
    const alone = page(true, [invalid]);
    expect(alone).toContain(folded);
    expect(alone).toContain(inTotal);
    expect(alone).not.toMatch(/<details[^>]* open/);
    expect(alone).not.toContain(text('gallery.empty'));
    expect(page(false)).not.toContain(folded);
    expect(page(false)).not.toContain(inTotal);
    expect(page(false)).toContain('Dead Hard is banned');
    expect(page(false)).toContain(formatMessage('en', 'watch.build.violations', { count: 1 }));
  });

  it('names the Killer in a heading and the side in each part below it', () => {
    const headings = (html: string, level: string) =>
      [...html.matchAll(new RegExp(`<${level}[ >].*?</${level}>`, 'gs'))].map(([heading]) => heading.replace(/<svg.*?<\/svg>/gs, '').replace(/<[^>]+>/g, ''));
    // As in Build Watch, a card names a Killer with one build itself.
    expect(headings(render('page'), 'h2')).toEqual(['The Nurse(2)', 'Title alone', 'Title general']);
    expect(headings(render('page'), 'h3')).toEqual([`${text('crafter.role.killer')}(1)`, `${text('crafter.role.survivor')}(1)`]);
    const cards = render('page').match(/<article.*?<\/article>/gs)!;
    for (const [index, name] of [/The Nurse/, /The Nurse/, /The Trapper/, /Common rules/].entries()) {
      if (index < 2) expect(cards[index]).not.toMatch(name);
      else expect(cards[index]).toMatch(name);
    }
    expect(render('page').split('gallery-sheets-alone')).toHaveLength(2);
    // Below the title of the preview's dialog.
    expect(headings(render('preview'), 'h2')).toEqual([]);
    expect(headings(render('preview'), 'h4')[0]).toBe('The Nurse(2)');
  });

  it('names the Killer alone in the heading of a Killer with one side only', () => {
    const sheets = [sheet('a', solo('the_nurse')), sheet('b', team('the_nurse'))];
    const html = render('page', { ...GALLERY, sheets });
    expect(html).toContain('>The Nurse<');
    expect(html).not.toMatch(/Against|Playing/);
    expect(html.match(/<h3/g)).toHaveLength(2);
    expect(html).not.toContain('<h4');
  });

  it('keeps nothing but the filter bar in view, below the header of the site only', () => {
    const data = { ...GALLERY, sheets: [...GALLERY.sheets, ...GALLERY.sheets.map((entry) => ({ ...entry, id: `${entry.id}2` }))] };
    for (const [surface, top] of [['page', ' top-[5.5rem]'], ['embed', ' top-0'], ['preview', ' -top-4']] as const) {
      const bars = render(surface, data).match(/class="[^"]*\bsticky\b[^"]*"/g)!;
      expect(bars).toHaveLength(1);
      expect(bars[0]).toContain(top);
      expect(bars[0]).toContain('short:static');
    }
  });

  it('names the chosen Killer, also one from an old link without sheets', () => {
    const label = (killer?: string) => render('page', GALLERY, { killer }).match(/aria-haspopup="dialog" aria-label="([^"]+)"/)![1];
    // Without a choice, the one whose builds come first.
    expect(label()).toBe(formatMessage('en', 'gallery.filter.killerInView', { killer: 'The Nurse' }));
    expect(label('the_nurse')).toBe('Killer: The Nurse');
    expect(label('none')).toBe(`Killer: ${text('gallery.commonRules')}`);
    expect(label('the_blight')).toBe('Killer: The Blight');
    expect(label('gone_killer')).toBe('Killer: gone_killer');
  });

  it('tells a chosen Killer from the one in view, and from none', () => {
    const chip = (view: GallerySearch) => render('page', GALLERY, view).match(/<button[^>]*aria-haspopup="dialog" aria-label="(?:Killer).*?<\/button>/s)![0];
    const clear = `aria-label="${text('gallery.filter.clearKiller')}"`;
    expect(chip({ killer: 'the_nurse' })).toContain('border-sky-500');
    expect(render('page', GALLERY, { killer: 'the_nurse' })).toContain(clear);
    expect(chip({})).toContain('The Nurse');
    expect(chip({})).not.toContain('border-sky-500');
    expect(render('page')).not.toContain(clear);
    // The list of Survivors without an opponent.
    expect(chip({ q: 'Ada' })).toContain(text('gallery.commonRules'));
    expect(chip({ q: 'zzzz' })).toContain(`aria-label="Killer: ${text('gallery.filter.allKillers')}"`);
    expect(chip({ q: 'zzzz' })).toContain(text('gallery.filter.allKillers'));
  });

  it('marks the sections that the bar follows', () => {
    expect([...render('page').matchAll(/data-killer="([^"]+)"/g)].map(([, killer]) => killer)).toEqual(['the_nurse', 'the_trapper', 'none']);
  });

  it('names the Killer of the first section that is not behind the bar', () => {
    const sections = [{ killer: 'a', bottom: 50 }, { killer: 'b', bottom: 120 }, { killer: 'c', bottom: 900 }];
    expect(topKiller(sections, 0)).toBe('a');
    expect(topKiller(sections, 50)).toBe('b');
    expect(topKiller(sections, 200)).toBe('c');
    // Below the whole list, and without one.
    expect(topKiller(sections, 1000)).toBe('c');
    expect(topKiller([], 0)).toBeNull();
  });

  it('has the date of an update beside the title, only where dates are shown', () => {
    const now = Date.now();
    const dates = (publishedAt: number, updatedAt: number) => ({ publishedAt, updatedAt, checkedAt: now });
    const only = (more: Partial<PublicGallerySheet>) => render('page', { ...GALLERY, sheets: [sheet('x', nurse(), more)] });
    expect(only({})).not.toContain('<time');
    const DAY = 24 * 60 * 60_000;
    const same = only({ dates: dates(now - 2 * DAY, now - 2 * DAY) });
    expect(same).toMatch(new RegExp(`</h2><time [^>]*><span class="sr-only">${text('watch.build.updatedPrefix')} </span>2 days ago</time>`));
    expect(same).not.toContain('Published 2 days ago');
    expect(only({ dates: dates(now - 3 * DAY, now - 2 * DAY) })).toContain('Published 3 days ago');
  });

  it('keeps the publisher apart from the organizer of the rules, and says what is known, without a click', () => {
    const badge = (type: string, name: string) =>
      new RegExp(`${text('gallery.publisher')}</span> <span class="[^"]*rounded-full[^"]*">${text(`gallery.publisherStatus.${type}`)}</span> <bdi[^>]*>${name}</bdi>`);
    const [inView, folded] = render('page', NAMED).split('<details');
    expect(inView).toMatch(new RegExp(`<h1[^>]*>${text('gallery.title')}</h1>`));
    expect(inView).toMatch(badge('unverified', 'Fog Squad'));
    expect(inView!.indexOf('League')).toBeGreaterThan(inView!.indexOf(text('gallery.organizer')));
    expect(folded).toContain(text('gallery.publisherNote.unverified'));
    const organization = { ...NAMED, gallery: { ...NAMED.gallery, publisherType: 'organization', introduction: 'Hello there' } } as const;
    for (const surface of ['page', 'embed', 'preview'] as const) expect(render(surface, organization)).toMatch(badge('organization', 'Fog Squad'));
    expect(render('embed', organization)).toMatch(/<details.*Hello there.*<\/details><\/header>/s);
    expect(render('preview')).toContain(`>${text('gallery.publisherStatus.anonymous')}</span>`);
    expect(render('preview')).not.toContain('<bdi');
    // A name cannot make a badge.
    const posing = { ...NAMED, gallery: { ...NAMED.gallery, teamName: 'League, Reviewed organization' } };
    expect(render('page', posing)).toMatch(badge('unverified', 'League, Reviewed organization'));
  });

  it('tells a frame or a report first what is known about the name', () => {
    const name = (locale: string, ...args: [PublicGallery['gallery'], string?]) =>
      galleryName((key, params) => formatMessage(locale, key, params), ...args);
    expect(name('en', NAMED.gallery)).toBe('Build Gallery — Unverified publisher: Fog Squad');
    expect(name('en', NAMED.gallery, 'The Nurse')).toBe('Build Gallery — The Nurse — Unverified publisher: Fog Squad');
    expect(name('ja', NAMED.gallery)).toBe('ビルドギャラリー — 未認証の掲載者：Fog Squad');
    expect(name('ja', { ...NAMED.gallery, publisherType: 'organization' })).toBe('ビルドギャラリー — 審査済み団体：Fog Squad');
    expect(name('en', GALLERY.gallery)).toBe('Build Gallery');
  });

  it('shows the number of builds only while filtered, and always tells screen readers', () => {
    const status = (view: GallerySearch) => render('page', GALLERY, view).match(/<p role="status" aria-live="polite" class="([^"]*)">([^<]*)</)!.slice(1);
    expect(status({})).toEqual(['sr-only', 'Builds: 4']);
    const [className, message] = status({ kind: 'killer' });
    expect(className).not.toContain('sr-only');
    expect(message).toBe('Showing 1 of 4 builds');
  });

  it('has the choice of icons or names in view', () => {
    const [before] = render('page').split(`aria-label="${text('common.view.label')}"`);
    expect(before!.split('<details').length).toBe(before!.split('</details>').length);
  });

  it('speaks of results as Build Watch does, and of a check that is still to come', () => {
    const only = (more: Partial<PublicGallerySheet>) => render('page', { ...GALLERY, sheets: [sheet('x', nurse(), more)] });
    expect(only({})).toContain(text('watch.build.valid'));
    expect(only({ status: 'checking' })).toContain(text('gallery.sheet.checking'));
    expect(only({ status: 'checking' })).not.toContain(`>${text('watch.build.valid')}<`);
  });

  it('leads to Build Watch only on the page, and only for those who may manage the gallery', () => {
    const link = 'href="/watch/list-1?tab=gallery"';
    expect(render('page', GALLERY, {}, 'list-1')).toContain(link);
    expect(render('page')).not.toContain('/watch/');
    for (const surface of ['embed', 'preview'] as const) expect(render(surface, GALLERY, {}, 'list-1')).not.toContain('/watch/');
  });

  it('leaves out the title that a build does not have', () => {
    const html = render('page', { ...GALLERY, sheets: [sheet('x', nurse(), { title: '' })] });
    // Screen readers still hear what the build is.
    expect(html.match(/<h2 [^>]*>/g)).toEqual(['<h2 class="sr-only">']);
  });
});

describe('rules of another version than the result', () => {
  const rulesWith = (versionTag: string, general: string): WatchRules => {
    const { 'changelog/v0.1.0.md': _draft, ...files } = createStarterWorkspace({ slug: 'main', name: 'Main Rules' });
    const { ruleset } = compileRuleset({ ...files, 'general.yaml': general });
    return {
      ruleset: projectPublicRuleset(ruleset!, { showGeneralRules: true, showGroups: true, showKillerOverrides: true }),
      selection: { kind: 'public', versionTag } as WatchRules['selection'],
    };
  };
  const invalid = sheet('x', solo(null, ['dead_hard', 'lithe']), { status: 'invalid', violationCount: 1, violations: [broken] as never });
  const card = (loaded: WatchRules) => {
    useApp.mockReturnValue({ gameLocale: 'ja', showToast: () => undefined });
    return renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(GallerySheetCard, {
          sheet: invalid,
          rules: rulesOfVersion(loaded, 'v1.2.0'),
          view: 'detailed',
          crafterHref: null,
          onDownload: () => undefined,
        }),
      ),
    );
  };
  const source = formatMessage('en', 'crafter.violationSource.general');
  const banned = (perk: string) => `survivor:\n  perks:\n    blacklist: [${perk}]\n`;

  it('explain nothing', () => {
    // An older answer from the cache banned something else.
    const old = card(rulesWith('v1.1.0', banned('lithe')));
    expect(old).toContain('Dead Hard is banned');
    expect(old).not.toContain(source);
    expect(old.match(/stroke-rose-500/g)).toHaveLength(1);

    const current = card(rulesWith('v1.2.0', banned('dead_hard')));
    expect(current).not.toContain('Dead Hard is banned');
    expect(current).toContain(source);
  });

  it('give way to the server also when this page finds something else', () => {
    const differs = card(rulesWith('v1.2.0', banned('dead_hard, lithe')));
    expect(differs).toContain('Dead Hard is banned');
    expect(differs).not.toContain(source);
  });
});

describe('the language of an embed', () => {
  afterEach(() => vi.unstubAllGlobals());
  const open = (address: string, language: string) => {
    const { pathname, search } = new URL(address, 'https://x.test');
    const localStorage = { getItem: vi.fn(() => 'en'), setItem: vi.fn() };
    vi.stubGlobal('window', { location: { pathname, search }, navigator: { language }, localStorage });
    return { locale: detectInitialLocale(), localStorage };
  };

  it('comes from its address, else from the browser, and never from the site', () => {
    const embed = open('/embed/gallery/g1?lang=ja', 'en-US');
    expect(embed.locale).toBe('ja');
    expect(embed.localStorage.getItem).not.toHaveBeenCalled();
    expect(open('/embed/gallery/g1?lang=en', 'ja').locale).toBe('en');
    expect(open('/embed/gallery/g1', 'ja').locale).toBe('ja');
    expect(open('/embed/gallery/g1?lang=xx', 'ja').locale).toBe('ja');
    // The site itself keeps the visitor's choice.
    expect(open('/gallery/g1?lang=ja', 'ja').locale).toBe('en');
  });

  it('is not part of the view', () => {
    expect(parseEmbedSearch({ lang: 'ja', q: 'x' })).toEqual({ lang: 'ja' });
    expect(parseEmbedSearch({ lang: '<b>' })).toEqual({});
    expect(parseEmbedSearch({ lang: 7 })).toEqual({});
    expect(parseGallerySearch({ lang: 'ja' })).toEqual({});
  });
});

describe('requests', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('leave the session out', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}'));
    vi.stubGlobal('fetch', fetch);
    await getPublicGallery('g1');
    await getPublicRuleset('league', 'main');
    vi.stubGlobal('window', { location: { pathname: '/embed/gallery/g1' } });
    await getPublicRuleset('league', 'main');
    expect(fetch.mock.calls.map(([, init]) => init.credentials)).toEqual(['omit', 'same-origin', 'omit']);
  });
});
