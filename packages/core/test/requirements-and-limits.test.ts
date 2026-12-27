import { describe, expect, it } from 'vitest';
import {
  analyzeChangeImpact,
  compareTargets,
  compileRuleset,
  composeGroupStack,
  deleteGroup,
  diffCompiledRulesets,
  entryReasons,
  exportRulesetText,
  mutateKillerConstraints,
  mutateReason,
  mutateRequirement,
  mutateTeamConstraints,
  projectPublicRuleset,
  reasonKey,
  reviewPublication,
  validateBuild,
  withoutProvenance,
} from '../src/index.js';
import { catalog, compile, GROUPS, workspace } from './fixture.js';

const emptySurvivor = (
  overrides: Partial<{
    perks: (string | null)[];
    item: string | null;
    addons: (string | null)[];
    offering: string | null;
  }> = {},
) => ({
  perks: overrides.perks ?? [null, null, null, null],
  item: overrides.item ?? null,
  addons: overrides.addons ?? [null, null],
  offering: overrides.offering ?? null,
});

describe('equipment requirements (require)', () => {
  it('supports single-slug and any_of requirements across killer and survivor categories, with exceptions', () => {
    const files = workspace({
      'groups/assignment.yaml': GROUPS,
      'general.yaml': `
team_constraints:
  max_perk_repetition: 2
survivor:
  perks:
    require:
      - slug: borrowed_time # Base anti-tunnel
        count: 2
        except:
          - group: a-tier
      - any_of: [sprint_burst, lithe] # At least 1 exhaustion perk
        count: 1
  items:
    require:
      - flashlight
  item_addons:
    require:
      - battery
  offerings:
    require:
      - any_of: [annotated_blueprint, bloodied_blueprint]
        count: 1
killer:
  perks:
    require:
      - Hex: Ruin
  offerings:
    require:
      - slug: cut_coin
        except:
          - killer: the_trapper
`,
      'killers/the_nurse.yaml': `
killer: the_nurse
power_addons:
  require:
    - plaid_flannel
`,
    });

    const result = compileRuleset(files, { catalog });
    expect(result.ok).toBe(true);
    expect(result.diagnostics).toEqual([]);
    const ruleset = result.ruleset!;

    // Against The Nurse (in s-tier): all requirements apply, including Plaid Flannel
    const nurse = ruleset.killers.the_nurse!;
    expect(nurse.requirements?.survivor_perks).toHaveLength(2);
    expect(nurse.requirements?.survivor_perks?.[0]).toMatchObject({
      slugs: ['borrowed_time'],
      count: 2,
      provenance: { file: 'general.yaml', reason: 'Base anti-tunnel' },
    });
    expect(nurse.requirements?.killer_perks?.[0]).toMatchObject({
      slugs: ['hex_ruin'],
      count: 1,
    });
    expect(nurse.requirements?.killer_power_addons?.[0]).toMatchObject({
      slugs: ['plaid_flannel'],
      count: 1,
    });
    expect(nurse.requirements?.killer_offerings?.[0]).toMatchObject({
      slugs: ['cut_coin'],
      count: 1,
    });

    // Against The Trapper (in a-tier): borrowed_time and cut_coin are exempted
    const trapper = ruleset.killers.the_trapper!;
    expect(trapper.requirements?.survivor_perks?.map((r) => r.slugs)).toEqual([['sprint_burst', 'lithe']]);
    expect(trapper.requirements?.killer_offerings).toBeUndefined();

    // Validate Killer build for The Nurse
    const invalidNurse = validateBuild(
      {
        mode: 'solo_killer',
        killer: { killerSlug: 'the_nurse', perks: ['agitation', null, null, null], addons: [null, null], offering: null },
      },
      ruleset,
      catalog,
    );
    expect(invalidNurse.violations.map((v) => v.code)).toEqual([
      'killer_required_missing',
      'killer_required_missing',
      'killer_required_missing',
    ]);

    const validNurse = validateBuild(
      {
        mode: 'solo_killer',
        killer: {
          killerSlug: 'the_nurse',
          perks: ['hex_ruin', null, null, null],
          addons: ['plaid_flannel', null],
          offering: 'cut_coin',
        },
      },
      ruleset,
      catalog,
    );
    expect(validNurse.violations).toEqual([]);

    // Validate Survivor Squad against The Nurse
    const incompleteSquad = validateBuild(
      {
        mode: 'survivor_squad',
        againstKillerSlug: 'the_nurse',
        survivors: [
          emptySurvivor({ perks: ['borrowed_time', null, null, null] }),
          emptySurvivor(),
          emptySurvivor(),
          emptySurvivor(),
        ],
      },
      ruleset,
      catalog,
    );
    expect(incompleteSquad.violations.map((v) => v.code)).toEqual([
      'survivor_required_missing', // needs 2 borrowed_time, only 1 equipped
      'survivor_required_any_missing', // needs 1 of sprint_burst / lithe
      'survivor_required_missing', // needs 1 flashlight
      'survivor_required_missing', // needs 1 battery
      'survivor_required_any_missing', // needs 1 blueprint offering
    ]);

    const validSquad = validateBuild(
      {
        mode: 'survivor_squad',
        againstKillerSlug: 'the_nurse',
        survivors: [
          emptySurvivor({
            perks: ['borrowed_time', 'sprint_burst', null, null],
            item: 'flashlight',
            addons: ['battery', null],
            offering: 'bloodied_blueprint',
          }),
          emptySurvivor({ perks: ['borrowed_time', null, null, null] }),
          emptySurvivor(),
          emptySurvivor(),
        ],
      },
      ruleset,
      catalog,
    );
    expect(validSquad.violations).toEqual([]);
  });

  it('checks solo_survivor requirements only when unseen teammates cannot satisfy the count', () => {
    const ruleset = compile(
      workspace({
        'general.yaml': `
team_constraints:
  max_survivors: 3
  max_perk_repetition: 4
survivor:
  perks:
    require:
      - slug: borrowed_time
        count: 2
      - slug: kindred
        count: 3
`,
      }),
    );

    // Unseen teammates = 3 - 1 = 2, so count: 2 can be met by teammates, but count: 3 requires EVERYONE (including solo!)
    const missingKindred = validateBuild(
      { mode: 'solo_survivor', againstKillerSlug: 'the_nurse', survivor: emptySurvivor() },
      ruleset,
      catalog,
    );
    expect(missingKindred.violations.map((v) => [v.code, v.entitySlugs])).toEqual([
      ['survivor_required_missing', ['kindred']],
    ]);

    const withKindred = validateBuild(
      {
        mode: 'solo_survivor',
        againstKillerSlug: 'the_nurse',
        survivor: emptySurvivor({ perks: ['kindred', null, null, null] }),
      },
      ruleset,
      catalog,
    );
    expect(withKindred.violations).toEqual([]);

    // The same loadout as a whole team of one has no teammates to rely on.
    const teamOfOne = validateBuild(
      {
        mode: 'survivor_squad',
        againstKillerSlug: 'the_nurse',
        survivors: [emptySurvivor({ perks: ['kindred', null, null, null] })],
      },
      ruleset,
      catalog,
    );
    expect(teamOfOne.violations.map((v) => v.entitySlugs)).toEqual([['borrowed_time'], ['kindred']]);
  });

  it('rejects same-block contradictions and invalid killer requirement counts as errors, and warns on cross-scope unsatisfiable requirements', () => {
    const sameBlockConflict = compileRuleset(
      workspace({
        'general.yaml': `
survivor:
  perks:
    blacklist: [adrenaline]
    require: [adrenaline]
`,
      }),
      { catalog },
    );
    expect(sameBlockConflict.ok).toBe(false);
    expect(sameBlockConflict.diagnostics.map((d) => d.code)).toContain('conflicting_rule');

    const badKillerCount = compileRuleset(
      workspace({
        'general.yaml': `
killer:
  perks:
    require:
      - slug: agitation
        count: 2
`,
      }),
      { catalog },
    );
    expect(badKillerCount.ok).toBe(false);
    expect(badKillerCount.diagnostics.map((d) => d.code)).toContain('schema_violation');

    // Cross-scope / cross-constraint impossibility -> warning unsatisfiable_requirement
    const crossConflict = compileRuleset(
      workspace({
        'general.yaml': `
team_constraints:
  max_perk_repetition: 1
survivor:
  perks:
    blacklist: [dead_hard]
`,
        'killers/the_nurse.yaml': `
killer: the_nurse
survivor:
  perks:
    require:
      - dead_hard
      - slug: borrowed_time
        count: 2
`,
      }),
      { catalog },
    );
    expect(crossConflict.ok).toBe(true);
    const warnings = crossConflict.diagnostics.filter((d) => d.code === 'unsatisfiable_requirement');
    expect(warnings).toHaveLength(2);
    expect(warnings.map((w) => w.affected?.entities)).toEqual([['dead_hard'], ['borrowed_time']]);
  });
});

describe('duplicate requirement entries within a single block', () => {
  it('rejects the same candidate set listed twice regardless of order, count, or exceptions', () => {
    const dupSingle = compileRuleset(
      workspace({
        'general.yaml': `
survivor:
  perks:
    require:
      - borrowed_time
      - slug: borrowed_time
        count: 2
`,
      }),
      { catalog },
    );
    expect(dupSingle.ok).toBe(false);
    expect(dupSingle.diagnostics.map((d) => d.code)).toContain('duplicate_definition');

    const dupAnyOf = compileRuleset(
      workspace({
        'groups/assignment.yaml': GROUPS,
        'general.yaml': `
survivor:
  perks:
    require:
      - any_of: [sprint_burst, lithe]
      - any_of: [lithe, sprint_burst] # Same set, different order + an exception
        except:
          - group: a-tier
`,
      }),
      { catalog },
    );
    expect(dupAnyOf.ok).toBe(false);
    expect(dupAnyOf.diagnostics.filter((d) => d.code === 'duplicate_definition')).toHaveLength(1);
  });

  it('still merges an identical candidate set across different scopes, taking the higher count', () => {
    const result = compileRuleset(
      workspace({
        'groups/assignment.yaml': GROUPS,
        'general.yaml': `
survivor:
  perks:
    require:
      - borrowed_time
`,
        'groups/s-tier.yaml': `
group: s-tier
survivor:
  perks:
    require:
      - slug: borrowed_time
        count: 2
`,
      }),
      { catalog },
    );
    expect(result.ok).toBe(true);
    expect(result.diagnostics).toEqual([]);
    const ruleset = result.ruleset!;
    // s-tier (The Nurse) takes the stricter count: 2; the ungrouped Wraith keeps the general count: 1.
    expect(ruleset.killers.the_nurse!.requirements?.survivor_perks?.[0]).toMatchObject({
      slugs: ['borrowed_time'],
      count: 2,
    });
    expect(ruleset.killers.the_wraith!.requirements?.survivor_perks?.[0]).toMatchObject({
      slugs: ['borrowed_time'],
      count: 1,
    });
  });
});

describe('unmet requirement slot targeting', () => {
  it('points at an open slot, or the character when none is open or the holder is occupied', () => {
    const killerRuleset = compile(
      workspace({
        'general.yaml': `
killer:
  perks:
    require:
      - hex_ruin
`,
      }),
    );

    // An open perk slot can still take the required perk -> highlight it.
    const openKiller = validateBuild(
      {
        mode: 'solo_killer',
        killer: { killerSlug: 'the_nurse', perks: ['agitation', null, null, null], addons: [null, null], offering: null },
      },
      killerRuleset,
      catalog,
    );
    expect(openKiller.violations.find((v) => v.code === 'killer_required_missing')?.slotRef).toEqual({
      role: 'killer',
      slotType: 'perk',
      slotIndex: 1,
    });

    // Every perk slot is taken by unrelated perks -> the character, not a misleading occupied slot.
    const fullKiller = validateBuild(
      {
        mode: 'solo_killer',
        killer: {
          killerSlug: 'the_nurse',
          perks: ['agitation', 'enduring', 'brutal_strength', 'shadowborn'],
          addons: [null, null],
          offering: null,
        },
      },
      killerRuleset,
      catalog,
    );
    expect(fullKiller.violations.find((v) => v.code === 'killer_required_missing')?.slotRef).toEqual({
      role: 'killer',
      slotType: 'character',
    });
  });

  it('targets an occupied item slot at the character, and an empty one at the item slot', () => {
    const itemRuleset = compile(
      workspace({
        'general.yaml': `
survivor:
  items:
    require:
      - flashlight
`,
      }),
    );
    const occupied = validateBuild(
      {
        mode: 'survivor_squad',
        againstKillerSlug: 'the_nurse',
        survivors: [emptySurvivor({ item: 'skeleton_key' }), emptySurvivor({ item: 'skeleton_key' })],
      },
      itemRuleset,
      catalog,
    );
    const occupiedMiss = occupied.violations.find((v) => v.code === 'survivor_required_missing');
    expect(occupiedMiss?.slotRef).toEqual({ role: 'survivor', survivorIndex: 0, slotType: 'character' });

    const empty = validateBuild(
      {
        mode: 'survivor_squad',
        againstKillerSlug: 'the_nurse',
        survivors: [emptySurvivor(), emptySurvivor()],
      },
      itemRuleset,
      catalog,
    );
    expect(empty.violations.find((v) => v.code === 'survivor_required_missing')?.slotRef).toEqual({
      role: 'survivor',
      survivorIndex: 0,
      slotType: 'item',
    });
  });

  it('highlights only the shortfall of missing survivors, and the character when the team is merely too small', () => {
    const ruleset = compile(
      workspace({
        'general.yaml': `
team_constraints:
  max_survivors: 4
  max_perk_repetition: 4
survivor:
  perks:
    require:
      - slug: borrowed_time
        count: 2
`,
      }),
    );

    // One survivor equips it; the team is short by exactly one, so only one open slot is flagged.
    const shortByOne = validateBuild(
      {
        mode: 'survivor_squad',
        againstKillerSlug: 'the_nurse',
        survivors: [
          emptySurvivor({ perks: ['borrowed_time', null, null, null] }),
          emptySurvivor(),
          emptySurvivor(),
          emptySurvivor(),
        ],
      },
      ruleset,
      catalog,
    );
    const missing = shortByOne.violations.find((v) => v.code === 'survivor_required_missing');
    expect(missing?.relatedSlotRefs).toHaveLength(1);
    expect(missing?.slotRef).toEqual({ role: 'survivor', survivorIndex: 1, slotType: 'perk', slotIndex: 0 });

    // Everyone present already equips it; the shortfall is purely a matter of team size (needs 3,
    // only 2 fielded), so no equipment slot is blamed.
    const needsThree = compile(
      workspace({
        'general.yaml': `
team_constraints:
  max_survivors: 4
  max_perk_repetition: 4
survivor:
  perks:
    require:
      - slug: borrowed_time
        count: 3
`,
      }),
    );
    const tooFew = validateBuild(
      {
        mode: 'survivor_squad',
        againstKillerSlug: 'the_nurse',
        survivors: [
          emptySurvivor({ perks: ['borrowed_time', null, null, null] }),
          emptySurvivor({ perks: ['borrowed_time', null, null, null] }),
        ],
      },
      needsThree,
      catalog,
    );
    const headcount = tooFew.violations.find((v) => v.code === 'survivor_required_missing');
    expect(headcount?.slotRef).toEqual({ role: 'survivor', survivorIndex: 0, slotType: 'character' });
    expect(headcount?.relatedSlotRefs).toEqual([{ role: 'survivor', survivorIndex: 0, slotType: 'character' }]);
  });

  it('falls back to the character when the slot limit leaves no room (cap 0, per-survivor cap met, or team cap met)', () => {
    // A killer perk cap of 0 means no perk can ever be added, so blame the character rather than a
    // non-existent open slot. (Guards against Math.max(1, maxSlots) treating slot 0 as usable.)
    const noKillerPerks = compile(
      workspace({
        'general.yaml': `
killer:
  max_perks: 0
  perks:
    require:
      - hex_ruin
`,
      }),
    );
    const killer = validateBuild(
      {
        mode: 'solo_killer',
        killer: { killerSlug: 'the_nurse', perks: [null, null, null, null], addons: [null, null], offering: null },
      },
      noKillerPerks,
      catalog,
    );
    expect(killer.violations.find((v) => v.code === 'killer_required_missing')?.slotRef).toEqual({
      role: 'killer',
      slotType: 'character',
    });

    // A per-survivor cap of 1 already met by a perk in a later slot: the earlier empty slot is a
    // mirage, since a second perk would exceed the cap, so blame the character.
    const onePerkEach = compile(
      workspace({
        'general.yaml': `
team_constraints:
  max_survivors: 1
  max_perks_per_survivor: 1
survivor:
  perks:
    require:
      - borrowed_time
`,
      }),
    );
    const atPerSurvivorCap = validateBuild(
      {
        mode: 'survivor_squad',
        againstKillerSlug: 'the_nurse',
        survivors: [emptySurvivor({ perks: [null, 'lithe', null, null] })],
      },
      onePerkEach,
      catalog,
    );
    expect(atPerSurvivorCap.violations.find((v) => v.code === 'survivor_required_missing')?.slotRef).toEqual({
      role: 'survivor',
      survivorIndex: 0,
      slotType: 'character',
    });

    // The team-total perk cap is already met: every survivor still shows empty slots, but none can
    // take another perk, so blame the character rather than a mirage open slot.
    const teamCap = compile(
      workspace({
        'general.yaml': `
team_constraints:
  max_survivors: 2
  max_total_perks: 2
  max_perks_per_survivor: 4
survivor:
  perks:
    require:
      - borrowed_time
`,
      }),
    );
    const atTeamCap = validateBuild(
      {
        mode: 'survivor_squad',
        againstKillerSlug: 'the_nurse',
        survivors: [emptySurvivor({ perks: ['lithe', 'bond', null, null] }), emptySurvivor()],
      },
      teamCap,
      catalog,
    );
    expect(atTeamCap.violations.find((v) => v.code === 'survivor_required_missing')?.slotRef).toEqual({
      role: 'survivor',
      survivorIndex: 0,
      slotType: 'character',
    });

    // Sanity: with room still left under the team cap, a genuine open slot is highlighted — the fix
    // does not over-correct into always blaming the character.
    const roomLeft = validateBuild(
      {
        mode: 'survivor_squad',
        againstKillerSlug: 'the_nurse',
        survivors: [emptySurvivor({ perks: ['lithe', null, null, null] }), emptySurvivor()],
      },
      teamCap,
      catalog,
    );
    expect(roomLeft.violations.find((v) => v.code === 'survivor_required_missing')?.slotRef).toMatchObject({
      slotType: 'perk',
    });
  });
});

describe('per-perk repetition exceptions across scopes', () => {
  it('relaxes general max_perk_repetition for targeted killers and groups without loosening others', () => {
    const files = workspace({
      'groups/assignment.yaml': GROUPS,
      'general.yaml': `
team_constraints:
  max_perk_repetition: 1
  perk_repetition_overrides:
    borrowed_time: 2
    unbreakable:
      except:
        - group: s-tier
          limit: 2
        - killer: the_trapper # Defaults to 4 (unrestricted)
    deliverance:
      limit: 2
      except:
        - killer: the_nurse
          limit: 3
`,
    });

    const result = compileRuleset(files, { catalog });
    expect(result.ok).toBe(true);
    expect(result.diagnostics).toEqual([]);
    const ruleset = result.ruleset!;

    // Baseline / ungrouped killer (the_wraith): max 1, borrowed_time 2, deliverance 2, unbreakable 1 (omitted from overrides)
    expect(ruleset.killers.the_wraith!.teamConstraints.perkRepetitionOverrides).toEqual({
      borrowed_time: 2,
      deliverance: 2,
    });

    // The Nurse (s-tier): unbreakable -> 2, deliverance -> 3
    expect(ruleset.killers.the_nurse!.teamConstraints.perkRepetitionOverrides).toEqual({
      borrowed_time: 2,
      deliverance: 3,
      unbreakable: 2,
    });

    // The Trapper (a-tier): unbreakable -> 4 (unrestricted)
    expect(ruleset.killers.the_trapper!.teamConstraints.perkRepetitionOverrides).toEqual({
      borrowed_time: 2,
      deliverance: 2,
      unbreakable: 4,
    });

    // Build check: 3 Unbreakables against Trapper passes, against Nurse fails
    const threeUnbreakable = [0, 1, 2, 3].map((i) =>
      emptySurvivor({ perks: [i < 3 ? 'unbreakable' : null, null, null, null] }),
    );
    expect(
      validateBuild({ mode: 'survivor_squad', againstKillerSlug: 'the_trapper', survivors: threeUnbreakable }, ruleset, catalog)
        .isValid,
    ).toBe(true);
    expect(
      validateBuild({ mode: 'survivor_squad', againstKillerSlug: 'the_nurse', survivors: threeUnbreakable }, ruleset, catalog)
        .violations.map((v) => v.code),
    ).toEqual(['perk_repetition_exceeded']);

    // Public projection with showGroups: false strips group targets from general rules while keeping per-killer caps
    const projected = projectPublicRuleset(ruleset, { showGroups: false, showGeneralRules: true });
    expect(projected.general?.teamConstraints?.perkRepetitionExceptions).toEqual([
      { slug: 'unbreakable', killer: 'the_trapper', limit: 4 },
      { slug: 'deliverance', killer: 'the_nurse', limit: 3 },
    ]);
    expect(projected.killers.the_nurse!.teamConstraints.perkRepetitionOverrides.unbreakable).toBe(2);

    // Deleting s-tier withdraws the group exception cleanly
    const afterDelete = deleteGroup(files, 's-tier');
    const recompiled = compile(afterDelete);
    expect(recompiled.killers.the_nurse!.teamConstraints.perkRepetitionOverrides.unbreakable).toBeUndefined();
  });

  it('reports ineffective_exception when another scope still caps repetition, and rejects targets in killer files', () => {
    const ineffective = compileRuleset(
      workspace({
        'groups/assignment.yaml': GROUPS,
        'general.yaml': `
team_constraints:
  max_perk_repetition: 1
  perk_repetition_overrides:
    unbreakable:
      except:
        - group: s-tier
          limit: 3
`,
        'groups/s-tier.yaml': `
group: s-tier
team_constraints:
  max_perk_repetition: 1
`,
      }),
      { catalog },
    );
    expect(ineffective.ok).toBe(true);
    expect(ineffective.diagnostics.map((d) => d.code)).toContain('ineffective_exception');
    expect(ineffective.ruleset!.killers.the_nurse!.teamConstraints.perkRepetitionOverrides).toEqual({});

    const killerTarget = compileRuleset(
      workspace({
        'killers/the_nurse.yaml': `
killer: the_nurse
team_constraints:
  max_perk_repetition: 1
  perk_repetition_overrides:
    unbreakable:
      except:
        - killer: the_nurse
          limit: 2
`,
      }),
      { catalog },
    );
    expect(killerTarget.ok).toBe(false);
    expect(killerTarget.diagnostics.map((d) => d.code)).toContain('invalid_exception');
  });
});

describe('team size, total team perks, per-survivor perks, and killer slot limits', () => {
  it('tightens across scopes, reports overruled limits, and validates builds accurately', () => {
    const files = workspace({
      'groups/assignment.yaml': GROUPS,
      'general.yaml': `
team_constraints:
  max_survivors: 3
  max_total_perks: 7
  max_perks_per_survivor: 3
killer:
  max_perks: 3
  max_power_addons: 1
`,
      'groups/s-tier.yaml': `
group: s-tier
killer:
  max_perks: 2
  max_power_addons: 0
`,
      'killers/the_trapper.yaml': `
killer: the_trapper
team_constraints:
  max_survivors: 4 # Overruled by general (3)
killer_max_perks: 4 # Overruled by general (3)
`,
    });

    const result = compileRuleset(files, { catalog });
    expect(result.ok).toBe(true);
    expect(result.diagnostics.filter((d) => d.code === 'overruled_team_limit')).toHaveLength(2);
    const ruleset = result.ruleset!;

    expect(ruleset.killers.the_nurse!.teamConstraints).toMatchObject({
      maxSurvivors: 3,
      maxTotalPerks: 7,
      maxPerksPerSurvivor: 3,
    });
    expect(ruleset.killers.the_nurse!.killerConstraints).toMatchObject({
      maxPerks: 2,
      maxPowerAddons: 0,
    });
    expect(ruleset.killers.the_trapper!.teamConstraints.maxSurvivors).toBe(3);
    expect(ruleset.killers.the_trapper!.killerConstraints.maxPerks).toBe(3);

    // Killer validation for The Nurse (max 2 perks, 0 power add-ons)
    const badKiller = validateBuild(
      {
        mode: 'solo_killer',
        killer: {
          killerSlug: 'the_nurse',
          perks: ['agitation', 'enduring', 'brutal_strength', null],
          addons: ['plaid_flannel', null],
        },
      },
      ruleset,
      catalog,
    );
    expect(badKiller.violations.map((v) => v.code)).toEqual(['too_many_perks', 'too_many_addons']);
    expect(badKiller.violations[0]!.provenance?.file).toBe('groups/s-tier.yaml');
    expect(badKiller.violations[1]!.provenance?.file).toBe('groups/s-tier.yaml');

    // Survivor squad validation: 4 survivors -> too_many_survivors; 4 perks on survivor 0 -> too_many_perks; 8 total -> team_perk_cap_exceeded
    const badSquad = validateBuild(
      {
        mode: 'survivor_squad',
        againstKillerSlug: 'the_nurse',
        survivors: [
          emptySurvivor({ perks: ['bond', 'kindred', 'lithe', 'alert'] }),
          emptySurvivor({ perks: ['sprint_burst', 'unbreakable', 'deliverance', null] }),
          emptySurvivor({ perks: ['borrowed_time', null, null, null] }),
          emptySurvivor(),
        ],
      },
      ruleset,
      catalog,
    );
    expect(badSquad.violations.map((v) => v.code)).toEqual([
      'too_many_survivors',
      'too_many_perks',
      'team_perk_cap_exceeded',
    ]);

    // Valid 3-survivor squad with 3 + 3 + 1 = 7 perks (including a 0-perk survivor if 3 + 3 + 0)
    const goodSquad = validateBuild(
      {
        mode: 'survivor_squad',
        againstKillerSlug: 'the_nurse',
        survivors: [
          emptySurvivor({ perks: ['bond', 'kindred', 'lithe', null] }),
          emptySurvivor({ perks: ['sprint_burst', 'unbreakable', 'deliverance', null] }),
          emptySurvivor(),
        ],
      },
      ruleset,
      catalog,
    );
    expect(goodSquad.violations).toEqual([]);
  });

  it('rejects duplicate killer shorthand and nested block even when set to 0', () => {
    const res = compileRuleset(
      workspace({
        'killers/the_nurse.yaml': `
killer:
  slug: the_nurse
  max_perks: 0
killer_max_perks: 0
`,
      }),
      { catalog },
    );
    expect(res.ok).toBe(false);
    expect(res.diagnostics.map((d) => d.code)).toContain('duplicate_definition');
  });
});

describe('mutations, reasons, diff, review, change impact, and exporter', () => {
  it('mutates requirements, team limits, killer limits, and reasons while tracking diffs and publication review', () => {
    let files = workspace({ 'groups/assignment.yaml': GROUPS });
    const baseRuleset = compile(files);

    files = mutateTeamConstraints(
      files,
      {
        scope: { kind: 'general' },
        patch: {
          maxSurvivors: 3,
          maxPerksPerSurvivor: 3,
          maxTotalPerks: 8,
          maxPerkRepetition: 1,
          perkRepetitionExceptions: [
            { slug: 'Decisive Strike', action: 'add', target: { killer: 'the_nurse' }, limit: 2 },
          ],
        },
      },
      catalog,
    );
    files = mutateKillerConstraints(
      files,
      { scope: { kind: 'general' }, patch: { maxPerks: 3, maxPowerAddons: 1 } },
      catalog,
    );
    files = mutateRequirement(
      files,
      {
        scope: { kind: 'general' },
        category: 'survivor_offerings',
        action: 'set',
        slugs: ['annotated_blueprint', 'bloodied_blueprint'],
        count: 1,
      },
      catalog,
    );
    files = mutateRequirement(
      files,
      {
        scope: { kind: 'general' },
        category: 'survivor_offerings',
        action: 'add_exception',
        slugs: ['bloodied_blueprint', 'annotated_blueprint'],
        target: { group: 'a-tier' },
      },
      catalog,
    );
    files = mutateReason(
      files,
      {
        scope: { kind: 'general' },
        entry: { kind: 'require', category: 'survivor_offerings', slugs: ['annotated_blueprint', 'bloodied_blueprint'] },
        reason: 'Map selection rule',
      },
      catalog,
    );
    files = mutateReason(
      files,
      {
        scope: { kind: 'general' },
        entry: { kind: 'killer_constraint', key: 'killer.max_perks' },
        reason: 'Three-perk tournament',
      },
      catalog,
    );

    const reasons = entryReasons(files, catalog);
    expect(
      reasons.get(
        reasonKey(
          { kind: 'general' },
          { kind: 'require', category: 'survivor_offerings', slugs: ['bloodied_blueprint', 'annotated_blueprint'] },
        ),
      ),
    ).toBe('Map selection rule');
    expect(reasons.get(reasonKey({ kind: 'general' }, { kind: 'killer_constraint', key: 'killer.max_perks' }))).toBe(
      'Three-perk tournament',
    );

    const tightRuleset = compile(files);
    const diff = diffCompiledRulesets(baseRuleset, tightRuleset, catalog);
    expect(diff.hasChanges).toBe(true);
    expect(diff.general.requirements?.survivor_offerings?.added).toEqual([
      { slugs: ['annotated_blueprint', 'bloodied_blueprint'], count: 1 },
    ]);
    expect(diff.general.constraints.map((c) => c.key)).toEqual([
      'killer.max_perks',
      'killer.max_power_addons',
      'max_perk_repetition',
      'max_perks_per_survivor',
      'max_survivors',
      'max_total_perks',
    ]);

    // Now loosen limits and lift the requirement -> publication review must require acknowledgement!
    let loosenedFiles = mutateKillerConstraints(
      files,
      { scope: { kind: 'general' }, patch: { maxPerks: 4, maxPowerAddons: null } },
      catalog,
    );
    loosenedFiles = mutateTeamConstraints(
      loosenedFiles,
      { scope: { kind: 'general' }, patch: { maxSurvivors: null, maxTotalPerks: 10 } },
      catalog,
    );
    loosenedFiles = mutateRequirement(
      loosenedFiles,
      {
        scope: { kind: 'general' },
        category: 'survivor_offerings',
        action: 'remove',
        slugs: ['annotated_blueprint', 'bloodied_blueprint'],
      },
      catalog,
    );
    const loosenedRuleset = compile(loosenedFiles);

    const review = reviewPublication(tightRuleset, loosenedRuleset, { catalog });
    expect(review.acknowledgement.required).toBe(true);
    expect(review.relaxedLimits.map((l) => [l.limit, l.from, l.to])).toEqual([
      ['max_survivors', 3, 4],
      ['max_total_perks', 8, 10],
      ['killer_max_perks', 3, 4],
      ['killer_max_power_addons', 1, 2],
    ]);
    expect(review.relaxedRequirements).toMatchObject([
      {
        category: 'survivor_offerings',
        slugs: ['annotated_blueprint', 'bloodied_blueprint'],
        from: 1,
        to: null,
      },
    ]);

    // Change impact, group stack, compareTargets, withoutProvenance, and rulebook exporter
    const impact = analyzeChangeImpact(tightRuleset, loosenedRuleset, { catalog });
    expect(impact.some((c) => c.rule.kind === 'require' && c.change === 'removed')).toBe(true);
    expect(composeGroupStack(tightRuleset, ['s-tier'], catalog).killerConstraints.maxPerks).toBe(3);
    const cmp = compareTargets(
      tightRuleset,
      { kind: 'killer', killerSlug: 'the_wraith' },
      [{ kind: 'killer', killerSlug: 'the_nurse' }],
      { catalog },
    );
    expect(cmp.pairs[0]!.limits).toContainEqual(
      expect.objectContaining({ limit: 'perk_repetition', key: 'decisive_strike' }),
    );
    expect(withoutProvenance(tightRuleset).baseline.killerConstraints.provenance).toBeUndefined();

    const enText = exportRulesetText(tightRuleset, { locale: 'en', catalog });
    const jaText = exportRulesetText(tightRuleset, { locale: 'ja', catalog });
    expect(enText).toContain('**Max Survivors per team:** 3');
    expect(enText).toContain('**Max Killer perks:** 3');
    expect(enText).toContain('**Required Survivor offerings:** Annotated Blueprint / Bloodied Blueprint ×1');
    expect(enText).toContain('**Waived required Survivor offerings:** Annotated Blueprint / Bloodied Blueprint ×1');
    expect(jaText).toContain('**サバイバーチームの最大人数：**3');
    expect(jaText).toContain('**キラーの最大パーク数：**3');
    expect(jaText).toContain('**必須サバイバーオファリング：**');
  });
});
