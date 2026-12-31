import type { D1Database } from '@cloudflare/workers-types';
import {
  changeHotfix,
  type CompiledRuleset,
  currentHotfix,
  currentTarget,
  diffHotfix,
  disabledKillerEntries,
  hasLegacyBans,
  hotfixChangeSchema,
  hotfixKey,
  hotfixKillerStates,
  type HotfixLogEntry,
  type HotfixOverlay,
  hotfixOverlaySchema,
  hotfixStates,
  isEmptyHotfix,
  localRulings,
  normalizeHotfix,
  normalOverview,
  validateHotfix,
} from '@rbd/core';
import { z } from 'zod';
import { ApiError } from './http.js';
import type { EphemeralRulesetRow, RulesetRow } from './types.js';

/*
 * Temporary rulings on what is published (Hot fix): how a request changes them, and who did what when.
 * They stay in force until someone withdraws them, whatever is published in the meantime.
 */

const MAX_HOTFIX_JSON_LENGTH = 300_000;
/** Steps of the history in one response, newest first. Who applied a ruling is found further back too. */
const MAX_HISTORY = 100;

/** An overlay that changes something: a reason alone is not a hotfix. */
export const effectiveHotfixSchema = hotfixOverlaySchema.refine(
  (overlay) => !isEmptyHotfix(overlay),
  'A hotfix must change at least one rule or note',
);

/** Either an edit of what is in force, or an overlay to add to it. `hotfix: null` withdraws everything. */
export const hotfixInputSchema = z.object({
  change: hotfixChangeSchema.optional(),
  hotfix: effectiveHotfixSchema.nullable().optional(),
});
export const hasOneHotfixInput = ({ change, hotfix }: z.infer<typeof hotfixInputSchema>): boolean =>
  (change === undefined) !== (hotfix === undefined);
export const ONE_HOTFIX_INPUT = { message: 'Provide either "change" or "hotfix"' };

/** A stored hotfix, with the current slugs of perks that were renamed since. */
export const parseHotfix = (json: string | null | undefined): HotfixOverlay | null =>
  json ? currentHotfix(JSON.parse(json) as HotfixOverlay) : null;

/** What a hotfix decides, whatever its form and the reasons it gives. Two with the same substance make the same rules. */
export function hotfixSubstance(hotfix: HotfixOverlay | null) {
  const { rulings = [], disabledKillers = [], globalNotesOverride = null } = normalizeHotfix(hotfix);
  return { rulings: rulings.map((ruling) => [hotfixKey(ruling), ruling.verdict]), disabledKillers, globalNotesOverride };
}

/** What is stored, or `null` when nothing is left. */
export function hotfixToJson(hotfix: HotfixOverlay | null | undefined): string | null {
  if (!hotfix || isEmptyHotfix(hotfix)) return null;
  const json = JSON.stringify(hotfix);
  if (json.length > MAX_HOTFIX_JSON_LENGTH) {
    throw new ApiError(400, 'invalid_request', 'hotfix: The hotfix data is too large');
  }
  return json;
}

/**
 * Adds an overlay to the one already live, so that a second hotfix does not undo the first. A caller of this
 * older request is not told about rulings for single killers, so those stay in force next to a new one for
 * every killer. Only a "change" can withdraw them.
 */
export function mergeHotfixes(live: HotfixOverlay, next: HotfixOverlay): HotfixOverlay {
  // The older form has one reason for everything, which would replace or extend an earlier one. Only bans take
  // over the common reason of bans: that of a killer or of the notes says nothing about them, nor the reverse.
  const isAboutBans = hasLegacyBans(live) && !live.globalNotesOverride && !next.globalNotesOverride && !next.disabledKillers?.length;
  const sharesReason = live.reason === next.reason || (next.reason === undefined && isAboutBans);
  const isOlder = [live, next].every((overlay) => !overlay.rulings && !overlay.disabledKillerReasons);
  if (!isOlder || !sharesReason) {
    const { rulings = [], ...added } = normalizeHotfix(next);
    const apply = rulings.map(({ killer, ...ruling }) => ({
      ...ruling,
      ...(killer === undefined ? { keepKillers: localRulings(live, ruling).map((local) => local.killer!) } : { killers: [killer] }),
    }));
    const { hotfix } = changeHotfix(live, { apply, disableKillers: disabledKillerEntries(next) });
    return {
      ...hotfix,
      // Without reasons of their own, the killers would take over the one of the notes.
      ...(hotfix.disabledKillers && added.reason && { disabledKillerReasons: hotfix.disabledKillerReasons ?? {} }),
      ...(added.globalNotesOverride && { globalNotesOverride: added.globalNotesOverride }),
      ...(added.reason && { reason: added.reason }),
    };
  }
  const merged: Record<string, unknown> = { ...live };
  for (const [key, value] of Object.entries(next)) {
    const previous = merged[key];
    merged[key] =
      Array.isArray(previous) && Array.isArray(value)
        ? [...new Set([...previous, ...value])]
        : value;
  }
  return merged as HotfixOverlay;
}

/** The overlay that a request leads to. Refuses one that was made for other rulings, or changes nothing. */
export function requestedHotfix(live: HotfixOverlay | null, input: z.infer<typeof hotfixInputSchema>): HotfixOverlay | null {
  if (input.hotfix === null) {
    if (live === null) throw new ApiError(409, 'no_hotfix', 'No hotfix is live');
    return null;
  }
  if (input.hotfix) {
    const added = currentHotfix(input.hotfix);
    // Merging understands known slugs only, so a mistyped one would vanish instead of being reported.
    const diagnostics = validateHotfix(added);
    if (diagnostics.length > 0) throw new ApiError(400, 'invalid_ruleset', 'The hotfix has errors', { ok: false, diagnostics });
    return live ? mergeHotfixes(live, added) : added;
  }
  const { hotfix, missing } = changeHotfix(live, input.change!);
  if (missing.length > 0) {
    throw new ApiError(409, 'hotfix_changed', 'A ruling is no longer in force; look at the current ones and retry', { missing });
  }
  if (diffHotfix(live, hotfix).length === 0) {
    throw new ApiError(409, 'hotfix_unchanged', 'The same rulings are already in force');
  }
  return isEmptyHotfix(hotfix) ? null : hotfix;
}

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------

export interface HotfixStep {
  at: number;
  /** `null` for an account that no longer exists. */
  by: { username: string; displayName: string | null } | null;
  /** The version or revision that brought it. */
  versionLabel: string | null;
  /** Empty for steps from before changes were recorded. */
  changes: HotfixLogEntry[];
}

interface ActorColumns {
  username: string | null;
  display_name: string | null;
}
const actor = ({ username, display_name }: ActorColumns): HotfixStep['by'] =>
  username === null ? null : { username, displayName: display_name };

/** Oldest first. Every version keeps its overlay and its publisher, so the steps follow from comparing them. */
export async function rulesetHotfixSteps(db: D1Database, ruleset: RulesetRow): Promise<HotfixStep[]> {
  const { results } = await db
    .prepare(
      `SELECT v.version_tag, v.hotfix_json, v.created_at, u.discord_username AS username, u.discord_display_name AS display_name
       FROM ruleset_versions v LEFT JOIN users u ON u.id = v.published_by_user_id
       WHERE v.ruleset_id = ? ORDER BY v.version_number`,
    )
    .bind(ruleset.id)
    .all<ActorColumns & { version_tag: string; hotfix_json: string | null; created_at: number }>();
  const steps: HotfixStep[] = [];
  let before: string | null = null;
  for (const row of results) {
    if (row.hotfix_json !== before) {
      const changes = diffHotfix(parseHotfix(before), parseHotfix(row.hotfix_json));
      if (changes.length > 0) steps.push({ at: row.created_at, by: actor(row), versionLabel: row.version_tag, changes });
    }
    before = row.hotfix_json;
  }
  return steps;
}

/** Oldest first. An event keeps only its current revision, so the steps come from the audit log. */
export async function eventHotfixSteps(db: D1Database, event: EphemeralRulesetRow): Promise<HotfixStep[]> {
  const { results } = await db
    .prepare(
      `SELECT a.metadata_json, a.action, a.created_at, u.discord_username AS username, u.discord_display_name AS display_name
       FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_user_id
       WHERE a.target_type = 'ephemeral_ruleset' AND a.target_id = ?
         AND a.action IN ('ephemeral_event.hotfix', 'ephemeral_event.hotfix_clear', 'ephemeral_event.update')
       ORDER BY a.created_at, a.rowid`,
    )
    .bind(event.id)
    .all<ActorColumns & { metadata_json: string; action: string; created_at: number }>();
  return results.flatMap((row) => {
    const { revision, hotfixChanges } = JSON.parse(row.metadata_json) as { revision?: number; hotfixChanges?: HotfixLogEntry[] };
    if (!hotfixChanges?.length && row.action === 'ephemeral_event.update') return [];
    // Entries keep the slugs of their time.
    const changes = (hotfixChanges ?? []).map((entry) => ('category' in entry ? currentTarget(entry) : entry));
    return [{ at: row.created_at, by: actor(row), versionLabel: revision === undefined ? null : `rev-${revision}`, changes }];
  });
}

const entryKey = (entry: HotfixLogEntry): string =>
  'category' in entry ? hotfixKey(entry) : entry.change === 'notes' ? 'notes' : `killer|${entry.killer}`;

/** Everything the management page shows: what is in force, what it changes, and who did it. Never public. */
export function hotfixManagementJson(compiled: CompiledRuleset, hotfix: HotfixOverlay | null, steps: readonly HotfixStep[]) {
  const applied = new Map<string, Pick<HotfixStep, 'at' | 'by'>>();
  const edited = new Map<string, Pick<HotfixStep, 'at' | 'by'>>();
  for (const { at, by, changes } of steps) {
    for (const entry of changes) {
      const key = entryKey(entry);
      if (entry.change === 'reason' || entry.change === 'killer_reason') edited.set(key, { at, by });
      else {
        edited.delete(key);
        applied.set(key, { at, by });
      }
    }
  }
  const state = { ...compiled, hotfix: hotfix ?? undefined };
  const origin = (key: string) => ({ applied: applied.get(key) ?? null, reasonEdited: edited.get(key) ?? null });
  return {
    rulings: hotfixStates(state).map((ruling) => ({ ...ruling, ...origin(hotfixKey(ruling)) })),
    disabledKillers: hotfixKillerStates(state).map((entry) => ({ ...entry, ...origin(`killer|${entry.killer}`) })),
    notes: hotfix?.globalNotesOverride
      ? { text: hotfix.globalNotesOverride, ...(hotfix.reason && { reason: hotfix.reason }), ...origin('notes') }
      : null,
    /** What the files alone say, for whoever prepares a new ruling. */
    normal: normalOverview(compiled),
    /** Bans of the older form are evaluated with the files; the next change turns them into rulings. */
    legacy: hotfix !== null && hasLegacyBans(hotfix),
    history: steps.slice(-MAX_HISTORY).reverse(),
  };
}
