import { useEffect, useState } from 'react';
import type { AnyRuleset } from '@rbd/core';
import { getPublicEphemeralEvent, getPublicRuleset } from './api';
import type { BalancingSelection } from './types';
import { parseTargetPath } from './watch';

/** The live rules of a watchlist's target. */
export interface WatchRules {
  selection: BalancingSelection;
  ruleset: AnyRuleset;
}

/**
 * The rules, if a result of `versionLabel` can be explained with them. The answer with the rules may come
 * from a cache, so it can be older than the result, or newer.
 */
export const rulesOfVersion = (rules: WatchRules | null, versionLabel: string): WatchRules | null =>
  rules?.selection.kind === 'public' && rules.selection.versionTag === versionLabel ? rules : null;

/**
 * Loads the rules, which say more about a violation than the watchlist does: names in the reader's
 * language, and whose rule it is. Null until then, and when they cannot be loaded.
 */
export function useWatchRules(path: string | null, versionKey: string | null): WatchRules | null {
  const [rules, setRules] = useState<WatchRules | null>(null);
  useEffect(() => {
    setRules(null);
    const target = parseTargetPath(path);
    if (!target) return;
    let cancelled = false;
    const load = async (): Promise<WatchRules> => {
      if (target.type === 'ephemeral_ruleset') {
        const { event, projection } = await getPublicEphemeralEvent(target.id);
        return {
          ruleset: projection,
          selection: {
            kind: 'event',
            eventId: event.id,
            eventName: event.name,
            revision: event.revision,
            endsAt: event.endsAt,
            purgeAt: event.purgeAt,
            effectiveStatus: event.effectiveStatus,
          },
        };
      }
      const { org, ruleset, versionTag, latestVersionTag, isOutdated, projection } = await getPublicRuleset(
        target.orgSlug,
        target.rulesetSlug,
      );
      return {
        ruleset: projection,
        selection: {
          kind: 'public',
          orgSlug: org.slug,
          orgName: org.name,
          rulesetSlug: ruleset.slug,
          rulesetName: ruleset.name,
          versionTag,
          latestVersionTag,
          isOutdated,
        },
      };
    };
    load().then(
      (loaded) => !cancelled && setRules(loaded),
      // The stored results are shown instead.
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
  }, [path, versionKey]);
  return rules;
}
