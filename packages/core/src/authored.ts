import { GENERAL_PATH, groupPath, killerPath } from './paths.js';
import { COMBO_KINDS, type ComboKind } from './scope.js';
import type { CompiledRuleset, ExceptionTarget, RuleCategory, RuleException, ScopeRules } from './types.js';

/** The rules one file authors, and whose matchups they cover. */
export interface AuthoredFile {
  file: string;
  layer: 'general' | 'group' | 'killer';
  /** The group or killer the file belongs to. */
  slug?: string;
  rules: ScopeRules;
}

/** `general.yaml`, every group file and every killer file of a compiled ruleset. */
export function authoredFiles(ruleset: CompiledRuleset): AuthoredFile[] {
  return [
    { file: GENERAL_PATH, layer: 'general', rules: ruleset.general },
    ...ruleset.groups.map((group): AuthoredFile => ({ file: groupPath(group.slug), layer: 'group', slug: group.slug, rules: group })),
    ...Object.values(ruleset.killers).flatMap(({ killerSlug, overrides }): AuthoredFile[] =>
      overrides ? [{ file: killerPath(killerSlug), layer: 'killer', slug: killerSlug, rules: overrides }] : [],
    ),
  ];
}

/** The rule an exception is recorded on. */
export type AuthoredRestriction =
  | { kind: 'blacklist'; category: RuleCategory; slug: string }
  | { kind: 'whitelist'; category: RuleCategory }
  | { kind: 'rarity'; category: RuleCategory; rarity: string }
  | { kind: 'require'; category: RuleCategory; slugs: string[]; count: number }
  | { kind: 'perk_repetition'; slug: string }
  | { kind: 'combo'; comboKind: ComboKind; perks: string[] };

export interface AuthoredException extends ExceptionTarget {
  file: string;
  layer: AuthoredFile['layer'];
  /** The group or killer whose file it is in. */
  owner?: string;
  restriction: AuthoredRestriction;
  /** The entity it is about; absent when it covers a whole rarity or a combination. */
  slug?: string;
}

/** Every exception in the general, group and killer rules, in file order. */
export function listExceptions(ruleset: CompiledRuleset): AuthoredException[] {
  return authoredFiles(ruleset).flatMap(exceptionsIn);
}

export function exceptionsIn({ file, layer, slug: owner, rules }: AuthoredFile): AuthoredException[] {
  const result: AuthoredException[] = [];
  const push = (restriction: AuthoredRestriction, exceptions: readonly RuleException[], entity?: string) => {
    for (const exception of exceptions) {
      const slug = exception.slug ?? entity;
      result.push({
        file,
        layer,
        ...(owner !== undefined && { owner }),
        restriction,
        ...(slug !== undefined && { slug }),
        ...(exception.killer !== undefined && { killer: exception.killer }),
        ...(exception.group !== undefined && { group: exception.group }),
      });
    }
  };
  for (const [category, block] of Object.entries(rules.rules) as [RuleCategory, NonNullable<ScopeRules['rules'][RuleCategory]>][]) {
    for (const entry of block.blacklist) push({ kind: 'blacklist', category, slug: entry.slug }, entry.except, entry.slug);
    push({ kind: 'whitelist', category }, block.whitelistExceptions);
    for (const { rarity, except } of block.banRarities) push({ kind: 'rarity', category, rarity }, except);
    for (const req of block.require ?? []) {
      push(
        { kind: 'require', category, slugs: req.slugs, count: req.count },
        req.except,
        req.slugs.length === 1 ? req.slugs[0] : undefined,
      );
    }
  }
  for (const comboKind of COMBO_KINDS) {
    for (const { perks, except } of rules[comboKind]) push({ kind: 'combo', comboKind, perks }, except);
  }
  for (const exc of rules.teamConstraints?.perkRepetitionExceptions ?? []) {
    push({ kind: 'perk_repetition', slug: exc.slug }, [exc], exc.slug);
  }
  return result;
}
