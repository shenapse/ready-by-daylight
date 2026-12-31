import { type GameCatalog, getCatalog } from '@rbd/catalog';
import {
  UNRESTRICTED_KILLER_ADDONS,
  UNRESTRICTED_KILLER_PERKS,
  UNRESTRICTED_PERKS_PER_SURVIVOR,
  UNRESTRICTED_SURVIVORS,
  UNRESTRICTED_TOTAL_SURVIVOR_PERKS,
} from './compiler.js';
import { composeGroupStack } from './group-stack.js';
import { COMBO_KINDS } from './scope.js';
import {
  type AnyRuleset,
  type CompiledRuleset,
  type EffectiveRequirement,
  type EffectiveRules,
  type EffectiveScope,
  type GroupEffect,
  type LimitChange,
  RULE_CATEGORIES,
  type ScopeDelta,
} from './types.js';
import { comboKey, lookup, statusIndex } from './util.js';

/*
 * What one group amounts to for participants: the General rules, the group and the hotfix together,
 * and how that differs from the General rules alone.
 */

/** What `after` prohibits, allows and limits other than `before`. Entities only one of them knows do not count. */
export function scopeDelta(before: EffectiveScope, after: EffectiveScope): ScopeDelta {
  const delta: ScopeDelta = { rules: {}, requirements: {}, combos: {}, limits: limitChanges(before, after) };
  for (const category of RULE_CATEGORIES) {
    const was = statusIndex(before.rules[category]);
    const banned = after.rules[category].banned.filter((slug) => was.get(slug) === 'allowed');
    const allowed = after.rules[category].allowed.filter((slug) => was.get(slug) === 'banned');
    if (banned.length + allowed.length > 0) delta.rules[category] = { banned, allowed };

    const [old, now] = [before, after].map(
      (scope) => new Map((scope.requirements?.[category] ?? []).map((entry) => [comboKey(entry.slugs), entry])),
    ) as [Map<string, EffectiveRequirement>, Map<string, EffectiveRequirement>];
    const requirements = [...new Map([...old, ...now])].flatMap(([key, { slugs }]) => {
      const counts = { before: old.get(key)?.count ?? 0, after: now.get(key)?.count ?? 0 };
      return counts.before === counts.after ? [] : [{ slugs, ...counts }];
    });
    if (requirements.length > 0) delta.requirements[category] = requirements;
  }
  for (const kind of COMBO_KINDS) {
    const missingFrom = (other: EffectiveScope, scope: EffectiveScope) => {
      const known = new Set(other[kind].map(({ perks }) => comboKey(perks)));
      return scope[kind].filter(({ perks }) => !known.has(comboKey(perks))).map(({ perks }) => perks);
    };
    const added = missingFrom(before, after);
    const lifted = missingFrom(after, before);
    if (added.length + lifted.length > 0) delta.combos[kind] = { added, lifted };
  }
  return delta;
}

function limitChanges(before: EffectiveScope, after: EffectiveScope): LimitChange[] {
  const changes: LimitChange[] = [];
  const compare = (key: string, was: number | null, now: number | null) => {
    if (was !== now) changes.push({ key, before: was, after: now });
  };
  const [was, now] = [before.teamConstraints, after.teamConstraints];
  const [killerWas, killerNow] = [before.killerConstraints, after.killerConstraints];
  compare('max_survivors', was.maxSurvivors ?? UNRESTRICTED_SURVIVORS, now.maxSurvivors ?? UNRESTRICTED_SURVIVORS);
  compare(
    'max_perks_per_survivor',
    was.maxPerksPerSurvivor ?? UNRESTRICTED_PERKS_PER_SURVIVOR,
    now.maxPerksPerSurvivor ?? UNRESTRICTED_PERKS_PER_SURVIVOR,
  );
  compare('max_total_perks', was.maxTotalPerks ?? UNRESTRICTED_TOTAL_SURVIVOR_PERKS, now.maxTotalPerks ?? UNRESTRICTED_TOTAL_SURVIVOR_PERKS);
  compare('max_perk_repetition', was.maxPerkRepetition, now.maxPerkRepetition);
  const repetitionChanged = was.maxPerkRepetition !== now.maxPerkRepetition;
  for (const perk of new Set([...Object.keys(was.perkRepetitionOverrides), ...Object.keys(now.perkRepetitionOverrides)])) {
    const own = lookup(now.perkRepetitionOverrides, perk);
    // It merely follows the limit for every perk, whose change is already listed.
    if (own === undefined && repetitionChanged) continue;
    compare(`perk_repetition_overrides.${perk}`, lookup(was.perkRepetitionOverrides, perk) ?? was.maxPerkRepetition, own ?? now.maxPerkRepetition);
  }
  const [capsWas, capsNow] = [was.itemTypeCaps, now.itemTypeCaps] as Record<string, number>[];
  for (const type of new Set([...Object.keys(capsWas!), ...Object.keys(capsNow!)])) {
    compare(`item_type_caps.${type}`, lookup(capsWas, type) ?? null, lookup(capsNow, type) ?? null);
  }
  compare('killer.max_perks', killerWas?.maxPerks ?? UNRESTRICTED_KILLER_PERKS, killerNow?.maxPerks ?? UNRESTRICTED_KILLER_PERKS);
  compare(
    'killer.max_power_addons',
    killerWas?.maxPowerAddons ?? UNRESTRICTED_KILLER_ADDONS,
    killerNow?.maxPowerAddons ?? UNRESTRICTED_KILLER_ADDONS,
  );
  return changes;
}

export const isEmptyDelta = ({ rules, requirements, combos, limits }: ScopeDelta): boolean =>
  limits.length === 0 && [rules, requirements, combos].every((part) => Object.keys(part).length === 0);

/**
 * The effect of one group. Without provenance, which may name layers and quote comments that are not
 * public. Exceptions for single killers do not apply here: this is no killer in particular.
 */
export function composeGroupEffect(ruleset: CompiledRuleset, groupSlug: string, catalog: GameCatalog = getCatalog()): GroupEffect {
  const members = ruleset.groups.find(({ slug }) => slug === groupSlug)?.killerSlugs ?? [];
  // Power add-ons of killers outside the group are nothing it could rule on.
  const powerAddons = new Set(
    members.flatMap((killer) => {
      const rules = lookup(ruleset.killers, killer)?.rules.killer_power_addons;
      return rules ? [...rules.allowed, ...rules.banned, ...rules.outOfPool] : [];
    }),
  );
  const view = (groupSlugs: string[]): EffectiveScope => {
    const { maps: _, rules, ...scope } = composeGroupStack(ruleset, groupSlugs, catalog);
    const plain = ({ allowed, banned, outOfPool }: EffectiveRules): EffectiveRules => ({ allowed, banned, outOfPool });
    const own = (slugs: string[]) => slugs.filter((slug) => powerAddons.has(slug));
    const addons = rules.killer_power_addons;
    const { provenance: _team, ...teamConstraints } = scope.teamConstraints;
    const { provenance: _killer, ...killerConstraints } = scope.killerConstraints;
    const combos = (kind: (typeof COMBO_KINDS)[number]) => scope[kind].map(({ perks }) => ({ perks }));
    return {
      rules: {
        ...(Object.fromEntries(RULE_CATEGORIES.map((category) => [category, plain(rules[category])])) as EffectiveScope['rules']),
        killer_power_addons: { allowed: own(addons.allowed), banned: own(addons.banned), outOfPool: own(addons.outOfPool) },
      },
      ...(scope.requirements && {
        requirements: Object.fromEntries(
          Object.entries(scope.requirements).map(([category, list]) => [category, list.map(({ slugs, count }) => ({ slugs, count }))]),
        ),
      }),
      survivorCombos: combos('survivorCombos'),
      survivorTeamCombos: combos('survivorTeamCombos'),
      killerCombos: combos('killerCombos'),
      teamConstraints,
      killerConstraints,
    };
  };
  const scope = view([groupSlug]);
  return { scope, delta: scopeDelta(view([]), scope) };
}

/**
 * The effect of a group as far as the ruleset shows it. Undefined when the General rules or the groups
 * are hidden, and in projections made before it was part of them.
 */
export function groupEffectOf(ruleset: AnyRuleset, groupSlug: string): GroupEffect | undefined {
  if (!ruleset.visibility.showGeneralRules || !ruleset.visibility.showGroups) return undefined;
  return ruleset.kind === 'public' ? lookup(ruleset.groupEffects, groupSlug) : composeGroupEffect(ruleset, groupSlug);
}
