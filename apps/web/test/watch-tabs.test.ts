import type { BuildLoadout, BuildViolation } from '@rbd/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GalleryCandidateCard } from '../src/components/watch/GalleryCandidateCard.js';
import { WatchFixBar } from '../src/components/watch/WatchFixBar.js';
import { WatchBuildsTab } from '../src/components/watch/WatchBuildsTab.js';
import { PreviewDialog } from '../src/components/watch/GalleryPreviewDialog.js';
import { WatchGalleryTab } from '../src/components/watch/WatchGalleryTab.js';
import { RelativeTime } from '../src/components/watch/WatchStatus.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import type { GalleryCandidate } from '../src/lib/gallery.js';
import { rulesOfCheck, type WatchRules } from '../src/lib/useWatchRules.js';
import type { WatchBuild, WatchGallerySheet, WatchlistDetails } from '../src/lib/types.js';

vi.mock('../src/lib/context', () => ({ useApp: () => ({ gameLocale: 'en', showToast: () => undefined, auth: { memberships: [{ orgSlug: 'mine', role: 'owner' }] } }) }));
vi.mock('../src/components/ConfirmDialog', () => ({ useConfirm: () => async () => false }));
vi.mock('../src/lib/signOut', () => ({ useSignOutGuard: () => undefined }));
vi.mock('../src/lib/useUnsavedInput', () => ({ useUnsavedInput: () => undefined }));
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ children }: { children: React.ReactNode }) => createElement('a', null, children),
  useNavigate: () => () => undefined,
  useBlocker: () => undefined,
}));

const text = (key: string, params?: Record<string, string | number>) => formatMessage('en', key, params);
const count = (html: string, part: string) => html.split(part).length - 1;
const page = (element: React.ReactElement) => renderToStaticMarkup(createElement(I18nProvider, null, element));
const headings = (html: string, level: string) =>
  [...html.matchAll(new RegExp(`<${level}[ >].*?</${level}>`, 'gs'))].map(([heading]) => heading.replace(/<svg.*?<\/svg>/gs, '').replace(/<[^>]+>/g, ''));

const slot = { perks: ['bond'], item: null, addons: [], offering: null };
const killer = (killerSlug: string): BuildLoadout => ({ mode: 'solo_killer', killer: { killerSlug, perks: [], addons: [] } });
const solo = (againstKillerSlug: string | null): BuildLoadout => ({ mode: 'solo_survivor', againstKillerSlug, survivor: slot });
const violations = [1, 2, 3, 4].map((n) => ({
  code: 'banned_perk',
  slotRef: { role: 'survivor', survivorIndex: 0, slotType: 'perk', slotIndex: 0 },
  entitySlugs: [],
  i18nKey: 'violation.unknown_to_the_page',
  i18nParams: {},
  message: `Reason ${n}`,
})) as unknown as BuildViolation[];
const invalid = { status: 'invalid' as const, violationCount: 4, violations };
const watched = (title: string, build: BuildLoadout, more: Partial<WatchBuild> = {}) =>
  ({
    id: title, title, build, status: 'valid', violationCount: 0, violations: [], checkedVersionKey: 'v1',
    externalId: null, externalUrl: null, updatedBy: null, updatedAt: 0, revision: 1, ...more,
  }) as WatchBuild;

const OFF = { enabled: false, status: 'off', pauseReason: null };
const ON = { enabled: true, status: 'active', pauseReason: null };
const paused = (pauseReason: string) => ({ enabled: true, status: 'paused', pauseReason });

describe('the Builds tab', () => {
  const BUILDS = [
    watched('Alone', killer('the_trapper')),
    watched('Against', solo('the_nurse'), invalid),
    watched('Playing', killer('the_nurse')),
  ];
  const render = (builds = BUILDS, violationsOnly = false, canEdit = true, gallery: object | null = null) =>
    page(
      createElement(WatchBuildsTab, {
        details: { watchlist: { id: 'l', invalidBuilds: 1 }, target: { path: null, available: true }, gallery, builds, limits: { builds: 50 } } as unknown as WatchlistDetails,
        canEdit,
        violationsOnly,
        onOpenCrafter: () => undefined,
        onReload: async () => undefined,
      }),
    );

  it('names the Killer alone in a heading, also with one side only', () => {
    const html = render([...BUILDS, watched('Second', killer('the_trapper'))]);
    expect(headings(html, 'h2')).toEqual([`The Nurse(2)${text('gallery.count.folded', { count: 1 })}`, 'The Trapper(2)']);
    // The cards follow right below it, without a level in between.
    expect(headings(html, 'h3')).toEqual(['Killer(1)', 'Survivor(1)', 'Alone', 'Second']);
  });

  it('names the Killer on a card without a heading, and not the side', () => {
    const html = render([watched('One', killer('the_trapper')), watched('Two', solo('the_nurse')), watched('Three', solo(null))]);
    expect(count(html, 'gallery-sheets-alone')).toBe(1);
    expect(html).not.toContain('sticky');
    // By the name of the Killer, as everywhere.
    expect(headings(html, 'h2')).toEqual(['Two', 'One', 'Three']);
    for (const words of ['The Nurse', 'The Trapper', text('gallery.commonRules')]) expect(html).toContain(`>${words}<`);
    expect(html).not.toMatch(/Against|Playing/);
  });

  it('gives a heading to Killers with several builds only', () => {
    expect(headings(render(), 'h2')).toEqual([`The Nurse(2)${text('gallery.count.folded', { count: 1 })}`, 'Alone']);
    expect(headings(render(), 'h3')).toEqual(['Killer(1)', 'Survivor(1)']);
    expect(headings(render(), 'h4')).toEqual(['Playing', 'Against']);
    // The filter leaves one of two, which keeps its heading. That all are broken goes without saying there.
    expect(headings(render(BUILDS, true), 'h2')).toEqual(['The Nurse(1)']);
  });

  it('shows all the reasons, with the filter and without', () => {
    for (const violationsOnly of [false, true]) {
      for (const { message } of violations) expect(render(BUILDS, violationsOnly)).toContain(`<li class="wrap-anywhere"><span>${message}</span>`);
    }
  });

  it('says before an import that it publishes, to those whose builds are published', () => {
    const gallery = (more: object) => ({ settings: { showPlayerNames: false }, sheets: [], isPublished: true, autoPublish: ON, canAutoPublish: true, ...more });
    const html = (more: object) => render(BUILDS, false, true, gallery(more));
    const [note, optOut, names] = ['import.willPublish', 'optOut', 'withNames'].map((key) => text(`watch.auto.${key}`)) as [string, string, string];
    expect(html({})).toContain(note);
    expect(html({})).toContain(optOut.replace("'", '&#x27;'));
    expect(html({})).not.toContain(names);
    expect(html({ settings: { showPlayerNames: true } })).toContain(names);
    for (const more of [{ autoPublish: OFF }, { canAutoPublish: false }, { autoPublish: paused('hidden') }]) expect(html(more)).not.toContain(note);
    expect(html({ autoPublish: paused('hidden') })).toContain(text('watch.auto.add.paused', { reason: text('watch.auto.pause.hidden') }));
  });

  it('offers a fix only to those who can make one', () => {
    expect(render()).toContain(text('watch.fix.action'));
    expect(render(BUILDS, false, false)).not.toContain(text('watch.fix.action'));
    const synced = render([watched('Synced', killer('the_nurse'), { ...invalid, externalId: 'x1' })]);
    expect(synced).not.toContain(text('watch.fix.action'));
    expect(synced).toContain(text('watch.build.managedByApi'));
  });
});

describe('the Gallery tab', () => {
  const settings = { teamName: null, logo: null, introduction: null, websiteUrl: null, discordUrl: null, showPlayerNames: false, showDates: false, violationDisplay: 'warn' };
  beforeEach(() => vi.stubGlobal('window', { location: { origin: 'https://x.test' } }));
  afterEach(() => vi.unstubAllGlobals());
  const render = (org: { name: string; slug?: string } | null, gallery: object | null = null, canManage = true, representativeStatus: string | null = org && 'verified') =>
    page(
      createElement(WatchGalleryTab, {
        details: {
          watchlist: { id: 'l', org, canManage, representativeStatus },
          target: { type: 'ruleset', path: null, versionKey: 'v1', available: true },
          builds: [watched('One', killer('the_trapper'))],
          gallery: gallery && { id: 'g', path: '/gallery/g', revision: 1, epoch: 0, autoPublish: OFF, canAutoPublish: true, isPublished: true, endedSheets: 0, settings, publisherType: 'anonymous', sheets: [], withheld: [], updatedAt: 0, ...gallery },
        } as unknown as WatchlistDetails,
        canManage,
        onDetails: () => undefined,
        onReload: async () => undefined,
      }),
    );
  const button = (html: string, key: string) => html.match(/<button.*?<\/button>/gs)!.find((part) => part.includes(`<span>${text(key)}</span>`));
  const ORGANIZATION_ONLY = ['introduction', 'website', 'discord'].map((field) => text(`watch.gallery.${field}`));
  const label = (words: string) => `<label class="block font-semibold text-slate-400">${words}<`;

  const toggle = (html: string) => html.match(/<button[^>]*role="switch"[^>]*>/)![0];

  it('turns on auto-publish only for a gallery that is public', () => {
    expect(toggle(render(null, {}))).toContain('aria-checked="false"');
    expect(toggle(render(null, {}))).not.toContain('disabled=""');
    expect(render(null, {})).toContain(text('watch.auto.status.off'));
    const unavailable = [
      [render(null), 'first'],
      [render(null, { isPublished: false }), 'closed'],
    ] as const;
    for (const [html, status] of unavailable) {
      expect(toggle(html)).toContain('disabled=""');
      expect(html).toContain(text(`watch.auto.status.${status}`));
    }
    expect(toggle(render(null, { isHiddenByModerator: true }))).toContain('disabled=""');
    expect(toggle(render({ name: 'League' }, {}, true, 'expired'))).toContain('disabled=""');
  });

  it('turns it off in every state, and shows the state twice', () => {
    const on = render(null, { autoPublish: ON });
    expect(toggle(on)).toContain('aria-checked="true"');
    expect(on).toContain(` · ${text('watch.auto.state.active')}`);
    for (const reason of ['withdrawn', 'hidden', 'representative', 'enabler_lost', 'target_unavailable']) {
      const state = { autoPublish: paused(reason), isPublished: reason !== 'withdrawn', isHiddenByModerator: reason === 'hidden' };
      const html = render({ name: 'League' }, state, true, reason === 'representative' ? 'expired' : 'verified');
      expect(toggle(html)).not.toContain('disabled=""');
      expect(html).toContain(text('watch.auto.status.paused', { reason: text(`watch.auto.pause.${reason}`) }).replace("'", '&#x27;'));
      expect(html.includes(`<span>${text('watch.auto.takeOver')}</span>`)).toBe(reason === 'enabler_lost');
    }
    // An editor sees it only.
    expect(toggle(render(null, { autoPublish: ON }, false))).toContain('disabled=""');
  });

  it('asks a person for a name only', () => {
    const html = render(null);
    expect(html).toContain(label(text('watch.gallery.publisherName')));
    for (const words of ORGANIZATION_ONLY) expect(html).not.toContain(label(words));
  });

  it('asks an organization whether to be named, which it is not at first', () => {
    const html = render({ name: 'League' });
    expect(html).not.toContain(label(text('watch.gallery.publisherName')));
    for (const words of ORGANIZATION_ONLY) expect(html).toContain(label(words));
    const [before] = html.split(text('watch.gallery.showOrgName', { name: 'League' }));
    expect(before!.slice(before!.lastIndexOf('<input'))).not.toContain('checked');
  });

  it('says what visitors no longer see', () => {
    const title = text('watch.gallery.withheld');
    expect(render(null, { withheld: [] })).not.toContain(title);
    const html = render(null, { withheld: ['logo', 'description'] });
    for (const words of [title, 'Logo, Descriptions of builds', text('watch.gallery.withheldNote.personal'), text('watch.gallery.withheldStored')]) {
      expect(html).toContain(words);
    }
  });

  it('says it as fits a gallery that is withdrawn, and people who cannot publish', () => {
    const [shown, notShown, turnOn] = ['Public', 'Private', 'OrgName'].map((key) => text(`watch.gallery.withheld${key}`)) as [string, string, string];
    const fields = { withheld: ['teamName'] };
    expect(render({ name: 'League' }, fields)).toContain(shown);
    expect(render({ name: 'League' }, fields)).toContain(turnOn);
    const withdrawn = render({ name: 'League' }, { ...fields, isPublished: false });
    expect(withdrawn).toContain(notShown);
    expect(withdrawn).not.toContain(shown);
    const editor = render({ name: 'League' }, fields, false);
    expect(editor).not.toContain(turnOn);
    expect(editor).toContain(text('watch.gallery.withheldStored'));
  });

  const CHANGES = { mode: 'update', added: [], updated: [], removed: [], unchangedCount: 0, settings: [], newlyUnlisted: false };
  const review = (changes: object, sheets: object[] = [], hiddenSheets = 0, more: object = {}) => {
    const preview = {
      gallery: { id: 'g', ...settings, publisherType: 'anonymous', collapseViolations: false, updatedAt: null },
      ruleset: { name: { en: 'Main' }, orgName: 'League', path: '/rules/league/main', versionLabel: 'v1' },
      sheets,
    };
    return page(
      createElement(PreviewDialog, {
        review: { version: { epoch: 0, revision: 1 }, content: { settings, sheets: [] }, preview, hiddenSheets, changes: { ...CHANGES, ...changes } },
        rulesetName: 'Main', withheld: [], representativeNotice: false, busy: false, onClose: () => undefined, onPublish: () => undefined, ...more,
      } as unknown as React.ComponentProps<typeof PreviewDialog>),
    );
  };
  const names = (before: boolean, after: boolean, playerNames?: string[]) => ({ field: 'showPlayerNames', before, after, ...(playerNames && { playerNames }) });

  it('says before a publication what it deletes', () => {
    const dialog = (withheld: string[], representativeNotice: string | false = false, resumesAutoPublish = false) =>
      review({ settings: [names(true, false)] }, [], 0, { withheld, representativeNotice, resumesAutoPublish });
    expect(dialog([])).not.toContain(text('watch.gallery.withheldDelete'));
    for (const words of [text('watch.gallery.withheldDelete'), 'Introduction, Website', text('watch.gallery.withheldDeleteNote')]) {
      expect(dialog(['introduction', 'websiteUrl'])).toContain(words);
    }
    expect(dialog([])).not.toContain(text('watch.auto.resumes'));
    expect(dialog([], false, true)).toContain(text('watch.auto.resumes'));
    // The preview stays open to an organization that cannot publish now, and says why.
    expect(button(dialog([]), 'watch.gallery.update')).not.toContain('disabled=""');
    expect(dialog([], 'REASON')).toContain('REASON');
    expect(button(dialog([], 'REASON'), 'watch.gallery.update')).toContain('disabled=""');
  });

  it('shows a gallery that opens as a whole, with what holds for every one', () => {
    for (const mode of ['first', 'republish']) {
      const html = review({ mode });
      for (const key of ['previewTitle', 'linkNote', 'pngNote']) expect(html).toContain(text(`watch.gallery.${key}`));
      expect(html).toContain(text('gallery.publisher'));
      expect(button(html, 'watch.gallery.publish')).not.toContain('disabled=""');
      expect(html).not.toContain(text('watch.gallery.unlisted'));
      expect(review({ mode, newlyUnlisted: true })).toContain(text('watch.gallery.unlisted'));
    }
  });

  it('reviews only what an update changes', () => {
    const ref = (id: string, title: string, more: object = {}) => ({ id, title, kind: 'survivor', killer: 'the_nurse', ...more });
    const shown = (id: string, title: string) => ({ id, title, description: null, build: solo('the_nurse'), status: 'valid', violationCount: 0, violations: [], dates: null });
    const content = (title: string, build = solo('the_nurse')) => ({ title, description: null, build });
    const html = review(
      {
        added: [ref('a', 'New one'), ref('h', 'Hidden one')],
        updated: [{ ...ref('u', 'After'), before: { ...content('Before'), description: 'Old words' }, after: content('After', { ...solo('the_nurse'), survivor: { ...slot, perks: ['lithe'] } } as BuildLoadout) }],
        removed: [ref('r', 'Gone one', { kind: 'killer' })],
        unchangedCount: 7,
        settings: [names(false, true, ['Meg', 'Ada'])],
      },
      [shown('a', 'New one'), shown('u', 'After'), shown('k', 'Kept one')],
      1,
    );
    expect(html).toContain('2 added · 1 updated · 1 removed · Player names on');
    expect(html).toContain(text('watch.gallery.review.newNames', { names: 'Meg, Ada' }));
    expect(count(html, '<article')).toBe(2);
    for (const part of ['Playing The Nurse', 'Gone one', 'Hidden one', '<del', 'Before', 'Old words', 'Lithe']) expect(html).toContain(part);
    expect(html).toContain(text('watch.gallery.review.unchanged', { count: 7 }));
    expect(html).toContain(text('watch.gallery.hiddenSheets', { count: 1 }));
    // The rest waits until somebody opens it, and nothing is said again that was said before.
    expect(html).toContain(text('watch.gallery.review.whole'));
    for (const words of ['Kept one', text('gallery.publisher'), text('watch.gallery.linkNote'), text('watch.gallery.pngNote'), text('watch.gallery.unlisted')]) expect(html).not.toContain(words);
    expect(html).not.toContain('type="checkbox"');
    expect(review({ newlyUnlisted: true })).toContain(text('watch.gallery.unlisted'));
  });

  it('has nothing to publish without a change, except what only a publication clears', () => {
    const html = review({ unchangedCount: 3 });
    expect(html).toContain(text('watch.gallery.review.nothing'));
    expect(button(html, 'watch.gallery.update')).toContain('disabled=""');
    for (const more of [{ withheld: ['logo'] }, { endedSheets: 2 }]) expect(button(review({}, [], 0, more), 'watch.gallery.update')).not.toContain('disabled=""');
  });

  it('has the settings above the builds, and the switch of auto-publish with the state', () => {
    const html = render(null);
    const places = [text('watch.auto.label'), text('watch.gallery.display'), text('watch.gallery.profile'), text('watch.gallery.builds'), 'data-publish-bar'].map((part) => html.indexOf(part));
    expect(places).toEqual([...places].sort((a, b) => a - b));
    expect(places.every((place) => place > 0)).toBe(true);
    // The names of Killers stick below the bar of the list.
    expect(html).toContain(text('watch.gallery.selected', { chosen: 0, count: 1 }));
  });

  it('sums up the publisher once there is something to sum up', () => {
    const html = render(null, { settings: { ...settings, teamName: 'Fog' } });
    expect(html).not.toContain(label(text('watch.gallery.publisherName')));
    expect(html).toMatch(new RegExp(`>${text('gallery.publisherStatus.unverified')}</span><bdi[^>]*>Fog</bdi>`));
    expect(html).toContain(`<span>${text('watch.gallery.profileEdit')}</span>`);
    expect(render(null, {})).toContain(label(text('watch.gallery.publisherName')));
    // Something that cannot be published is never folded away.
    expect(render(null, { settings: { ...settings, teamName: 'https://a.test' } })).toContain(text('watch.gallery.publisherNameInvalid'));
  });

  it('always offers the first publication, and an update only with a change', () => {
    const first = render(null);
    expect(button(first, 'watch.gallery.preview')).toContain('disabled=""');
    expect(first).toContain(text('watch.gallery.chooseOne'));
    const sheets = [{ ...watched('One', killer('the_trapper')), buildId: 'One', description: null }];
    expect(button(render(null, { sheets, isPublished: false }), 'watch.gallery.preview')).not.toContain('disabled=""');
    expect(render(null, { sheets })).not.toContain('data-publish-bar');
    expect(button(render(null, { sheets, endedSheets: 1 }), 'watch.gallery.preview')).not.toContain('disabled=""');
    expect(render(null, null, false)).not.toContain('data-publish-bar');
  });

  it('can publish again only to delete what is withheld', () => {
    const one = watched('One', killer('the_trapper'));
    const sheets = [{ ...one, buildId: 'One', description: null }];
    expect(button(render(null, { sheets }), 'watch.gallery.preview')).toBeUndefined();
    expect(button(render(null, { sheets, withheld: ['logo'] }), 'watch.gallery.preview')).not.toContain('disabled=""');
  });

  it('says why an organization cannot publish, and who can change that', () => {
    const title = text('watch.gallery.representative');
    expect(render({ name: 'League', slug: 'mine' })).not.toContain(title);
    for (const status of ['missing', 'expired', 'owner_changed']) {
      const html = render({ name: 'League', slug: 'mine' }, null, true, status);
      for (const words of [title, text(`eligibility.representative.status.${status}`), text('eligibility.representative.recheckButton')]) expect(html).toContain(words);
      expect(html).not.toContain(text('eligibility.representative.askOwner'));
      expect(render({ name: 'League', slug: 'other' }, null, true, status)).toContain(text('eligibility.representative.askOwner'));
    }
    expect(render({ name: 'League', slug: 'mine' }, null, false, null)).not.toContain(title);
  });

  it('gives the frame of an embed a title that says what is known about the name', () => {
    const embed = { settings: { ...settings, teamName: 'Fog' } };
    expect(render(null, { ...embed, publisherType: 'unverified' })).toContain('title=&quot;Build Gallery — Unverified publisher: Fog&quot;');
    expect(render({ name: 'Fog' }, { ...embed, publisherType: 'organization' })).toContain('title=&quot;Build Gallery — Reviewed organization: Fog&quot;');
  });

  it('reminds an organization that its texts can hold names of players', () => {
    expect(render({ name: 'League' })).toContain(text('watch.gallery.showPlayerNamesNote.org'));
    expect(render(null)).toContain(text('watch.gallery.showPlayerNamesNote'));
  });
});

describe('the bar above a watched build', () => {
  const build = watched('One', killer('the_trapper'));
  const render = (more: Partial<React.ComponentProps<typeof WatchFixBar>> = {}) =>
    page(
      createElement(WatchFixBar, {
        listId: 'l',
        details: { watchlist: { name: 'List' }, target: { name: { en: 'Main' }, versionLabel: '1.0' } } as unknown as WatchlistDetails,
        base: build, newer: null, state: 'dirty_valid', violationCount: 0, autoPublish: 'will_update', hasPendingChange: false, optOut: false,
        onOptOut: () => undefined, busy: false, onSave: () => undefined, onExit: () => undefined, ...more,
      }),
    );
  const [update, both] = [text('watch.fix.update'), text('watch.auto.edit.confirm')].map((label) => `<span>${label}</span>`) as [string, string];
  const note = (key: string) => text(`watch.auto.edit.${key}`).replace("'", '&#x27;');

  it('says that saving updates the gallery, and with what', () => {
    expect(render()).toContain(both);
    for (const key of ['willUpdate', 'optOut']) expect(render()).toContain(note(key));
    for (const key of ['pending', 'violations']) expect(render()).not.toContain(note(key));
    expect(render({ hasPendingChange: true })).toContain(note('pending'));
    expect(render({ state: 'dirty_broken', violationCount: 2 })).toContain(note('violations'));
  });

  it('takes that back for one save, and where nothing is published or saved', () => {
    expect(render({ optOut: true })).toContain(update);
    expect(render({ optOut: true })).not.toContain(note('willUpdate'));
    expect(render({ optOut: true })).toContain(note('optOut'));
    expect(render({ autoPublish: 'none' })).toContain(update);
    for (const state of ['saved', 'synced', 'ended'] as const) expect(render({ state })).not.toContain(note('optOut'));
    const html = render({ autoPublish: 'paused:withdrawn' });
    expect(html).toContain(text('watch.auto.edit.paused', { reason: text('watch.auto.pause.withdrawn') }));
    expect(html).toContain(update);
    expect(html).not.toContain(note('optOut'));
  });
});

describe('the date on a card', () => {
  const DAY = 24 * 60 * 60_000;
  const date = (age: number, utcDateAfterDays?: number) => page(createElement(RelativeTime, { at: Date.now() - age, utcDateAfterDays }));
  const inWords = (html: string) => html.replace(/<[^>]+>/g, '');

  it('is relative for six days, then the day in UTC', () => {
    expect(inWords(date(7 * DAY - 60_000, 7))).toBe('6 days ago');
    const at = new Date(Date.now() - 7 * DAY);
    const expected = new Intl.DateTimeFormat('en', { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(at);
    expect(inWords(date(7 * DAY, 7))).toBe(expected);
    expect(date(7 * DAY, 7)).toMatch(/title="[^"]*:\d\d/);
    // Everywhere else it stays relative.
    expect(inWords(date(8 * DAY))).toBe('last week');
  });

  it('follows the title outside of the heading, and leads where there is none', () => {
    const at = Date.now() - 2 * DAY;
    const tab = (title: string) =>
      page(
        createElement(WatchBuildsTab, {
          details: { watchlist: { id: 'l', invalidBuilds: 0 }, target: { path: null, available: true }, gallery: null, builds: [watched(title, killer('the_trapper'), { updatedAt: at })], limits: { builds: 50 } } as unknown as WatchlistDetails,
          canEdit: true, violationsOnly: false, onOpenCrafter: () => undefined, onReload: async () => undefined,
        }),
      );
    expect(tab('One')).toMatch(/<\/h2><time [^>]*><span class="sr-only">Updated <\/span>2 days ago<\/time>/);
    expect(count(tab('One'), '<time')).toBe(1);
    expect(tab('')).toMatch(/<h2 class="sr-only">.*?<\/h2><time /s);
  });
});

describe('the rules that explain a result', () => {
  const rules = { selection: { kind: 'public', versionTag: '2.0' } } as unknown as WatchRules;
  const target = { versionKey: 'v2', versionLabel: '2.0', checkedVersionKey: 'v1', checkedVersionLabel: '1.0' } as WatchlistDetails['target'];

  it('are those of the version that was checked', () => {
    expect(rulesOfCheck(rules, target, 'v2')).toBe(rules);
    for (const key of ['v1', 'v0', null]) expect(rulesOfCheck(rules, target, key)).toBeNull();
    const event = { selection: { kind: 'event' } } as unknown as WatchRules;
    expect(rulesOfCheck(event, target, 'v1')).toBe(event);
  });
});

describe('a candidate for the gallery', () => {
  const build = watched('Now', solo('the_trapper'));
  const published = { ...build, ...invalid, buildId: 'Now', title: 'Before', build: solo('the_nurse'), description: null } as unknown as WatchGallerySheet;
  const candidate: GalleryCandidate = { build, published, state: 'changed', defaultRevision: 1, isLive: true };
  const render = (update: boolean, description = '', of = candidate, allowsDescription = true) =>
    page(
      createElement(GalleryCandidateCard, {
        candidate: of,
        chosen: { description, update },
        rules: null,
        target: { versionKey: 'v1' } as WatchlistDetails['target'],
        disabled: false,
        allowsDescription,
        underKiller: true,
        heading: 'h5',
        onChange: () => undefined,
      }),
    );

  it('has the date of the copy shown, outside of the label', () => {
    const [then, now] = [Date.UTC(2020, 0, 2), Date.UTC(2021, 4, 6)];
    const dated = { ...candidate, build: { ...build, updatedAt: now }, published: { ...published, updatedAt: then } };
    expect(render(false, '', dated)).toMatch(/<\/label><\/h5><time [^>]*>.*?Jan 2, 2020<\/time>/);
    expect(render(true, '', dated)).toMatch(/<\/label><\/h5><time [^>]*>.*?May 6, 2021<\/time>/);
  });

  it('never hides a violation in the published copy', () => {
    for (const update of [false, true]) {
      expect(render(update)).toContain(text('watch.build.violations', { count: 4 }));
      expect(render(update)).toContain(text('watch.build.valid'));
    }
  });

  it('shows the reasons of either copy, whichever is in view', () => {
    for (const update of [false, true]) expect(count(render(update), '<li class="wrap-anywhere"><span>Reason 1')).toBe(1);
  });

  it('does not call the copy of a withdrawn gallery valid once the rules moved on, but keeps its violations', () => {
    const outdated = (copy: Partial<WatchGallerySheet>) =>
      render(false, '', { ...candidate, isLive: false, published: { ...published, checkedVersionKey: 'v0', ...copy } });
    expect(outdated({})).toContain(text('watch.build.violations', { count: 4 }));
    expect(outdated({})).not.toContain(text('watch.build.unchecked'));
    expect(outdated({ status: 'valid', violationCount: 0, violations: [] })).toContain(text('watch.build.unchecked'));
  });

  it('shows the face while the copy belongs elsewhere', () => {
    const elsewhere = text('watch.gallery.sheet.elsewhere', { place: 'Against The Nurse' }).replaceAll('"', '&quot;');
    expect(render(false)).toContain(elsewhere);
    expect(render(false)).toContain('build-face');
    expect(headings(render(false), 'h5')).toEqual(['Before']);
    expect(render(true)).not.toContain('build-face');
    expect(headings(render(true), 'h5')).toEqual(['Now']);
  });

  it('sums up the description in its first line', () => {
    expect(render(false)).toContain(text('watch.gallery.sheet.noDescription'));
    expect(render(false, 'One\nTwo')).toContain(`>${text('watch.gallery.sheet.descriptionLine', { text: 'One' })}</summary>`);
  });

  it('has no field for a description that may not be published', () => {
    expect(render(false, '', candidate, false)).not.toContain('<textarea');
    expect(render(false, '', candidate, false)).not.toContain(text('watch.gallery.sheet.noDescription'));
  });
});
