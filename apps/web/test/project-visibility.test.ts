import { DEFAULT_VISIBILITY, exportFlags } from '@rbd/core';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type LiveSettings, ProjectVisibilityPanel, ProjectVisibilitySummary } from '../src/components/ProjectVisibility.js';
import { formatMessage, I18nProvider, UI_LOCALES } from '../src/i18n/index.js';
import { SettingsChangedNotice } from '../src/components/SettingsChangedNotice.js';
import {
  applySettingsPatch,
  continueSettingsEdit,
  findSettingsRuleset,
  fromLocalInput,
  onlyWithdraws,
  rebaseSettingsPatch,
  settingsPatch,
  startSettingsEdit,
  summarizeSettings,
  toLocalInput,
} from '../src/lib/rulesetSettings.js';
import type { ProjectDetail, RulesetSummaryItem } from '../src/lib/types.js';

const unmet = { eligible: false, unmet: [{ code: 'mfa_required' }] };
let eligibility: unknown = null;
vi.mock('../src/lib/context', async (original) => ({
  ...(await original<object>()),
  useApp: () => ({ auth: { eligibility }, showToast: vi.fn(), refreshPublicRulesets: vi.fn() }),
}));
// The question before leaving needs a router and a dialog.
vi.mock('../src/lib/useUnsavedInput', () => ({ useUnsavedInput: vi.fn() }));
beforeEach(() => {
  eligibility = null;
  // The re-confirm link returns to the address of the page.
  vi.stubGlobal('window', { location: { pathname: '/workspace/p1', search: '', hash: '' } });
});
afterEach(() => vi.unstubAllGlobals());

const text = (key: string, params?: Record<string, string>) => formatMessage('en', key, params);
const org = { kind: 'org', orgSlug: 'league', orgName: 'League', role: 'editor', suspended: false } as const;
const project = (overrides: object = {}) => ({ id: 'p1', slug: 'season-2', owner: org, published: {}, ...overrides }) as ProjectDetail;
const ruleset = (overrides: object = {}) =>
  ({
    id: 'r2',
    slug: 'season-2',
    isListed: true,
    visibility: { showGeneralRules: true, showGroups: false, showKillerOverrides: true, showNotesInCrafter: true, allowDataDownload: false },
    ...overrides,
  }) as RulesetSummaryItem;
const live = (of: RulesetSummaryItem | null, failed = false): LiveSettings => ({ ruleset: of, failed, reload: vi.fn(), onSaved: vi.fn() });
const render = (component: React.FC<{ project: ProjectDetail; live: LiveSettings }>, of: ProjectDetail, settings: LiveSettings) =>
  renderToStaticMarkup(createElement(I18nProvider, null, createElement(component, { project: of, live: settings }))).replaceAll('&amp;', '&').replaceAll('&#x27;', "'");
const summary = (of: ProjectDetail, settings = live(null)) => render(ProjectVisibilitySummary, of, settings);
const panel = (of: ProjectDetail, settings = live(null)) => render(ProjectVisibilityPanel, of, settings);
const checked = (html: string) => [...html.matchAll(/<input[^>]*>/g)].filter(([tag]) => tag.includes('checked')).length;

describe('the summary at the head of a project', () => {
  it('only tells the live settings, and leads nowhere', () => {
    const html = summary(project(), live(ruleset()));
    expect(html).toContain(summarizeSettings(ruleset(), text).join(' · '));
    expect(html).not.toMatch(/<(a|button|input)/);
  });

  it('shows no settings that may be wrong', () => {
    expect(summary(project())).toContain(text('common.loading'));
    const html = summary(project(), live(ruleset(), true));
    expect(html).toContain(text('workspace.visibility.unknown'));
    expect(html).not.toContain('Listed');
  });

  it('is missing before the first publication and in a personal project', () => {
    expect(summary(project({ published: null }))).toBe('');
    expect(summary(project({ owner: { kind: 'personal' }, published: null }))).toBe('');
  });
});

describe('the live settings in the project', () => {
  it('start from what is live and say that saving reaches the published ruleset', () => {
    const html = panel(project(), live(ruleset()));
    expect(html).toContain(text('workspace.visibility.note'));
    // Listing, three layers and the export policy.
    expect(checked(html)).toBe(5);
    expect(checked(panel(project(), live(ruleset({ isListed: false }))))).toBe(4);
    expect(html).toContain(text('organizer.visibility.save'));
    expect(html).not.toContain(text('workspace.visibility.unsaved'));
  });

  it('leave out the lifecycle, which belongs to the organizer page', () => {
    expect(panel(project(), live(ruleset()))).not.toContain(text('organizer.lifecycle.heading'));
  });

  it('are explained but not offered before the first publication', () => {
    const html = panel(project({ published: null }));
    expect(html).toContain(text('workspace.visibility.afterPublish'));
    expect(html).not.toMatch(/<(form|input)/);
  });

  it('add nothing to a personal project', () => {
    expect(panel(project({ owner: { kind: 'personal' }, published: null }))).toBe('');
  });

  it('offer no form while loading, and another try after a failure', () => {
    expect(panel(project())).not.toContain('<form');
    const html = panel(project(), live(null, true));
    expect(html).toContain(text('workspace.visibility.loadFailed'));
    expect(html).toContain(text('common.refresh'));
    expect(html).not.toContain('<form');
  });

  it('tell who lacks the publishing requirements, such as an editor without MFA, that they can withdraw', () => {
    eligibility = { orgCollaborator: { eligible: true, unmet: [] }, orgCollaboratorPublishing: unmet };
    const html = panel(project(), live(ruleset()));
    expect(html).toContain(text('workspace.visibility.withdrawOnly'));
    expect(html).not.toContain('<fieldset disabled');
  });

  it('are locked while the organization is suspended', () => {
    expect(panel(project({ owner: { ...org, suspended: true } }), live(ruleset()))).toContain('<fieldset disabled');
  });

  it('show what moderation did', () => {
    const html = panel(project(), live(ruleset({ moderationStatus: 'unlisted', moderationReason: 'Spam' })));
    expect(html).toContain(text('organizer.moderation.rulesetUnlisted'));
    expect(html).toContain('Spam');
  });
});

describe('a change to the live settings', () => {
  const base = ruleset({ visibility: { ...DEFAULT_VISIBILITY } });

  it('is only what differs, and nothing once it is taken back', () => {
    const next = applySettingsPatch(base, { isListed: false, visibility: { showGroups: true } });
    expect(settingsPatch(base, next)).toEqual({ isListed: false, visibility: { showGroups: true } });
    expect(settingsPatch(base, applySettingsPatch(base, {}))).toEqual({});
  });

  it('stays on top of what somebody else saved meanwhile, without undoing it', () => {
    const edit = { visibility: { showGroups: true } };
    const newer = { ...base, isListed: false, visibility: { ...base.visibility, showGeneralRules: false } };
    expect(settingsPatch(newer, applySettingsPatch(newer, edit))).toEqual(edit);
    expect(applySettingsPatch(newer, edit)).toMatchObject({ isListed: false, visibility: { showGeneralRules: false } });
  });

  it('does not share the source data when somebody else allowed viewing only meanwhile', () => {
    const closed = { ...base, visibility: { ...base.visibility, ...exportFlags('view') } };
    expect(settingsPatch(closed, applySettingsPatch(closed, { visibility: { allowDataDownload: true } }))).toEqual({});
  });

  it('does not come back once newer live settings ruled it out', () => {
    const view = { ...base, visibility: { ...base.visibility, ...exportFlags('view') } };
    const edit = rebaseSettingsPatch(view, { visibility: { allowDataDownload: true, showGroups: true } });
    // The part that still changes something stays.
    expect(edit).toEqual({ visibility: { showGroups: true } });
    expect(applySettingsPatch(base, rebaseSettingsPatch(base, edit)).visibility).toMatchObject({ showGroups: true, ...exportFlags('text') });
  });

  it('is forgotten once somebody else saved the same', () => {
    const edit = rebaseSettingsPatch({ ...base, isListed: false }, { isListed: false });
    expect(edit).toEqual({});
    expect(rebaseSettingsPatch(base, edit)).toEqual({});
  });

  it('covers how long the ruleset runs, and leaves the end date to those that have one', () => {
    const event = { ...base, lifecycleMode: 'event' as const, endsAt: 5_000, archivedAt: null };
    const later = settingsPatch(event, { ...applySettingsPatch(event, {}), endsAt: 9_000, archived: true });
    expect(later).toEqual({ endsAt: 9_000, archived: true });
    const permanent = { ...event, lifecycleMode: 'permanent' as const, endsAt: null };
    expect(rebaseSettingsPatch(permanent, later)).toEqual({ archived: true });
    expect(settingsPatch(event, applySettingsPatch(event, { lifecycleMode: 'permanent' }))).toEqual({ lifecycleMode: 'permanent' });
    expect(settingsPatch(permanent, applySettingsPatch(permanent, { lifecycleMode: 'event' }))).toEqual({ lifecycleMode: 'event', endsAt: null });
    expect([onlyWithdraws({ archived: true }), onlyWithdraws({ archived: false }), onlyWithdraws({ endsAt: 1 })]).toEqual([true, false, false]);
  });

  it('keeps the seconds of an end date that the field cannot show', () => {
    const saved = Date.UTC(2026, 5, 1, 12, 30, 45);
    expect(fromLocalInput(toLocalInput(saved), saved)).toBe(saved);
    expect(fromLocalInput(toLocalInput(saved + 60_000), saved)).toBe(saved + 15_000);
    expect(fromLocalInput('', saved)).toBeNull();
  });

  it('goes on when somebody else saves, and says what is different now until it is saved or dropped', () => {
    const notice = (edit: ReturnType<typeof startSettingsEdit>) =>
      renderToStaticMarkup(createElement(I18nProvider, null, createElement(SettingsChangedNotice, { seen: edit.seen, live: edit.live, shown: applySettingsPatch(edit.live, edit.patch) })));
    const open = { ...base, visibility: { ...base.visibility, ...exportFlags('data') } };
    const closed = { ...base, visibility: { ...base.visibility, ...exportFlags('view') } };
    const mine = { ...startSettingsEdit(open), patch: { isListed: false } };
    expect(notice(mine)).toBe('');
    const next = continueSettingsEdit(mine, closed);
    expect(next).toEqual({ live: closed, patch: { isListed: false }, seen: open });
    expect(notice(next)).toContain('Allow using the source data too → View only');
    expect(notice(next)).not.toContain(text('organizer.visibility.isListed'));
    expect(notice(next)).not.toContain('Saving replaces');
    // Another reload does not hide it. Without an edit there is nothing to tell, and other rulesets share none.
    expect(continueSettingsEdit(next, { ...closed }).seen).toBe(open);
    expect(continueSettingsEdit(startSettingsEdit(open), closed)).toEqual(startSettingsEdit(closed));
    const other = { ...closed, id: 'other' };
    expect(continueSettingsEdit(next, other)).toEqual(startSettingsEdit(other));
  });

  it.each([
    ['a ruleset', { isListed: true, lifecycleMode: 'event' as const }],
    ['a temporary event', { isListed: undefined, lifecycleMode: undefined }],
  ])('sends the end date alone again for %s, and says when it replaces a new one', (_name, kind) => {
    const visibility = { ...base.visibility, ...exportFlags('data') };
    const open = { ...base, ...kind, visibility, endsAt: Date.UTC(2027, 0, 10), archivedAt: null };
    const mine = { ...startSettingsEdit(open), patch: { endsAt: Date.UTC(2027, 0, 20) } };
    const closed = { ...open, visibility: { ...visibility, ...exportFlags('text') } };
    const next = continueSettingsEdit(mine, closed);
    expect(next.patch).toEqual(mine.patch);
    expect(applySettingsPatch(next.live, next.patch).visibility.allowDataDownload).toBe(false);
    const html = (edit: typeof next) =>
      renderToStaticMarkup(
        createElement(I18nProvider, null, createElement(SettingsChangedNotice, { ...edit, shown: applySettingsPatch(edit.live, edit.patch), onDiscard: vi.fn() })),
      );
    expect(html(next)).not.toContain('Saving replaces');
    expect(html(next)).toContain(text('publication.changed.discard'));
    // Somebody else ended it sooner: going back to the later date is a choice that the notice spells out.
    const sooner = html(continueSettingsEdit(mine, { ...closed, endsAt: Date.UTC(2027, 0, 5) }));
    expect(sooner.match(/Saving replaces/g)).toHaveLength(1);
    expect(sooner).toMatch(/Your input for this is “[^”]*Jan 20, 2027/);
  });

  it('withdraws only if no part of it makes something public', () => {
    expect(onlyWithdraws({})).toBe(true);
    expect(onlyWithdraws({ isListed: false, visibility: exportFlags('view') })).toBe(true);
    expect(onlyWithdraws({ isListed: true })).toBe(false);
    expect(onlyWithdraws({ isListed: false, visibility: { showGroups: true } })).toBe(false);
  });
});

describe('the summary of the live settings', () => {
  it('names the listing, the download and the hidden layers', () => {
    expect(summarizeSettings(ruleset(), text)).toEqual(['Listed', 'Export: Allow copying the displayed content', 'Hidden: groups']);
    const open = ruleset({ isListed: false, effectiveStatus: 'archived', visibility: { showGeneralRules: true, showGroups: true, showKillerOverrides: true, allowDataDownload: true } });
    expect(summarizeSettings(open, text)).toEqual(['Unlisted', 'Archived', 'Export: Allow using the source data too', 'All rule layers shown']);
  });

  it('names viewing only', () => {
    expect(summarizeSettings(ruleset({ visibility: { ...DEFAULT_VISIBILITY, allowTextExport: false } }), text)).toContain('Export: View only');
  });

  it.each(['hidden', 'unlisted'])('does not call a ruleset listed that moderation made %s', (moderationStatus) => {
    expect(summarizeSettings(ruleset({ moderationStatus }), text)).not.toContain('Listed');
  });

  it.each(UI_LOCALES.map(({ code }) => code))('is translated in %s', (code) => {
    const hidden = ruleset({ visibility: { showGeneralRules: false, showGroups: false, showKillerOverrides: false, allowDataDownload: false } });
    expect(summarizeSettings(hidden, (key, params) => formatMessage(code, key, params)).join()).not.toMatch(/workspace\.|publication\./);
  });
});

describe('the ruleset whose settings are open', () => {
  const rulesets = [{ slug: 'season-1' }, { slug: 'season-2' }, { slug: '2026' }];

  it('is the one the address names, also after the organization is loaded again', () => {
    expect(findSettingsRuleset(rulesets, 'season-2')).toEqual({ ruleset: rulesets[1], isMissing: false });
    expect(findSettingsRuleset(structuredClone(rulesets), 'season-2').ruleset?.slug).toBe('season-2');
    expect(findSettingsRuleset(rulesets, 2026).ruleset?.slug).toBe('2026');
  });

  it('is the first when the address names none', () => {
    for (const none of [undefined, '', { a: 1 }]) expect(findSettingsRuleset(rulesets, none)).toEqual({ ruleset: rulesets[0], isMissing: false });
  });

  it('is the first, and says so, when the organization does not have the one named', () => {
    expect(findSettingsRuleset(rulesets, 'gone')).toEqual({ ruleset: rulesets[0], isMissing: true });
    expect(findSettingsRuleset([], 'gone')).toEqual({ ruleset: null, isMissing: true });
  });
});
