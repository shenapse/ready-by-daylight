import { ITEM_TYPES, PERK_TAGS, RARITIES } from '@rbd/catalog';
import {
  type BalancingFileMap,
  type ComboRuleMutation,
  mutateComboRule,
  mutateEntityRule,
  mutateKillerSettings,
  mutateKillerTierAssignment,
  mutatePoolCutoff,
  mutateTeamConstraints,
  RULE_CATEGORIES,
} from '@rbd/core';
import { z } from 'zod/v4';
import { parseInput, SandboxError } from './errors.js';
import { diagnosticsSummary } from './queries.js';
import type { SandboxWorkspaceManager } from './workspace.js';

const scope = z
  .discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('general') }),
    z.strictObject({ kind: z.literal('tier'), tierSlug: z.string() }),
    z.strictObject({ kind: z.literal('killer'), killerSlug: z.string() }),
  ])
  .describe(
    'Which file to edit: general.yaml, one tier, or one killer. Killer rules override tier rules, which override general rules.',
  );
const slugs = z.array(z.string());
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
    }),
    apply: (files, patch) => mutatePoolCutoff(files, patch),
  }),
  killer_tier: define({
    description: 'Move a killer to a tier declared in tiers/assignment.yaml, or remove it from its tier with null.',
    schema: z.strictObject({ killerSlug: z.string(), tierSlug: z.string().nullable() }),
    apply: (files, { killerSlug, tierSlug }) => mutateKillerTierAssignment(files, killerSlug, tierSlug),
  }),
  entity_rule: define({
    description:
      'Ban or allow perks, items, add-ons or offerings in one scope. "ban" and "allow" also remove a conflicting entry from the opposite list. "unban" and "unallow" only remove an entry, so that the inherited rule applies again. Power add-ons (killer_power_addons) can only be restricted in a tier or killer scope, never in general. YAML comments are kept.',
    schema: z.strictObject({
      scope,
      category: z.enum(RULE_CATEGORIES),
      action: z.enum(['ban', 'allow', 'unban', 'unallow']),
      slugs: slugs.min(1),
      mode: z
        .enum(['delta', 'whitelist'])
        .optional()
        .describe(
          'Also switches how this rule block works. "delta" adjusts the inherited rules; "whitelist" bans everything not in its allow list. Omit to keep the current mode.',
        ),
    }),
    apply: (files, mutation) => mutateEntityRule(files, mutation),
  }),
  combo_rule: define({
    description: 'Ban a combination of perks, or lift such a ban. Perk order does not matter.',
    schema: z.strictObject({
      scope,
      role: z.enum(['survivor', 'killer']),
      teamWide: z
        .boolean()
        .optional()
        .describe('Survivors only: ban the combination across the whole team instead of per player.'),
      action: z.enum(['add', 'remove']),
      combo: slugs.min(2).describe('Two or more perk slugs.'),
    }),
    apply: (files, { combo, ...mutation }) =>
      mutateComboRule(files, { ...mutation, combo: combo as ComboRuleMutation['combo'] }),
  }),
  team_constraints: define({
    description:
      'Set limits for the Survivor team. Only the limits you pass change; null removes a limit from this scope so that the inherited one applies.',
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
      teamPerkTagCaps: z
        .partialRecord(z.enum(PERK_TAGS), limit(0, 16))
        .optional()
        .describe('Perks with a tag across the team.'),
      individualPerkTagCaps: z
        .partialRecord(z.enum(PERK_TAGS), limit(0, 4))
        .optional()
        .describe('Perks with a tag per Survivor.'),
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
      notes: z
        .union([z.string(), z.record(z.string(), z.string())])
        .nullable()
        .optional()
        .describe('Text, or a map per language such as {"en": "...", "ja": "..."}.'),
      antiFacecampPermitted: z.boolean().nullable().optional(),
      powerAddonBanRarities: z
        .array(z.enum(RARITIES))
        .nullable()
        .optional()
        .describe("Rarities of this killer's power add-ons to ban, on top of what the tier bans."),
    }),
    apply: (files, { killerSlug, ...patch }) => mutateKillerSettings(files, killerSlug, patch),
  }),
} satisfies Record<string, Mutation>;

export type MutationType = keyof typeof MUTATIONS;

export async function runMutation(manager: SandboxWorkspaceManager, type: string, input: unknown) {
  if (!Object.hasOwn(MUTATIONS, type)) {
    throw new SandboxError(400, 'invalid_request', `type must be one of: ${Object.keys(MUTATIONS).join(', ')}`);
  }
  const { schema, apply } = MUTATIONS[type as MutationType];
  const parsed = parseInput(schema, input);
  const { changedFiles, snapshot } = await manager.applyMutation((files) => apply(files, parsed));
  return { changedFiles, revision: snapshot.revision, ...diagnosticsSummary(snapshot.compileResult) };
}
