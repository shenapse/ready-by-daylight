import type { BalancingFileMap, CompiledRuleset, KillerDiff, RulesetDiff } from '@rbd/core';
import { diffCompiledRulesets } from '@rbd/core';
import { type DraftChange, draftChanges, reasonsIn } from './draftChanges';
import { compileDraft, type DraftProject } from './projectDraft';

// What a change amounts to in a match, as opposed to what it writes into the files.

export interface ImpactSummary {
  /** Playable killers, before or after, whose availability or rules differ. */
  matchups: string[];
  /** Killers that could not be played on either side, whose rules differ all the same. */
  unavailable: string[];
  banned: string[];
  unbanned: string[];
}

/** Notes and group membership alone change nothing that may be used. */
const changesUse = (killer: KillerDiff): boolean =>
  Boolean(killer.availability || killer.antiFacecampPermitted || killer.maps || killer.survivorCombos || killer.survivorTeamCombos || killer.killerCombos) ||
  Object.keys(killer.rules).length > 0 ||
  Object.keys(killer.requirements ?? {}).length > 0 ||
  killer.constraints.length > 0;

export function summarizeImpact(diff: RulesetDiff, before: CompiledRuleset, after: CompiledRuleset): ImpactSummary {
  const summary: ImpactSummary = { matchups: [], unavailable: [], banned: [], unbanned: [] };
  for (const killer of diff.killers.filter(changesUse)) {
    const { killerSlug: slug } = killer;
    const was = before.killers[slug]?.status === 'allowed';
    const is = after.killers[slug]?.status === 'allowed';
    summary[was || is ? 'matchups' : 'unavailable'].push(slug);
    if (was && !is) summary.banned.push(slug);
    if (is && !was) summary.unbanned.push(slug);
  }
  return summary;
}

/** A change of what the files say about a rule: its reason, notes, or how a group is shown. */
export function isExplanationOnly({ subject, before, after }: DraftChange): boolean {
  if (subject.kind === 'notes' || subject.kind === 'name' || subject.kind === 'color') return true;
  if (before.is === 'state' && after.is === 'state') {
    return before.state === after.state && JSON.stringify(before.except) === JSON.stringify(after.except);
  }
  if (before.is === 'require' && after.is === 'require') {
    return before.count === after.count && JSON.stringify(before.except) === JSON.stringify(after.except);
  }
  if (before.is === 'number' && after.is === 'number') {
    return before.value === after.value && JSON.stringify(before.except) === JSON.stringify(after.except);
  }
  return false;
}

export type EditImpact =
  /** The files before or after have errors, so there is nothing to compare. */
  | { kind: 'unknown' | 'explanation' | 'none' }
  | { kind: 'matchups'; matchups: number; banned: number; unbanned: number };

/** What one step, from one state of the files to the next, amounts to. */
export function editImpact(project: DraftProject, beforeFiles: BalancingFileMap, afterFiles: BalancingFileMap): EditImpact {
  const before = compileDraft(project, beforeFiles).ruleset;
  const after = compileDraft(project, afterFiles).ruleset;
  if (!before || !after) return { kind: 'unknown' };
  const { matchups, banned, unbanned } = summarizeImpact(diffCompiledRulesets(before, { ...after, version: before.version }), before, after);
  if (matchups.length > 0) return { kind: 'matchups', matchups: matchups.length, banned: banned.length, unbanned: unbanned.length };
  const changes = draftChanges(before, after, { before: reasonsIn(beforeFiles), after: reasonsIn(afterFiles) });
  return { kind: changes.length > 0 && changes.every(isExplanationOnly) ? 'explanation' : 'none' };
}
