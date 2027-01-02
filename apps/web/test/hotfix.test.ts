import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { getCatalog } from '@rbd/catalog';
import { changeHotfix, compileRuleset, createStarterWorkspace, diffHotfix, hotfixChangeSchema, type HotfixOverlay, type HotfixRuling, projectPublicRuleset, reviewPublication } from '@rbd/core';
import { EntityPickerDialog, type EntityPickerDialogProps } from '../src/components/EntityPickerDialog.js';
import { EntriesInForce, HotfixForm, HotfixSaveBar } from '../src/components/Hotfix.js';
import { HotfixRulingList, HotfixSummary } from '../src/components/HotfixRulings.js';
import { ApprovalNotice } from '../src/components/ProjectGitHubPanel.js';
import { PublicationReviewPanel } from '../src/components/PublicationReview.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import { getEntityRuleStatus } from '../src/lib/buildState.js';
import { createPowerAddonFilter, createSlugFilter } from '../src/lib/entitySearch.js';
import {
  afterHotfixSave,
  currentHotfixEdits,
  dropReasons,
  EMPTY_HOTFIX_DRAFT,
  EMPTY_HOTFIX_EDITS,
  hasHotfixEdits,
  hasWrittenReason,
  type HotfixDraft,
  type HotfixEdits,
  isHotfixDraftEmpty,
  isKillerAway,
  normallyFor,
  overwriteReasons,
  planHotfix,
  writeReason,
} from '../src/lib/hotfixDraft.js';
import { groupLogEntries } from '../src/lib/hotfixHistory.js';
import type { HotfixManagement } from '../src/lib/types.js';

vi.mock('../src/lib/context', () => ({ useApp: () => ({ gameLocale: 'en' }) }));

const text = (key: string, values?: Record<string, string | number>) => formatMessage('en', key, values);
const render = (element: React.ReactElement) => renderToStaticMarkup(createElement(I18nProvider, null, element));
const files = createStarterWorkspace({ slug: 'memo' });
const compile = (hotfix?: HotfixOverlay, extra = {}) => compileRuleset({ ...files, ...extra }, { hotfix }).ruleset!;

const rulings: HotfixRuling[] = [
  { category: 'survivor_perks', slug: 'lithe', verdict: 'banned' },
  { category: 'survivor_perks', slug: 'lithe', verdict: 'allowed', killer: 'the_nurse' },
  { category: 'survivor_perks', slug: 'lithe', verdict: 'allowed', killer: 'the_oni' },
  { category: 'survivor_perks', slug: 'bond', verdict: 'banned', killer: 'the_nurse' },
];
const draft = (patch: Partial<HotfixDraft>): HotfixDraft => ({ ...EMPTY_HOTFIX_DRAFT, slugs: ['lithe'], ...patch });

const origin = { applied: null, reasonEdited: null };
type InForce = Pick<HotfixManagement, 'rulings' | 'disabledKillers' | 'notes'>;
const inForce = (list: HotfixRuling[], disabledKillers: { killer: string; reason?: string }[] = [], notes: HotfixManagement['notes'] = null): InForce => ({
  rulings: list.map((ruling) => ({ ...ruling, dormant: false, normal: 'differs' as const, ...origin })),
  disabledKillers: disabledKillers.map((entry) => ({ ...entry, dormant: false, normal: 'differs' as const, ...origin })),
  notes,
});
const edits = (patch: Partial<HotfixEdits>): HotfixEdits => ({ ...EMPTY_HOTFIX_EDITS, ...patch });
const planOf = (next: HotfixDraft, list: HotfixRuling[] = []) => planHotfix(edits({ draft: next }), inForce(list));

describe('preparing temporary rulings', () => {
  it('lists rulings for single killers only for one that covers everyone, and withdraws them unless kept', () => {
    const locals = (next: HotfixDraft) => planOf(next, rulings).steps[0]!.locals.map(({ killer }) => killer);
    expect(locals(draft({}))).toEqual(['the_nurse', 'the_oni']);
    expect(locals(draft({ killers: ['the_nurse'] }))).toEqual([]);
    const [nurse, oni] = ['the_nurse', 'the_oni'].map((killer) => ({ category: 'survivor_perks', slug: 'lithe', killer }));
    // The ban for everyone is in force already, so that only the withdrawals are left.
    expect(planOf(draft({}), rulings)).toMatchObject({ count: 2, change: { withdraw: [nurse, oni] } });
    expect(planOf(draft({ keep: ['survivor_perks|lithe|the_oni'] }), rulings).change).toEqual({ withdraw: [nurse] });
    expect(planOf(draft({ verdict: 'allowed', keep: ['survivor_perks|lithe|the_oni'] }), rulings).change!.apply).toEqual([
      { category: 'survivor_perks', slug: 'lithe', verdict: 'allowed', keepKillers: ['the_oni'] },
    ]);
  });

  it('needs an entity and, when killers are chosen, at least one of them', () => {
    expect(isHotfixDraftEmpty(EMPTY_HOTFIX_DRAFT)).toBe(true);
    expect(planOf(EMPTY_HOTFIX_DRAFT).change).toBeNull();
    expect(planOf(draft({ killers: [] })).change).toBeNull();
    expect(planOf(draft({ verdict: 'allowed', killers: ['the_nurse', 'the_oni'], reason: ' Bug ' })).change?.apply).toEqual([
      { category: 'survivor_perks', slug: 'lithe', verdict: 'allowed', killers: ['the_nurse', 'the_oni'], reason: 'Bug' },
    ]);
  });

  it('only ever disables killers, and has no killer scope for power add-ons', () => {
    expect(planOf(draft({ subject: 'killers', slugs: ['the_nurse'], verdict: 'allowed', killers: [] })).change).toEqual({ disableKillers: [{ killer: 'the_nurse' }] });
    expect(planOf(draft({ subject: 'killer_power_addons', slugs: ['matchbox'], killers: ['the_oni'] })).change!.apply![0]).not.toHaveProperty('killers');
  });
});

describe('saving several edits together', () => {
  const state = inForce(rulings, [{ killer: 'the_oni', reason: 'Bug' }, { killer: 'the_wraith' }], { text: 'Ask an admin', reason: 'Outage', ...origin });
  /** What the server makes of the plan has to be what the plan says. */
  const saved = (next: HotfixEdits, from: InForce) => {
    const live: HotfixOverlay = {
      rulings: from.rulings.map(({ category, slug, killer, verdict, reason }) => ({ category, slug, verdict, ...(killer && { killer }), ...(reason && { reason }) })),
      disabledKillers: from.disabledKillers.map(({ killer }) => killer),
    };
    const { change, count } = planHotfix(next, from);
    expect(hotfixChangeSchema.safeParse(change).success).toBe(true);
    const { hotfix, missing } = changeHotfix(live, change!);
    expect(missing).toEqual([]);
    expect(diffHotfix(live, hotfix)).toHaveLength(count);
    return hotfix.rulings ?? [];
  };

  it('sends withdrawals, reasons, prepared rulings and the complete form as one change', () => {
    const all = edits({
      withdraw: ['survivor_perks|bond|the_nurse', 'killers|the_wraith'],
      reasons: {
        'survivor_perks|lithe|': { text: ' Vote ', was: '' },
        'killers|the_oni': { text: '', was: 'Bug' },
        // Neither an unchanged reason nor one of an entry that goes is an edit.
        'survivor_perks|lithe|the_oni': { text: ' ', was: '' },
        'killers|the_wraith': { text: 'Late', was: '' },
      },
      added: [draft({ slugs: ['alert'] }), draft({ subject: 'killers', slugs: ['the_nurse'], reason: 'Exploit' })],
      draft: draft({ slugs: ['kindred'], killers: ['the_nurse', 'the_oni'] }),
    });
    expect(planHotfix(all, state)).toMatchObject({ count: 8, conflicts: [] });
    expect(planHotfix(all, state).change).toEqual({
      withdraw: [{ category: 'survivor_perks', slug: 'bond', killer: 'the_nurse' }],
      reasons: [{ category: 'survivor_perks', slug: 'lithe', reason: 'Vote' }],
      restoreKillers: ['the_wraith'],
      killerReasons: [{ killer: 'the_oni', reason: null }],
      apply: [
        { category: 'survivor_perks', slug: 'alert', verdict: 'banned' },
        { category: 'survivor_perks', slug: 'kindred', verdict: 'banned', killers: ['the_nurse', 'the_oni'] },
      ],
      disableKillers: [{ killer: 'the_nurse', reason: 'Exploit' }],
    });
    expect(afterHotfixSave(all, all)).toEqual(EMPTY_HOTFIX_EDITS);
  });

  it('keeps an incomplete form out of the save, and in the form', () => {
    const incomplete = draft({ killers: [], reason: 'Typed' });
    expect(planHotfix(edits({ draft: incomplete }), state).change).toBeNull();
    const some = edits({ withdraw: ['survivor_perks|lithe|'], draft: incomplete });
    expect(planHotfix(some, state)).toMatchObject({ count: 1 });
    expect(afterHotfixSave(some, some)).toEqual(edits({ draft: incomplete }));
  });

  it('knows what would be lost, and drops edits of what somebody else withdrew', () => {
    expect(hasHotfixEdits(EMPTY_HOTFIX_EDITS)).toBe(false);
    expect(hasHotfixEdits(edits({ reasons: { a: { text: 'Same ', was: 'Same' } } }))).toBe(false);
    expect(hasHotfixEdits(edits({ added: [draft({})] }))).toBe(true);
    const stale = edits({ withdraw: ['survivor_perks|gone|', 'killers|the_oni'], reasons: { 'killers|gone': { text: 'x', was: '' } } });
    expect(currentHotfixEdits(stale, state)).toEqual(edits({ withdraw: ['killers|the_oni'] }));
  });

  it('never sends a reason that was only opened, whatever somebody else made of it', () => {
    const opened = edits({ reasons: { 'killers|the_oni': { text: 'Bug', was: 'Bug' } }, withdraw: ['survivor_perks|lithe|'] });
    const changed = inForce(rulings, [{ killer: 'the_oni', reason: 'By somebody else' }]);
    for (const next of [opened, currentHotfixEdits(opened, changed)]) {
      expect(planHotfix(next, changed)).toMatchObject({ count: 1, conflicts: [] });
      expect(planHotfix(next, changed).change).not.toHaveProperty('killerReasons');
    }
    // The open field shows the current reason, so that writing starts from it.
    expect(currentHotfixEdits(opened, changed).reasons['killers|the_oni']).toEqual({ text: 'By somebody else', was: 'By somebody else' });
  });

  it('holds a written reason back that would replace one from somebody else, until that is decided', () => {
    const written = edits({ reasons: { 'killers|the_oni': { text: 'Mine', was: 'Bug' } } });
    const changed = inForce([], [{ killer: 'the_oni', reason: 'Theirs' }]);
    const reloaded = currentHotfixEdits(written, changed);
    expect(reloaded).toEqual(written);
    expect(planHotfix(reloaded, changed)).toMatchObject({ change: null, conflicts: ['killers|the_oni'] });
    const mine = edits({ reasons: { 'killers|the_oni': { text: 'Mine', was: 'Theirs' } } });
    expect(planHotfix(mine, changed).change).toEqual({ killerReasons: [{ killer: 'the_oni', reason: 'Mine' }] });
    // Both wrote the same: nothing to decide, and nothing to save.
    expect(planHotfix(written, inForce([], [{ killer: 'the_oni', reason: 'Mine' }]))).toMatchObject({ count: 0, conflicts: [] });
  });

  it('takes a reason with spaces around it for unchanged until it is written on', () => {
    const [NURSE, ONI] = ['survivor_perks|bond|the_nurse', 'killers|the_oni'];
    const bond: HotfixRuling = { category: 'survivor_perks', slug: 'bond', verdict: 'banned', killer: 'the_nurse' };
    const older = (reason: string) => inForce([{ ...bond, reason }], [{ killer: 'the_oni', reason }], { text: 'Ask', reason, ...origin });
    const before = older('  x  ');
    const entries = [NURSE, ONI, 'notes'].map((key) => ({ key, reason: '  x  ' }));
    const opened = writeReason(EMPTY_HOTFIX_EDITS, entries, '  x  ');
    expect(hasWrittenReason(opened, entries)).toBe(false);
    expect(hasHotfixEdits(opened)).toBe(false);
    expect(planHotfix(opened, before)).toMatchObject({ change: null, count: 0, conflicts: [] });
    // It follows what somebody else writes, without a conflict.
    const theirs = older('Theirs');
    expect(planHotfix(opened, theirs)).toMatchObject({ change: null, count: 0, conflicts: [] });
    expect(currentHotfixEdits(opened, theirs).reasons[NURSE]).toEqual({ text: 'Theirs', was: 'Theirs' });

    const written = writeReason(opened, entries, ' Mine ');
    expect(hasHotfixEdits(written)).toBe(true);
    expect(planHotfix(written, before).change).toEqual({
      reasons: [{ category: 'survivor_perks', slug: 'bond', killer: 'the_nurse', reason: 'Mine' }],
      killerReasons: [{ killer: 'the_oni', reason: 'Mine' }],
      notesReason: 'Mine',
    });
    expect(planHotfix(written, theirs).conflicts).toHaveLength(3);
    // Another save that only removed the spaces is no other reason.
    expect(planHotfix(written, older('x'))).toMatchObject({ count: 3, conflicts: [] });
    expect(planHotfix(writeReason(opened, entries, ''), before).change).toMatchObject({ notesReason: null });
  });

  it('withdraws the notes alone, and edits their reason', () => {
    expect(planHotfix(edits({ withdraw: ['notes'] }), state)).toMatchObject({ count: 1, change: { withdrawNotes: true } });
    expect(planHotfix(edits({ reasons: { notes: { text: 'Soon', was: 'Outage' } } }), state).change).toEqual({ notesReason: 'Soon' });
    expect(planHotfix(edits({ reasons: { notes: { text: '', was: 'Outage' } } }), state).change).toEqual({ notesReason: null });
  });

  it('meets rulings for single killers that wait for the same save', () => {
    const local = draft({ slugs: ['alert'], killers: ['the_nurse', 'the_oni'] });
    const everyone = draft({ slugs: ['alert'], verdict: 'allowed' });
    const both = edits({ added: [local], draft: everyone });
    const plan = planHotfix(both, inForce([]));
    expect(plan.steps[1]!.locals).toMatchObject([{ killer: 'the_nurse', pending: true }, { killer: 'the_oni', pending: true }]);
    expect(plan.steps[0]!.superseded).toBe(2);
    // They are never sent, so that they are not counted either.
    expect(plan).toMatchObject({ count: 1, change: { apply: [{ slug: 'alert', verdict: 'allowed' }] } });
    expect(saved(both, inForce([]))).toEqual([{ category: 'survivor_perks', slug: 'alert', verdict: 'allowed' }]);
    const kept = edits({ added: [local], draft: { ...everyone, keep: ['survivor_perks|alert|the_oni'] } });
    expect(planHotfix(kept, inForce([])).count).toBe(2);
    expect(saved(kept, inForce([]))).toEqual([
      { category: 'survivor_perks', slug: 'alert', verdict: 'allowed' },
      { category: 'survivor_perks', slug: 'alert', verdict: 'banned', killer: 'the_oni' },
    ]);
  });

  it('counts and sends a target once, however often it was prepared', () => {
    const twice = edits({ added: [draft({ slugs: ['alert'] }), draft({ slugs: ['alert'], verdict: 'allowed', reason: 'Vote' })] });
    expect(planHotfix(twice, inForce([])).steps.map(({ superseded }) => superseded)).toEqual([1, 0, 0]);
    expect(planHotfix(twice, inForce([])).count).toBe(1);
    expect(saved(twice, inForce([]))).toEqual([{ category: 'survivor_perks', slug: 'alert', verdict: 'allowed', reason: 'Vote' }]);
    // What holds already changes nothing, and keeps its reason.
    const same = planHotfix(edits({ draft: draft({}) }), inForce([{ category: 'survivor_perks', slug: 'lithe', verdict: 'banned', reason: 'Bug' }]));
    expect(same).toMatchObject({ change: null, count: 0, steps: [{ unchanged: 1 }] });
    // Withdrawn and applied again is an edit of what is there.
    const back = edits({ withdraw: ['survivor_perks|lithe|the_nurse'], draft: draft({ killers: ['the_nurse'], verdict: 'banned' }) });
    expect(saved(back, inForce(rulings))).toContainEqual({ category: 'survivor_perks', slug: 'lithe', verdict: 'banned', killer: 'the_nurse' });
  });

  it('refuses to multiply too many entries and killers', () => {
    const many = (count: number, prefix: string) => Array.from({ length: count }, (_, index) => `${prefix}${index}`);
    const plan = planHotfix(edits({ draft: draft({ slugs: many(200, 'perk'), killers: many(40, 'killer') }) }), inForce([]));
    expect(plan).toMatchObject({ change: null, tooMany: 8000 });
  });

  it('keeps what was entered while a save was running', () => {
    const sent = edits({
      withdraw: ['killers|the_wraith'],
      reasons: { 'killers|the_oni': { text: 'First', was: 'Bug' } },
      added: [draft({ slugs: ['alert'] })],
      draft: draft({ slugs: ['kindred'] }),
    });
    const later = draft({ slugs: ['bond'] });
    const typed = { ...sent, reasons: { 'killers|the_oni': { text: 'First and more', was: 'Bug' } }, added: [...sent.added, later], draft: draft({ slugs: ['adrenaline'] }) };
    const left = afterHotfixSave(typed, sent);
    expect(left).toMatchObject({ withdraw: [], added: [later], draft: { slugs: ['adrenaline'] } });
    expect(left.reasons['killers|the_oni']!.text).toBe('First and more');
  });
});

describe('reasons of rulings that are shown as one', () => {
  const [NURSE, ONI] = ['survivor_perks|lithe|the_nurse', 'survivor_perks|lithe|the_oni'];
  const both = (reason: string) => inForce(['the_nurse', 'the_oni'].map((killer) => ({ category: 'survivor_perks', slug: 'lithe', verdict: 'banned', killer, reason })));
  const show = (state: InForce, next: HotfixEdits) =>
    render(
      createElement(EntriesInForce, {
        state: { ...state, normal: {}, legacy: false, history: [] },
        edits: next,
        conflicts: planHotfix(next, state).conflicts,
        disabled: false,
        onEditsChange: () => undefined,
      }),
    );
  const written = edits({ reasons: { [NURSE!]: { text: 'B', was: 'A' } } });

  it('show a conflict of a single one, unfolded, with both texts and both ways out', () => {
    expect(show(both('A'), EMPTY_HOTFIX_EDITS)).not.toContain('<details open');
    const html = show(both('C'), currentHotfixEdits(written, both('C')));
    expect(html).toContain(text('hotfix.group.conflict', { count: 1 }));
    expect(html).toContain('<details open');
    expect(html).toContain('value="B"');
    expect(html).toContain('>C</p>');
    expect(html).toContain(text('hotfix.reasonConflict.theirs'));
    expect(html).toContain(text('hotfix.reasonConflict.mine'));
    expect(html.match(/<input/g)).toHaveLength(1);
  });

  it('let the conflict be decided for the single one alone', () => {
    const nurse = [{ key: NURSE!, reason: 'C' }];
    const mine = overwriteReasons(written, nurse);
    expect(planHotfix(mine, both('C'))).toMatchObject({ conflicts: [], change: { reasons: [{ killer: 'the_nurse', reason: 'B' }] } });
    const theirs = dropReasons(written, nurse);
    expect(planHotfix(theirs, both('C'))).toMatchObject({ conflicts: [], change: null });
    expect(hasHotfixEdits(theirs)).toBe(false);
  });

  it('decide a conflict of all at once where all are written alike', () => {
    const entries = [NURSE!, ONI!].map((key) => ({ key, reason: 'C' }));
    const all = edits({ reasons: { [NURSE!]: { text: 'B', was: 'A' }, [ONI!]: { text: 'B', was: 'A' } } });
    const html = show(both('C'), all);
    expect(html).not.toContain(text('hotfix.group.conflict', { count: 2 }));
    expect(html).toContain(text('hotfix.reasonConflict'));
    expect(planHotfix(overwriteReasons(all, entries), both('C'))).toMatchObject({ conflicts: [], count: 2 });
  });

  it('never leave a conflict in the folded part of the list', () => {
    const perks = Object.values(getCatalog().perks).filter(({ role }) => role === 'survivor').slice(0, 40).map(({ slug }) => slug);
    const state = inForce(perks.map((slug) => ({ category: 'survivor_perks', slug, verdict: 'banned', reason: 'C' })));
    expect(show(state, EMPTY_HOTFIX_EDITS)).toContain(text('review.showAll', { count: 40 }));
    const last = edits({ reasons: { [`survivor_perks|${perks[39]}|`]: { text: 'B', was: 'A' } } });
    expect(show(state, last)).toContain(text('hotfix.reasonConflict'));
  });
});

describe('what the files say', () => {
  const normal = {
    survivor_perks: {
      lithe: { baseline: 'banned', banned: true },
      bond: { banned: ['the_nurse'], away: { banned: true } },
      alert: { banned: true },
      kindred: { baseline: 'banned' },
    },
    killer_power_addons: { x: { away: { banned: true } } },
    killers: { the_oni: { outOfPool: true } },
  } satisfies HotfixManagement['normal'];
  const of = (slug: string, killers: string[] | null) => normallyFor(normal, 'survivor_perks', slug, killers);

  it('is told for the chosen killers', () => {
    expect(of('adrenaline', null)).toEqual({ status: 'allowed' });
    expect(of('lithe', null)).toEqual({ status: 'banned' });
    expect(of('bond', ['the_nurse'])).toEqual({ status: 'banned' });
    expect(of('bond', ['the_wraith'])).toEqual({ status: 'allowed' });
    expect(of('bond', ['the_wraith', 'the_nurse'])).toEqual({ status: 'mixed', bannedFor: ['the_nurse'] });
  });

  it('is told for a killer that is away', () => {
    expect(of('bond', ['the_oni'])).toEqual({ status: 'banned' });
    expect(isKillerAway('the_oni', { normal, disabledKillers: [] })).toBe(true);
    const addon = Object.values(getCatalog().powerAddons).find(({ killerSlug }) => killerSlug === 'the_oni')!.slug;
    const own = { ...normal, killer_power_addons: { [addon]: { away: { banned: true as const } } } };
    expect(normallyFor(own, 'killer_power_addons', addon, null)).toEqual({ status: 'banned' });
  });

  it('never allows anything for a killer that the locked catalog does not have', () => {
    const unknown = { ...normal, killers: { the_oni: { outOfPool: true as const, unknown: true as const } } };
    const against = (slug: string, killers: string[]) => normallyFor(unknown, 'survivor_perks', slug, killers);
    // Neither what is allowed for everyone else, nor what is banned in general.
    for (const slug of ['adrenaline', 'lithe']) expect(against(slug, ['the_oni']), slug).toEqual({ status: 'out_of_pool' });
    expect(against('adrenaline', ['the_nurse'])).toEqual({ status: 'allowed' });
    expect(against('adrenaline', ['the_nurse', 'the_oni'])).toMatchObject({ status: 'mixed' });
    expect(isKillerAway('the_oni', { normal: unknown, disabledKillers: [] })).toBe(true);
    const addon = Object.values(getCatalog().powerAddons).find(({ killerSlug }) => killerSlug === 'the_oni')!.slug;
    expect(normallyFor(unknown, 'killer_power_addons', addon, null)).toEqual({ status: 'out_of_pool' });
  });

  it('is told for nobody while no killer is chosen, or none can be played', () => {
    expect(of('lithe', [])).toEqual({ status: 'none' });
    const empty = { ...normal, killers: Object.fromEntries(Object.keys(getCatalog().killers).map((slug) => [slug, { outOfPool: true as const }])) };
    expect(normallyFor(empty, 'maps', Object.keys(getCatalog().maps)[0]!, null)).toEqual({ status: 'none' });
    expect(normallyFor(empty, 'survivor_perks', 'lithe', null)).toEqual({ status: 'banned' });
    expect(normallyFor(empty, 'survivor_perks', 'bond', null)).toEqual({ status: 'allowed' });
    expect(normallyFor(empty, 'killers', 'the_oni', null)).toEqual({ status: 'out_of_pool' });
  });

  it('is told apart for builds without an opponent', () => {
    expect(of('alert', null)).toEqual({ status: 'mixed', bannedFor: true, baseline: 'allowed' });
    expect(of('kindred', null)).toEqual({ status: 'mixed', baseline: 'banned' });
  });
});

describe('long lists', () => {
  const killers = Object.keys(getCatalog().killers);
  const against = (count: number, reason = 'Bug'): HotfixRuling[] =>
    killers.slice(0, count).map((killer) => ({ category: 'survivor_perks', slug: 'lithe', verdict: 'banned', killer, reason }));

  it('show rulings that say the same once, with up to ten names', () => {
    const ten = render(createElement(HotfixRulingList, { rulings: against(10) }));
    expect(ten.match(/<li/g)).toHaveLength(1);
    expect(ten).not.toContain('<details');
    const eleven = render(createElement(HotfixRulingList, { rulings: against(11) }));
    expect(eleven.match(/<li/g)).toHaveLength(1);
    expect(eleven).toContain('<details');
    expect(eleven).toContain(text('studio.killerCount', { count: 11 }));
    expect(render(createElement(HotfixRulingList, { rulings: [...against(3), ...against(5, 'Vote').slice(3)] })).match(/<li/g)).toHaveLength(2);
  });

  it('fold in a review', () => {
    const perks = Object.values(getCatalog().perks).filter(({ role }) => role === 'survivor').slice(0, 30);
    const review = reviewPublication(compile(), compile({ rulings: perks.map(({ slug }) => ({ category: 'survivor_perks', slug, verdict: 'banned' })) }));
    const html = render(createElement(PublicationReviewPanel, { review, locale: 'en', onAcknowledgedChange: () => undefined }));
    expect(html).toContain(text('review.showAll', { count: 30 }));
  });

  it('put the same steps for several killers together in the history', () => {
    const entries = against(12).map((ruling) => ({ change: 'applied' as const, ...ruling }));
    const grouped = groupLogEntries([...entries, { change: 'notes' }, { change: 'withdrawn', ...rulings[0]! }]);
    expect(grouped.map(({ entry, killers: who }) => [entry.change, who.length])).toEqual([['applied', 12], ['notes', 0], ['withdrawn', 0]]);
  });

  it('never leave the notice about an approval empty', () => {
    expect(render(createElement(ApprovalNotice, { reasons: [] }))).toContain(text('organizer.github.reason.none'));
    expect(render(createElement(ApprovalNotice, { reasons: ['review_acknowledgement'] }))).not.toContain(text('organizer.github.reason.none'));
  });
});

describe('showing temporary rulings', () => {
  it('names the entry, the killer, the verdict and the reason', () => {
    const html = render(createElement(HotfixSummary, { hotfix: { rulings: [{ ...rulings[1]!, reason: 'Trial week' }], disabledKillers: ['the_oni'] } }));
    for (const part of ['Lithe', text('hotfix.verdict.allowed'), text('hotfix.scope.killer', { killer: 'The Nurse' }), 'Trial week', 'The Oni']) {
      expect(html).toContain(part);
    }
  });

  it('never tells players about a ruling whose killer is away', () => {
    const away = compile({ rulings: [rulings[1]!] }, { 'pool.yaml': 'disabled_killers: [the_nurse]\n' });
    expect(projectPublicRuleset(away).hotfix).toBeUndefined();
    const here = projectPublicRuleset(compile({ rulings: [rulings[1]!] }));
    expect(render(createElement(HotfixRulingList, { rulings: here.hotfix!.rulings! }))).toContain('Lithe');
  });

  it('informs about them in a review without asking what becomes of them', () => {
    const ruleset = compile({ rulings: [rulings[0]!] });
    const review = reviewPublication(ruleset, ruleset);
    const html = render(createElement(PublicationReviewPanel, { review, locale: 'en', onAcknowledgedChange: () => undefined }));
    expect(html).toContain(text('review.hotfixRulings', { count: 1 }));
    expect(html).toContain(text('hotfix.normal.differs'));
    expect(html).toContain(text('review.noAcknowledgement'));
    expect(html).not.toContain('type="radio"');
  });

  it('tells relaxed files from relaxing rulings, each once, and lists the killers that stay disabled', () => {
    const strict = { 'general.yaml': 'survivor:\n  perks:\n    blacklist: [lithe, bond]\n' };
    const allow: HotfixRuling = { category: 'survivor_perks', slug: 'lithe', verdict: 'allowed' };
    const disabled = { disabledKillers: ['the_oni'], disabledKillerReasons: { the_oni: 'Exploit' } };
    const show = (before: Parameters<typeof reviewPublication>[0], after: Parameters<typeof reviewPublication>[1]) =>
      render(createElement(PublicationReviewPanel, { review: reviewPublication(before, after), locale: 'en', onAcknowledgedChange: () => undefined }));
    const applied = show(compile(undefined, strict), compile({ rulings: [allow] }, strict));
    expect(applied).toContain(text('review.newlyAllowed.hotfix', { count: 1 }));
    expect(applied).not.toContain(text('review.newlyAllowed', { count: 1 }));
    const relaxed = show(compile({ rulings: [allow], ...disabled }, strict), compile({ rulings: [allow], ...disabled }, { 'general.yaml': '' }));
    expect(relaxed).toContain(text('review.newlyAllowed', { count: 1 }));
    // Lithe under the ruling, and Bond for The Oni, whom the hotfix disables.
    expect(relaxed).toContain(text('review.relaxedByFiles', { count: 2 }));
    expect(relaxed).toContain(text('review.hotfixKillers', { count: 1 }));
    expect(relaxed).toContain('Exploit');
    expect(relaxed).toContain('type="checkbox"');
  });

  it('decide in the picker, also where the general rules are hidden', () => {
    const hidden = projectPublicRuleset(compile({ rulings: [rulings[0]!] }), { showGeneralRules: false });
    expect(getEntityRuleStatus(hidden, 'survivor_perks', 'lithe')).toMatchObject({ status: 'banned', provenance: { layer: 'hotfix' } });
    expect(getEntityRuleStatus(hidden, 'survivor_perks', 'bond').status).toBe('allowed');
  });
});

describe('choosing entries for a ruling', () => {
  const { perks, powerAddons, killers, maps } = getCatalog();
  const addons = Object.keys(powerAddons);
  const addonsOf = (killer: string) => addons.filter((slug) => powerAddons[slug]!.killerSlug === killer).sort();
  const pick = (props: Partial<EntityPickerDialogProps>) =>
    render(
      createElement(EntityPickerDialog, {
        label: 'Choose',
        category: 'survivor_perks',
        slugs: ['lithe', 'bond'],
        nameOf: (slug) => perks[slug]?.names.en ?? slug,
        gameLocale: 'en',
        onAdd: () => undefined,
        onClose: () => undefined,
        ...props,
      }),
    );
  /** The button that confirms is the last one. */
  const confirmButton = (html: string) => html.slice(html.lastIndexOf('<button'));
  const form = (next: Partial<HotfixDraft>) => {
    const made = { ...EMPTY_HOTFIX_DRAFT, ...next };
    const state = inForce([]);
    return render(
      createElement(HotfixForm, {
        draft: made,
        state: { ...state, normal: {}, legacy: false, history: [] },
        step: planHotfix(edits({ draft: made }), state).steps.at(-1)!,
        onChange: () => undefined,
      }),
    );
  };

  it('needs a choice, unless one is there to be taken back', () => {
    expect(confirmButton(pick({}))).toContain('disabled=""');
    expect(confirmButton(pick({}))).toContain(text('studio.edit.add.nothing'));
    const reopened = pick({ initial: ['lithe'] });
    expect(reopened.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(confirmButton(reopened)).not.toContain('disabled=""');
    const none = confirmButton(pick({ allowEmpty: true }));
    expect(none).not.toContain('disabled=""');
    expect(none).toContain(text('picker.chooseNone'));
  });

  it('puts entries with a hint last only where that is wanted', () => {
    const hint = (slug: string) => (slug === 'bond' ? 'Banned' : undefined);
    const isBondFirst = (html: string) => html.indexOf('>Bond') < html.indexOf('>Lithe');
    expect(isBondFirst(pick({ hint }))).toBe(false);
    expect(isBondFirst(pick({ hint, sortHintedLast: false }))).toBe(true);
  });

  it('stresses hints only where that is wanted', () => {
    const hint = () => 'Banned';
    expect(pick({ hint })).not.toContain('text-amber-200');
    expect(pick({ hint, hintTone: 'amber' })).toContain('text-amber-200');
  });

  it('shows icons, but none for maps', () => {
    expect(pick({}).match(/<img/g)).toHaveLength(2);
    expect(pick({ showIcons: false })).not.toContain('<img');
    expect(pick({ category: 'maps', slugs: Object.keys(maps).slice(0, 3) })).not.toContain('<img');
  });

  it('puts all power add-ons below their killers, in the order asked for', () => {
    const grouped = pick({
      category: 'killer_power_addons',
      slugs: addons,
      nameOf: (slug) => slug,
      groupOf: (slug) => ({ key: powerAddons[slug]!.killerSlug, label: powerAddons[slug]!.killerSlug }),
      groupOrder: (keys) => [...keys].sort().reverse(),
    });
    expect(addons.length).toBeGreaterThan(200);
    expect(grouped.match(/aria-pressed/g)).toHaveLength(addons.length);
    const headings = [...grouped.matchAll(/<h3[^>]*>([^<]*)<\/h3>/g)].map(([, label]) => label);
    expect(headings).toEqual([...new Set(addons.map((slug) => powerAddons[slug]!.killerSlug))].sort().reverse());
  });

  it('finds power add-ons by their killer, in English and in the language of the game', () => {
    const found = (query: string, locale: string) => addons.filter(createPowerAddonFilter(query, addons, locale)!).sort();
    expect(found(killers.the_nurse!.names.en!, 'en')).toEqual(addonsOf('the_nurse'));
    expect(found(killers.the_nurse!.names.ja!, 'ja')).toEqual(addonsOf('the_nurse'));
    // The names of some add-ons have the killer's name in them: the others are found too.
    expect(found('Trapper', 'en')).toEqual(expect.arrayContaining(addonsOf('the_trapper')));
    expect(addons.filter(createSlugFilter('Trapper', 'power_addon', addons, 'en')!).length).toBeLessThan(addonsOf('the_trapper').length);
    // The name of an add-on still finds it alone.
    expect(found(powerAddons.matchbox!.names.en!, 'en')).toEqual(['matchbox']);
    expect(createPowerAddonFilter(' ', addons, 'en')).toBeNull();
  });

  it('sums the choice up in the form, with icons and the killer of an add-on', () => {
    const chosen = form({ slugs: ['lithe'], killers: ['the_nurse', 'the_oni'] });
    expect(chosen).toContain(text('hotfix.choose', { category: text('explorer.category.survivor_perks') }));
    expect(chosen.match(/<img/g)).toHaveLength(3);
    for (const name of ['Lithe', 'The Nurse', 'The Oni']) expect(chosen).toContain(text('hotfix.remove', { name }));
    const addon = form({ subject: 'killer_power_addons', slugs: ['matchbox'] });
    expect(addon).toContain(killers[powerAddons.matchbox!.killerSlug]!.names.en);
    expect(form({ subject: 'maps', slugs: [Object.keys(maps)[0]!] })).not.toContain('<img');
  });

  it('shows the icon and the killer of an add-on on a ruling', () => {
    const html = render(createElement(HotfixRulingList, { rulings: [{ category: 'killer_power_addons', slug: 'matchbox', verdict: 'banned' }] }));
    expect(html.match(/<img/g)).toHaveLength(1);
    expect(html).toContain(killers[powerAddons.matchbox!.killerSlug]!.names.en);
  });
});

describe('the bar that saves', () => {
  const bar = (next: HotfixEdits, state: InForce, placement: 'page' | 'dialog' = 'page') =>
    render(
      createElement(HotfixSaveBar, {
        plan: planHotfix(next, state),
        hasEdits: hasHotfixEdits(next),
        isIncomplete: false,
        placement,
        isLast: true,
        busy: false,
        disabled: false,
        onDiscard: () => undefined,
        onSave: () => undefined,
      }),
    );

  it('stays in view only while there are edits', () => {
    const withdrawn = edits({ withdraw: ['survivor_perks|lithe|'] });
    for (const placement of ['page', 'dialog'] as const) {
      const rest = bar(EMPTY_HOTFIX_EDITS, inForce(rulings), placement);
      expect(rest).not.toContain('sticky');
      expect(rest).not.toContain(text('hotfix.discard'));
      expect(rest).toContain(text('hotfix.saveNone'));
      const active = bar(withdrawn, inForce(rulings), placement);
      expect(active).toContain('sticky');
      expect(active).toContain(text('hotfix.changes', { count: 1 }));
      expect(active).toContain(text('hotfix.saveShort', { count: 1 }));
      expect(active).toContain(text('hotfix.discard'));
      expect(active).not.toContain('disabled=""');
    }
  });

  it('holds further fields for the save', () => {
    const html = render(
      createElement(
        HotfixSaveBar,
        {
          plan: planHotfix(EMPTY_HOTFIX_EDITS, inForce(rulings)),
          hasEdits: true,
          isIncomplete: false,
          placement: 'page',
          isLast: true,
          busy: false,
          disabled: false,
          onDiscard: () => undefined,
          onSave: () => undefined,
        },
        createElement('input', { name: 'tag' }),
      ),
    );
    expect(html).toMatch(/<section[^>]*data-save-bar="page".*<input name="tag".*<\/section>/s);
  });

  it('says why nothing can be saved', () => {
    const conflict = bar(edits({ reasons: { 'killers|the_oni': { text: 'Mine', was: 'Bug' } } }), inForce([], [{ killer: 'the_oni', reason: 'Theirs' }]));
    expect(conflict).toContain(text('hotfix.reasonConflicts', { count: 1 }));
    expect(conflict).toContain('disabled=""');
    const many = (count: number) => Array.from({ length: count }, (_, index) => `x${index}`);
    expect(bar(edits({ draft: draft({ slugs: many(200), killers: many(40) }) }), inForce([]))).toContain('role="alert"');
  });
});
