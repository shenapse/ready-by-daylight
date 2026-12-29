import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getCatalog } from '@rbd/catalog';
import { type BalancingFileMap, mutateComboRule, mutateEntityRule, mutateKillerSettings, mutateRuleList, type MutationScope, type RuleCategory } from '@rbd/core';
import { createTestBuild } from '../src/components/preview/BuildTester.js';
import { type PreviewInput, PreviewContext, previewNavigation, usePreviewModel } from '../src/components/preview/context.js';
import { RuleListForm } from '../src/components/preview/edit/RuleListEditor.js';
import { createPendingInputs } from '../src/components/preview/edit/pending.js';
import { GeneralTab } from '../src/components/preview/GeneralTab.js';
import { GroupsTab } from '../src/components/preview/GroupsTab.js';
import { KillersTab } from '../src/components/preview/KillersTab.js';
import { createViewMemory, type ViewMemory, ViewMemoryContext } from '../src/components/preview/memory.js';
import { RuleCard } from '../src/components/preview/RuleCard.js';
import { formatMessage, I18nProvider } from '../src/i18n/index.js';
import { type DraftChange, draftChanges, reasonsIn } from '../src/lib/draftChanges.js';
import { runOperations } from '../src/lib/draftOperations.js';
import { applyEdit, compileDraft, draftFiles } from '../src/lib/projectDraft.js';
import { GENERAL_ONLY, type PreviewSearch } from '../src/lib/projectPreview.js';
import { foldKey, pendingReveal, revealDone } from '../src/lib/reveal.js';
import { COMBO_TARGETS, listableSlugs, ruleListEdit, ruleListState } from '../src/lib/ruleEditing.js';
import { sampleTrial, TRIAL_PROJECT, trialPreview } from '../src/lib/trial.js';
import { LoadedPreview } from '../src/pages/ProjectPreviewPage.js';

const { useApp, router } = vi.hoisted(() => ({ useApp: vi.fn(), router: { current: null as unknown } }));
vi.mock('../src/lib/context', () => ({ useApp }));
vi.mock('@tanstack/react-router', () => ({
  Link: ({ children }: { children?: unknown }) => children ?? null,
  useBlocker: () => undefined,
  useNavigate: () => () => undefined,
  useParams: () => ({}),
  useRouter: () => router.current,
  useSearch: () => ({}),
}));

const nothing = () => undefined;
const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll("'", '&#x27;').replaceAll('"', '&quot;');
const text = (key: string, params?: Record<string, string | number>) => escape(formatMessage('en', key, params));
const GENERAL: MutationScope = { kind: 'general' };
const NURSE: MutationScope = { kind: 'killer', killerSlug: 'the_nurse' };
const catalog = getCatalog();

beforeEach(() => {
  revealDone();
  router.current = null;
  useApp.mockReturnValue({ gameLocale: 'en', showToast: nothing, auth: { authenticated: false }, human: { backendAvailable: true } });
});

type Mutation = (files: BalancingFileMap) => BalancingFileMap;
const { draft: sample } = await sampleTrial('My League');
const start = compileDraft(TRIAL_PROJECT, draftFiles(sample)).ruleset!;

/** What the tabs are given, after an edit of the sample. */
function input(search: PreviewSearch, mutate?: Mutation, editing = true): PreviewInput {
  const draft = mutate ? applyEdit(sample, { label: 'edit', mutate }) : sample;
  const preview = trialPreview(draft)!;
  const files = draftFiles(draft);
  return {
    project: TRIAL_PROJECT,
    preview,
    search,
    base: null,
    comparison: null,
    comparisonError: null,
    gameLocale: 'en',
    go: { tab: nothing, killer: nothing, group: nothing, entity: nothing, compareFrom: nothing, open: nothing, select: nothing },
    editing: editing
      ? {
          catalog,
          apply: () => true,
          compile: () => null,
          pending: createPendingInputs(async () => true, (key) => key),
          reasons: reasonsIn(files),
          changes: draftChanges(start, preview.ruleset, { before: reasonsIn(draftFiles(sample)), after: reasonsIn(files) }),
          takeBack: async () => undefined,
        }
      : null,
  };
}

const TABS = { general: GeneralTab, groups: GroupsTab, killers: KillersTab };

function tab(search: PreviewSearch & { tab: keyof typeof TABS }, { memory = createViewMemory(), mutate, editing, changes }: { memory?: ViewMemory; mutate?: Mutation; editing?: boolean; changes?: DraftChange[] } = {}): string {
  const given = input(search, mutate, editing);
  if (changes && given.editing) given.editing = { ...given.editing, changes };
  const Tab = () => createElement(PreviewContext.Provider, { value: usePreviewModel(given) }, createElement(TABS[search.tab]));
  return renderToStaticMarkup(createElement(I18nProvider, null, createElement(ViewMemoryContext.Provider, { value: memory }, createElement(Tab))));
}

/** One card that folds: its header, what stays in view, and its content. */
function card(html: string, id: string) {
  const from = html.indexOf(`data-fold="${id}"`);
  expect(from, id).toBeGreaterThan(0);
  const next = html.indexOf('data-fold="', from + 11);
  const whole = html.slice(from, next < 0 ? undefined : next);
  const toggle = whole.match(/<h3[^>]*>(<button[^>]*>)(.*?)<\/button><\/h3>/)!;
  const body = toggle[1]!.match(/aria-controls="([^"]*)"/)![1]!;
  const at = whole.search(new RegExp(`<div id="${body}"`));
  expect(at, 'the content the button controls').toBeGreaterThan(0);
  const content = whole.slice(at);
  const open = toggle[1]!.includes('aria-expanded="true"');
  // What the button says and what is hidden always agree.
  expect(/^<div[^>]* hidden=""/.test(content)).toBe(!open);
  expect(toggle[1]).toContain('type="button"');
  return { open, button: toggle[2]!, header: whole.slice(0, at), content };
}

const survivors: PreviewSearch & { tab: 'general' } = { tab: 'general', generalSection: 'survivor' };
const PERKS = 'general:survivor_perks';

const setRules = (scope: MutationScope, category: RuleCategory, slugs: readonly string[], action: 'ban' | 'unban' = 'ban'): Mutation => (files) => mutateEntityRule(files, { scope, category, action, slugs: [...slugs] });
const freePerks = start.killers.the_nurse!.rules.killer_perks.allowed.filter((slug) => !start.general.rules.killer_perks?.blacklist.some((entry) => entry.slug === slug));
const ownPerks = (count: number) => setRules(NURSE, 'killer_perks', freePerks.slice(0, count));
const nurse: PreviewSearch & { tab: 'killers' } = { tab: 'killers', killer: 'the_nurse', section: 'killer' };

describe('a long list of rules', () => {
  it('starts folded in the sample, so that the short ones after it are within reach', () => {
    const html = tab(survivors);
    expect(start.general.rules.survivor_perks!.blacklist.length).toBeGreaterThan(12);
    expect(card(html, PERKS).open).toBe(false);
    expect(card(html, 'general:survivor_items').open).toBe(true);
    // Everything is still there, only hidden.
    expect(card(html, PERKS).content).toContain(text('studio.edit.filter.label'));
    expect(card(html, PERKS).content).toContain(text('studio.edit.list.open'));
  });

  it('is one of 13 entries or more, or of 7 combinations or more', () => {
    const own = start.killers.the_nurse!.overrides?.rules.killer_perks?.blacklist.length ?? 0;
    expect(card(tab(nurse), 'killer:the_nurse:killer_perks').open).toBe(own <= 12);
    expect(card(tab(nurse, { mutate: ownPerks(12 - own) }), 'killer:the_nurse:killer_perks').open).toBe(true);
    expect(card(tab(nurse, { mutate: ownPerks(13 - own) }), 'killer:the_nurse:killer_perks').open).toBe(false);

    const combos = (count: number): Mutation => (files) =>
      freePerks.slice(1, count + 1).reduce((now, perk) => mutateComboRule(now, { scope: NURSE, ...COMBO_TARGETS.killerCombos, action: 'add', combo: [freePerks[0]!, perk] }), files);
    const id = 'combo:killer:the_nurse:killerCombos';
    expect(card(tab(nurse), id).open).toBe(true);
    expect(card(tab(nurse, { mutate: combos(6) }), id).open).toBe(true);
    expect(card(tab(nurse, { mutate: combos(7) }), id).open).toBe(false);
  });

  it('counts the entries of a whitelist too, and the maps of a killer', () => {
    const perks = listableSlugs(start, catalog, NURSE, 'killer_perks');
    const only = (count: number): Mutation => (files) =>
      runOperations(files, ruleListEdit(NURSE, 'killer_perks', ruleListState(start.killers.the_nurse!.overrides?.rules.killer_perks), { list: 'whitelist', slugs: perks.slice(0, count) }));
    const allowed = (count: number) => card(tab(nurse, { mutate: only(count) }), 'killer:the_nurse:killer_perks');
    expect(allowed(12).button).toContain(text('studio.card.only', { count: 12 }));
    expect([allowed(12).open, allowed(13).open]).toEqual([true, false]);
    const maps = Object.keys(catalog.maps).filter((slug) => !start.pool.outOfPool.maps.includes(slug));
    const page = (count: number) =>
      card(tab({ tab: 'killers', killer: 'the_nurse', section: 'maps' }, { mutate: (files) => mutateKillerSettings(files, 'the_nurse', { maps: maps.slice(0, count) }) }), 'killer:the_nurse:maps');
    expect(page(12).open).toBe(true);
    expect(page(13).open).toBe(false);
    expect(page(13).button).toMatch(new RegExp(text('studio.edit.unsavedHere', { count: 0 }).replace('0', '[1-9]')));
  });

  it('shows the rarities a whitelist allows, and offers them in the form for the list', () => {
    const category = 'killer_power_addons';
    const mutate: Mutation = (files) => mutateRuleList(files, { scope: NURSE, category, list: 'whitelist', slugs: [], rarities: [{ rarity: 'common' }] });
    const { button, header, content } = card(tab(nurse, { mutate }), `killer:the_nurse:${category}`);
    const label = text('studio.rarityAllowed', { rarity: text('studio.rarity.common') });
    expect(button + header).toContain(text('studio.card.onlyListed', { count: 0, rarities: 1 }));
    expect(content).toContain(text('studio.onlyListed'));
    expect(content).toContain(label);

    const given = input(nurse, mutate);
    const block = given.preview.ruleset.killers.the_nurse!.overrides!.rules[category];
    const Form = () =>
      createElement(PreviewContext.Provider, { value: usePreviewModel(given) }, createElement(RuleListForm, { scope: NURSE, category, block, onClose: nothing }));
    const form = renderToStaticMarkup(createElement(I18nProvider, null, createElement(Form)));
    const group = form.slice(form.indexOf(`aria-label="${text('studio.edit.list.rarities')}"`));
    expect(group.match(/aria-pressed="true"/g)).toHaveLength(1);
    expect(form).not.toContain(text('studio.edit.list.emptyWhitelist'));
  });

  it('can be closed from its end, unlike a short one', () => {
    const memory = createViewMemory();
    const close = text('studio.card.close');
    memory.set(foldKey(PERKS), true);
    const html = tab(survivors, { memory });
    expect(card(html, PERKS).open).toBe(true);
    expect(card(html, PERKS).content).toContain(`aria-label="${close}: ${text('explorer.category.survivor_perks')}"`);
    expect(card(html, 'general:survivor_items').content).not.toContain(close);
  });
});

describe('a folded card', () => {
  it('still adds rules, and tells how many there are and are not saved', () => {
    const slug = start.killers.the_nurse!.rules.survivor_perks.allowed[0]!;
    const before = start.general.rules.survivor_perks!.blacklist.length;
    const { open, header, button, content } = card(tab(survivors, { mutate: setRules(GENERAL, 'survivor_perks', [slug]) }), PERKS);
    expect(open).toBe(false);
    expect(button).toContain(text('studio.card.banned', { count: before + 1 }));
    expect(button).toContain(`title="${text('studio.edit.unsavedHere', { count: 1 })}"`);
    // Beside the button, not in it.
    const add = text('studio.edit.add.bans', { category: text('explorer.category.survivor_perks') });
    expect(header).toContain(add);
    expect(button).not.toContain(add);
    expect(content).toContain(text('studio.edit.takeBack'));
    expect(card(tab(survivors), PERKS).button).not.toContain(text('studio.edit.unsavedHere', { count: 1 }));
  });

  it('has the form for a new combination in view, once', () => {
    const memory = createViewMemory();
    const id = 'combo:general:survivorCombos';
    memory.set(foldKey(id), false);
    const { open, header, content } = card(tab(survivors, { memory }), id);
    expect(open).toBe(false);
    expect(header).toContain(text('studio.edit.combo.new'));
    expect(header).toContain(text('studio.edit.combo.pick'));
    expect(content).not.toContain(text('studio.edit.combo.new'));
  });

  it('has nothing to fold without combinations, changes to them or anything else below the form', () => {
    const id = 'combo:general:killerCombos';
    const general = { tab: 'general', generalSection: 'killer' } as const;
    const combo = [freePerks[0]!, freePerks[1]!] as const;
    const ban: Mutation = (files) => mutateComboRule(files, { scope: GENERAL, ...COMBO_TARGETS.killerCombos, action: 'add', combo: [...combo] });
    expect(start.general.killerCombos).toEqual([]);
    const html = tab(general);
    const empty = html.slice(html.indexOf(`data-fold="${id}"`));
    expect(empty).toContain(text('studio.card.nothing'));
    expect(empty).not.toMatch(/<h3[^>]*><button/);
    expect(empty).not.toContain('aria-controls');
    // The form is there all the same.
    for (const key of ['studio.edit.combo.new', 'studio.edit.combo.pick']) expect(empty).toContain(text(key));
    // The first ban makes it an ordinary card, which starts open.
    expect(card(tab(general, { mutate: ban }), id).open).toBe(true);
    // A lifted ban can be taken back below; a killer has what other files ban there.
    const before = ban(draftFiles(sample));
    const lifted = draftChanges(compileDraft(TRIAL_PROJECT, before).ruleset!, start, { before: reasonsIn(before), after: reasonsIn(draftFiles(sample)) });
    expect(lifted).toHaveLength(1);
    expect(card(tab(general, { changes: lifted }), id).content).toContain(text('studio.edit.takeBack'));
    expect(card(tab(nurse), 'combo:killer:the_nurse:killerCombos').content).toContain(text('studio.killers.allCombos'));
  });

  it('keeps the form for a combination in the same place once there is something to fold', () => {
    // React keeps the state of what stays at the same place under the same parents.
    const shape = (empty: boolean) => {
      const given = input({});
      const Card = () =>
        createElement(PreviewContext.Provider, { value: usePreviewModel(given) }, createElement(RuleCard, { title: 'Combos', fold: { id: 'x', count: 0, empty }, lead: createElement('form') }, 'list'));
      const html = renderToStaticMarkup(createElement(I18nProvider, null, createElement(Card)));
      return html.match(/<section[^>]*><header.*<\/header><div[^>]*><form><\/form><\/div>/);
    };
    expect(shape(true)).not.toBeNull();
    expect(shape(false)).not.toBeNull();
  });

  it('is left as it was, whatever its list does meanwhile, and apart from every other card', () => {
    const memory = createViewMemory();
    const id = 'killer:the_nurse:killer_perks';
    const longer = ownPerks(13);
    expect(card(tab(nurse, { memory }), id).open).toBe(true);
    // Banned more elsewhere, such as on the page of the entity.
    expect(card(tab(nurse, { memory, mutate: longer }), id).open).toBe(true);
    expect(card(tab(nurse, { mutate: longer }), id).open).toBe(false);
    memory.set(foldKey(id), false);
    expect(card(tab(nurse, { memory }), id).open).toBe(false);
    expect(card(tab({ ...nurse, killer: 'the_blight' }, { memory }), 'killer:the_blight:killer_perks').open).toBe(true);
    expect(card(tab(nurse, { memory }), 'killer:the_nurse:killer_power_addons').open).toBe(true);
    // Both sides have offerings of their own.
    memory.set(foldKey('general:killer_offerings'), false);
    const offerings = tab({ tab: 'general', generalSection: 'offerings' }, { memory });
    expect(card(offerings, 'general:killer_offerings').open).toBe(false);
    expect(card(offerings, 'general:survivor_offerings').open).toBe(true);
  });

  it('exists only while editing, and only where rules are listed', () => {
    for (const search of [survivors, { tab: 'groups', group: 'tier-5', groupSection: 'survivor' }, { ...nurse, section: 'maps' }, nurse] as const) {
      expect(tab(search)).toContain('data-fold=');
      expect(tab(search, { editing: false })).not.toContain('data-fold=');
    }
    for (const generalSection of ['basics', 'limits'] as const) expect(tab({ tab: 'general', generalSection })).not.toContain('data-fold=');
    const plain = renderToStaticMarkup(createElement(I18nProvider, null, createElement(RuleCard, { title: 'Notes', summary: '80' }, 'text')));
    expect(plain).toContain('>Notes</h3>');
    expect(plain).not.toContain('<button');
  });
});

describe('a link to the rules of another file', () => {
  const target = { tab: 'groups', group: 'tier-5', groupSection: 'survivor' } as const;
  const id = 'group:tier-5:survivor_perks';
  /** Follows a link, and returns the state that its entry of the history gets. */
  const follow = (to: PreviewSearch, wanted?: string) => {
    let state: object | undefined;
    previewNavigation((_next, options) => void (state = options.state), nothing).open(to, wanted);
    return state;
  };
  const arrive = (search: PreviewSearch, state: object | undefined) => {
    router.current = { latestLocation: { state }, subscribe: () => nothing };
    return renderToStaticMarkup(
      createElement(
        I18nProvider,
        null,
        createElement(LoadedPreview, { input: input(search), loading: false, onRefresh: nothing, selection: { base: GENERAL_ONLY, targets: [] }, onSelection: nothing, build: createTestBuild(), onBuild: nothing }),
      ),
    );
  };

  it('unfolds the card it is about, and no other', () => {
    expect(card(arrive(target, undefined), id).open).toBe(false);
    expect(card(arrive(target, follow(target, id)), id).open).toBe(true);
    const general = arrive(survivors, follow(survivors, PERKS));
    expect(card(general, PERKS).open).toBe(true);
  });

  it('comes to nothing when the author stays, whatever is opened next', () => {
    follow(target, id);
    // The same place by another way, which asks for no card.
    expect(card(arrive(target, follow(target)), id).open).toBe(false);
    const state = follow(target, id);
    expect(card(arrive(survivors, state), PERKS).open).toBe(false);
  });

  it('counts once: Back and Forward return to where the author was', () => {
    const state = follow(target, id);
    const place = 'groups|tier-5|survivor';
    expect(pendingReveal(state, place)).toBe(id);
    revealDone();
    expect(pendingReveal(state, place)).toBeNull();
    // An older request gives way to a newer one.
    const [older, newer] = [follow(target, id), follow(target, id)];
    expect(pendingReveal(older, place)).toBeNull();
    expect(pendingReveal(newer, place)).toBe(id);
  });
});
