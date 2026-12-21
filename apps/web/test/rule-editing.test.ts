import { describe, expect, it } from 'vitest';
import { compileRuleset } from '@rbd/core';
import { loadSampleLeague } from '../src/lib/demoSandbox.js';
import {
  checkComboBan,
  comboEntries,
  comboStatus,
  poolCutoffEdit,
  poolListEdit,
  previewRuleEdit,
  ruleActions,
} from '../src/lib/ruleEditing.js';

const sample = await loadSampleLeague();
const compile = (files: Record<string, string>) => {
  const result = compileRuleset(files);
  return { ruleset: result.ruleset!, diagnostics: result.diagnostics };
};
const current = compile({ ...sample });
const nurse = current.ruleset.killers.the_nurse!;
const kinds = (category: Parameters<typeof ruleActions>[2], slug: string) =>
  ruleActions(current.ruleset, nurse, category, slug).map((action) => action.kind);

describe('rule editing from a killer view', () => {
  it('offers actions on the restriction each one concerns', () => {
    // Banned by the General rules: lift for the killer or its whole tier.
    expect(kinds('survivor_perks', 'adrenaline')).toEqual(['liftKiller', 'liftTier']);
    // Allowed by a tier exception on the General ban.
    expect(kinds('survivor_perks', 'unbreakable')).toEqual(['removeException', 'banKiller', 'banTier', 'banGeneral']);
    // Banned by the tier (an exception for this killer only) and by the Nurse's own whitelist.
    expect(kinds('killer_perks', 'grim_embrace')).toEqual(['liftKiller', 'unbanHere']);
    // Banned in the killer's own file: withdraw that ban.
    const blight = current.ruleset.killers.the_blight!;
    expect(ruleActions(current.ruleset, blight, 'killer_power_addons', 'blighted_crow').map((a) => a.kind)).toEqual([
      'unbanHere',
    ]);
    // Out of the pool: adopt it with a pool inclusion.
    const early = compile({
      ...sample,
      'pool.yaml': sample['pool.yaml']!.replace('until_chapter: chapter_34', 'until_date: "2019-01-01"'),
    }).ruleset;
    const earlyNurse = early.killers.the_nurse!;
    const newer = earlyNurse.rules.survivor_perks.outOfPool[0]!;
    expect(ruleActions(early, earlyNurse, 'survivor_perks', newer)).toMatchObject([
      { kind: 'include', edit: { type: 'pool', input: { includePerks: [newer] } } },
    ]);
  });

  it('records a lifted General ban as an exception on that ban and previews its consequences', () => {
    const lift = ruleActions(current.ruleset, nurse, 'survivor_perks', 'adrenaline').find((a) => a.kind === 'liftKiller')!;
    expect(lift.edit).toEqual({
      type: 'rule_exception',
      input: {
        scope: { kind: 'general' },
        category: 'survivor_perks',
        restriction: { kind: 'blacklist', slug: 'adrenaline' },
        target: { killer: 'the_nurse' },
        action: 'add',
      },
    });
    const preview = previewRuleEdit({ ...sample }, current, lift.edit, {
      killerSlug: 'the_nurse',
      category: 'survivor_perks',
      slug: 'adrenaline',
    });
    expect(preview.changedFiles).toEqual(['general.yaml']);
    expect(preview.files['general.yaml']).toContain('# Decides endgames on its own');
    expect(preview.after).toMatchObject({ status: 'allowed' });
    expect(preview.remainingBans).toEqual([]);
    expect(preview.review?.newlyAllowed).toMatchObject([
      { slug: 'adrenaline', from: 'banned', to: 'allowed', killers: ['the_nurse'], baseline: false },
    ]);
  });

  it('shows the bans that remain when another scope also prohibits the entity', () => {
    const files = {
      ...sample,
      'tiers/s-tier.yaml': sample['tiers/s-tier.yaml']!.replace(
        '      - grim_embrace\n',
        '      - grim_embrace\n      - hex_no_one_escapes_death\n',
      ),
    };
    const state = compile(files);
    const killer = state.ruleset.killers.the_nurse!;
    const lift = ruleActions(state.ruleset, killer, 'killer_perks', 'hex_no_one_escapes_death').find(
      (action) => action.kind === 'liftKiller' && action.check?.file === 'general.yaml',
    )!;
    const preview = previewRuleEdit(files, state, lift.edit, {
      killerSlug: 'the_nurse',
      category: 'killer_perks',
      slug: 'hex_no_one_escapes_death',
    });
    expect(preview.after).toMatchObject({ status: 'banned', layer: 'tier' });
    expect(preview.remainingBans).toMatchObject([
      { file: 'tiers/s-tier.yaml', kind: 'blacklist' },
      { file: 'killers/the_nurse.yaml', kind: 'whitelist' },
    ]);
    expect(preview.review?.newlyAllowed).toEqual([]);
    expect(preview.newDiagnostics).toMatchObject([{ severity: 'warning', code: 'ineffective_exception' }]);
  });

  it('withdraws an exception from the restriction that holds it', () => {
    const remove = ruleActions(current.ruleset, nurse, 'survivor_perks', 'unbreakable').find(
      (action) => action.kind === 'removeException',
    )!;
    expect(remove.edit).toMatchObject({
      type: 'rule_exception',
      input: { scope: { kind: 'general' }, target: { tier: 's-tier' }, action: 'remove' },
    });
    const preview = previewRuleEdit({ ...sample }, current, remove.edit, {
      killerSlug: 'the_nurse',
      category: 'survivor_perks',
      slug: 'unbreakable',
    });
    expect(preview.remainingBans).toMatchObject([{ file: 'general.yaml', outcome: 'banned' }]);
    expect(preview.review?.newlyProhibited).toMatchObject([
      { slug: 'unbreakable', killers: expect.arrayContaining(['the_nurse', 'the_blight']) },
    ]);
  });
});

describe('combination bans, catalog and pool from the Rule Manager', () => {
  it('lists the combination bans of a matchup and lifts one with an exception on the ban', () => {
    const entries = comboEntries(current.ruleset, nurse);
    const team = entries.find((entry) => entry.kind === 'survivor_team')!;
    expect(team).toMatchObject({ file: 'general.yaml', key: 'hyperfocus+prove_thyself', inForce: true });
    expect(team.actions.map((action) => action.kind)).toEqual(['liftKiller', 'liftTier']);
    expect(team.actions[0]!.edit).toEqual({
      type: 'combo_rule',
      input: {
        scope: { kind: 'general' },
        role: 'survivor',
        teamWide: true,
        combo: ['prove_thyself', 'hyperfocus'],
        action: 'add_exception',
        target: { killer: 'the_nurse' },
      },
    });

    const preview = previewRuleEdit({ ...sample }, current, team.actions[0]!.edit);
    expect(preview.changedFiles).toEqual(['general.yaml']);
    expect(comboStatus(preview.result.ruleset, 'the_nurse', 'survivor_team', team.key)).toEqual({ banned: false, files: [] });
    expect(preview.review?.relaxedCombos).toMatchObject([
      { kind: 'survivor_team', perks: ['hyperfocus', 'prove_thyself'], killers: ['the_nurse'], baseline: false },
    ]);
    expect(preview.review?.acknowledgement.required).toBe(true);
  });

  it('keeps a combination banned while an identical ban remains elsewhere', () => {
    const files = {
      ...sample,
      'tiers/s-tier.yaml': `${sample['tiers/s-tier.yaml']}\nsurvivor:\n  team_combo_perks_ban:\n    - [hyperfocus, prove_thyself]\n`,
    };
    const state = compile(files);
    const killer = state.ruleset.killers.the_nurse!;
    const general = comboEntries(state.ruleset, killer).find((entry) => entry.kind === 'survivor_team' && entry.file === 'general.yaml')!;
    const preview = previewRuleEdit(files, state, general.actions[0]!.edit);
    expect(comboStatus(preview.result.ruleset, 'the_nurse', 'survivor_team', general.key)).toEqual({
      banned: true,
      files: ['tiers/s-tier.yaml'],
    });
    expect(preview.review?.relaxedCombos).toEqual([]);
  });

  it('withdraws a combination exception for the tier it names', () => {
    const trapper = current.ruleset.killers.the_trapper!;
    const exempt = comboEntries(current.ruleset, trapper).find((entry) => entry.exemptBy)!;
    expect(exempt).toMatchObject({ kind: 'killer', inForce: false, exemptBy: { tier: 'c-tier' } });
    expect(exempt.actions).toMatchObject([
      { kind: 'removeException', edit: { type: 'combo_rule', input: { action: 'remove_exception', target: { tier: 'c-tier' } } } },
    ]);
    const preview = previewRuleEdit({ ...sample }, current, exempt.actions[0]!.edit);
    expect(comboStatus(preview.result.ruleset, 'the_trapper', 'killer', exempt.key).banned).toBe(true);
    expect(preview.review?.relaxedCombos).toEqual([]);
  });

  it('edits pool inclusions and removals and locks the catalog without adopting new content', () => {
    const earlyFiles = {
      ...sample,
      'pool.yaml': sample['pool.yaml']!.replace('until_chapter: chapter_34', 'until_date: "2019-01-01"'),
    };
    const early = compile(earlyFiles);
    const newer = early.ruleset.pool.outOfPool.perks.find((slug) => early.ruleset.killers.the_nurse!.rules.survivor_perks.outOfPool.includes(slug))!;
    const include = poolListEdit(early.ruleset, 'include', 'perks', newer, 'add');
    expect(include).toEqual({ type: 'pool', input: { includePerks: [newer] } });
    const preview = previewRuleEdit(earlyFiles, early, include);
    expect(preview.changedFiles).toEqual(['pool.yaml']);
    expect(preview.review?.poolInclusions.added).toEqual([{ category: 'perks', slug: newer }]);
    expect(preview.review?.newlyAllowed).toMatchObject([{ slug: newer, from: 'out_of_pool', to: 'allowed' }]);
    expect(preview.review?.acknowledgement.required).toBe(true);
    const withdrawn = poolListEdit(compile(preview.files).ruleset, 'include', 'perks', newer, 'remove');
    expect(withdrawn).toEqual({ type: 'pool', input: { includePerks: [] } });

    const disable = poolListEdit(current.ruleset, 'disable', 'perks', 'lithe', 'add');
    const removed = previewRuleEdit({ ...sample }, current, disable);
    expect(removed.review?.newlyProhibited.map((entry) => entry.slug)).toContain('lithe');
    expect(removed.review?.newlyAllowed).toEqual([]);

    const lock = previewRuleEdit({ ...sample }, current, { type: 'catalog_version', input: { version: current.ruleset.catalogVersion } });
    expect(lock.changedFiles).toEqual([]);
  });
});

describe('new combination bans and pool cutoffs', () => {
  it('validates a new combination ban: size, side, and duplicates in any perk order', () => {
    const general = { kind: 'general' } as const;
    expect(checkComboBan(current.ruleset, nurse, general, 'survivor', ['bond']).problems).toEqual(['tooFew']);
    expect(checkComboBan(current.ruleset, nurse, general, 'survivor', ['bond', 'bond']).problems).toEqual(['tooFew']);
    const five = ['bond', 'kindred', 'lithe', 'adrenaline', 'resilience'];
    expect(checkComboBan(current.ruleset, nurse, general, 'survivor', five).problems).toEqual(['tooMany']);
    expect(checkComboBan(current.ruleset, nurse, general, 'survivor_team', five).problems).toEqual([]);
    expect(checkComboBan(current.ruleset, nurse, general, 'killer', ['bond', 'eruption']).problems).toEqual(['wrongRole']);
    // general.yaml already bans [prove_thyself, hyperfocus] team-wide; order does not matter.
    expect(checkComboBan(current.ruleset, nurse, general, 'survivor_team', ['hyperfocus', 'prove_thyself']).problems).toEqual(['duplicateInScope']);
    // A tier may repeat a General combination; it changes nothing for the matchup.
    const tier = checkComboBan(current.ruleset, nurse, { kind: 'tier', tierSlug: 's-tier' }, 'survivor_team', ['hyperfocus', 'prove_thyself']);
    expect(tier).toMatchObject({ problems: [], alreadyBannedBy: ['general.yaml'] });
  });

  it('previews a new ban in a killer file, a tier and General with its consequences', () => {
    const killerBan = checkComboBan(current.ruleset, nurse, { kind: 'killer', killerSlug: 'the_nurse' }, 'killer', ['eruption', 'deadlock', 'eruption']);
    expect(killerBan.edit).toEqual({
      type: 'combo_rule',
      input: { scope: { kind: 'killer', killerSlug: 'the_nurse' }, role: 'killer', action: 'add', combo: ['eruption', 'deadlock'] },
    });
    const preview = previewRuleEdit({ ...sample }, current, killerBan.edit);
    expect(preview.changedFiles).toEqual(['killers/the_nurse.yaml']);
    expect(comboStatus(preview.result.ruleset, 'the_nurse', 'killer', killerBan.key)).toEqual({ banned: true, files: ['killers/the_nurse.yaml'] });
    expect(preview.review?.newlyBannedCombos).toMatchObject([{ kind: 'killer', perks: ['deadlock', 'eruption'], killers: ['the_nurse'] }]);
    expect(preview.review?.acknowledgement.required).toBe(false);

    const team = checkComboBan(current.ruleset, nurse, { kind: 'tier', tierSlug: 'a-tier' }, 'survivor_team', ['bond', 'kindred']);
    const tierPreview = previewRuleEdit({ ...sample }, current, team.edit);
    expect(tierPreview.changedFiles).toEqual(['tiers/a-tier.yaml']);
    expect(tierPreview.review?.newlyBannedCombos).toMatchObject([
      { kind: 'survivor_team', killers: expect.arrayContaining(['the_spirit', 'the_hillbilly']), baseline: false },
    ]);

    // A killer without a file gets one, which the demo accepts for catalog killers.
    const huntress = current.ruleset.killers.the_huntress!;
    const created = checkComboBan(current.ruleset, huntress, { kind: 'killer', killerSlug: 'the_huntress' }, 'survivor', ['bond', 'kindred']);
    expect(previewRuleEdit({ ...sample }, current, created.edit).newFiles).toEqual(['killers/the_huntress.yaml']);
  });

  it('sets, changes and clears cutoffs while keeping inclusions, removals and the catalog lock', () => {
    expect(poolCutoffEdit(current.ruleset, { untilChapter: 'chapter_34', untilDate: null }).edit).toBeNull();
    expect(poolCutoffEdit(current.ruleset, { untilChapter: 'chapter_34', untilDate: '2025-02-30' }).problems).toEqual(['invalidDate']);
    expect(poolCutoffEdit(current.ruleset, { untilChapter: 'nope', untilDate: null }).problems).toEqual(['unknownChapter']);

    const both = poolCutoffEdit(current.ruleset, { untilChapter: 'chapter_34', untilDate: '2019-01-01' }).edit!;
    expect(both).toEqual({ type: 'pool', input: { untilDate: '2019-01-01' } });
    const preview = previewRuleEdit({ ...sample }, current, both);
    const pool = preview.files['pool.yaml']!;
    expect(pool).toContain('until_chapter: chapter_34');
    expect(pool).toContain('until_date: 2019-01-01');
    expect(pool).toContain('- the_skull_merchant           # Drone stacking leads to unwatchable matches');
    expect(preview.files['manifest.yaml']).toBe(sample['manifest.yaml']);
    expect(preview.result.ruleset?.pool).toMatchObject({ untilChapter: 'chapter_34', untilDate: '2019-01-01', disabled: { killers: ['the_skull_merchant'] } });
    expect(preview.review?.newlyProhibited.length).toBeGreaterThan(0);
    expect(preview.review?.acknowledgement.required).toBe(false);

    const narrowed = compile(preview.files);
    const cleared = poolCutoffEdit(narrowed.ruleset, { untilChapter: null, untilDate: null }).edit!;
    expect(cleared).toEqual({ type: 'pool', input: { untilChapter: null, untilDate: null } });
    const widened = previewRuleEdit(preview.files, narrowed, cleared);
    expect(widened.files['pool.yaml']).not.toMatch(/until_(chapter|date)/);
    expect(widened.review?.newlyAllowed.length).toBeGreaterThan(0);
    expect(widened.review?.acknowledgement.required).toBe(true);
  });
});
