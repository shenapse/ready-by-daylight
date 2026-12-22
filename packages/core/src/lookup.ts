import { type AuthoredException, authoredFiles, listExceptions } from './authored.js';
import type { RuledCategory } from './compare-targets.js';
import { groupPath } from './paths.js';
import { COMBO_KINDS, type ComboKind } from './scope.js';
import type {
  CompiledGroup,
  CompiledRuleset,
  EffectiveRules,
  EffectiveScope,
  RuleProvenance,
  RuleStatus,
} from './types.js';
import { comboKey, compareStrings, lookup, statusIndex } from './util.js';

/*
 * The compiled ruleset read the other way round: from one entity to every matchup, and from one
 * group to everything that mentions it.
 */

export interface EntityVerdict {
  killerSlug: string;
  /** `banned` when the killer is not playable: its rules are listed all the same. */
  killerStatus: RuleStatus;
  groupSlugs: string[];
  status: RuleStatus;
  provenance?: RuleProvenance;
}

/** A combination ban that involves the entity, in force for at least one matchup or lifted everywhere. */
export interface EntityCombo {
  kind: ComboKind;
  perks: string[];
  /** The rules behind it: more than one when killers get the same ban from different files. */
  sources: { provenance?: RuleProvenance; killers: string[] }[];
  /** Killers for whom it is in force. */
  killers: string[];
  /** Whether builds that face no particular killer are banned from it too. */
  baseline: boolean;
  /** Killers it is written for, but an exception lifts it. */
  liftedFor: string[];
}

export interface EntityLookup {
  category: RuledCategory;
  slug: string;
  /** Every in-pool killer whose rules cover the entity: for a power add-on, only its owner. */
  verdicts: EntityVerdict[];
  /** The ruling for builds that face no particular killer. Maps have none. */
  baseline?: { status: RuleStatus; provenance?: RuleProvenance };
  combos: EntityCombo[];
}

const rulesOf = (scope: EffectiveScope & { maps?: EffectiveRules }, category: RuledCategory): EffectiveRules | undefined =>
  category === 'maps' ? scope.maps : scope.rules[category];

function verdictOf(rules: EffectiveRules | undefined, slug: string): { status: RuleStatus; provenance?: RuleProvenance } | undefined {
  const status = statusIndex(rules).get(slug);
  const provenance = lookup(rules?.provenance, slug);
  return status && { status, ...(provenance && { provenance }) };
}

const inPool = (ruleset: CompiledRuleset) => Object.values(ruleset.killers).filter(({ status }) => status !== 'out_of_pool');

/** Where an entity is allowed, and why. */
export function lookupEntity(ruleset: CompiledRuleset, category: RuledCategory, slug: string): EntityLookup {
  const verdicts = inPool(ruleset).flatMap((killer): EntityVerdict[] => {
    const verdict = verdictOf(rulesOf(killer, category), slug);
    return verdict
      ? [{ killerSlug: killer.killerSlug, killerStatus: killer.status, groupSlugs: killer.groupSlugs ?? [], ...verdict }]
      : [];
  });
  const baseline = verdictOf(rulesOf(ruleset.baseline, category), slug);
  return { category, slug, verdicts, ...(baseline && { baseline }), combos: combosWith(ruleset, category, slug) };
}

const COMBO_CATEGORIES: Record<ComboKind, RuledCategory> = {
  survivorCombos: 'survivor_perks',
  survivorTeamCombos: 'survivor_perks',
  killerCombos: 'killer_perks',
};

function combosWith(ruleset: CompiledRuleset, category: RuledCategory, slug: string): EntityCombo[] {
  const files = authoredFiles(ruleset);
  return COMBO_KINDS.filter((kind) => COMBO_CATEGORIES[kind] === category).flatMap((kind) => {
    const combos = new Map<string, EntityCombo>();
    const entry = (perks: readonly string[]) => {
      const key = comboKey(perks);
      const combo = combos.get(key) ?? { kind, perks: [...new Set(perks)], sources: [], killers: [], baseline: false, liftedFor: [] };
      combos.set(key, combo);
      return combo;
    };
    for (const { killerSlug, [kind]: inForce } of inPool(ruleset)) {
      for (const { perks, provenance } of inForce) {
        if (!perks.includes(slug)) continue;
        const combo = entry(perks);
        combo.killers.push(killerSlug);
        const source = combo.sources.find((candidate) => candidate.provenance?.file === provenance?.file);
        if (source) source.killers.push(killerSlug);
        else combo.sources.push({ ...(provenance && { provenance }), killers: [killerSlug] });
      }
    }
    for (const { perks } of ruleset.baseline[kind]) if (perks.includes(slug)) entry(perks).baseline = true;
    // A ban that is written for a killer but not in force there was lifted by an exception.
    for (const { layer, slug: owner, rules } of files) {
      for (const { perks } of rules[kind]) {
        if (!perks.includes(slug)) continue;
        const combo = entry(perks);
        for (const { killerSlug, groupSlugs = [] } of inPool(ruleset)) {
          const covered = layer === 'general' || (layer === 'group' ? groupSlugs.includes(owner!) : killerSlug === owner);
          if (covered && !combo.killers.includes(killerSlug) && !combo.liftedFor.includes(killerSlug)) combo.liftedFor.push(killerSlug);
        }
      }
    }
    return [...combos.values()].sort((a, b) => compareStrings(comboKey(a.perks), comboKey(b.perks)));
  });
}

export interface GroupDetail {
  /** The rules of the group's own file, and its members. */
  group: CompiledGroup;
  /** Exceptions for the group in other files: `general.yaml`, other groups and killer files. */
  exceptions: AuthoredException[];
  /** Groups that share members with this one. */
  overlaps: { groupSlug: string; killers: string[] }[];
  /** Groups none of whose members may be in this one, per declared set. */
  exclusive: string[][];
}

/** Everything that concerns one group. Throws when the ruleset does not have it. */
export function groupDetail(ruleset: CompiledRuleset, groupSlug: string): GroupDetail {
  const group = ruleset.groups.find(({ slug }) => slug === groupSlug);
  if (!group) throw new Error(`Unknown group: ${groupSlug}`);
  const members = new Set(group.killerSlugs);
  return {
    group,
    exceptions: listExceptions(ruleset).filter(({ group: target, file }) => target === groupSlug && file !== groupPath(groupSlug)),
    overlaps: ruleset.groups
      .filter(({ slug }) => slug !== groupSlug)
      .map(({ slug, killerSlugs }) => ({ groupSlug: slug, killers: killerSlugs.filter((killer) => members.has(killer)) }))
      .filter(({ killers }) => killers.length > 0),
    exclusive: (ruleset.exclusiveGroups ?? [])
      .filter((set) => set.includes(groupSlug))
      .map((set) => set.filter((slug) => slug !== groupSlug)),
  };
}
