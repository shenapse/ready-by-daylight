import { type GameCatalog, getCatalog } from '@rbd/catalog';
import { canonicalPerk } from './perk-refs.js';
import type { CompiledRuleset, EffectiveScope, HotfixOverlay, HotfixRuling, HotfixTarget, RuleBlock, RuleException, ScopeRules } from './types.js';

/*
 * A perk's slug follows its name in the game. Files may use any name a perk has had, but a compiled
 * ruleset holds the slugs of its time, so a stored one is brought up to date when it is read. Without
 * that, a renamed perk would show as its old slug, and its bans would no longer apply.
 */

const PERK_CATEGORIES = ['killer_perks', 'survivor_perks'] as const;
const CONSTRAINT_PATH = 'perk_repetition_overrides.';

const current = (slug: string): string => canonicalPerk(getCatalog(), slug);
const currentKeys = <T>(record: Record<string, T>, key = current): Record<string, T> =>
  Object.fromEntries(Object.entries(record).map(([slug, value]) => [key(slug), value]));
const currentException = (exception: RuleException): RuleException =>
  exception.slug === undefined ? exception : { ...exception, slug: current(exception.slug) };

function currentCombos<T extends { perks: string[] }>(combos: T[]): T[] {
  return combos.map((combo) => ({ ...combo, perks: combo.perks.map(current) }));
}

const currentBlock = (block: RuleBlock): RuleBlock => ({
  ...block,
  blacklist: block.blacklist.map((entry) => ({ ...entry, slug: current(entry.slug) })),
  whitelist: block.whitelist.map(current),
  whitelistExceptions: block.whitelistExceptions.map(currentException),
  require: (block.require ?? []).map((entry) => ({ ...entry, slugs: entry.slugs.map(current) })),
});

function currentScope<T extends ScopeRules>(scope: T): T {
  const rules = { ...scope.rules };
  for (const category of PERK_CATEGORIES) {
    const block = rules[category];
    if (block) rules[category] = currentBlock(block);
  }
  const { teamConstraints } = scope;
  return {
    ...scope,
    rules,
    survivorCombos: currentCombos(scope.survivorCombos),
    survivorTeamCombos: currentCombos(scope.survivorTeamCombos),
    killerCombos: currentCombos(scope.killerCombos),
    ...(teamConstraints && {
      teamConstraints: {
        ...teamConstraints,
        perkRepetitionOverrides: currentKeys(teamConstraints.perkRepetitionOverrides),
        ...(teamConstraints.perkRepetitionExceptions && {
          perkRepetitionExceptions: teamConstraints.perkRepetitionExceptions.map((exc) => ({
            ...exc,
            slug: current(exc.slug),
          })),
        }),
      },
    }),
  };
}

function currentEffectiveScope<T extends EffectiveScope>(scope: T): T {
  const rules = { ...scope.rules };
  for (const category of PERK_CATEGORIES) {
    const { allowed, banned, outOfPool, provenance } = rules[category];
    rules[category] = {
      allowed: allowed.map(current),
      banned: banned.map(current),
      outOfPool: outOfPool.map(current),
      ...(provenance && { provenance: currentKeys(provenance) }),
    };
  }
  const requirements = scope.requirements && { ...scope.requirements };
  if (requirements) {
    for (const category of PERK_CATEGORIES) {
      if (requirements[category]) {
        requirements[category] = requirements[category]!.map((req) => ({
          ...req,
          slugs: req.slugs.map(current),
        }));
      }
    }
  }
  const { provenance, ...limits } = scope.teamConstraints;
  const currentPath = (path: string) =>
    path.startsWith(CONSTRAINT_PATH) ? CONSTRAINT_PATH + current(path.slice(CONSTRAINT_PATH.length)) : path;
  return {
    ...scope,
    rules,
    ...(requirements && Object.keys(requirements).length > 0 && { requirements }),
    survivorCombos: currentCombos(scope.survivorCombos),
    survivorTeamCombos: currentCombos(scope.survivorTeamCombos),
    killerCombos: currentCombos(scope.killerCombos),
    teamConstraints: {
      ...limits,
      maxSurvivors: limits.maxSurvivors ?? 4,
      maxPerksPerSurvivor: limits.maxPerksPerSurvivor ?? 4,
      maxTotalPerks: limits.maxTotalPerks ?? 16,
      perkRepetitionOverrides: currentKeys(limits.perkRepetitionOverrides),
      ...(provenance && { provenance: currentKeys(provenance, currentPath) }),
    },
    killerConstraints: scope.killerConstraints ?? { maxPerks: 4, maxPowerAddons: 2 },
  };
}

/**
 * A hotfix with the current slugs of the perks it rules on. Should two names of one perk have rulings for
 * the same killers, the one under the current name stays: it is the newer one.
 */
export function currentHotfix(hotfix: HotfixOverlay, catalog: GameCatalog = getCatalog()): HotfixOverlay {
  const { bannedSurvivorPerks, bannedKillerPerks, rulings } = hotfix;
  const perks = (slugs: string[]) => [...new Set(slugs.map((slug) => canonicalPerk(catalog, slug)))];
  return {
    ...hotfix,
    ...(rulings && {
      rulings: currentRulings(rulings, catalog),
    }),
    ...(bannedSurvivorPerks && { bannedSurvivorPerks: perks(bannedSurvivorPerks) }),
    ...(bannedKillerPerks && { bannedKillerPerks: perks(bannedKillerPerks) }),
  };
}

/** The target with the current slug of its perk. */
export const currentTarget = <T extends HotfixTarget>(target: T, catalog: GameCatalog = getCatalog()): T =>
  target.category.endsWith('_perks') ? { ...target, slug: canonicalPerk(catalog, target.slug) } : target;

function currentRulings(rulings: HotfixRuling[], catalog: GameCatalog): HotfixRuling[] {
  const renamed = rulings.map((ruling) => currentTarget(ruling, catalog));
  const keyOf = ({ category, slug, killer }: HotfixTarget) => `${category}|${slug}|${killer ?? ''}`;
  const kept = new Set(renamed.filter((ruling, index) => ruling.slug === rulings[index]!.slug).map(keyOf));
  // Duplicates under the same name are left for the validation to report.
  return renamed.filter((ruling, index) => {
    if (ruling.slug === rulings[index]!.slug) return true;
    const key = keyOf(ruling);
    if (kept.has(key)) return false;
    kept.add(key);
    return true;
  });
}

/** A stored ruleset with the current slugs of perks that were renamed after it was compiled. */
export function withCurrentPerks(ruleset: CompiledRuleset): CompiledRuleset {
  const perksOf = <T extends { perks: string[] }>(selection: T): T => ({ ...selection, perks: selection.perks.map(current) });
  const { pool, hotfix } = ruleset;
  return {
    ...ruleset,
    pool: {
      ...pool,
      disabled: perksOf(pool.disabled),
      included: perksOf(pool.included),
      outOfPool: perksOf(pool.outOfPool),
    },
    general: currentScope(ruleset.general),
    baseline: currentEffectiveScope(ruleset.baseline),
    groups: ruleset.groups.map(currentScope),
    killers: Object.fromEntries(
      Object.entries(ruleset.killers).map(([slug, killer]) => [
        slug,
        { ...currentEffectiveScope(killer), ...(killer.overrides && { overrides: currentScope(killer.overrides) }) },
      ]),
    ),
    ...(hotfix && { hotfix: currentHotfix(hotfix) }),
  };
}
