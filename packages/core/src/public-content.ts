import { type GameCatalog, getCatalog } from '@rbd/catalog';
import { diffCompiledRulesets } from './diff.js';
import type { CompiledRuleset, VisibilityPolicy } from './types.js';
import { projectPublicRuleset } from './visibility.js';

/** JSON that does not depend on the order in which keys were written. Lists keep theirs. */
const canonicalJson = (value: unknown): string =>
  JSON.stringify(value, (_, item: unknown) =>
    item !== null && typeof item === 'object' && !Array.isArray(item)
      ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
      : item,
  );

/**
 * Whether publishing `after` over `before` would make no difference: the same effective rules, groups
 * and settings, and the same page for players, with its texts, changelog and the reasons shown to them.
 * Plain YAML comments and formatting do not count. A comment that players read as a rule's reason does.
 * The version tag alone is no difference either. Compile both from their files, without a hotfix.
 */
export function hasSamePublicContent(
  before: CompiledRuleset,
  after: CompiledRuleset,
  /** What the published ruleset shows, which may differ from its manifest. */
  visibility: Partial<VisibilityPolicy> = {},
  catalog: GameCatalog = getCatalog(),
): boolean {
  const next = { ...after, version: before.version };
  // The diff also covers what is hidden from players now but may be shown later, such as groups.
  if (diffCompiledRulesets(before, next, catalog).hasChanges) return false;
  return (
    canonicalJson(projectPublicRuleset(before, visibility, catalog)) ===
    canonicalJson(projectPublicRuleset(next, visibility, catalog))
  );
}
