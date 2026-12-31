import type { HealthEntry, HealthItem } from '@rbd/core';

/** What a finding says below its title. */
export interface FindingSummary {
  /** A short outcome in the language of the page; absent when the title says it all. */
  outcome?: { key: string; count?: number };
  /** The compiler's English message, for findings that nothing else describes. */
  message?: string;
  /** The rules behind it, unless the message names them. */
  sources: string[];
  /** Whether killers and entities stand in for the message, which would have named some of them. */
  structured: boolean;
}

/** Findings whose entities, killers and rules say everything that the message does. */
const OUTCOMES: Partial<Record<HealthEntry['code'], string | null>> = {
  category_fully_banned: 'finding.nothingLeft',
  whitelist_narrowed: 'finding.partlyBanned',
  addon_item_banned: 'finding.withoutItem',
  whitelist_entry_banned: null,
  redundant_ban: null,
  ineffective_exception: null,
};

export function summarizeFinding(code: HealthEntry['code'], { message, category, entities, blockedBy }: Pick<HealthItem, 'message' | 'category' | 'entities' | 'blockedBy'>): FindingSummary {
  const key = OUTCOMES[code];
  // A team limit is no ban: only its message has the numbers.
  const isLimit = blockedBy.some((rule) => rule.includes(' team_constraints.'));
  const isKnown = code === 'category_fully_banned' ? category !== undefined : entities.length > 0;
  if (key !== undefined && isKnown && blockedBy.length > 0 && !isLimit) {
    return { ...(key !== null && { outcome: { key, count: entities.length } }), sources: blockedBy, structured: true };
  }
  return { ...(message !== undefined && { message }), sources: blockedBy.filter((rule) => !message?.includes(rule)), structured: false };
}
