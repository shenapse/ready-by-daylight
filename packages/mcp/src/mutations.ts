import { ITEM_TYPES, RARITIES } from '@rbd/catalog';
import {
  type BalancingFileMap,
  type ComboRuleMutation,
  mutateCatalogVersion,
  mutateComboRule,
  mutateEntityRule,
  mutateKillerGroups,
  mutateKillerSettings,
  mutatePoolCutoff,
  mutateRuleException,
  mutateRuleList,
  mutateTeamConstraints,
  RULE_CATEGORIES,
} from '@rbd/core';
import { z } from 'zod/v4';
import { parseInput, SandboxError } from './errors.js';
import { diagnosticsSummary } from './queries.js';
import type { McpWorkspace } from './workspace.js';

const scope = z
  .discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('general') }),
    z.strictObject({ kind: z.literal('group'), groupSlug: z.string() }),
    z.strictObject({ kind: z.literal('killer'), killerSlug: z.string() }),
  ])
  .describe(
    'Which file to edit: general.yaml, one group, or one killer. Every scope that applies to a matchup must allow an entity; one ban is enough to prohibit it. Only exceptions recorded on a restriction lift it.',
  );
const target = z
  .union([z.strictObject({ killer: z.string() }), z.strictObject({ group: z.string() })])
  .describe(
    'Whom the exception spares: one killer, or every killer of one group, whatever other groups they are in. A group restriction may name another group, not its own. Restrictions in killer files take no exceptions.',
  );
const slugs = z.array(z.string());
const localizedText = z.union([z.string(), z.record(z.string(), z.string())]);
const replacedList = slugs.optional().describe('Replaces the whole current list.');
const limit = (min: number, max: number) => z.number().int().min(min).max(max).nullable();

interface Mutation<S extends z.ZodObject = z.ZodObject> {
  description: string;
  schema: S;
  apply: (files: BalancingFileMap, input: z.output<S>) => BalancingFileMap;
}
const define = <S extends z.ZodObject>(mutation: Mutation<S>): Mutation => mutation as unknown as Mutation;

/** Keyed by the `type` used over HTTP; the MCP tool is called `mutate_<type>`. */
export const MUTATIONS = {
  pool: define({
    description:
      'Edit pool.yaml: which game content exists in this ruleset at all. Content outside the pool cannot be re-enabled by any other rule. Every list you pass REPLACES the current one, so read the current lists from workspace_status first and include the entries to keep. Omitted fields stay as they are; null clears a cutoff.',
    schema: z.strictObject({
      untilChapter: z.string().nullable().optional().describe('Last chapter to include, e.g. "chapter_34".'),
      untilDate: z.iso.date().nullable().optional().describe('Last release date to include, YYYY-MM-DD.'),
      excludeChapters: replacedList,
      disabledKillers: replacedList,
      disabledPerks: replacedList,
      disabledItems: replacedList,
      disabledAddons: replacedList,
      disabledOfferings: replacedList,
      disabledMaps: replacedList,
      includeKillers: replacedList.describe('Pool exceptions: adopted despite the cutoffs. Replaces the whole current list.'),
      includePerks: replacedList,
      includeItems: replacedList,
      includeAddons: replacedList,
      includeOfferings: replacedList,
      includeMaps: replacedList,
      selectedFromCatalog: z
        .string()
        .nullable()
        .optional()
        .describe('Catalog version the cutoffs were chosen against; content added later stays out until included. null follows the locked catalog.'),
    }),
    apply: (files, patch) => mutatePoolCutoff(files, patch),
  }),
  killer_groups: define({
    description:
      'Add a killer to existing groups, or remove it from groups. A killer may belong to several groups and follows the restrictions of all of them, so this changes both which bans and which group exceptions apply. Groups you do not name stay, except that joining a group leaves the groups listed as "exclusive" with it: to move a killer between exclusive groups such as tiers, only add the new one.',
    schema: z.strictObject({
      killerSlug: z.string(),
      add: slugs.optional().describe('Group slugs to join.'),
      remove: slugs.optional().describe('Group slugs to leave.'),
    }),
    apply: (files, { killerSlug, ...patch }) => mutateKillerGroups(files, killerSlug, patch),
  }),
  catalog_version: define({
    description:
      'Lock the workspace to another catalog version (manifest.yaml catalog_version). The pool keeps its selection: content the new catalog adds stays out of the pool until included.',
    schema: z.strictObject({ version: z.string() }),
    apply: (files, { version }) => mutateCatalogVersion(files, version),
  }),
  entity_rule: define({
    description:
      'Ban entries in one scope, or withdraw this scope\'s ban. "ban" adds to the blacklist (or drops from the whitelist); "unban" removes from the blacklist (or adds to the whitelist). Bans in other scopes stay in force: to spare one killer or group from a General or Group ban, record an exception with mutate_rule_exception instead. Power add-ons (killer_power_addons) can only be restricted in a group or killer scope. YAML comments are kept.',
    schema: z.strictObject({
      scope,
      category: z.enum(RULE_CATEGORIES),
      action: z.enum(['ban', 'unban']),
      slugs: slugs.min(1),
    }),
    apply: (files, mutation) => mutateEntityRule(files, mutation),
  }),
  rule_list: define({
    description:
      'Replace the list one scope uses for a category: a blacklist (bans exactly these) or a whitelist (bans everything else), or null to remove it. Exceptions recorded on entries that stay are kept.',
    schema: z.strictObject({
      scope,
      category: z.enum(RULE_CATEGORIES),
      list: z.enum(['blacklist', 'whitelist']).nullable(),
      slugs: slugs.optional().describe('The complete list. Ignored when list is null.'),
    }),
    apply: (files, mutation) => mutateRuleList(files, mutation),
  }),
  rule_exception: define({
    description:
      'Record or withdraw an exception on the restriction it changes. A blacklist exception lifts the ban of one entry for the target; a whitelist exception permits one unlisted entity for the target; a rarity exception exempts one entity (for everyone, or only for the target). General and group restrictions take killer or group targets; a group restriction cannot exempt its own group. Emergency hotfix bans cannot be lifted.',
    schema: z.strictObject({
      scope,
      category: z.enum(RULE_CATEGORIES),
      restriction: z.discriminatedUnion('kind', [
        z.strictObject({ kind: z.literal('blacklist'), slug: z.string() }),
        z.strictObject({ kind: z.literal('whitelist'), slug: z.string() }),
        z.strictObject({ kind: z.literal('rarity'), rarity: z.enum(RARITIES), slug: z.string().optional() }),
      ]),
      target: target.optional(),
      action: z.enum(['add', 'remove']),
    }),
    apply: (files, mutation) => mutateRuleException(files, mutation),
  }),
  combo_rule: define({
    description:
      'Ban a combination of perks, lift such a ban, or record/withdraw an exception on it for one killer or group. Combination bans of every scope accumulate. Perk order does not matter.',
    schema: z.strictObject({
      scope,
      role: z.enum(['survivor', 'killer']),
      teamWide: z
        .boolean()
        .optional()
        .describe('Survivors only: ban the combination across the whole team instead of per player.'),
      action: z.enum(['add', 'remove', 'add_exception', 'remove_exception']),
      combo: slugs.min(2).describe('Two or more perk slugs.'),
      target: target.optional().describe('Required for add_exception and remove_exception.'),
    }),
    apply: (files, { combo, ...mutation }) =>
      mutateComboRule(files, { ...mutation, combo: combo as unknown as ComboRuleMutation['combo'] }),
  }),
  team_constraints: define({
    description:
      'Set limits for the Survivor team. Only the limits you pass change; null removes a limit from this scope. Limits only tighten: the strictest value of the General scope, every group of the killer and the Killer scope applies, so a looser group or killer value has no effect (warning overruled_team_limit). Within one scope, a per-perk override may exceed that scope\'s own maxPerkRepetition.',
    schema: z.strictObject({
      scope,
      maxPerkRepetition: limit(1, 4).optional().describe('Copies of one perk across the team; 4 means no limit.'),
      perkRepetitionOverrides: z
        .record(z.string(), limit(0, 4))
        .optional()
        .describe('Exceptions to maxPerkRepetition, keyed by perk slug.'),
      itemTypeCaps: z
        .partialRecord(z.enum(ITEM_TYPES), limit(0, 4))
        .optional()
        .describe('Items of one type across the team; 0 bans the type.'),
    }),
    apply: (files, { scope, ...patch }) => mutateTeamConstraints(files, { scope, patch }),
  }),
  killer_settings: define({
    description:
      "Edit a killer's own settings. Only the fields you pass change; null removes a setting. Lists replace the current list.",
    schema: z.strictObject({
      killerSlug: z.string(),
      disabled: z.boolean().nullable().optional().describe('true forbids playing this killer.'),
      maps: slugs.nullable().optional().describe('The only maps allowed. Empty or null allows every map.'),
      notes: localizedText
        .nullable()
        .optional()
        .describe('Text, or a map per language such as {"en": "...", "ja": "..."}.'),
      antiFacecampPermitted: z.boolean().nullable().optional(),
      powerAddonBanRarities: z
        .array(z.enum(RARITIES))
        .nullable()
        .optional()
        .describe("Rarities of this killer's power add-ons to ban, on top of what its groups ban."),
    }),
    apply: (files, { killerSlug, ...patch }) => mutateKillerSettings(files, killerSlug, patch),
  }),
} satisfies Record<string, Mutation>;

export type MutationType = keyof typeof MUTATIONS;

export async function runMutation(manager: McpWorkspace, type: string, input: unknown) {
  if (!Object.hasOwn(MUTATIONS, type)) {
    throw new SandboxError(400, 'invalid_request', `type must be one of: ${Object.keys(MUTATIONS).join(', ')}`);
  }
  const { schema, apply } = MUTATIONS[type as MutationType];
  const parsed = parseInput(schema, input);
  const { changedFiles, snapshot } = await manager.applyMutation((files) => apply(files, parsed));
  return { changedFiles, revision: snapshot.revision, ...diagnosticsSummary(snapshot.compileResult) };
}
