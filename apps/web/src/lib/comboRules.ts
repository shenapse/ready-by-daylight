import type { ComboBan, CompiledKiller, CompiledRuleset, RuleException, ScopeRules } from '@rbd/core';

export type ComboKind = 'survivor' | 'survivor_team' | 'killer';

const COMBO_FIELDS = {
  survivor: 'survivorCombos',
  survivor_team: 'survivorTeamCombos',
  killer: 'killerCombos',
} as const satisfies Record<ComboKind, keyof ScopeRules>;

const COMBO_KINDS: ComboKind[] = ['survivor', 'survivor_team', 'killer'];

/** One combination ban authored in a scope that applies to the killer's matchup. */
export interface ComboEntry {
  kind: ComboKind;
  file: string;
  perks: string[];
  exceptions: RuleException[];
  /** The exception that lifts this entry for the killer, if any. */
  exemptBy?: RuleException;
}

const coversMatchup = (exception: RuleException, killer: string, tier: string | undefined): boolean =>
  exception.killer !== undefined ? exception.killer === killer : exception.tier !== undefined && exception.tier === tier;

/** Every combination ban of the General, Tier and Killer rules that concerns the killer's matchup. */
export function comboEntries(ruleset: CompiledRuleset, killer: CompiledKiller): ComboEntry[] {
  const { killerSlug, tierSlug } = killer;
  const scopes: [string, ScopeRules | undefined][] = [
    ['general.yaml', ruleset.general],
    ...(tierSlug
      ? [[`tiers/${tierSlug}.yaml`, ruleset.tiers.find((tier) => tier.slug === tierSlug)] as [string, ScopeRules | undefined]]
      : []),
    [`killers/${killerSlug}.yaml`, killer.overrides],
  ];
  return COMBO_KINDS.flatMap((kind) =>
    scopes.flatMap(([file, rules]) =>
      ((rules?.[COMBO_FIELDS[kind]] ?? []) as ComboBan[])
        .filter((combo) => combo.perks.length >= 2)
        .map((combo) => {
          const exemptBy = combo.except.find((exception) => coversMatchup(exception, killerSlug, tierSlug));
          return {
            kind,
            file,
            perks: [...new Set(combo.perks)],
            exceptions: combo.except,
            ...(exemptBy && { exemptBy }),
          };
        }),
    ),
  );
}
