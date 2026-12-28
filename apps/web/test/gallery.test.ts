import { type BuildLoadout, compileRuleset, createStarterWorkspace, projectPublicRuleset } from '@rbd/core';
import { type CanvasLike, createPngChunk, extractBuildMetadataFromPng, renderBuildSheetPng, serializePngChunks } from '@rbd/sheet';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { GalleryView } from '../src/components/gallery/GalleryView.js';
import { GallerySheetCard } from '../src/components/gallery/GallerySheetCard.js';
import { detectInitialLocale, formatMessage, I18nProvider } from '../src/i18n/index.js';
import { getPublicGallery, getPublicRuleset } from '../src/lib/api.js';
import { parseEmbedSearch } from '../src/lib/embed.js';
import {
  type CandidateFilter,
  countSheets,
  draftContent,
  embedCode,
  filterSheets,
  galleryDeletionNotes,
  galleryCandidates,
  type GallerySearch,
  gallerySheetPng,
  galleryUrl,
  groupedBuild,
  headingBlocks,
  groupSheets,
  initialDraft,
  isDiscordInvite,
  isWebsiteUrl,
  listKillers,
  matchesFilter,
  parseGallerySearch,
  pendingChanges,
  rebaseAfterWithdrawal,
  shownCopy,
  takeGroups,
} from '../src/lib/gallery.js';
import type { GallerySettings, PublicGallery, PublicGallerySheet, WatchBuild, WatchGallery, WatchWebhook } from '../src/lib/types.js';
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
const full = { ...team('the_nurse'), mode: 'full_squad', killer: (nurse() as { killer: unknown }).killer } as unknown as BuildLoadout;
const ids = (sheets: readonly { id: string }[]) => sheets.map(({ id }) => id);
const find = (view: GallerySearch, locale = 'en') => ids(filterSheets(SHEETS, view, locale));

describe('the view in the address', () => {
  it('keeps what it knows', () => {
    expect(parseGallerySearch({ group: 'side', kind: 'survivor', killer: 'the_nurse', q: 9, other: 1 })).toEqual({
      group: 'side',
      kind: 'survivor',
      killer: 'the_nurse',
      q: '9',
    });
    expect(parseGallerySearch({ group: 'x', kind: 'full_squad', killer: '<b>', q: ' ' })).toEqual({});
  });

  it('is in shared links, but not in the embed code', () => {
    expect(galleryUrl('https://x.test', 'abc', { kind: 'survivor', q: 'デッド', killer: undefined })).toBe(
      'https://x.test/gallery/abc?kind=survivor&q=%E3%83%87%E3%83%83%E3%83%89',
    );
    expect(embedCode('https://x.test', 'abc', 'A "B" <c>', 'ja')).toContain('src="https://x.test/embed/gallery/abc?lang=ja" title="A &quot;B&quot; &lt;c&gt;"');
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

  it('groups by Killer, with common rules last, or by side', () => {
    expect(listKillers(SHEETS, 'en')).toEqual(['the_nurse', 'the_trapper', 'none']);
    const parts = (group: 'killer' | 'side', sheets = SHEETS) =>
      groupSheets(sheets, group, 'en').map(({ key, sections }) => [key, sections.map(({ kind, killer, sheets }) => [kind, killer, ids(sheets)])]);
    expect(parts('killer')).toEqual([
      ['the_nurse', [['killer', 'the_nurse', ['killer']], ['survivor', 'the_nurse', ['versus']]]],
      ['the_trapper', [['survivor', 'the_trapper', ['alone']]]],
      ['none', [['survivor', 'none', ['general']]]],
    ]);
    expect(parts('side')).toEqual([
      ['killer', [['killer', 'the_nurse', ['killer']]]],
      ['survivor', [['survivor', 'the_nurse', ['versus']], ['survivor', 'the_trapper', ['alone']], ['survivor', 'none', ['general']]]],
    ]);
    expect(parts('side', [])).toEqual([]);
  });

  it('gives a full match a part of its own, last under its Killer', () => {
    const builds = [sheet('full', full), ...SHEETS];
    const [first] = groupSheets(builds, 'killer', 'en');
    expect(first!.sections.map(({ kind, sheets }) => [kind, ids(sheets)])).toEqual([
      ['killer', ['killer']],
      ['survivor', ['versus']],
      ['full_squad', ['full']],
    ]);
  });

  it('puts larger teams first and otherwise keeps the order', () => {
    const builds = [sheet('solo', solo('the_nurse')), sheet('four', team('the_nurse', 4)), sheet('one', team('the_nurse', 1)), sheet('four too', team('the_nurse', 4))];
    expect(ids(groupSheets(builds, 'killer', 'en')[0]!.sections[0]!.sheets)).toEqual(['four', 'four too', 'solo', 'one']);
  });

  it('gives Killers with one build no heading, whatever a filter leaves', () => {
    const blocks = (sheets: typeof SHEETS, isFolded?: (entry: (typeof SHEETS)[number]) => boolean) =>
      headingBlocks(groupSheets(sheets, 'killer', 'en'), SHEETS, isFolded).map(({ alone, sections }) => [alone, sections.flatMap((entry) => ids(entry.sheets))]);
    // Those next to each other share a block.
    expect(blocks(SHEETS)).toEqual([[false, ['killer', 'versus']], [true, ['alone', 'general']]]);
    expect(blocks(SHEETS.filter(({ id }) => id !== 'versus'))).toEqual([[false, ['killer']], [true, ['alone', 'general']]]);
    // A folded one needs the heading that says it is there.
    expect(blocks(SHEETS, ({ id }) => id === 'alone')).toEqual([[false, ['killer', 'versus']], [false, ['alone']], [true, ['general']]]);
  });

  it('pages by whole groups', () => {
    const groups = groupSheets(SHEETS, 'killer', 'en');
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
  defaultGroup: 'killer',
  violationDisplay: 'collapse',
};
const watched = (id: string, build: BuildLoadout, revision = 1, title = id) => ({ id, title, build, revision }) as WatchBuild;
const published = (entries: Array<[id: string, build: BuildLoadout, revision: number]>, isPublished = true) =>
  ({
    revision: 3,
    isPublished,
    settings,
    sheets: entries.map(([buildId, build, revision]) => ({ buildId, title: buildId, description: 'Text', build, revision })),
  }) as unknown as WatchGallery;

describe('preparing a gallery', () => {
  it('offers no full matches, and starts empty', () => {
    const details = { gallery: null, builds: [watched('a', nurse()), watched('full', full)] };
    expect(galleryCandidates(details).map(({ build, state }) => [build.id, state])).toEqual([['a', 'unpublished']]);
    expect(initialDraft(details).sheets).toEqual({});
    // The earlier copy of a build that has become a full match may stay, but not be updated.
    const changed = { gallery: published([['full', nurse(), 1]]), builds: [watched('full', full, 2)] };
    const draft = initialDraft(changed);
    draft.sheets.full!.update = true;
    expect(draftContent(draft, galleryCandidates(changed)).sheets).toEqual([{ buildId: 'full', revision: 1, description: 'Text' }]);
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

  it('shows what the choice would publish, in the place of the current build', () => {
    const details = {
      gallery: published([['same', nurse(), 1], ['moved', solo('the_nurse'), 1], ['full', nurse(), 1]]),
      builds: [watched('new', nurse()), watched('same', nurse()), watched('moved', solo('the_trapper'), 2), watched('full', full, 2)],
    };
    const shown = (isPublished: boolean, update: boolean) =>
      galleryCandidates({ ...details, gallery: { ...details.gallery, isPublished } }).map((candidate) =>
        shownCopy(candidate, update) === candidate.build ? 'build' : 'copy',
      );
    expect(shown(true, false)).toEqual(['build', 'copy', 'copy', 'copy']);
    expect(shown(true, true)).toEqual(['build', 'copy', 'build', 'copy']);
    // Copies of a withdrawn gallery are not checked again, so an equal build knows better.
    expect(shown(false, false)).toEqual(['build', 'build', 'copy', 'copy']);
    // A build that cannot be taken stands where its copy belongs.
    expect(galleryCandidates(details).map(groupedBuild)).toEqual([nurse(), nurse(), solo('the_trapper'), nurse()]);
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
    const base = { revision: 3, draft: initialDraft({ gallery: null }) };
    expect(rebaseAfterWithdrawal(base, 3, 4)).toEqual({ ...base, revision: 4 });
    // Somebody published in between, or before without the person having looked at it.
    expect(rebaseAfterWithdrawal(base, 3, 5)).toBe(base);
    expect(rebaseAfterWithdrawal(base, 4, 5)).toBe(base);
    // It was withdrawn already.
    expect(rebaseAfterWithdrawal(base, 3, 3)).toBe(base);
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
    logo: null,
    introduction: null,
    websiteUrl: null,
    discordUrl: null,
    defaultGroup: 'killer',
    collapseViolations: true,
    updatedAt: null,
  },
  ruleset: { name: { en: 'Main Rules' }, orgName: 'League', path: '/rules/league/main', versionLabel: 'v1.2.0' },
  sheets: SHEETS,
};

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
    const withInternals = { ...sheet('x', solo('the_nurse', ['dead_hard'])), buildId: 'SECRET-ID', note: 'SECRET-NOTE' } as PublicGallerySheet;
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
  const render = (surface: 'page' | 'embed' | 'preview', data: PublicGallery = GALLERY, view: GallerySearch = {}) => {
    useApp.mockReturnValue({ gameLocale: 'en', showToast: () => undefined });
    return renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(GalleryView, { data, view, onView: () => undefined, surface, onReport: surface === 'page' ? () => undefined : undefined }),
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
    // It keeps the heading that a single build has no need for otherwise.
    expect(alone).toContain('sticky');
    expect(page(false, [invalid])).not.toContain('sticky');
    expect(page(false)).not.toContain(folded);
    expect(page(false)).not.toContain(inTotal);
    expect(page(false)).toContain('Dead Hard is banned');
    expect(page(false)).toContain(formatMessage('en', 'gallery.sheet.invalid', { count: 1 }));
  });

  it('says for each part whether the Killer is played or faced', () => {
    const playing = formatMessage('en', 'gallery.section.killer', { killer: 'The Nurse' });
    const against = formatMessage('en', 'gallery.section.survivor', { killer: 'The Nurse' });
    const headings = (html: string, level: string) =>
      [...html.matchAll(new RegExp(`<${level}[ >].*?</${level}>`, 'gs'))].map(([heading]) => heading.replace(/<svg.*?<\/svg>/gs, '').replace(/<[^>]+>/g, ''));
    // Killers with one build have no heading, but a card that says the same.
    expect(headings(render('page'), 'h2')).toEqual(['The Nurse(2)', 'Title alone', 'Title general']);
    expect(headings(render('page'), 'h3')).toEqual([`${playing}(1)`, `${against}(1)`]);
    const cards = render('page').match(/<article.*?<\/article>/gs)!;
    for (const card of cards.slice(0, 2)) expect(card).not.toContain('The Nurse');
    expect(cards[2]).toContain(`>${formatMessage('en', 'gallery.section.survivor', { killer: 'The Trapper' })}<`);
    expect(cards[3]).toContain(`>${text('gallery.commonRules')}<`);
    const bySide = render('page', GALLERY, { group: 'side' });
    expect(headings(bySide, 'h2')).toEqual(['Killer(1)', 'Survivor(3)']);
    // Each has one build on its side, so the cards say it all and stay below their side.
    expect(headings(bySide, 'h3')).toEqual(['Title killer', 'Title versus', 'Title alone', 'Title general']);
    expect(bySide.split('gallery-sheets-alone')).toHaveLength(3);
    // Below the title of the preview's dialog.
    expect(headings(render('preview'), 'h2')).toEqual([]);
    expect(headings(render('preview'), 'h4')[0]).toBe('The Nurse(2)');
  });

  it('names the side in the heading of a Killer with one side only', () => {
    const sheets = [sheet('a', solo('the_nurse')), sheet('b', team('the_nurse'))];
    const html = render('page', { ...GALLERY, sheets });
    expect(html).toContain(`>${formatMessage('en', 'gallery.section.survivor', { killer: 'The Nurse' })}<`);
    expect(html.match(/<h3/g)).toHaveLength(2);
    expect(html).not.toContain('<h4');
  });

  it('keeps one name of a Killer in view, below the header of the site only', () => {
    const data = { ...GALLERY, sheets: [...GALLERY.sheets, ...GALLERY.sheets.map((entry) => ({ ...entry, id: `${entry.id}2` }))] };
    for (const group of ['killer', 'side'] as const) {
      expect(render('page', data, { group }).match(/class="[^"]*\bsticky\b[^"]*"/g)!.every((name) => name.includes('top-[5.5rem]'))).toBe(true);
      for (const surface of ['embed', 'preview'] as const) {
        const names = render(surface, data, { group }).match(/class="[^"]*\bsticky\b[^"]*"/g)!;
        // By side, the Nurse has a part on each.
        expect(names).toHaveLength(group === 'killer' ? 3 : 4);
        expect(names.every((name) => name.includes(surface === 'embed' ? ' top-0' : ' -top-4'))).toBe(true);
      }
    }
  });

  it('names the chosen Killer, also one from an old link without sheets', () => {
    const label = (killer?: string) => render('page', GALLERY, { killer }).match(/aria-haspopup="dialog" aria-label="([^"]+)"/)![1];
    expect(label()).toBe(`Killer: ${text('gallery.filter.allKillers')}`);
    expect(label('the_nurse')).toBe('Killer: The Nurse');
    expect(label('none')).toBe(`Killer: ${text('gallery.commonRules')}`);
    expect(label('the_blight')).toBe('Killer: The Blight');
    expect(label('gone_killer')).toBe('Killer: gone_killer');
  });

  it('keeps the unverified publisher in view while the rest is folded', () => {
    const introduced = { ...GALLERY, gallery: { ...GALLERY.gallery, introduction: 'Hello there' } };
    expect(render('page', introduced)).toMatch(new RegExp(`<summary[^>]*>[^/]*${text('gallery.unverified')}</summary>.*Hello there.*</details></header>`, 's'));
  });

  it('opens on the group of the publisher until the visitor chooses', () => {
    expect(render('page')).toMatch(/aria-pressed="true"[^>]*>By Killer</);
    expect(render('page', GALLERY, { group: 'side' })).toMatch(/aria-pressed="true"[^>]*>By side</);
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
    expect(old.match(/ring-rose-500/g)).toHaveLength(1);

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
