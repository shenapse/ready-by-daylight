import { resolveLocalizedText } from '@rbd/catalog';
import type { AnyRuleset, CompiledGroup } from '@rbd/core';

/** Shown for a group that sets no color. */
export const DEFAULT_GROUP_COLOR = '#94a3b8';

/** The groups that participants may see. */
export const publicGroups = (ruleset: AnyRuleset | null): CompiledGroup[] =>
  (ruleset?.visibility.showGroups && ruleset.groups) || [];

export const groupName = (group: CompiledGroup, gameLocale: string): string =>
  resolveLocalizedText(group.name, gameLocale) || group.slug;

export interface GroupBadge {
  key: string;
  label: string;
  color?: string;
}

/** Tells the groups of a killer in a picker. Undefined when the ruleset shows none. */
export function killerGroupBadges(ruleset: AnyRuleset | null, gameLocale: string): ((killerSlug: string) => GroupBadge[]) | undefined {
  const groups = publicGroups(ruleset);
  if (groups.length === 0) return undefined;
  return (killerSlug) =>
    (ruleset?.killers[killerSlug]?.groupSlugs ?? []).flatMap((slug) => {
      const group = groups.find((entry) => entry.slug === slug);
      return group ? [{ key: slug, label: groupName(group, gameLocale), color: group.color }] : [];
    });
}
