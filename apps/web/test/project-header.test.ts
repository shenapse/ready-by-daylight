import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PublishedNotice } from '../src/components/ProjectPublishPanel.js';
import { formatMessage, I18nProvider, UI_LOCALES } from '../src/i18n/index.js';
import { summarizeSettings } from '../src/lib/rulesetSettings.js';
import type { ProjectDetail, RulesetSummaryItem } from '../src/lib/types.js';
import { ProjectHeader } from '../src/pages/ProjectPage.js';

const { useApp } = vi.hoisted(() => ({ useApp: vi.fn() }));
vi.mock('../src/lib/context', () => ({ useApp }));
vi.mock('../src/lib/useReturn', () => ({ useReturnClick: () => () => undefined, useReturnTo: () => () => undefined }));
vi.mock('@tanstack/react-router', async () => {
  const { createElement: create } = await import('react');
  return {
    Link: ({ to, params = {}, search = {}, children }: { to: string; params?: Record<string, string>; search?: object; children?: React.ReactNode }) =>
      create('a', { href: `${to.replace(/\$(\w+)/g, (_, name: string) => params[name]!)} ${JSON.stringify(search)}` }, children),
    useNavigate: () => () => undefined,
    useParams: () => ({}),
    useSearch: () => ({}),
  };
});
beforeEach(() => useApp.mockReturnValue({ gameLocale: 'en', showToast: () => undefined, auth: { eligibility: null } }));

const text = (key: string, params?: Record<string, string | number>) => formatMessage('en', key, params);
const render = (element: React.ReactElement) =>
  renderToStaticMarkup(createElement(I18nProvider, null, element)).replaceAll('&amp;', '&').replaceAll('&#x27;', "'").replaceAll('&quot;', '"');

const org = { kind: 'org', orgSlug: 'league', orgName: 'League', role: 'editor', suspended: false } as const;
const published = { version: { versionTag: 'v1.2.0' }, hasUnpublishedChanges: false, onlyFilesChanged: false, behindLive: false };
const project = (overrides: object = {}) =>
  ({
    id: 'p1', slug: 'season-2', name: 'Season 2', owner: org, isGuest: false, management: 'rbd', revision: 3, sourceValid: true, sourceErrorCode: null,
    good: {}, share: null, published, events: [], liveEvents: [], ...overrides,
  }) as unknown as ProjectDetail;
const personal = (overrides: object = {}) => project({ owner: { kind: 'personal' }, published: null, ...overrides });
const event = (id: string, overrides: object = {}) => ({ id, name: `Cup ${id}`, endsAt: Date.UTC(2027, 0, 20), hasUnpublishedChanges: false, onlyFilesChanged: false, ...overrides });
const ruleset = { slug: 'season-2', isListed: false, visibility: { showGeneralRules: true, showGroups: true, showKillerOverrides: true } } as unknown as RulesetSummaryItem;

const header = (of: ProjectDetail, props: Partial<Parameters<typeof ProjectHeader>[0]> = {}) =>
  render(
    createElement(ProjectHeader, {
      project: of, live: { ruleset: null, failed: false }, blocker: null, unsavedEdits: 0, onPublishTab: () => undefined, onRefresh: () => undefined, ...props,
    }),
  );
/** Where each link with this label leads. */
const links = (html: string, label: string) => [...html.matchAll(/<a href="([^>]*)">(.*?)<\/a>/g)].filter(([, , content]) => content!.replace(/<[^>]*>/g, '') === label).map(([, href]) => href);
const count = (html: string, label: string) => html.split(label).length - 1;
const COPY = ['share.copy.rules', 'share.copy.craft'].map((key) => text(key));
const PREVIEW = '/workspace/p1/preview';

describe('the ways into the rules', () => {
  it('are editing and the player preview', () => {
    const html = header(project());
    expect(links(html, text('workspace.editRules'))).toEqual([`${PREVIEW} {"edit":1}`]);
    expect(links(html, text('studio.mode.player'))).toEqual([`${PREVIEW} {"mode":"player"}`]);
    expect(html).not.toContain(text('workspace.viewRules'));
  });

  it('show unsaved edits to the player preview as well', () => {
    const html = header(project(), { unsavedEdits: 2 });
    expect(links(html, text('studio.mode.player'))).toEqual([`${PREVIEW} {"edit":1,"mode":"player"}`]);
    expect(links(html, text('studio.edit.resume'))).toEqual([`${PREVIEW} {"edit":1}`]);
  });

  it('are viewing and the player preview where nothing can be edited', () => {
    const html = header(project({ management: 'github' }), { blocker: 'github', unsavedEdits: 2 });
    // At the top, and in the notice about the unsaved edits.
    expect(links(html, text('workspace.viewRules'))).toEqual([`${PREVIEW} {}`, `${PREVIEW} {}`]);
    expect(links(html, text('studio.mode.player'))).toEqual([`${PREVIEW} {"mode":"player"}`]);
    expect(html).not.toContain(text('workspace.editRules'));
  });
});

describe('what is live, at the head of a project', () => {
  it('has the version, the settings and the links of a published ruleset', () => {
    const html = header(project(), { live: { ruleset, failed: false } });
    expect(html).toContain(summarizeSettings(ruleset, text).join(' · '));
    for (const label of COPY) expect(count(html, label)).toBe(1);
    expect(links(html, text('workspace.live.openPage'))).toEqual(['/rules/league/season-2 {}']);
  });

  it('shows no settings that may be wrong, and the links all the same', () => {
    expect(header(project())).toContain(text('common.loading'));
    const html = header(project(), { live: { ruleset, failed: true } });
    expect(html).toContain(text('workspace.visibility.unknown'));
    expect(html).not.toContain(text('workspace.visibility.unlisted'));
    expect(html).toContain(COPY[0]);
  });

  it('leaves out for invited editors the settings that they cannot read', () => {
    const html = header(project({ isGuest: true }));
    for (const label of [...COPY, text('workspace.live.openPage'), 'v1.2.0']) expect(html).toContain(label);
    expect(html).not.toContain(text('common.loading'));
  });

  it('gives no link to a page that nobody can open', () => {
    const hidden = { ...ruleset, moderationStatus: 'hidden' } as RulesetSummaryItem;
    expect(header(project(), { live: { ruleset: hidden, failed: false } })).not.toContain(COPY[0]);
    expect(header(project({ owner: { ...org, suspended: true } }))).not.toContain(COPY[0]);
  });

  it.each([false, true])('has the links of each event, the later ones folded away (invited: %s)', (isGuest) => {
    const html = header(personal({ isGuest, liveEvents: [event('a'), event('b', { hasUnpublishedChanges: true }), event('c')] }));
    for (const label of COPY) expect(count(html, label)).toBe(3);
    expect(links(html, text('events.manager.open'))).toEqual(['/e/a {}', '/e/b {}', '/e/c {}']);
    const [before, folded] = html.split('<details>');
    expect(before).toContain('Cup a');
    expect(before).not.toContain('Cup b');
    expect(folded).toContain(text('workspace.live.more', { count: 2 }));
    // On the event itself, and where it is folded away.
    expect(count(html, text('workspace.unpublishedChanges'))).toBe(2);
  });

  it('leads to the Publish tab while there is nothing, except for invited editors', () => {
    for (const of of [personal(), project({ published: null })]) {
      const html = header(of);
      expect(html).toContain(text('workspace.live.none'));
      expect(html).toContain(text('workspace.live.toPublish'));
    }
    expect(header(personal({ events: [{}] }))).toContain(text('workspace.live.noEvent'));
    for (const of of [personal({ isGuest: true }), project({ isGuest: true, published: null })]) {
      expect(header(of)).not.toContain(text('workspace.live.toPublish'));
    }
  });

  it('mentions a preview link only while there is one, and only to those who manage it', () => {
    const share = { createdAt: 0, expiresAt: new Date(2027, 0, 9, 12).getTime() };
    const badge = text('workspace.share.badge', { date: '1/9' });
    expect(header(project({ share }))).toContain(badge);
    expect(header(project())).not.toContain('Preview link active');
    expect(header(project({ share, isGuest: true }))).not.toContain(badge);
  });
});

describe('the message after publishing', () => {
  it('has the links to what was published', () => {
    const forEvent = render(createElement(PublishedNotice, { published: { message: 'Done', target: { kind: 'event', eventId: 'e1' } } }));
    const forRuleset = render(createElement(PublishedNotice, { published: { message: 'Done', target: { kind: 'public', orgSlug: 'league', rulesetSlug: 'season-2' } } }));
    for (const html of [forEvent, forRuleset]) for (const label of ['Done', ...COPY]) expect(html).toContain(label);
    expect(links(forEvent, text('events.manager.open'))).toEqual(['/e/e1 {}']);
    expect(links(forRuleset, text('workspace.live.openPage'))).toEqual(['/rules/league/season-2 {}']);
  });

  it.each(UI_LOCALES.map(({ code, messages }) => [code, messages] as const))('does not claim in %s that a link was copied', (_code, messages) => {
    for (const key of ['workspace.publish.eventDone', 'workspace.publish.done', 'events.manager.created']) expect(messages[key], key).not.toMatch(/copied|コピー/i);
  });
});
