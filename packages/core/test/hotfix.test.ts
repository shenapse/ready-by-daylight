import { describe, expect, it } from 'vitest';
import { getCatalog } from '@rbd/catalog';
import {
  type BuildLoadout,
  changeHotfix,
  type CompiledRuleset,
  compareTargets,
  composeGroupStack,
  differenceSources,
  diffHotfix,
  exportRulesetText,
  groupRulings,
  hotfixChangelog,
  hotfixChangeSchema,
  hotfixKillerStates,
  type HotfixApplication,
  type HotfixOverlay,
  type HotfixRuling,
  hotfixStates,
  isEmptyHotfix,
  isTemporaryChange,
  normalizeHotfix,
  normalOverview,
  projectPublicRuleset,
  reviewPublication,
  type SurvivorBuildSlot,
  validateBuild,
  validateHotfix,
  withoutDormantRulings,
} from '../src/index.js';
import { withdrawnHotfixBans } from '../src/review.js';
import { catalog, compile as compileFiles, workspace } from './fixture.js';

const compile = (files: Record<string, string>, options?: { hotfix?: HotfixOverlay }) => compileFiles(workspace(files), options);

const OPEN = {
  showGeneralRules: true,
  showGroups: true,
  showKillerOverrides: true,
  showNotesInCrafter: true,
  allowTextExport: true,
  allowDataDownload: true,
};
const survivor = (slug: string, verdict: HotfixRuling['verdict'], killer?: string, reason?: string): HotfixRuling => ({
  category: 'survivor_perks',
  slug,
  verdict,
  ...(killer && { killer }),
  ...(reason && { reason }),
});
const ruled = (files: Record<string, string>, ...rulings: HotfixRuling[]) => compile(files, { hotfix: { rulings } });
const solo = (slot: Partial<SurvivorBuildSlot>, against?: string): BuildLoadout => ({
  mode: 'solo_survivor',
  againstKillerSlug: against,
  survivor: { perks: [], addons: [], ...slot },
});
const squad = (survivors: Partial<SurvivorBuildSlot>[], against = 'the_nurse'): BuildLoadout => ({
  mode: 'survivor_squad',
  againstKillerSlug: against,
  survivors: survivors.map((slot) => ({ perks: [], addons: [], ...slot })),
});
const codes = (build: BuildLoadout, ruleset: Parameters<typeof validateBuild>[1]) =>
  validateBuild(build, ruleset, catalog).violations.map(({ code }) => code);
const perkStatus = (ruleset: CompiledRuleset, slug: string, killer?: string) => {
  const rules = (killer ? ruleset.killers[killer]! : ruleset.baseline).rules.survivor_perks;
  return rules.allowed.includes(slug) ? 'allowed' : rules.banned.includes(slug) ? 'banned' : rules.outOfPool.includes(slug) ? 'out_of_pool' : undefined;
};

const BAN_LITHE = { 'general.yaml': 'survivor:\n  perks:\n    blacklist: [lithe]\n' };
const NO_LITHE = { 'pool.yaml': 'disabled_perks: [lithe]\n' };
const WITHOUT_ONI = { 'pool.yaml': 'disabled_killers: [the_oni]\n' };
const WITHOUT_NURSE = { 'pool.yaml': 'disabled_killers: [the_nurse]\n' };
const NURSE_ADDON = Object.values(catalog.powerAddons).find(({ killerSlug }) => killerSlug === 'the_nurse')!.slug;

describe('temporary rulings', () => {
  it('allow what is banned or out of the pool, and record what the files say', () => {
    for (const [files, normal] of [
      [BAN_LITHE, 'banned'],
      [NO_LITHE, 'out_of_pool'],
    ] as const) {
      expect(perkStatus(compile(files), 'lithe')).toBe(normal);
      const ruleset = ruled(files, survivor('lithe', 'allowed', undefined, 'Test week'));
      expect(perkStatus(ruleset, 'lithe')).toBe('allowed');
      expect(perkStatus(ruleset, 'lithe', 'the_nurse')).toBe('allowed');
      expect(ruleset.baseline.rules.survivor_perks.provenance!.lithe).toMatchObject({
        status: 'allowed',
        layer: 'hotfix',
        reason: 'Test week',
        normal: { status: normal },
      });
      expect(codes(solo({ perks: ['lithe'] }), compile(files))).not.toEqual([]);
      expect(codes(solo({ perks: ['lithe'] }), ruleset)).toEqual([]);
      expect(codes(solo({ perks: ['lithe'] }, 'the_nurse'), ruleset)).toEqual([]);
    }
  });

  it('put a killer before everyone, and everyone before the files, whatever their order', () => {
    const rulings = [survivor('lithe', 'allowed'), survivor('lithe', 'banned', 'the_nurse')];
    for (const order of [rulings, [...rulings].reverse()]) {
      const ruleset = ruled(BAN_LITHE, ...order);
      expect(perkStatus(ruleset, 'lithe')).toBe('allowed');
      expect(perkStatus(ruleset, 'lithe', 'the_oni')).toBe('allowed');
      expect(perkStatus(ruleset, 'lithe', 'the_nurse')).toBe('banned');
    }
  });

  it('never reach another killer, the baseline or anything else', () => {
    const plain = compile(BAN_LITHE);
    const ruleset = ruled(BAN_LITHE, survivor('lithe', 'allowed', 'the_nurse'), survivor('dead_hard', 'banned', 'the_nurse'));
    expect(perkStatus(ruleset, 'lithe', 'the_nurse')).toBe('allowed');
    expect(perkStatus(ruleset, 'dead_hard', 'the_nurse')).toBe('banned');
    expect(ruleset.baseline).toEqual(plain.baseline);
    const { the_nurse: _, ...others } = ruleset.killers;
    const { the_nurse: before, ...plainOthers } = plain.killers;
    expect(others).toEqual(plainOthers);
    const { survivor_perks: _perks, ...rest } = ruleset.killers.the_nurse!.rules;
    const { survivor_perks: _before, ...plainRest } = before!.rules;
    expect(rest).toEqual(plainRest);
    expect(ruleset.pool).toEqual(plain.pool);
    expect(ruleset.general).toEqual(plain.general);
  });

  it('cover the content of both sides and maps', () => {
    const targets = [
      ['killer_perks', Object.values(catalog.perks).find(({ role }) => role === 'killer')!.slug],
      ['survivor_items', Object.keys(catalog.items)[0]!],
      ['survivor_item_addons', Object.keys(catalog.itemAddons)[0]!],
      ['killer_power_addons', Object.values(catalog.powerAddons).find(({ killerSlug }) => killerSlug === 'the_nurse')!.slug],
      ['survivor_offerings', Object.values(catalog.offerings).find(({ role }) => role !== 'killer')!.slug],
      ['killer_offerings', Object.values(catalog.offerings).find(({ role }) => role !== 'survivor')!.slug],
      ['maps', Object.keys(catalog.maps)[0]!],
    ] as const;
    const ruleset = ruled({}, ...targets.map(([category, slug]) => ({ category, slug, verdict: 'banned' as const })));
    const nurse = ruleset.killers.the_nurse!;
    for (const [category, slug] of targets) {
      const rules = category === 'maps' ? nurse.maps : nurse.rules[category];
      expect(rules.banned, category).toContain(slug);
    }
  });

  it('rule on a shared offering for one side only', () => {
    const shared = Object.values(catalog.offerings).find(({ role }) => role !== 'killer' && role !== 'survivor')!.slug;
    const { rules } = ruled({}, { category: 'survivor_offerings', slug: shared, verdict: 'banned' }).killers.the_nurse!;
    expect(rules.survivor_offerings.banned).toContain(shared);
    expect(rules.killer_offerings.banned).not.toContain(shared);
  });

  it('relax no limit, combination, requirement or rule of the game', () => {
    const kit = 'camping_aid_kit';
    const zero = {
      'general.yaml': `team_constraints:
  max_perk_repetition: 1
  perk_repetition_overrides: { alert: 0 }
  item_type_caps: { med_kit: 0 }
survivor:
  combo_perks_ban: [[lithe, bond]]
  perks:
    blacklist: [lithe, alert]
    require: [kindred]
`,
    };
    const ruleset = ruled(zero, survivor('lithe', 'allowed'), survivor('alert', 'allowed'), { category: 'survivor_items', slug: kit, verdict: 'allowed' });
    expect(ruleset.killers.the_nurse!.rules.survivor_items.allowed).toContain(kit);
    const met = (...perks: string[]) => ({ perks: ['kindred', ...perks] });
    // A limit of 0 is a limit, also for a single player.
    expect(codes(squad([{ ...met(), item: kit }]), ruleset)).toContain('item_type_cap_exceeded');
    expect(codes(solo({ ...met(), item: kit }, 'the_nurse'), ruleset)).toContain('item_type_cap_exceeded');
    expect(codes(solo(met('alert')), ruleset)).toEqual(['perk_repetition_exceeded']);
    expect(codes(solo(met('lithe')), ruleset)).toEqual([]);
    expect(codes(solo(met('lithe', 'bond')), ruleset)).toEqual(['combo_banned']);
    expect(codes(solo(met('lithe', 'lithe')), ruleset)).toContain('duplicate_perk');
    expect(codes(squad([{ perks: ['lithe'] }, { perks: ['lithe', 'kindred'] }]), ruleset)).toContain('perk_repetition_exceeded');
    expect(codes(squad([{ perks: ['lithe'] }, {}, {}, {}]), ruleset)).toEqual(['survivor_required_missing']);
    const plain = compile(zero);
    expect(ruleset.killers.the_nurse!.teamConstraints).toEqual(plain.killers.the_nurse!.teamConstraints);
    expect(ruleset.killers.the_nurse!.survivorCombos).toEqual(plain.killers.the_nurse!.survivorCombos);
    expect(ruleset.killers.the_nurse!.requirements).toEqual(plain.killers.the_nurse!.requirements);
  });

  it('sleep while their killer is away, unseen by players, and apply again on its return', () => {
    const rulings = [survivor('lithe', 'allowed', 'the_oni', 'Secret plan')];
    const asleep = ruled({ ...BAN_LITHE, ...WITHOUT_ONI }, ...rulings);
    expect(asleep.hotfix).toEqual({ rulings });
    expect(perkStatus(asleep, 'lithe', 'the_oni') ?? 'out_of_pool').not.toBe('allowed');
    expect(hotfixStates(asleep, null, catalog)).toMatchObject([{ slug: 'lithe', dormant: true }]);
    expect(projectPublicRuleset(asleep, OPEN, catalog)).not.toHaveProperty('hotfix');
    expect(withoutDormantRulings(asleep, catalog)).not.toHaveProperty('hotfix');
    for (const format of ['discord_markdown', 'plain_text'] as const) {
      expect(exportRulesetText(asleep, { catalog, format })).not.toContain('Secret plan');
    }

    const awake = ruled(BAN_LITHE, ...rulings);
    expect(perkStatus(awake, 'lithe', 'the_oni')).toBe('allowed');
    expect(hotfixStates(awake, asleep, catalog)).toMatchObject([{ dormant: false, transition: 'resumed', normal: 'differs' }]);
    expect(hotfixStates(asleep, awake, catalog)).toMatchObject([{ dormant: true, transition: 'dormant' }]);
    expect(projectPublicRuleset(awake, OPEN, catalog).hotfix).toMatchObject({ rulings });
    expect(exportRulesetText(awake, { catalog, format: 'plain_text' })).toContain('Secret plan');
  });

  it('hold for players even where the general rules are hidden', () => {
    const hidden = { ...OPEN, showGeneralRules: false, showGroups: false, showKillerOverrides: false };
    const banned = projectPublicRuleset(ruled({}, survivor('bond', 'banned')), hidden, catalog);
    expect(codes(solo({ perks: ['bond'] }), banned)).toEqual(['perk_banned']);
    const allowed = projectPublicRuleset(ruled(NO_LITHE, survivor('lithe', 'allowed')), hidden, catalog);
    expect(codes(solo({ perks: ['lithe'] }), projectPublicRuleset(compile(NO_LITHE), hidden, catalog))).not.toEqual([]);
    expect(codes(solo({ perks: ['lithe'] }), allowed)).toEqual([]);
  });

  it('reach groups only when they are for everyone', () => {
    const files = { 'groups/assignment.yaml': 'groups:\n  - slug: top\n    name: Top\nassignments:\n  top: [the_nurse]\n' };
    const own = ruled(files, survivor('lithe', 'banned', 'the_nurse'));
    expect(composeGroupStack(own, ['top'], catalog).rules.survivor_perks.banned).not.toContain('lithe');
    expect(composeGroupStack(ruled(files, survivor('lithe', 'banned')), ['top'], catalog).rules.survivor_perks.banned).toContain('lithe');
  });

  it('are checked: names, sides, killers and duplicates', () => {
    const problems = (...rulings: HotfixRuling[]) => validateHotfix({ rulings }, catalog).map(({ code }) => code);
    expect(problems(survivor('lithe', 'allowed'), survivor('lithe', 'banned', 'the_nurse'))).toEqual([]);
    expect(problems(survivor('ded_hard', 'allowed'))).toEqual(['unknown_slug']);
    expect(problems(survivor('hex_ruin', 'allowed'))).not.toEqual([]);
    expect(problems(survivor('lithe', 'allowed', 'the_nobody'))).not.toEqual([]);
    expect(problems(survivor('lithe', 'allowed'), survivor('lithe', 'banned'))).not.toEqual([]);
  });
});

describe('the review of a publication', () => {
  it('asks about new permissions, and informs about rulings that stay', () => {
    const plain = compile(BAN_LITHE);
    const allowed = ruled(BAN_LITHE, survivor('lithe', 'allowed'));
    const applying = reviewPublication(plain, allowed, { catalog });
    expect(applying).toMatchObject({
      newlyAllowed: [{ slug: 'lithe', from: 'banned', causes: ['Allowed by the emergency hotfix', 'Was banned by general.yaml survivor.perks.blacklist'] }],
      hotfixRulings: [{ slug: 'lithe', normal: 'differs' }],
      acknowledgement: { required: true },
    });
    expect(applying.newlyAllowed[0]).toMatchObject({ origin: 'hotfix' });
    expect(applying.relaxedByFiles ?? []).toEqual([]);
    // The files catch up: nothing changes for players yet, but the ban would not come back with the withdrawal.
    const caughtUp = ruled({}, survivor('lithe', 'allowed'));
    const review = reviewPublication(allowed, caughtUp, { catalog });
    expect(review).toMatchObject({
      newlyAllowed: [],
      relaxedByFiles: [{ slug: 'lithe', from: 'banned', to: 'allowed', origin: 'files', baseline: true }],
      hotfixRulings: [{ slug: 'lithe', normal: 'matches' }],
      acknowledgement: { required: true },
    });
    expect(review.acknowledgement.token).not.toBe(applying.acknowledgement.token);
    // Once published, neither the next publication nor the withdrawal asks again.
    expect(reviewPublication(caughtUp, caughtUp, { catalog }).acknowledgement.required).toBe(false);
    expect(reviewPublication(caughtUp, compile({}), { catalog }).acknowledgement.required).toBe(false);
    expect(reviewPublication(allowed, plain, { catalog }).newlyProhibited).toMatchObject([{ slug: 'lithe' }]);
  });

  it('tells for which killers the files differ', () => {
    const files = { 'killers/the_nurse.yaml': 'survivor:\n  perks:\n    blacklist: [lithe]\n' };
    expect(hotfixStates(ruled(files, survivor('lithe', 'allowed')), null, catalog)).toMatchObject([{ normal: 'mixed', differsFor: ['the_nurse'] }]);
    expect(hotfixStates(ruled(files, survivor('lithe', 'allowed'), survivor('lithe', 'banned', 'the_nurse')), null, catalog)).toMatchObject([
      { normal: 'matches', overriddenFor: ['the_nurse'] },
      { killer: 'the_nurse', normal: 'matches' },
    ]);
  });
});

describe('relaxed files under a ruling', () => {
  it('are approved once, whether the ruling allows or bans', () => {
    for (const verdict of ['allowed', 'banned'] as const) {
      const review = reviewPublication(ruled(BAN_LITHE, survivor('lithe', verdict)), ruled({}, survivor('lithe', verdict)), { catalog });
      expect(review.newlyAllowed, verdict).toEqual([]);
      expect(review.relaxedByFiles, verdict).toMatchObject([{ slug: 'lithe', from: 'banned', to: 'allowed' }]);
      expect(review.acknowledgement.required, verdict).toBe(true);
    }
  });

  it('are not listed twice when the ruling covers one killer only', () => {
    const local = survivor('lithe', 'banned', 'the_nurse');
    const review = reviewPublication(ruled(BAN_LITHE, local), ruled({}, local), { catalog });
    expect(review.newlyAllowed).toMatchObject([{ slug: 'lithe', origin: 'files', baseline: true }]);
    expect(review.newlyAllowed[0]!.killers).not.toContain('the_nurse');
    expect(review.relaxedByFiles).toMatchObject([{ slug: 'lithe', killers: ['the_nurse'], baseline: false }]);
  });

  it('cover a killer that only the hotfix disables', () => {
    const hotfix = { disabledKillers: ['the_oni'] };
    const strict = { 'pool.yaml': 'disabled_killers: [the_oni]\n' };
    const review = reviewPublication(compile({}, { hotfix }), compile({}, { hotfix }), { catalog });
    expect(review).toMatchObject({ acknowledgement: { required: false }, hotfixKillers: [{ killer: 'the_oni', dormant: false, normal: 'differs' }] });
    expect(reviewPublication(compile(strict, { hotfix }), compile({}, { hotfix }), { catalog })).toMatchObject({
      relaxedByFiles: expect.arrayContaining([expect.objectContaining({ category: 'killers', slug: 'the_oni' })]),
      acknowledgement: { required: true },
    });
  });

  it('keep the token of a review without any hotfix', () => {
    const review = reviewPublication(compile(BAN_LITHE), compile({}), { catalog });
    expect(review.newlyAllowed).toMatchObject([{ slug: 'lithe', origin: 'files' }]);
    expect(review.relaxedByFiles ?? []).toEqual([]);
  });
});

describe('withdrawn bans', () => {
  const shared = Object.values(catalog.offerings).find(({ role }) => role !== 'killer' && role !== 'survivor')!.slug;
  it('count a ban that turned into an allowance, and one side of a shared offering', () => {
    const banned: HotfixOverlay = { rulings: [survivor('bond', 'banned')] };
    expect(withdrawnHotfixBans(banned, { rulings: [survivor('bond', 'allowed')] }, catalog)).toHaveLength(1);
    expect(withdrawnHotfixBans(banned, banned, catalog)).toEqual([]);
    const { hotfix } = changeHotfix({ bannedOfferings: [shared] }, { withdraw: [{ category: 'survivor_offerings', slug: shared }] }, catalog);
    expect(withdrawnHotfixBans({ bannedOfferings: [shared] }, hotfix, catalog)).toEqual([`survivor_offerings: ${shared}`]);
    expect(withdrawnHotfixBans({ bannedOfferings: [shared] }, undefined, catalog)).toEqual([`bannedOfferings: ${shared}`]);
  });
});

describe('what players see of a ruling whose normal result is hidden', () => {
  const HIDDEN = { ...OPEN, showGroups: false };
  const map = Object.keys(catalog.maps)[0]!;
  const maps = (verdict: HotfixRuling['verdict'], files: Record<string, string>) => {
    const rules = projectPublicRuleset(ruled(files, { category: 'maps', slug: map, verdict, reason: 'Why' }), HIDDEN, catalog).killers!.the_nurse!.maps;
    return { status: rules.allowed.includes(map) ? ('allowed' as const) : ('banned' as const), provenance: rules.provenance![map]! };
  };
  const without = { 'killers/the_nurse.yaml': `maps:\n  blacklist: [${map}]\n` };

  it('tells a temporary change from a ruling that agrees with the files, and nothing more', () => {
    for (const [verdict, files, temporary] of [
      ['allowed', {}, false],
      ['allowed', without, true],
      ['banned', {}, true],
      ['banned', without, false],
    ] as const) {
      const { status, provenance } = maps(verdict, files);
      expect(status).toBe(verdict);
      expect(provenance).not.toHaveProperty('normal');
      expect(JSON.stringify(provenance)).not.toContain('the_nurse.yaml');
      expect(isTemporaryChange(status, provenance), `${verdict} ${JSON.stringify(files)}`).toBe(temporary);
    }
  });
});

describe('what a new ruling starts from', () => {
  it('is told by the files alone', () => {
    const files = { ...BAN_LITHE, ...WITHOUT_ONI, 'killers/the_nurse.yaml': 'survivor:\n  perks:\n    blacklist: [bond]\n' };
    const overview = normalOverview(ruled(files, survivor('lithe', 'allowed'), survivor('alert', 'banned')), catalog);
    expect(overview.survivor_perks!.lithe).toEqual({ baseline: 'banned', banned: true, away: { banned: true } });
    expect(overview.survivor_perks!.bond).toEqual({ banned: ['the_nurse'] });
    expect(overview.survivor_perks).not.toHaveProperty('alert');
    expect(overview.killers).toEqual({ the_oni: { outOfPool: true } });
  });

  it('tells what holds for a killer that is away, for its add-ons, and apart from builds without an opponent', () => {
    const addon = NURSE_ADDON;
    const own = (bans: string) => ({ ...WITHOUT_NURSE, 'killers/the_nurse.yaml': bans });
    const away = normalOverview(compile(own(`survivor:\n  perks:\n    blacklist: [bond]\nkiller:\n  power_addons:\n    blacklist: [${addon}]\n`)), catalog);
    expect(away.survivor_perks!.bond).toEqual({ away: { banned: true } });
    expect(away.killer_power_addons![addon]).toEqual({ away: { banned: true } });
    const general = { 'general.yaml': 'survivor:\n  perks:\n    blacklist: [lithe]\n', 'killers/the_nurse.yaml': 'survivor:\n  perks:\n    whitelist: [lithe]\n' };
    const use = normalOverview(compile(general), catalog).survivor_perks!.lithe!;
    expect(use.baseline).toBe('banned');
  });
});

describe('the changelog of a hotfix', () => {
  it('tells what players notice, without reasons and dormant rulings', () => {
    const before = compile(WITHOUT_ONI);
    const after = ruled(WITHOUT_ONI, survivor('bond', 'banned', undefined, 'Secret'), survivor('lithe', 'banned', 'the_oni', 'Plan'));
    for (const locale of ['en', 'ja']) {
      const text = hotfixChangelog(before, after, locale, catalog);
      expect(text.split('\n')).toHaveLength(1);
      expect(text).not.toMatch(/Secret|Plan|Oni|鬼/);
    }
    expect(hotfixChangelog(before, after, 'en', catalog)).toContain('Bond');
    expect(hotfixChangelog(before, ruled(WITHOUT_ONI, survivor('lithe', 'banned', 'the_oni')), 'en', catalog)).toBe('');
    expect(hotfixChangelog(after, before, 'en', catalog)).toContain('No longer');
  });
});

describe('renamed perks', () => {
  const real = getCatalog();
  const old = 'guardian';
  const apply = { category: 'survivor_perks', slug: 'babysitter', verdict: 'allowed' } as const;

  it('keep their ban on the next edit, and are found under the current name', () => {
    for (const live of [{ bannedSurvivorPerks: [old] }, { rulings: [survivor(old, 'banned')] }] satisfies HotfixOverlay[]) {
      const other = changeHotfix(live, { apply: [{ ...apply, slug: 'bond' }] }, real);
      expect(other.hotfix.rulings).toEqual([survivor('babysitter', 'banned'), survivor('bond', 'allowed')]);
      expect(changeHotfix(live, { apply: [apply] }, real).hotfix.rulings).toEqual([survivor('babysitter', 'allowed')]);
      expect(changeHotfix(live, { withdraw: [{ category: 'survivor_perks', slug: old }] }, real)).toMatchObject({ missing: [] });
      expect(diffHotfix(live, normalizeHotfix(live, real), real)).toEqual([]);
    }
  });
});

describe('editing the rulings', () => {
  const live: HotfixOverlay = {
    rulings: [survivor('bond', 'banned'), survivor('lithe', 'allowed', 'the_nurse', 'Old'), survivor('lithe', 'banned', 'the_oni')],
  };
  const change = (edit: Parameters<typeof changeHotfix>[1], from: HotfixOverlay | null = live) => changeHotfix(from, edit, catalog);

  it('replaces the same target, and withdraws rulings for single killers unless they are kept', () => {
    const apply = { category: 'survivor_perks', slug: 'lithe', verdict: 'banned' } as const;
    expect(change({ apply: [apply] }).hotfix.rulings).toEqual([survivor('bond', 'banned'), survivor('lithe', 'banned')]);
    expect(change({ apply: [{ ...apply, keepKillers: ['the_nurse'] }] }).hotfix.rulings).toEqual([
      survivor('bond', 'banned'),
      survivor('lithe', 'banned'),
      survivor('lithe', 'allowed', 'the_nurse', 'Old'),
    ]);
    expect(change({ apply: [{ ...apply, killers: ['the_nurse', 'the_wraith'] }] }).hotfix.rulings).toEqual([
      survivor('bond', 'banned'),
      survivor('lithe', 'banned', 'the_nurse'),
      survivor('lithe', 'banned', 'the_oni'),
      survivor('lithe', 'banned', 'the_wraith'),
    ]);
  });

  it('withdraws one at a time, back to the next ruling below', () => {
    const both = change({ apply: [{ category: 'survivor_perks', slug: 'lithe', verdict: 'allowed', keepKillers: ['the_oni'] }] }).hotfix;
    const { hotfix, missing } = change({ withdraw: [{ category: 'survivor_perks', slug: 'lithe', killer: 'the_oni' }] }, both);
    expect(missing).toEqual([]);
    expect(perkStatus(compile(BAN_LITHE, { hotfix: both }), 'lithe', 'the_oni')).toBe('banned');
    expect(perkStatus(compile(BAN_LITHE, { hotfix }), 'lithe', 'the_oni')).toBe('allowed');
    const none = change({ withdraw: [{ category: 'survivor_perks', slug: 'lithe' }, { category: 'survivor_perks', slug: 'bond' }] }, hotfix).hotfix;
    expect(isEmptyHotfix(none)).toBe(true);
    expect(perkStatus(compile(BAN_LITHE, { hotfix: none }), 'lithe', 'the_oni')).toBe('banned');
    expect(change({ withdraw: [{ category: 'survivor_perks', slug: 'adrenaline' }] }).missing).toHaveLength(1);
  });

  it('adds, changes and removes reasons without touching the verdict', () => {
    const target = { category: 'survivor_perks', slug: 'bond' } as const;
    const { hotfix } = change({ reasons: [{ ...target, reason: ' Bug ' }] });
    expect(hotfix.rulings![0]).toEqual(survivor('bond', 'banned', undefined, 'Bug'));
    expect(diffHotfix(live, hotfix, catalog)).toEqual([{ change: 'reason', ...hotfix.rulings![0], previous: { verdict: 'banned' } }]);
    expect(change({ reasons: [{ ...target, reason: null }] }, hotfix).hotfix).toEqual(live);
  });

  it('takes over bans of the older form with the same effect', () => {
    const legacy: HotfixOverlay = { bannedSurvivorPerks: ['bond'], disabledKillers: ['the_oni'], reason: 'Bug' };
    const next = normalizeHotfix(legacy, catalog);
    expect(next).toEqual({ rulings: [survivor('bond', 'banned', undefined, 'Bug')], disabledKillers: ['the_oni'], disabledKillerReasons: { the_oni: 'Bug' } });
    expect(diffHotfix(legacy, next, catalog)).toEqual([]);
    const [before, after] = [legacy, next].map((hotfix) => compile({}, { hotfix }));
    for (const killer of [undefined, 'the_nurse']) expect(perkStatus(after!, 'bond', killer)).toBe(perkStatus(before!, 'bond', killer));
    expect(after!.killers.the_oni!.status).toBe('banned');
    expect(reviewPublication(before!, after!, { catalog })).toMatchObject({ withdrawnHotfixBans: [], newlyAllowed: [], newlyProhibited: [] });
    const { hotfix } = change({ restoreKillers: ['the_oni'] }, legacy);
    expect(hotfix.disabledKillers).toBeUndefined();
  });

  it('gives every disabled killer a reason of its own', () => {
    const legacy: HotfixOverlay = { disabledKillers: ['the_oni', 'the_nurse'], reason: 'Bug' };
    expect(hotfixKillerStates(compile({}, { hotfix: legacy }))).toMatchObject([{ killer: 'the_nurse', reason: 'Bug' }, { killer: 'the_oni', reason: 'Bug' }]);
    const added = change({ disableKillers: [{ killer: 'the_wraith' }] }, legacy).hotfix;
    expect(added).toEqual({ disabledKillers: ['the_nurse', 'the_oni', 'the_wraith'], disabledKillerReasons: { the_nurse: 'Bug', the_oni: 'Bug' } });
    const edited = change({ killerReasons: [{ killer: 'the_oni', reason: 'Exploit' }, { killer: 'the_nurse', reason: null }] }, legacy).hotfix;
    expect(diffHotfix(legacy, edited, catalog)).toEqual([
      { change: 'killer_reason', killer: 'the_nurse', previous: { reason: 'Bug' } },
      { change: 'killer_reason', killer: 'the_oni', reason: 'Exploit', previous: { reason: 'Bug' } },
    ]);
    // Without any reason left, the common one does not come back.
    const none = change({ killerReasons: [{ killer: 'the_oni', reason: null }] }, edited).hotfix;
    expect(diffHotfix(edited, none, catalog)).toHaveLength(1);
    expect(hotfixKillerStates(compile({}, { hotfix: none })).some(({ reason }) => reason)).toBe(false);
    const seen = projectPublicRuleset(compile({}, { hotfix: edited }), OPEN, catalog);
    expect(seen.hotfix!.killerBans).toEqual([{ killer: 'the_nurse' }, { killer: 'the_oni', reason: 'Exploit' }]);
    expect(change({ killerReasons: [{ killer: 'the_wraith', reason: 'x' }] }, legacy).missing).toEqual([{ killer: 'the_wraith' }]);
  });

  it('keeps a reason when the same verdict is applied again without one, and drops it only on request', () => {
    const target = { category: 'survivor_perks', slug: 'lithe', verdict: 'allowed', killers: ['the_nurse'] } satisfies HotfixApplication;
    expect(change({ apply: [target] }).hotfix).toEqual(live);
    expect(change({ apply: [{ ...target, reason: 'New' }] }).hotfix.rulings).toContainEqual(survivor('lithe', 'allowed', 'the_nurse', 'New'));
    // The reason of the opposite verdict explains nothing.
    expect(change({ apply: [{ ...target, verdict: 'banned' }] }).hotfix.rulings).toContainEqual(survivor('lithe', 'banned', 'the_nurse'));
    expect(change({ reasons: [{ category: 'survivor_perks', slug: 'lithe', killer: 'the_nurse', reason: null }] }).hotfix.rulings).toContainEqual(
      survivor('lithe', 'allowed', 'the_nurse'),
    );
    const disabled: HotfixOverlay = { disabledKillers: ['the_oni'], disabledKillerReasons: { the_oni: 'Bug' } };
    expect(change({ disableKillers: [{ killer: 'the_oni' }] }, disabled).hotfix).toEqual(disabled);
  });

  it('withdraws the notes alone, or changes only their reason', () => {
    const noted: HotfixOverlay = { ...live, globalNotesOverride: 'Ask an admin', reason: 'Outage' };
    expect(change({ withdrawNotes: true }, noted).hotfix).toEqual(live);
    expect(change({ notesReason: ' Fixed ' }, noted).hotfix).toEqual({ ...noted, reason: 'Fixed' });
    expect(change({ notesReason: null }, noted).hotfix).toEqual({ ...live, globalNotesOverride: 'Ask an admin' });
    expect(diffHotfix(noted, change({ notesReason: 'Fixed' }, noted).hotfix, catalog)).toEqual([{ change: 'notes' }]);
    for (const edit of [{ withdrawNotes: true }, { notesReason: 'x' }] as const) expect(change(edit).missing).toEqual([{ notes: true }]);
    const [before, after] = [noted, change({ withdrawNotes: true }, noted).hotfix].map((hotfix) => compile({ 'general.yaml': 'notes: From the files\n' }, { hotfix }));
    expect(JSON.stringify(projectPublicRuleset(before!, OPEN, catalog))).toContain('Ask an admin');
    expect(JSON.stringify(projectPublicRuleset(after!, OPEN, catalog))).not.toMatch(/Ask an admin|Outage/);
  });

  it('refuses an edit that multiplies into too many rulings', () => {
    const killers = Object.keys(getCatalog().killers);
    const perks = Object.values(getCatalog().perks).filter(({ role }) => role === 'survivor').map(({ slug }) => slug);
    const apply = (count: number) => ({ apply: perks.slice(0, count).map((slug) => ({ category: 'survivor_perks', slug, verdict: 'banned', killers })) });
    expect(hotfixChangeSchema.safeParse(apply(Math.floor(1000 / killers.length))).success).toBe(true);
    expect(hotfixChangeSchema.safeParse(apply(Math.floor(1000 / killers.length) + 1)).success).toBe(false);
  });

  it('puts together what says the same for several killers', () => {
    const rulings = [
      survivor('bond', 'banned'),
      ...['the_nurse', 'the_oni'].map((killer) => survivor('bond', 'banned', killer, 'Bug')),
      survivor('bond', 'banned', 'the_wraith'),
    ];
    expect(groupRulings(rulings).map(({ killers, reason }) => [killers, reason])).toEqual([
      [undefined, undefined],
      [['the_nurse', 'the_oni'], 'Bug'],
      [['the_wraith'], undefined],
    ]);
  });

  it('logs every step', () => {
    const { hotfix } = change({
      withdraw: [{ category: 'survivor_perks', slug: 'bond' }],
      apply: [{ category: 'survivor_perks', slug: 'lithe', verdict: 'banned', killers: ['the_nurse'] }],
      disableKillers: [{ killer: 'the_wraith' }],
    });
    expect(diffHotfix(live, hotfix, catalog)).toMatchObject([
      { change: 'withdrawn', slug: 'bond' },
      { change: 'replaced', slug: 'lithe', killer: 'the_nurse', previous: { verdict: 'allowed', reason: 'Old' } },
      { change: 'killer_disabled', killer: 'the_wraith' },
    ]);
  });
});

describe('what players get to see', () => {
  const addon = NURSE_ADDON;

  it('leaves out an add-on ban of the older form while its killer is away', () => {
    const hotfix: HotfixOverlay = { bannedAddons: [addon], reason: 'Secret exploit' };
    const away = compile(WITHOUT_NURSE, { hotfix });
    for (const seen of [withoutDormantRulings(away, catalog), projectPublicRuleset(away, OPEN, catalog)]) {
      expect(seen.hotfix).toBeUndefined();
      expect(JSON.stringify(seen)).not.toMatch(/Secret exploit|"hotfix"/);
    }
    for (const format of ['plain_text', 'discord_markdown'] as const) expect(exportRulesetText(away, { catalog, format })).not.toContain('Secret exploit');
    expect(hotfixChangelog(compile(WITHOUT_NURSE), away, 'en', catalog)).toBe('');
    // The stored form keeps it, and it applies again with the killer.
    expect(away.hotfix).toEqual(hotfix);
    expect(JSON.stringify(projectPublicRuleset(compile({}, { hotfix }), OPEN, catalog))).toContain('Secret exploit');
  });

  it('keeps the common reason for what is still in force', () => {
    const seen = withoutDormantRulings(compile(WITHOUT_NURSE, { hotfix: { bannedAddons: [addon], bannedSurvivorPerks: ['bond'], reason: 'Bug' } }), catalog);
    expect(seen.hotfix).toEqual({ bannedSurvivorPerks: ['bond'], reason: 'Bug' });
  });

  it('counts more than ten killers in the changelog, and names them all in the rulebook once', () => {
    const killers = Object.keys(catalog.killers).slice(0, 12);
    const after = ruled({}, ...killers.map((killer) => survivor('bond', 'banned', killer, 'Bug')));
    const changelog = hotfixChangelog(compile({}), after, 'en', catalog);
    expect(changelog.split('\n')).toHaveLength(1);
    expect(changelog).toContain('against 12 Killers');
    const lines = exportRulesetText(after, { catalog, format: 'plain_text' }).split('\n').filter((line) => line.includes('Banned for now'));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('against 12 Killers: ');
    for (const killer of killers) expect(lines[0]).toContain(catalog.killers[killer]!.names.en);
  });
});

describe('comparing killers', () => {
  it('explains a local allowance by its ruling and reason, also where the groups are hidden', () => {
    const files = { 'general.yaml': 'survivor:\n  perks:\n    blacklist: [lithe]\n' };
    const source = ruled(files, survivor('lithe', 'allowed', 'the_nurse', 'Trial week'));
    for (const ruleset of [source, projectPublicRuleset(source, { ...OPEN, showGroups: false }, catalog) as unknown as CompiledRuleset]) {
      const { pairs } = compareTargets(ruleset, { kind: 'killer', killerSlug: 'the_oni' }, [{ kind: 'killer', killerSlug: 'the_nurse' }], { catalog });
      const difference = pairs[0]!.entities.find(({ slug }) => slug === 'lithe')!;
      expect(differenceSources(difference)).toMatchObject([{ kind: 'hotfix', reason: 'Trial week' }]);
    }
  });
});

describe('reasons of disabled killers', () => {
  it('have to name a killer that the hotfix disables', () => {
    const check = (disabledKillerReasons: Record<string, string>) => validateHotfix({ disabledKillers: ['the_oni'], disabledKillerReasons }, catalog).map(({ code }) => code);
    expect(check({ the_oni: 'Bug' })).toEqual([]);
    expect(check({ the_onni: 'Bug' })).toEqual(['unknown_slug']);
    expect(check({ the_nurse: 'Bug' })).toEqual(['schema_violation']);
  });
});

it('changes nothing without rulings', () => {
  expect(compile({}, { hotfix: { rulings: [] } }).baseline).toEqual(compile({}).baseline);
});

describe('a killer that came after the locked catalog', () => {
  const since = { catalogSince: '2026.12.2' };
  const [K, A] = ['the_newcomer', 'new_addon'];
  const newer: typeof catalog = {
    ...catalog,
    version: '2026.12.2',
    versions: ['2026.12.1', '2026.12.2'],
    killers: { ...catalog.killers, [K]: { ...catalog.killers.the_oni!, slug: K, names: { en: 'The Newcomer' }, ...since } },
    powerAddons: { ...catalog.powerAddons, [A]: { ...catalog.powerAddons.matchbox!, slug: A, killerSlug: K, names: { en: 'New Add-on' }, ...since } },
  };
  const at = (version: string, files: Record<string, string>, rulings: HotfixRuling[] = []) =>
    compileFiles(workspace({ 'manifest.yaml': `schema_version: 3\nslug: test-league\nname: Test League\ncatalog_version: "${version}"\n`, ...files }), {
      catalog: newer,
      ...(rulings.length > 0 && { hotfix: { rulings } }),
    });
  const addon = (verdict: HotfixRuling['verdict']): HotfixRuling => ({ category: 'killer_power_addons', slug: A, verdict, reason: 'Secret plan' });

  it('is out of the pool, with its add-ons, for whoever prepares a ruling', () => {
    const locked = at('2026.12.1', BAN_LITHE);
    expect(locked.killers).not.toHaveProperty(K);
    const overview = normalOverview(locked, newer);
    expect(overview.killers).toEqual({ [K]: { outOfPool: true, unknown: true } });
    expect(overview.killer_power_addons).toEqual({ [A]: { away: { outOfPool: true } } });
    const updated = normalOverview(at('2026.12.2', BAN_LITHE), newer);
    expect(updated).not.toHaveProperty('killers');
    expect(updated).not.toHaveProperty('killer_power_addons');
  });

  it('makes a ban agree with the files, and an allowance differ, until the catalog is updated', () => {
    for (const verdict of ['banned', 'allowed'] as const) {
      const rulings = [addon(verdict), survivor('lithe', verdict, K), survivor('bond', verdict, K)];
      const asleep = at('2026.12.1', BAN_LITHE, rulings);
      const expected = verdict === 'banned' ? 'matches' : 'differs';
      const states = hotfixStates(asleep, null, newer);
      expect(states, verdict).toHaveLength(3);
      for (const state of states) expect(state, verdict).toMatchObject({ dormant: true, normal: expected });
      expect(reviewPublication(asleep, asleep, { catalog: newer }).hotfixRulings, verdict).toEqual(states);

      const awake = at('2026.12.2', BAN_LITHE, rulings);
      const normal = (slug: string) => hotfixStates(awake, asleep, newer).find((state) => state.slug === slug);
      expect(normal(A), verdict).toMatchObject({ dormant: false, transition: 'resumed', normal: verdict === 'banned' ? 'differs' : 'matches' });
      expect(normal('bond'), verdict).toMatchObject({ dormant: false, transition: 'resumed', normal: verdict === 'banned' ? 'differs' : 'matches' });
      expect(normal('lithe'), verdict).toMatchObject({ dormant: false, transition: 'resumed', normal: expected });
      expect(perkStatus(awake, 'lithe', K)).toBe(verdict);
      expect(perkStatus(awake, 'lithe')).toBe('banned');
      expect(awake.killers[K]!.rules.killer_power_addons[verdict]).toContain(A);
      expect(hotfixStates(asleep, awake, newer).every(({ transition }) => transition === 'dormant')).toBe(true);
    }
  });

  it('stays unseen by players while its rulings sleep', () => {
    const rulings = [addon('allowed'), survivor('lithe', 'allowed', K, 'Secret plan')];
    const asleep = at('2026.12.1', BAN_LITHE, rulings);
    expect(asleep.hotfix).toEqual({ rulings: expect.arrayContaining(rulings) });
    expect(withoutDormantRulings(asleep, newer)).not.toHaveProperty('hotfix');
    const plain = at('2026.12.1', BAN_LITHE);
    expect(projectPublicRuleset(asleep, OPEN, newer)).toEqual(projectPublicRuleset(plain, OPEN, newer));
    expect(hotfixChangelog(plain, asleep, 'en', newer)).toBe('');
    expect(exportRulesetText(asleep, { catalog: newer, format: 'plain_text' })).not.toContain('Secret plan');
    const awake = projectPublicRuleset(at('2026.12.2', BAN_LITHE, rulings), OPEN, newer);
    expect(awake.hotfix!.rulings).toHaveLength(2);
  });
});

describe('a ruling that nobody can meet', () => {
  const slugs = Object.keys(catalog.killers);
  const map = Object.keys(catalog.maps)[0]!;
  const everyone = (verdict: HotfixRuling['verdict']): HotfixRuling => ({ category: 'maps', slug: map, verdict });

  it('neither agrees with the files nor differs from them', () => {
    const locals = slugs.map((killer): HotfixRuling => ({ category: 'maps', slug: map, verdict: 'banned', killer }));
    for (const verdict of ['banned', 'allowed'] as const) {
      expect(hotfixStates(ruled({}, everyone(verdict), ...locals), null, catalog)[0]).toMatchObject({ normal: 'none', dormant: false });
      const [first] = hotfixStates(ruled({}, everyone(verdict), ...locals.slice(1)), null, catalog);
      expect(first).toMatchObject({ normal: verdict === 'banned' ? 'differs' : 'matches' });
    }
  });

  it('is still judged by builds without an opponent', () => {
    const locals = slugs.map((killer) => survivor('lithe', 'banned', killer));
    expect(hotfixStates(ruled(BAN_LITHE, survivor('lithe', 'allowed'), ...locals), null, catalog)[0]).toMatchObject({ normal: 'differs' });
  });
});
