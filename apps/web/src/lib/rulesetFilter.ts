import { resolveLocalizedText, type GameLocaleCode } from '@rbd/catalog';
import type { PublicRulesetListItem, RulesetEffectiveStatus } from './types';

export interface RulesetFilterOptions {
  status: RulesetEffectiveStatus;
  orgSlug: string;
  query: string;
  locale: GameLocaleCode;
}

export function getEffectiveStatus(ruleset: Pick<PublicRulesetListItem, 'effectiveStatus' | 'archivedAt' | 'lifecycleMode' | 'endsAt'>): RulesetEffectiveStatus {
  if (ruleset.effectiveStatus) return ruleset.effectiveStatus;
  if (ruleset.archivedAt) return 'archived';
  if (ruleset.lifecycleMode === 'event' && ruleset.endsAt && Date.now() >= ruleset.endsAt) {
    return 'archived';
  }
  return 'active';
}

export function filterPublicRulesets(
  rulesets: readonly PublicRulesetListItem[],
  options: RulesetFilterOptions,
): PublicRulesetListItem[] {
  const normalizedQuery = options.query.trim().toLowerCase();
  return rulesets.filter((rs) => {
    if (getEffectiveStatus(rs) !== options.status) return false;
    if (options.orgSlug && rs.org.slug !== options.orgSlug) return false;
    if (!normalizedQuery) return true;
    const name = resolveLocalizedText(rs.name, options.locale).toLowerCase();
    const description = resolveLocalizedText(rs.description, options.locale).toLowerCase();
    const orgName = rs.org.name.toLowerCase();
    return (
      name.includes(normalizedQuery) ||
      description.includes(normalizedQuery) ||
      orgName.includes(normalizedQuery) ||
      rs.slug.toLowerCase().includes(normalizedQuery) ||
      rs.org.slug.toLowerCase().includes(normalizedQuery)
    );
  });
}

export function countRulesetsByStatus(
  rulesets: readonly PublicRulesetListItem[],
  orgSlug = '',
): { active: number; archived: number } {
  let active = 0;
  let archived = 0;
  for (const rs of rulesets) {
    if (orgSlug && rs.org.slug !== orgSlug) continue;
    if (getEffectiveStatus(rs) === 'archived') archived += 1;
    else active += 1;
  }
  return { active, archived };
}

export function parseRulesetParam(
  value: string | undefined,
): { orgSlug: string; rulesetSlug: string } | null {
  if (!value) return null;
  const parts = value.split('/');
  if (parts.length !== 2) return null;
  const [orgSlug, rulesetSlug] = parts;
  if (!orgSlug || !rulesetSlug) return null;
  return { orgSlug, rulesetSlug };
}
