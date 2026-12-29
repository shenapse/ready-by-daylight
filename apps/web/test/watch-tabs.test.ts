import type { BuildLoadout, BuildViolation } from '@rbd/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { GalleryCandidateCard } from '../src/components/watch/GalleryCandidateCard.js';
import { WatchBuildsTab } from '../src/components/watch/WatchBuildsTab.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import type { GalleryCandidate } from '../src/lib/gallery.js';
import { rulesOfCheck, type WatchRules } from '../src/lib/useWatchRules.js';
import type { WatchBuild, WatchGallerySheet, WatchlistDetails } from '../src/lib/types.js';

vi.mock('../src/lib/context', () => ({ useApp: () => ({ gameLocale: 'en', showToast: () => undefined }) }));
vi.mock('../src/components/ConfirmDialog', () => ({ useConfirm: () => async () => false }));
vi.mock('../src/lib/useUnsavedInput', () => ({ useUnsavedInput: () => undefined }));
vi.mock('@tanstack/react-router', async (original) => ({
  ...(await original<typeof import('@tanstack/react-router')>()),
  Link: ({ children }: { children: React.ReactNode }) => createElement('a', null, children),
  useNavigate: () => () => undefined,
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

describe('the Builds tab', () => {
  const BUILDS = [
    watched('Alone', killer('the_trapper')),
    watched('Against', solo('the_nurse'), invalid),
    watched('Playing', killer('the_nurse')),
  ];
  const render = (builds = BUILDS, violationsOnly = false, canEdit = true) =>
    page(
      createElement(WatchBuildsTab, {
        details: { watchlist: { id: 'l', invalidBuilds: 1 }, target: { path: null, available: true }, builds, limits: { builds: 50 } } as unknown as WatchlistDetails,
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

  it('offers a fix only to those who can make one', () => {
    expect(render()).toContain(text('watch.fix.action'));
    expect(render(BUILDS, false, false)).not.toContain(text('watch.fix.action'));
    const synced = render([watched('Synced', killer('the_nurse'), { ...invalid, externalId: 'x1' })]);
    expect(synced).not.toContain(text('watch.fix.action'));
    expect(synced).toContain(text('watch.build.managedByApi'));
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
  const render = (update: boolean, description = '', of = candidate) =>
    page(
      createElement(GalleryCandidateCard, {
        candidate: of,
        chosen: { description, update },
        rules: null,
        target: { versionKey: 'v1' } as WatchlistDetails['target'],
        disabled: false,
        underKiller: true,
        heading: 'h5',
        onChange: () => undefined,
      }),
    );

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
});
