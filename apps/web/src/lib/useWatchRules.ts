import { useEffect, useState } from 'react';
import { getCatalog } from '@rbd/catalog';
import { type AnyRuleset, type BuildLoadout, type BuildViolation, validateBuild } from '@rbd/core';
import { getPublicEphemeralEvent, getPublicRuleset } from './api';
import type { BalancingSelection, WatchlistDetails } from './types';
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
export const rulesOfVersion = (rules: WatchRules | null, versionLabel: string | null): WatchRules | null =>
  rules?.selection.kind === 'public' && rules.selection.versionTag === versionLabel ? rules : null;

/** The rules, if they are those that a watched build or its published copy was checked against. An event has no version to compare. */
export function rulesOfCheck(rules: WatchRules | null, target: WatchlistDetails['target'], checkedVersionKey: string | null): WatchRules | null {
  if (rules?.selection.kind === 'event') return rules;
  const label =
    checkedVersionKey === target.versionKey
      ? target.versionLabel
      : checkedVersionKey === target.checkedVersionKey
        ? target.checkedVersionLabel
        : null;
  return rulesOfVersion(rules, label);
}

/** Always the same, so that nothing is rendered again when the rules arrive. */
const NONE: BuildViolation[] = [];

/**
 * The violations that a check found, in the reader's language and with whose rule it is where the rules tell.
 * What the check found stands if this page, such as one from before an update, finds something else.
 */
export function explainViolations(
  { build, status, violationCount, violations }: { build: BuildLoadout; status: string; violationCount: number; violations: BuildViolation[] },
  rules: WatchRules | null,
  gameLocale: string,
): BuildViolation[] {
  if (status !== 'invalid') return NONE;
  const live = rules ? validateBuild(build, rules.ruleset, getCatalog(), { locale: gameLocale }).violations : [];
  return live.length === violationCount ? live : violations;
}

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
