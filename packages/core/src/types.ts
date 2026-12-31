import type { ItemType, LocalizedText, Rarity } from '@rbd/catalog';

/**
 * In-memory representation of a multi-file balancing workspace.
 * Keys are normalized relative POSIX paths (`manifest.yaml`, `groups/s-tier.yaml`).
 */
export type BalancingFileMap = Record<string, string>;

// ---------------------------------------------------------------------------
// Diagnostics
// ---------------------------------------------------------------------------

/** `info` states a fact about valid rules that may well be intended, such as an entry without effect. */
export type DiagnosticSeverity = 'error' | 'warning' | 'info';

export type DiagnosticCode =
  | 'invalid_path'
  | 'unknown_file'
  | 'missing_file'
  | 'yaml_syntax_error'
  | 'schema_violation'
  | 'unknown_key'
  | 'misplaced_key'
  | 'duplicate_definition'
  | 'file_name_mismatch'
  | 'unknown_slug'
  | 'unknown_item_type'
  | 'wrong_role'
  | 'wrong_killer_addon'
  | 'out_of_pool_reference'
  | 'conflicting_rule'
  | 'invalid_exception'
  | 'empty_whitelist'
  | 'whitelist_entry_banned'
  | 'whitelist_narrowed'
  | 'addon_item_banned'
  | 'redundant_ban'
  | 'duplicate_entry'
  | 'former_name'
  | 'ineffective_exception'
  | 'unused_exception'
  | 'category_fully_banned'
  | 'overruled_team_limit'
  | 'unsatisfiable_requirement'
  | 'unknown_catalog_version'
  | 'catalog_update_available'
  | 'duplicate_group'
  | 'duplicate_group_assignment'
  | 'undeclared_group'
  | 'exclusive_group_conflict'
  | 'too_many_groups'
  | 'diagnostics_truncated';

export interface ValidationDiagnostic {
  severity: DiagnosticSeverity;
  code: DiagnosticCode;
  /** Workspace-relative path, `hotfix` for a {@link HotfixOverlay}, or `workspace` for workspace-wide limits. */
  file: string;
  /** 1-based. */
  line?: number;
  /** 1-based. */
  column?: number;
  message: string;
  /** Likely intended values, best match first. */
  suggestions?: string[];
  /** What the diagnostic concerns, where the compiler knows. */
  affected?: DiagnosticSubject;
}

/** Complete, unlike `message`, which names only the first few killers. */
export interface DiagnosticSubject {
  killers?: string[];
  /** Slugs of the perks, items, add-ons, offerings or maps. */
  entities?: string[];
  category?: RuleCategory;
  /** The rules that keep it from having an effect, e.g. `general.yaml survivor.perks.blacklist`. */
  blockedBy?: string[];
}

// ---------------------------------------------------------------------------
// Provenance
// ---------------------------------------------------------------------------

export type RuleStatus = 'allowed' | 'banned' | 'out_of_pool';
export type RuleLayer = 'catalog' | 'pool' | 'general' | 'group' | 'killer' | 'hotfix';

/** The kinds of restriction that can prohibit an entity. */
export type RestrictionKind =
  | 'blacklist'
  | 'whitelist'
  | 'rarity'
  /** `item_type_caps` sets the limit of the item's type to 0. */
  | 'item_type_cap'
  /** No item of the add-on's type is allowed. The check points at a rule that bans such items. */
  | 'no_item'
  | 'require'
  | 'perk_repetition'
  | 'combo'
  | 'maps'
  | 'killer_disabled'
  | 'hotfix'
  | 'pool';

/** Who an exception is recorded for: one killer, or every killer of a group. */
export interface ExceptionTarget {
  killer?: string;
  group?: string;
}

/** The exception that lifts a restriction for one matchup. */
export interface AppliedException extends ExceptionTarget {
  /** The entity it names, for whitelist and rarity exceptions. */
  slug?: string;
  /** Path of the exception inside `file`. */
  path: (string | number)[];
  /** The organizer's inline YAML comment, if any. */
  reason?: string;
}

/**
 * One rule's verdict on one entity in one matchup.
 *
 * - `banned`: the rule prohibits it (a single one is enough).
 * - `exempt`: the rule would prohibit it, but an exception recorded on the rule lifts it here.
 * - `listed`: a whitelist names it, so it passes that whitelist.
 */
export interface RestrictionCheck {
  kind: RestrictionKind;
  outcome: 'banned' | 'exempt' | 'listed';
  layer: RuleLayer;
  file: string;
  /** Path of the rule inside `file`: the list entry, the whitelist, or the rarity ban. */
  path?: (string | number)[];
  /** The organizer's inline YAML comment when there is one, otherwise a generated explanation. */
  reason?: string;
  /** For rarity bans, and for whitelists that let the entity through by its rarity. */
  rarity?: string;
  /** Set when `outcome` is `exempt`. */
  exception?: AppliedException;
}

export interface RuleProvenance {
  status: RuleStatus;
  /** The deciding rule: the first that bans, or what admitted the entity. */
  layer: RuleLayer;
  file: string;
  /** The organizer's inline YAML comment when there is one, otherwise a generated explanation. */
  reason?: string;
  /** Every rule that covers the entity in this matchup, in evaluation order. Absent when none does. */
  checks?: RestrictionCheck[];
  /** Only where a {@link HotfixRuling} decides: the ruling of the files, which returns once it is withdrawn. */
  normal?: RuleProvenance;
  /**
   * Only in a public projection, where `normal` would name a hidden rule: the result of the files alone.
   * Players could read it from the effective rules before the ruling, so it reveals nothing more.
   */
  normalStatus?: RuleStatus;
}

export type ConstraintProvenance = Omit<RuleProvenance, 'status'>;

// ---------------------------------------------------------------------------
// Compiled ruleset (JSON-serializable IR)
// ---------------------------------------------------------------------------

export interface VisibilityPolicy {
  showGeneralRules: boolean;
  /** Group definitions, their rules and which killers belong to them. */
  showGroups: boolean;
  showKillerOverrides: boolean;
  /** Organizer notes appear next to the build in the Build Crafter, not only on the rules page. */
  showNotesInCrafter: boolean;
  /** Visitors can copy or download what they see as text. Rulesets compiled before the flag lack it. */
  allowTextExport: boolean;
  /** Visitors can have the source files and the compiled rules. Has no effect without `allowTextExport`. */
  allowDataDownload: boolean;
}

export type RuleListKind = 'blacklist' | 'whitelist';

/** The maps a file lists: the only ones it lets through (`whitelist`), or the ones it rules out. */
export interface MapList {
  list: RuleListKind;
  slugs: string[];
}

/** In the order people read them, on every page and in the rulebook. */
export const RULE_CATEGORIES = [
  'killer_perks',
  'killer_power_addons',
  'survivor_perks',
  'survivor_items',
  'survivor_item_addons',
  'killer_offerings',
  'survivor_offerings',
] as const;
export type RuleCategory = (typeof RULE_CATEGORIES)[number];

/** The categories whose entries can be banned by rarity. */
export const RARITY_CATEGORIES = ['killer_power_addons', 'survivor_item_addons'] as const satisfies readonly RuleCategory[];
export type RarityCategory = (typeof RARITY_CATEGORIES)[number];

/**
 * An exception recorded on a restriction. It names a killer or a group (`target`), an entity (`slug`),
 * or both:
 * - on a blacklist entry: the target only; the entry is the entity;
 * - on a whitelist: an unlisted entity and the target;
 * - on a rarity ban: an entity, a target, or both.
 */
export interface RuleException extends ExceptionTarget {
  slug?: string;
}

export interface RarityBan {
  rarity: Rarity;
  except: RuleException[];
}

/** A whitelist entry that lets every add-on of a rarity through, or only those for one type of item. */
export interface RarityAllowance {
  rarity: Rarity;
  /** Only for item add-ons. */
  itemType?: ItemType;
}

/** A rarity as an authored whitelist has it, which may mix rarities with slugs. */
export interface ListedRarity extends RarityAllowance {
  /** Its position in the whole list of the file. */
  index: number;
}

export interface BlacklistEntry {
  slug: string;
  /** Targets only. */
  except: RuleException[];
}

export interface RequiredEntry {
  /** One required entity (`slug`), or two or more candidates (`any_of`). */
  slugs: string[];
  /** Minimum survivors (for survivor categories) or equipped slots (for killer categories); >= 1. */
  count: number;
  /** Targets only. */
  except: RuleException[];
}

/** One authored rule block, as written in a single file. Each scope answers only for itself. */
export interface RuleBlock {
  /** `undefined` when the block only bans rarities or requires entries. */
  list?: RuleListKind;
  /** Blacklist entries with their exceptions; empty for whitelists. */
  blacklist: BlacklistEntry[];
  /** Slugs the whitelist names; empty for blacklists. {@link whitelistRarities} may let more through. */
  whitelist: string[];
  /** Rarities the whitelist lets through. Absent when it names none. */
  whitelistRarities?: ListedRarity[];
  /** Whitelist exceptions: unlisted entities permitted for a killer or group. */
  whitelistExceptions: RuleException[];
  banRarities: RarityBan[];
  /** Equipment requirements authored in this scope. */
  require: RequiredEntry[];
}

export interface PerkRepetitionException extends ExceptionTarget {
  slug: string;
  /** Copies allowed for this target (0..4; omitted in YAML defaults to 4). */
  limit: number;
}

export interface TeamConstraintValues {
  maxSurvivors?: number;
  maxPerksPerSurvivor?: number;
  maxTotalPerks?: number;
  maxPerkRepetition?: number;
  perkRepetitionOverrides: Record<string, number>;
  /** Targeted exceptions to perk repetition limits (authored scopes only). */
  perkRepetitionExceptions?: PerkRepetitionException[];
  itemTypeCaps: Partial<Record<ItemType, number>>;
}

export interface KillerConstraintValues {
  maxPerks?: number;
  maxPowerAddons?: number;
}

/** Rules authored in one scope file. Absent categories inherit unchanged. */
export interface ScopeRules {
  notes?: LocalizedText;
  teamConstraints?: TeamConstraintValues;
  killerConstraints?: KillerConstraintValues;
  rules: Partial<Record<RuleCategory, RuleBlock>>;
  survivorCombos: ComboBan[];
  survivorTeamCombos: ComboBan[];
  killerCombos: ComboBan[];
}

/** An authored combination ban. Combination bans accumulate across scopes. */
export interface ComboBan {
  perks: string[];
  /** Targets only. */
  except: RuleException[];
}

/** Final verdict for every entity of one category, after all layers are applied. */
export interface EffectiveRules {
  allowed: string[];
  banned: string[];
  outOfPool: string[];
  /** Keyed by entity slug. Absent in public projections that hide any rule layer. */
  provenance?: Record<string, RuleProvenance>;
}

/** A combination ban in force for a matchup. Combinations lifted by an exception are left out. */
export interface ComboRule {
  perks: string[];
  provenance?: RuleProvenance;
}

/** An equipment requirement in force for a matchup. Requirements lifted by an exception are left out. */
export interface EffectiveRequirement {
  /** One required entity, or two or more candidates of which at least `count` must be equipped. */
  slugs: string[];
  /** Minimum survivors (for survivor categories) or equipped slots (for killer categories). */
  count: number;
  provenance?: RuleProvenance;
}

export interface EffectiveTeamConstraints extends Omit<TeamConstraintValues, 'perkRepetitionExceptions'> {
  /** Always resolved; 4 means standard 4-survivor team. */
  maxSurvivors: number;
  /** Always resolved; 4 means standard 4 perks per survivor. */
  maxPerksPerSurvivor: number;
  /** Always resolved; 16 means unrestricted across 4 survivors. */
  maxTotalPerks: number;
  /** Always resolved; 4 means unrestricted. */
  maxPerkRepetition: number;
  /** Keyed by YAML path, e.g. `max_perk_repetition` or `item_type_caps.med_kit`. */
  provenance?: Record<string, ConstraintProvenance>;
}

export interface EffectiveKillerConstraints {
  /** Always resolved; 4 means unrestricted. */
  maxPerks: number;
  /** Always resolved; 2 means unrestricted. */
  maxPowerAddons: number;
  /** Keyed by YAML path, e.g. `killer.max_perks` or `killer.max_power_addons`. */
  provenance?: Record<string, ConstraintProvenance>;
}

export interface EffectiveScope {
  rules: Record<RuleCategory, EffectiveRules>;
  /** Keyed by category; categories without requirements are omitted. */
  requirements?: Partial<Record<RuleCategory, EffectiveRequirement[]>>;
  survivorCombos: ComboRule[];
  survivorTeamCombos: ComboRule[];
  killerCombos: ComboRule[];
  teamConstraints: EffectiveTeamConstraints;
  killerConstraints: EffectiveKillerConstraints;
}

export interface CompiledKiller extends EffectiveScope {
  killerSlug: string;
  /** `banned` = disabled by a killer file or hotfix; `out_of_pool` = removed by `pool.yaml`. */
  status: RuleStatus;
  provenance?: RuleProvenance;
  /** The groups the killer belongs to, in the order `groups/assignment.yaml` declares them. */
  groupSlugs?: string[];
  antiFacecampPermitted: boolean;
  notes?: LocalizedText;
  /** True when the killer file rules out maps: with a whitelist, or a blacklist that names any. */
  mapsRestricted: boolean;
  /** The list of maps in the killer file. Absent without one, and in rulesets compiled before it was recorded. */
  mapList?: MapList;
  maps: EffectiveRules;
  /** What `killers/<slug>.yaml` itself declares, if the file exists. */
  overrides?: ScopeRules;
}

/** A group of killers. A killer may belong to several; the order of groups carries no meaning. */
export interface CompiledGroup extends ScopeRules {
  slug: string;
  name: LocalizedText;
  color?: string;
  killerSlugs: string[];
}

export interface CompiledPool {
  /** Catalog version the selection was made against; newer catalog content needs an inclusion. */
  selectedFromCatalog: string;
  untilChapter?: string;
  untilDate?: string;
  excludeChapters: string[];
  /** Entities explicitly switched off in `pool.yaml`. */
  disabled: Record<PoolCategory, string[]>;
  /** Entities explicitly adopted in `pool.yaml` (pool exceptions). */
  included: Record<PoolCategory, string[]>;
  /**
   * The list of maps in `pool.yaml`. A blacklist is written as `maps.blacklist` or `disabled_maps`, and is
   * part of `disabled.maps` too. Absent without one, and in rulesets compiled before it was recorded.
   */
  mapList?: MapList;
  /** Every entity removed by any pool rule, including the explicit ones. */
  outOfPool: Record<PoolCategory, string[]>;
}

export const POOL_CATEGORIES = [
  'killers',
  'perks',
  'items',
  'addons',
  'offerings',
  'maps',
] as const;
export type PoolCategory = (typeof POOL_CATEGORIES)[number];

export interface ChangelogEntry {
  version: string;
  date?: string;
  title?: LocalizedText;
  /** Markdown; a map when the workspace has `changelog/<version>.<locale>.md` files. */
  body: LocalizedText;
  /** With several language files, the one without a locale suffix if there is one. */
  file: string;
}

/** What a {@link HotfixRuling} can rule on. A shared offering is ruled on separately for either side. */
export type HotfixCategory = RuleCategory | 'maps';

/** One entity, against every killer or against one. At most one ruling exists per target. */
export interface HotfixTarget {
  category: HotfixCategory;
  slug: string;
  /** Absent: every killer, and builds that face no particular one. */
  killer?: string;
}

/**
 * A temporary ruling that replaces whatever the files say about the use of one entity, pool included.
 * It changes nothing else: limits, combination bans, requirements and the rules of the game still hold.
 */
export interface HotfixRuling extends HotfixTarget {
  verdict: 'allowed' | 'banned';
  /** Shown to players. */
  reason?: string;
}

/** A killer that a hotfix disables. */
export interface DisabledKiller {
  killer: string;
  reason?: string;
}

/**
 * Temporary overlay on a published version, managed on the website. It outlives new versions until it is
 * withdrawn. `rulings` apply after the files are evaluated, and one for a killer goes before one for every
 * killer. The `banned…` lists are the older form: bans for everyone, evaluated with the rules of the files.
 */
export interface HotfixOverlay {
  rulings?: HotfixRuling[];
  disabledKillers?: string[];
  /** By killer. Overlays from before it existed have one `reason` for everything: see `disabledKillerEntries`. */
  disabledKillerReasons?: Record<string, string>;
  bannedSurvivorPerks?: string[];
  bannedKillerPerks?: string[];
  bannedItems?: string[];
  /** Survivor item add-ons and killer power add-ons. */
  bannedAddons?: string[];
  bannedOfferings?: string[];
  bannedMaps?: string[];
  globalNotesOverride?: LocalizedText;
  reason?: string;
}

export interface CompiledRuleset {
  kind: 'compiled';
  schemaVersion: 3;
  /** The locked catalog version (`catalog_version` in `manifest.yaml`). */
  catalogVersion: string;
  slug: string;
  name: LocalizedText;
  description?: LocalizedText;
  /** Newest changelog version, if the workspace has a changelog. */
  version?: string;
  visibility: VisibilityPolicy;
  pool: CompiledPool;
  general: ScopeRules;
  /** Pool + general + hotfix, for builds that are not tied to a specific killer. */
  baseline: EffectiveScope;
  groups: CompiledGroup[];
  /**
   * Sets of groups of which a killer may hold only one, as `groups/assignment.yaml` declares them.
   * Authors only: never part of a public projection.
   */
  exclusiveGroups?: string[][];
  killers: Record<string, CompiledKiller>;
  /** Newest first. */
  changelog: ChangelogEntry[];
  hotfix?: HotfixOverlay;
}

export interface CompileResult {
  ok: boolean;
  /** `null` whenever `diagnostics` contains an error. */
  ruleset: CompiledRuleset | null;
  diagnostics: ValidationDiagnostic[];
}

// ---------------------------------------------------------------------------
// Public projection
// ---------------------------------------------------------------------------

/** `null` means no limit. */
export interface LimitChange {
  /** YAML path, as in the provenance of limits: `max_perk_repetition`, `item_type_caps.med_kit`, `killer.max_perks`. */
  key: string;
  before: number | null;
  after: number | null;
}

/** Counts of an equipment requirement; 0 where it is not in force. */
export interface RequirementDelta {
  slugs: string[];
  before: number;
  after: number;
}

/** How one effective scope differs from another. Categories and kinds without a difference are left out. */
export interface ScopeDelta {
  /** Entities that became banned, and banned ones that became allowed. */
  rules: Partial<Record<RuleCategory, { banned: string[]; allowed: string[] }>>;
  requirements: Partial<Record<RuleCategory, RequirementDelta[]>>;
  /** Perks of the combination bans that came into force, and of those that were lifted. */
  combos: Partial<Record<'survivorCombos' | 'survivorTeamCombos' | 'killerCombos', { added: string[][]; lifted: string[][] }>>;
  limits: LimitChange[];
}

/** One group as its killers face it, before rules of their own or of other groups. */
export interface GroupEffect {
  /** General + the group + hotfix, without provenance. Power add-ons are those of the group's killers. */
  scope: EffectiveScope;
  /** Compared with General + hotfix. */
  delta: ScopeDelta;
}

export interface PublicRulesetProjection
  extends Omit<CompiledRuleset, 'kind' | 'general' | 'baseline' | 'groups' | 'exclusiveGroups' | 'hotfix'> {
  kind: 'public';
  /** Present only when `showGeneralRules` is on. */
  general?: ScopeRules;
  /** Present only when `showGeneralRules` is on. */
  baseline?: EffectiveScope;
  /** Present only when `showGroups` is on. */
  groups?: CompiledGroup[];
  /**
   * What each group amounts to on top of the General rules, by group slug. Present only when both
   * `showGeneralRules` and `showGroups` are on. Older projections lack it.
   */
  groupEffects?: Record<string, GroupEffect>;
  /** `rulings` and `killerBans` leave out what is dormant because its killer is not playable anyway. */
  hotfix?: { reason?: string; notes?: LocalizedText; rulings?: HotfixRuling[]; killerBans?: DisabledKiller[] };
}

export type AnyRuleset = CompiledRuleset | PublicRulesetProjection;

// ---------------------------------------------------------------------------
// Builds
// ---------------------------------------------------------------------------

export interface KillerBuildSlot {
  killerSlug: string;
  /** Up to 4. */
  perks: (string | null)[];
  /** Up to 2. */
  addons: (string | null)[];
  offering?: string | null;
  playerLabel?: string;
}

/** Which Survivor character is played doesn't matter, so builds don't include it. */
export interface SurvivorBuildSlot {
  /** Up to 4. */
  perks: (string | null)[];
  item?: string | null;
  /** Up to 2. */
  addons: (string | null)[];
  offering?: string | null;
  playerLabel?: string;
}

export interface SoloKillerBuild {
  mode: 'solo_killer';
  killer: KillerBuildSlot;
}

export interface SoloSurvivorBuild {
  mode: 'solo_survivor';
  againstKillerSlug?: string | null;
  survivor: SurvivorBuildSlot;
}

/** A team of Survivors. */
export interface SurvivorSquadBuild {
  mode: 'survivor_squad';
  /** Decides which rules apply, as in SoloSurvivorBuild. */
  againstKillerSlug?: string | null;
  /** Up to 4. */
  survivors: SurvivorBuildSlot[];
}

export type BuildLoadout = SoloKillerBuild | SoloSurvivorBuild | SurvivorSquadBuild;
export type BuildMode = BuildLoadout['mode'];

export interface BuildSlotRef {
  role: 'killer' | 'survivor';
  /** Set when `role` is `survivor` (0-3 for squads, always 0 for solo survivor builds). */
  survivorIndex?: number;
  slotType: 'character' | 'perk' | 'item' | 'addon' | 'offering';
  /** Set for perk and add-on slots. */
  slotIndex?: number;
}

export type BuildViolationCode =
  // Base game legality
  | 'too_many_survivors'
  | 'too_many_perks'
  | 'too_many_addons'
  | 'unknown_entity'
  | 'wrong_role'
  | 'duplicate_perk'
  | 'duplicate_addon'
  | 'addon_wrong_killer'
  | 'addon_wrong_item_type'
  | 'addon_without_item'
  // Ruleset legality
  | 'killer_disabled'
  | 'killer_out_of_pool'
  | 'perk_banned'
  | 'perk_out_of_pool'
  | 'item_banned'
  | 'item_out_of_pool'
  | 'addon_banned'
  | 'addon_out_of_pool'
  | 'offering_banned'
  | 'offering_out_of_pool'
  | 'combo_banned'
  | 'team_combo_banned'
  | 'perk_repetition_exceeded'
  | 'team_perk_cap_exceeded'
  | 'item_type_cap_exceeded'
  | 'killer_required_missing'
  | 'killer_required_any_missing'
  | 'survivor_required_missing'
  | 'survivor_required_any_missing';

export interface BuildViolation {
  code: BuildViolationCode;
  /** The slot to highlight first. */
  slotRef: BuildSlotRef;
  /** Every slot involved, including `slotRef`, for rules spanning several slots. */
  relatedSlotRefs?: BuildSlotRef[];
  /** Slugs of the offending entities, for icons or re-localization. */
  entitySlugs: string[];
  /** `violation.<code>` */
  i18nKey: string;
  /** Display-ready values; entity names are resolved in the requested locale. */
  i18nParams: Record<string, string | number>;
  /** English fallback text. */
  message: string;
  /** Absent for base game violations and for rulesets that hide rule layers. */
  provenance?: RuleProvenance;
}

export interface RulesetRef {
  slug: string;
  version?: string;
}

export interface BuildValidationResult {
  isValid: boolean;
  mode: BuildMode;
  rulesetRef?: RulesetRef;
  violations: BuildViolation[];
}
