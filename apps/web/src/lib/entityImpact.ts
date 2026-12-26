import { type CompiledRuleset, lookupEntity, type MutationScope, type RuleCategory, type RuledCategory, type RuleProvenance, type RuleStatus } from '@rbd/core';

// What an edit changes for the matchups, and how one entity ends up in them. Without any rendering.

export interface MatchupImpact {
  slug: string;
  /** Playable killers for whom the entity is allowed before the edit and no longer after it. */
  lost: string[];
  /** Those for whom it is allowed only after the edit. */
  gained: string[];
  /** Those for whom it is allowed neither before nor after: another rule or the pool keeps it out. */
  blocked: string[];
}

/**
 * A ban of something that another file bans already, or that an exception covers, changes nothing
 * there. With `scope`, only the killers that the file of that scope is for are told about.
 */
export function matchupImpact(
  before: CompiledRuleset,
  after: CompiledRuleset,
  category: RuleCategory,
  slugs: readonly string[],
  scope: MutationScope = { kind: 'general' },
): MatchupImpact[] {
  const playable = Object.values(before.killers)
    .filter(
      ({ status, killerSlug, groupSlugs }) =>
        status === 'allowed' && (scope.kind === 'general' || (scope.kind === 'group' ? !!groupSlugs?.includes(scope.groupSlug) : killerSlug === scope.killerSlug)),
    )
    .map(({ killerSlug, rules }) => ({
      killerSlug,
      was: new Set(rules[category].allowed),
      is: new Set(after.killers[killerSlug]?.rules[category].allowed),
    }));
  return slugs.map((slug) => {
    const where = (wanted: (was: boolean, is: boolean) => boolean) => playable.filter(({ was, is }) => wanted(was.has(slug), is.has(slug))).map(({ killerSlug }) => killerSlug);
    return { slug, lost: where((was, is) => was && !is), gained: where((was, is) => !was && is), blocked: where((was, is) => !was && !is) };
  });
}

/** Against how many of the playable killers each entity of a category is allowed. */
export function allowedMatchups(ruleset: CompiledRuleset, category: RuleCategory): { counts: ReadonlyMap<string, number>; total: number } {
  const playable = Object.values(ruleset.killers).filter(({ status }) => status === 'allowed');
  const counts = new Map<string, number>();
  for (const { rules } of playable) for (const slug of rules[category].allowed) counts.set(slug, (counts.get(slug) ?? 0) + 1);
  return { counts, total: playable.length };
}

export interface VerdictRow {
  status: RuleStatus;
  provenance?: RuleProvenance;
  killers: string[];
}

/**
 * The final ruling for every playable killer, together where the same rules lead to it. Killers of one
 * group can differ, so the rows come from each killer's own verdict.
 */
export function finalVerdicts(ruleset: CompiledRuleset, category: RuledCategory, slug: string) {
  const { verdicts, baseline, combos } = lookupEntity(ruleset, category, slug);
  const rows = new Map<string, VerdictRow>();
  for (const { killerSlug, killerStatus, status, provenance } of verdicts) {
    if (killerStatus !== 'allowed') continue;
    const checks = (provenance?.checks ?? []).map(({ kind, file, outcome, rarity, reason, exception }) => [kind, file, outcome, rarity, reason, exception]);
    const key = JSON.stringify([status, provenance?.reason, checks]);
    const row = rows.get(key);
    if (row) row.killers.push(killerSlug);
    else rows.set(key, { status, ...(provenance && { provenance }), killers: [killerSlug] });
  }
  return {
    rows: [...rows.values()].sort((a, b) => Number(a.status === 'allowed') - Number(b.status === 'allowed')),
    baseline,
    combos: combos.filter(({ killers, baseline: general }) => killers.length > 0 || general).length,
  };
}
