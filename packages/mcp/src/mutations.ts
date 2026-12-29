import { type GameCatalog, ITEM_TYPES, RARITIES, SUPPORTED_GAME_LOCALES } from '@rbd/catalog';
import {
  type BalancingFileMap,
  BUNDLE_LIMITS,
  catalogOfFiles,
  COMBO_KINDS,
  type ComboRuleMutation,
  deleteGroup,
  groupContents,
  mutateCatalogVersion,
  mutateChangelog,
  mutateComboRule,
  mutateEntityRule,
  mutateGeneralNotes,
  mutateGroup,
  mutateKillerConstraints,
  mutateKillerGroups,
  mutateKillerSettings,
  mutateManifest,
  mutatePoolCutoff,
  mutatePoolEntries,
  mutateRarityBan,
  mutateReason,
  mutateRequirement,
  mutateRuleException,
  mutateRuleList,
  mutateTeamConstraints,
  RARITY_CATEGORIES,
  repairFile,
  RULE_CATEGORIES,
  TEXT_LIMITS,
} from '@rbd/core';
import { z } from 'zod/v4';
import { parseInput, reportError, SandboxError } from './errors.js';
import { diagnosticsSummary } from './queries.js';
import { changedPaths, type McpWorkspace, type WorkspaceSnapshot } from './workspace.js';

const scopes = [
  z.strictObject({ kind: z.literal('general') }),
  z.strictObject({ kind: z.literal('group'), groupSlug: z.string() }),
  z.strictObject({ kind: z.literal('killer'), killerSlug: z.string() }),
] as const;
const scope = z
  .discriminatedUnion('kind', scopes)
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
const localizedUpTo = (max: number) => {
  const text = z.string().min(1).max(max);
  return z.union([text, z.record(z.string(), text)]);
};
const replacedList = slugs.optional().describe('Replaces the whole current list.');
const mapList = [
  z.strictObject({ whitelist: slugs.describe('The only maps let through. [] rules out every map.') }),
  z.strictObject({ blacklist: slugs.describe('The maps ruled out. [] restricts nothing.') }),
] as const;
/** Every list of `pool.yaml` but the one of maps, which has more than one form. */
const POOL_ENTRY_LISTS = [
  'excludeChapters',
  'disabledKillers',
  'disabledPerks',
  'disabledItems',
  'disabledAddons',
  'disabledOfferings',
  'includeKillers',
  'includePerks',
  'includeItems',
  'includeAddons',
  'includeOfferings',
  'includeMaps',
] as const;
const poolEntries = z.strictObject({
  ...(Object.fromEntries(POOL_ENTRY_LISTS.map((list) => [list, slugs.optional()])) as Record<(typeof POOL_ENTRY_LISTS)[number], z.ZodOptional<typeof slugs>>),
  disabledMaps: slugs.optional().describe('Follows the kind of list the file uses: next to a maps whitelist, adding a map here takes it off that list, and removing one puts it there.'),
});
const restrictions = [
  z.strictObject({ kind: z.literal('blacklist'), slug: z.string() }),
  z.strictObject({ kind: z.literal('whitelist'), slug: z.string() }),
  z.strictObject({ kind: z.literal('rarity'), rarity: z.enum(RARITIES), slug: z.string().optional() }),
] as const;
const reasonedEntry = z.discriminatedUnion('kind', [
  z
    .strictObject({ kind: z.literal('entry'), category: z.enum([...RULE_CATEGORIES, 'maps']), slug: z.string() })
    .describe('An entry of a blacklist or whitelist. "maps" is for the list of maps of a killer or the pool.'),
  z
    .strictObject({ kind: z.literal('require'), category: z.enum(RULE_CATEGORIES), slugs: slugs.min(1) })
    .describe('An equipment requirement entry (`require`): pass the single slug or all `any_of` slugs.'),
  z.strictObject({ kind: z.literal('pool'), list: z.enum(POOL_ENTRY_LISTS), slug: z.string() }).describe('An entry of another list of the pool; needs the scope {"kind": "pool"}.'),
  z.strictObject({ kind: z.literal('rarity'), category: z.enum(RARITY_CATEGORIES), rarity: z.enum(RARITIES) }).describe('The ban of a rarity.'),
  z.strictObject({ kind: z.literal('combo'), combo: z.enum(COMBO_KINDS), perks: slugs.min(2) }).describe('A combination ban.'),
  z
    .strictObject({
      kind: z.literal('team_constraint'),
      key: z.union([
        z.literal('max_survivors'),
        z.literal('max_perks_per_survivor'),
        z.literal('max_total_perks'),
        z.literal('max_perk_repetition'),
        z.templateLiteral(['perk_repetition_overrides.', z.string()]),
        z.templateLiteral(['item_type_caps.', z.enum(ITEM_TYPES)]),
      ]),
    })
    .describe('A limit of team_constraints by its path, as in teamConstraints.provenance of explain_killer_rules: "max_survivors", "max_perks_per_survivor", "max_total_perks", "max_perk_repetition", "perk_repetition_overrides.<perk>" or "item_type_caps.<item type>".'),
  z
    .strictObject({
      kind: z.literal('killer_constraint'),
      key: z.enum(['killer.max_perks', 'killer.max_power_addons']),
    })
    .describe('A Killer slot limit: "killer.max_perks" or "killer.max_power_addons".'),
  z.strictObject({ kind: z.literal('killer') }).describe('The ban of the killer whose file the scope names.'),
  z
    .strictObject({
      kind: z.literal('exception'),
      category: z.enum(RULE_CATEGORIES).optional().describe('Required, except for a combination ban or perk_repetition exception.'),
      restriction: z.discriminatedUnion('kind', [
        ...restrictions,
        z.strictObject({ kind: z.literal('require'), slugs: slugs.min(1) }),
        z.strictObject({ kind: z.literal('perk_repetition'), slug: z.string() }),
        z.strictObject({ kind: z.literal('combo'), combo: z.enum(COMBO_KINDS), perks: slugs.min(2) }),
      ]),
      target: target.optional(),
    })
    .describe(
      'An exception recorded in general.yaml or a group file. Name restriction and target exactly as they were passed to mutate_rule_exception, mutate_requirement, mutate_team_constraints, or mutate_combo_rule.',
    ),
]);
const limit = (min: number, max: number) => z.number().int().min(min).max(max).nullable();

interface Mutation<S extends z.ZodObject = z.ZodObject> {
  description: string;
  schema: S;
  apply: (files: BalancingFileMap, input: z.output<S>, catalog: GameCatalog) => BalancingFileMap;
  /** What to answer instead of saving the edit, while it has not been confirmed. */
  preview?: (snapshot: WorkspaceSnapshot, input: z.output<S>) => object | undefined;
  /** What the answer says besides the changed files and the diagnostics. */
  report?: (input: z.output<S>) => object;
}
const define = <S extends z.ZodObject>(mutation: Mutation<S>): Mutation => mutation as unknown as Mutation;

const SINGLE_MUTATIONS = {
  pool: define({
    description:
      'Edit pool.yaml: which game content exists in this ruleset at all. Content outside the pool cannot be re-enabled by any other rule. Every list you pass REPLACES the current one: to add or remove single entries, use mutate_pool_entries instead. Omitted fields stay as they are; null clears a cutoff.',
    schema: z.strictObject({
      untilChapter: z.string().nullable().optional().describe('Last chapter to include, e.g. "chapter_34".'),
      untilDate: z.iso.date().nullable().optional().describe('Last release date to include, YYYY-MM-DD.'),
      excludeChapters: replacedList,
      disabledKillers: replacedList,
      disabledPerks: replacedList,
      disabledItems: replacedList,
      disabledAddons: replacedList,
      disabledOfferings: replacedList,
      disabledMaps: replacedList.describe(
        'Maps out of the pool. Replaces the whole current list, also where the file writes it as maps.blacklist. Refused next to a maps whitelist: pass maps instead.',
      ),
      maps: z
        .union(mapList)
        .nullable()
        .optional()
        .describe(
          'The complete list of maps in the pool: {"whitelist": [...]} keeps only these maps, {"blacklist": [...]} takes these out (the same rule as disabledMaps). Replaces the current list of either kind; null removes it. A whitelist does not lift the cutoffs: use includeMaps as well for a newer map, and list every includeMaps entry on it. workspace_status shows the current list as pool.mapList.',
        ),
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
    apply: (files, patch, catalog) => mutatePoolCutoff(files, patch, catalog),
  }),
  pool_entries: define({
    description:
      'Add single entries to the lists of pool.yaml, or remove them. All other entries stay as they are. disabled* takes content out of the pool, and include* adopts content despite the cutoffs; an entry in both is out. So "back into the pool" means removing it from disabled*, or adding it to include* when a cutoff leaves it out. workspace_status shows the current lists.',
    schema: z.strictObject({ add: poolEntries.optional(), remove: poolEntries.optional() }),
    apply: (files, patch, catalog) => mutatePoolEntries(files, patch, catalog),
  }),
  group: define({
    description:
      'Create a killer group in groups/assignment.yaml, or change the name, color, notes or exclusive groups of an existing one. A new group restricts nothing yet: add killers here or with mutate_killer_groups, then set its rules with the other mutate_* tools and the scope {"kind": "group", "groupSlug": ...}. Read the existing groups from workspace_status first. Only the fields you pass change; null removes a field.',
    schema: z.strictObject({
      action: z.enum(['create', 'update']),
      groupSlug: z.string().describe('Lowercase words joined by "-", such as "high-mobility". Cannot be changed later.'),
      name: localizedText.nullable().optional().describe('Display name: text, or a map per language such as {"en": "...", "ja": "..."}.'),
      color: z
        .string()
        .regex(/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i)
        .nullable()
        .optional()
        .describe('Hex color such as "#38bdf8".'),
      notes: localizedText.nullable().optional().describe('Explanation shown to players, in the same form as name.'),
      exclusiveWith: slugs
        .optional()
        .describe(
          'Groups a killer cannot combine with this one. Replaces the whole current list; [] allows every combination. For a new tier, name all the other tiers. For a group that cuts across tiers, leave it out.',
        ),
      addKillers: slugs
        .optional()
        .describe('Killer slugs to add. They keep their other groups, except those exclusive with this one.'),
    }),
    apply: (files, mutation, catalog) => mutateGroup(files, mutation, catalog),
  }),
  group_delete: define({
    description:
      'Delete a group with its members, rules and notes, and the exceptions that other rules record for it, whose bans then apply to its killers again. Without confirm, nothing is saved and the answer lists what would go: show that to the user, and call again with confirm: true only once they agree.',
    schema: z.strictObject({
      groupSlug: z.string(),
      confirm: z.boolean().optional().describe('true deletes the group. Set it only after the user agreed to what the first call listed.'),
    }),
    apply: (files, { groupSlug }) => deleteGroup(files, groupSlug),
    preview: ({ files, compileResult, lastGoodRuleset }, { groupSlug, confirm }) => {
      if (confirm) return undefined;
      const wouldChange = changedPaths(files, deleteGroup(files, groupSlug));
      const ruleset = [compileResult.ruleset, lastGoodRuleset].find((candidate) => candidate?.groups.some(({ slug }) => slug === groupSlug));
      const contents = ruleset && groupContents(ruleset, groupSlug);
      return {
        deleted: false,
        message: 'Nothing was saved. Show this to the user, and repeat the call with confirm: true once they agree.',
        wouldChange,
        // Unknown while the files have errors and never had this group without any.
        wouldDelete: contents ?? null,
      };
    },
  }),
  killer_groups: define({
    description:
      'Add a killer to existing groups, or remove it from groups. A killer may belong to several groups and follows the restrictions of all of them, so this changes both which bans and which group exceptions apply. Groups you do not name stay, except that joining a group leaves the groups listed as "exclusive" with it: to move a killer between exclusive groups such as tiers, only add the new one.',
    schema: z.strictObject({
      killerSlug: z.string(),
      add: slugs.optional().describe('Group slugs to join.'),
      remove: slugs.optional().describe('Group slugs to leave.'),
    }),
    apply: (files, { killerSlug, ...patch }, catalog) => mutateKillerGroups(files, killerSlug, patch, catalog),
  }),
  catalog_version: define({
    description:
      'Lock the workspace to another catalog version (manifest.yaml catalog_version). The pool keeps its selection: content the new catalog adds stays out of the pool until included.',
    schema: z.strictObject({ version: z.string() }),
    // Uses the full bundled catalog so upgrading to a newer version is allowed.
    apply: (files, { version }) => mutateCatalogVersion(files, version),
  }),
  // Only what describes the ruleset. The slug decides what a project publishes, and visibility (with
  // the download of the source files) is the organizer's decision on the website: see docs/remote-mcp.md.
  manifest: define({
    description:
      'Change the name or description of the ruleset (manifest.yaml), which players see. Only the fields you pass change. The slug and the visibility settings cannot be changed over MCP: the organizer does that outside. The catalog version has its own tool, mutate_catalog_version.',
    schema: z.strictObject({
      name: localizedUpTo(TEXT_LIMITS.name)
        .optional()
        .describe('Text, or a map per language such as {"en": "...", "ja": "..."}. Replaces the name in every language, so repeat the languages to keep.'),
      description: localizedUpTo(TEXT_LIMITS.description)
        .nullable()
        .optional()
        .describe('In the same form as name, and replaced as a whole in the same way. null removes it.'),
    }),
    // Named one by one, so that nothing else that mutateManifest can change is ever passed on.
    apply: (files, { name, description }) => mutateManifest(files, { name, description }),
  }),
  changelog: define({
    description:
      'Create, change or delete a changelog entry, changelog/<version>[.<locale>].md: the update history that players see. "upsert" creates the entry, or changes only the fields you pass; body replaces the whole text, so read the file first (read_workspace_file) to add to it. The newest version in the changelog becomes the version of the ruleset. This only writes the draft and publishes nothing. Take the changes from diff_workspace and the user; do not make them up.',
    schema: z.strictObject({
      action: z.enum(['upsert', 'delete']).describe('"delete" removes the file of this version and locale only. The other fields are then not used.'),
      version: z.string().describe('Such as "v1.2.0": letters, digits, ".", "_", "+" or "-".'),
      locale: z
        .enum(SUPPORTED_GAME_LOCALES)
        .optional()
        .describe('Language of the text, with one file for each. Leave it out for a changelog in a single language; next to other languages, the file without a locale counts as English.'),
      date: z.iso.date().nullable().optional().describe('YYYY-MM-DD. One file of a version is enough. null removes it.'),
      title: localizedUpTo(TEXT_LIMITS.changelogTitle)
        .nullable()
        .optional()
        .describe('Text in the language of this file, or a map per language. null removes it.'),
      body: z.string().min(1).max(TEXT_LIMITS.changelogBody).optional().describe('The complete text in Markdown, without frontmatter. Required for a new entry.'),
    }),
    apply: (files, mutation) => mutateChangelog(files, mutation),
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
    apply: (files, mutation, catalog) => mutateEntityRule(files, mutation, catalog),
  }),
  rarity_ban: define({
    description:
      'Ban every add-on of some rarities in one scope, or lift such bans. Other rarities stay as they are. Lifting a ban also removes the exceptions recorded on it. To exempt single add-ons, killers or groups, record an exception with mutate_rule_exception. Power add-ons (killer_power_addons) can only be restricted in a group or killer scope.',
    schema: z.strictObject({
      scope,
      category: z.enum(RARITY_CATEGORIES),
      action: z.enum(['ban', 'unban']),
      rarities: z.array(z.enum(RARITIES)).min(1),
    }),
    apply: (files, mutation, catalog) => mutateRarityBan(files, mutation, catalog),
  }),
  rule_list: define({
    description:
      'Replace the list one scope uses for a category: a blacklist (bans exactly these) or a whitelist (bans everything else), or null to remove it. A whitelist of add-ons can also let whole rarities through. Exceptions recorded on entries that stay are kept.',
    schema: z.strictObject({
      scope,
      category: z.enum(RULE_CATEGORIES),
      list: z.enum(['blacklist', 'whitelist']).nullable(),
      slugs: slugs.optional().describe('The complete list. Ignored when list is null.'),
      rarities: z
        .array(z.strictObject({ rarity: z.enum(RARITIES), itemType: z.enum(ITEM_TYPES).optional().describe('Only for survivor_item_addons.') }))
        .optional()
        .describe('For a whitelist of add-ons: every rarity it lets through, next to slugs. Omitted: a whitelist keeps the rarities it has. [] removes them.'),
    }),
    apply: (files, mutation, catalog) => mutateRuleList(files, mutation, catalog),
  }),
  rule_exception: define({
    description:
      'Record or withdraw an exception on the restriction it changes. A blacklist exception lifts the ban of one entry for the target; a whitelist exception permits one unlisted entity for the target; a rarity exception exempts one entity (for everyone, or only for the target). General and group restrictions take killer or group targets; a group restriction cannot exempt its own group. Emergency hotfix bans cannot be lifted.',
    schema: z.strictObject({
      scope,
      category: z.enum(RULE_CATEGORIES),
      restriction: z.discriminatedUnion('kind', restrictions),
      target: target.optional(),
      action: z.enum(['add', 'remove']),
    }),
    apply: (files, mutation, catalog) => mutateRuleException(files, mutation, catalog),
  }),
  requirement: define({
    description:
      'Require specific equipment or a choice from candidates (`require`) in one scope, remove such a requirement, or record/withdraw an exception on it for one killer or group. Pass one slug in `slugs` to require that entity, or two or more slugs to require equipping from those candidates (`any_of`). For Survivor categories, `count` (1-4, default 1) is the minimum number of Survivors on the team who must equip it; for Killer categories, `count` is the minimum number of equipped slots from `any_of` (always 1 for a single entity or offering). Requirements accumulate across scopes. Power add-ons (killer_power_addons) can only be required in a group or killer scope.',
    schema: z.strictObject({
      scope,
      category: z.enum(RULE_CATEGORIES),
      action: z.enum(['set', 'remove', 'add_exception', 'remove_exception']),
      slugs: slugs.min(1).describe('One required entity slug, or two or more candidate slugs (`any_of`).'),
      count: z.number().int().min(1).max(4).optional().describe('Minimum Survivors (survivor_*) or Killer slots (killer_*); defaults to 1 for "set".'),
      target: target.optional().describe('Required for add_exception and remove_exception.'),
    }),
    apply: (files, mutation, catalog) => mutateRequirement(files, mutation, catalog),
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
    apply: (files, { combo, ...mutation }, catalog) =>
      mutateComboRule(files, { ...mutation, combo: combo as unknown as ComboRuleMutation['combo'] }, catalog),
  }),
  team_constraints: define({
    description:
      'Set limits for the Survivor team. Only the limits you pass change; null removes a limit from this scope. Limits only tighten across scopes: the strictest value of General, every group of the killer and the Killer scope applies (warning overruled_team_limit). Within one scope, a per-perk override or targeted perkRepetitionExceptions entry may exceed that scope\'s own maxPerkRepetition.',
    schema: z.strictObject({
      scope,
      maxSurvivors: limit(1, 4).optional().describe('Maximum Survivors on the team (1-4; 4 = standard 4-survivor team).'),
      maxPerksPerSurvivor: limit(0, 4).optional().describe('Maximum perks each individual Survivor can equip (0-4; 0 = perkless).'),
      maxTotalPerks: limit(0, 16).optional().describe('Maximum total perks equipped across the entire Survivor team (0-16).'),
      maxPerkRepetition: limit(1, 4).optional().describe('Copies of one perk across the team; 4 means no limit.'),
      perkRepetitionOverrides: z
        .record(z.string(), limit(0, 4))
        .optional()
        .describe('Exceptions to maxPerkRepetition for all matchups in this scope, keyed by perk slug.'),
      perkRepetitionExceptions: z
        .array(
          z.strictObject({
            slug: z.string().describe('Survivor perk slug or English name.'),
            action: z.enum(['add', 'remove']),
            target,
            limit: z.number().int().min(0).max(4).optional().describe('Copies allowed for this target (0-4; defaults to 4 = unrestricted on "add").'),
          }),
        )
        .optional()
        .describe('Targeted exceptions to this scope\'s repetition limit on specific perks for one killer or group (General and Group scopes only).'),
      itemTypeCaps: z
        .partialRecord(z.enum(ITEM_TYPES), limit(0, 4))
        .optional()
        .describe('Items of one type across the team; 0 bans the type.'),
    }),
    apply: (files, { scope, ...patch }, catalog) => mutateTeamConstraints(files, { scope, patch }, catalog),
  }),
  killer_constraints: define({
    description:
      'Set Killer slot limits (`max_perks` 0-4, `max_power_addons` 0-2) in general.yaml, a group file, or a killer file. Only the limits you pass change; null removes a limit from this scope. Limits only tighten across scopes.',
    schema: z.strictObject({
      scope,
      maxPerks: limit(0, 4).optional().describe('Maximum perks the Killer can equip (0-4; 0 = perkless).'),
      maxPowerAddons: limit(0, 2).optional().describe('Maximum power add-ons the Killer can equip (0-2; 0 = no add-ons).'),
    }),
    apply: (files, { scope, ...patch }, catalog) => mutateKillerConstraints(files, { scope, patch }, catalog),
  }),
  killer_settings: define({
    description:
      "Edit a killer's own settings. Only the fields you pass change; null removes a setting. Lists replace the current list.",
    schema: z.strictObject({
      killerSlug: z.string(),
      disabled: z.boolean().nullable().optional().describe('true forbids playing this killer.'),
      maps: z
        .union([slugs, ...mapList])
        .nullable()
        .optional()
        .describe(
          'The complete list of maps: {"whitelist": [...]} allows only these ([] bans every map), {"blacklist": [...]} bans these. A plain list is a whitelist, except that an empty one allows every map, like null. Maps outside the pool stay unavailable. explain_killer_rules shows the current list.',
        ),
      notes: localizedText
        .nullable()
        .optional()
        .describe('Text, or a map per language such as {"en": "...", "ja": "..."}.'),
      antiFacecampPermitted: z.boolean().nullable().optional(),
      powerAddonBanRarities: z
        .array(z.enum(RARITIES))
        .nullable()
        .optional()
        .describe("Rarities of this killer's power add-ons to ban, on top of what its groups ban. Replaces the whole current list; mutate_rarity_ban changes single ones."),
    }),
    apply: (files, { killerSlug, ...patch }, catalog) => mutateKillerSettings(files, killerSlug, patch, catalog),
  }),
  general_notes: define({
    description:
      'Set the notes of the General rules, which are shown to players for every match. Notes of a group are set with mutate_group, those of a killer with mutate_killer_settings.',
    schema: z.strictObject({
      notes: localizedText.nullable().describe('Replaces the current notes: text, or a map per language such as {"en": "...", "ja": "..."}. null removes them.'),
    }),
    apply: (files, { notes }) => mutateGeneralNotes(files, notes),
  }),
  reasons: define({
    description:
      'Say why single entries of one file are banned, allowed, in the pool or excepted, or why a team limit is set, or remove such reasons. A reason is the YAML comment beside its entry, so it replaces a comment that is there. The entry must exist: ban or list it, record the exception, or set the limit first. Use the reasons the user gives; do not make them up. explain_killer_rules shows them where they decide a ruling, read_workspace_file shows all.',
    schema: z.strictObject({
      scope: z.discriminatedUnion('kind', [...scopes, z.strictObject({ kind: z.literal('pool') })]).describe('The file with the entries: general.yaml, one group, one killer, or pool.yaml.'),
      reasons: z
        .array(
          z.strictObject({
            entry: reasonedEntry,
            reason: z.string().max(TEXT_LIMITS.reason).nullable().describe('One line of text; null removes the reason.'),
          }),
        )
        .min(1),
    }),
    apply: (files, { scope, reasons }, catalog) =>
      reasons.reduce((current, reason) => mutateReason(current, { scope, ...reason }, catalog), files),
  }),
  repair_file: define({
    description:
      'Replace the complete text of one file that is broken: only while workspace_validate reports a yaml_syntax_error, schema_violation, unknown_key or misplaced_key error for it. Healthy files are refused: use the other mutate_* tools. Read the file first (read_workspace_file), correct only what the errors name, and keep every other line and comment as it is: whatever you leave out is deleted. The new text must have no such error. manifest.yaml is always refused, because it holds the slug and the visibility settings: ask the organizer to correct it. Creates no files.',
    schema: z.strictObject({
      path: z.string().describe('An existing file, such as "groups/s-tier.yaml".'),
      text: z.string().min(1).max(BUNDLE_LIMITS.maxFileBytes).describe('The complete corrected text of the file.'),
    }),
    apply: (files, repair, catalog) => repairFile(files, repair, catalog),
  }),
} satisfies Record<string, Mutation>;

type BatchableType = Exclude<keyof typeof SINGLE_MUTATIONS, 'group_delete' | 'repair_file'>;
/** Deleting a group needs the consent of the user, and a repair replaces a whole file: each is a call of its own. */
const BATCHABLE = Object.keys(SINGLE_MUTATIONS).filter((type) => type !== 'group_delete' && type !== 'repair_file') as BatchableType[];

export const MAX_BATCH_OPERATIONS = 50;

/** Runs one step of a batch. Its errors say which step it was. */
function atOperation<T>(index: number, type: string, run: () => T): T {
  try {
    return run();
  } catch (error) {
    const { status, body } = reportError(error);
    const { error: code, message, ...details } = body;
    const located = `operations[${index}] (${type}) failed, so nothing of the batch was saved: ${message}`;
    if (status === 500) throw new Error(located, { cause: error });
    throw new SandboxError(status, code, located, { ...details, operationIndex: index, operationType: type });
  }
}

/** Keyed by the `type` used over HTTP; the MCP tool is called `mutate_<type>`. */
export const MUTATIONS = {
  ...SINGLE_MUTATIONS,
  batch: define({
    description: `Apply 1 to ${MAX_BATCH_OPERATIONS} edits as one: all are saved together, or none when one fails, and the error names its operationIndex (from 0). Use it for the same change to many killers or groups, and for edits that belong together. Operations run in order, each on the result of those before it, so a group can be created and then given rules. group_delete and repair_file cannot be part of a batch.`,
    schema: z.strictObject({
      operations: z
        .array(
          z.strictObject({
            type: z
              .enum(BATCHABLE, { error: ({ input }) => `${JSON.stringify(input)} cannot be part of a batch; use one of: ${BATCHABLE.join(', ')}` })
              .describe('The name of a mutate_* tool without "mutate_".'),
            input: z.record(z.string(), z.unknown()).describe('The arguments of that tool, in the form it takes them.'),
          }),
        )
        .min(1)
        .max(MAX_BATCH_OPERATIONS),
    }),
    // Every step sees the catalog that the files are locked to by then, which catalog_version can change.
    apply: (files, { operations }) =>
      operations.reduce(
        (current, { type, input }, index) =>
          atOperation(index, type, () => {
            const { schema, apply }: Mutation = SINGLE_MUTATIONS[type];
            return apply(current, parseInput(schema, input), catalogOfFiles(current));
          }),
        files,
      ),
    report: ({ operations }) => ({ appliedCount: operations.length }),
  }),
} satisfies Record<string, Mutation>;

export type MutationType = keyof typeof MUTATIONS;

export async function runMutation(manager: McpWorkspace, type: string, input: unknown) {
  if (!Object.hasOwn(MUTATIONS, type)) {
    throw new SandboxError(400, 'invalid_request', `type must be one of: ${Object.keys(MUTATIONS).join(', ')}`);
  }
  const { schema, apply, preview, report }: Mutation = MUTATIONS[type as MutationType];
  const parsed = parseInput(schema, input);
  const unconfirmed = preview?.(await manager.refresh(), parsed);
  if (unconfirmed) return unconfirmed;
  const { changedFiles, snapshot } = await manager.applyMutation((files) => apply(files, parsed, catalogOfFiles(files)));
  return { changedFiles, revision: snapshot.revision, ...report?.(parsed), ...diagnosticsSummary(snapshot.compileResult) };
}
