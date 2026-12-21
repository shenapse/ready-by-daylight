import type { ItemType, LocalizedText, PerkTag, Rarity } from '@rbd/catalog';

/**
 * In-memory representation of a multi-file balancing workspace.
 * Keys are normalized relative POSIX paths (`manifest.yaml`, `tiers/s-tier.yaml`).
 */
export type BalancingFileMap = Record<string, string>;

// ---------------------------------------------------------------------------
// Diagnostics
// ---------------------------------------------------------------------------

export type DiagnosticSeverity = 'error' | 'warning';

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
  | 'unknown_perk_tag'
  | 'wrong_role'
  | 'wrong_killer_addon'
  | 'out_of_pool_reference'
  | 'conflicting_rule'
  | 'duplicate_tier'
  | 'duplicate_tier_assignment'
  | 'undeclared_tier'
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
}

// ---------------------------------------------------------------------------
// Provenance
// ---------------------------------------------------------------------------

export type RuleStatus = 'allowed' | 'banned' | 'out_of_pool';
export type RuleLayer = 'catalog' | 'pool' | 'general' | 'tier' | 'killer' | 'hotfix';

export interface RuleProvenance {
  status: RuleStatus;
  layer: RuleLayer;
  file: string;
  /** The organizer's inline YAML comment when there is one, otherwise a generated explanation. */
  reason?: string;
}

export type ConstraintProvenance = Omit<RuleProvenance, 'status'>;

// ---------------------------------------------------------------------------
// Compiled ruleset (JSON-serializable IR)
// ---------------------------------------------------------------------------

export interface VisibilityPolicy {
  showGeneralRules: boolean;
  showTiers: boolean;
  showTierAssignments: boolean;
  showKillerOverrides: boolean;
  allowDataDownload: boolean;
}

export type RuleMode = 'delta' | 'whitelist';

export const RULE_CATEGORIES = [
  'survivor_perks',
  'killer_perks',
  'survivor_items',
  'survivor_item_addons',
  'killer_power_addons',
  'survivor_offerings',
  'killer_offerings',
] as const;
export type RuleCategory = (typeof RULE_CATEGORIES)[number];

/** One authored rule block, as written in a single file (before inheritance). */
export interface RuleBlock {
  mode: RuleMode;
  ban: string[];
  allow: string[];
  banRarities: Rarity[];
}

export interface TeamConstraintValues {
  maxPerkRepetition?: number;
  perkRepetitionOverrides: Record<string, number>;
  itemTypeCaps: Partial<Record<ItemType, number>>;
  teamPerkTagCaps: Partial<Record<PerkTag, number>>;
  individualPerkTagCaps: Partial<Record<PerkTag, number>>;
}

/** Rules authored in one scope file. Absent categories inherit unchanged. */
export interface ScopeRules {
  notes?: LocalizedText;
  teamConstraints?: TeamConstraintValues;
  rules: Partial<Record<RuleCategory, RuleBlock>>;
  survivorCombos: string[][];
  survivorTeamCombos: string[][];
  killerCombos: string[][];
  /** Whether this scope discards inherited combo bans instead of adding to them. */
  replacesSurvivorCombos: boolean;
  replacesKillerCombos: boolean;
}

/** Final verdict for every entity of one category, after all layers are applied. */
export interface EffectiveRules {
  allowed: string[];
  banned: string[];
  outOfPool: string[];
  /** Keyed by entity slug. Absent in public projections that hide any rule layer. */
  provenance?: Record<string, RuleProvenance>;
}

export interface ComboRule {
  perks: string[];
  provenance?: RuleProvenance;
}

export interface EffectiveTeamConstraints extends TeamConstraintValues {
  /** Always resolved; 4 means unrestricted. */
  maxPerkRepetition: number;
  /** Keyed by YAML path, e.g. `max_perk_repetition` or `item_type_caps.med_kit`. */
  provenance?: Record<string, ConstraintProvenance>;
}

export interface EffectiveScope {
  rules: Record<RuleCategory, EffectiveRules>;
  survivorCombos: ComboRule[];
  survivorTeamCombos: ComboRule[];
  killerCombos: ComboRule[];
  teamConstraints: EffectiveTeamConstraints;
}

export interface CompiledKiller extends EffectiveScope {
  killerSlug: string;
  /** `banned` = disabled by a killer file or hotfix; `out_of_pool` = removed by `pool.yaml`. */
  status: RuleStatus;
  provenance?: RuleProvenance;
  tierSlug?: string;
  antiFacecampPermitted: boolean;
  notes?: LocalizedText;
  /** True when the killer file restricts play to a specific map list. */
  mapsRestricted: boolean;
  maps: EffectiveRules;
  /** What `killers/<slug>.yaml` itself declares, if the file exists. */
  overrides?: ScopeRules;
}

export interface CompiledTier extends ScopeRules {
  slug: string;
  name: LocalizedText;
  color?: string;
  killerSlugs: string[];
}

export interface CompiledPool {
  untilChapter?: string;
  untilDate?: string;
  excludeChapters: string[];
  /** Entities explicitly switched off in `pool.yaml`. */
  disabled: Record<PoolCategory, string[]>;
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

/** Emergency overlay applied on top of a published version by the Production UI. */
export interface HotfixOverlay {
  disabledKillers?: string[];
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
  schemaVersion: 1;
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
  tiers: CompiledTier[];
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

export interface PublicRulesetProjection
  extends Omit<CompiledRuleset, 'kind' | 'general' | 'baseline' | 'tiers' | 'hotfix'> {
  kind: 'public';
  /** Present only when `showGeneralRules` is on. */
  general?: ScopeRules;
  /** Present only when `showGeneralRules` is on. */
  baseline?: EffectiveScope;
  /** Present only when `showTiers` and `showTierAssignments` are both on. */
  tiers?: CompiledTier[];
  hotfix?: { reason?: string; notes?: LocalizedText };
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

export interface FullSquadBuild {
  mode: 'full_squad';
  killer: KillerBuildSlot;
  /** Up to 4. */
  survivors: SurvivorBuildSlot[];
}

/** A team of Survivors without a Killer loadout. */
export interface SurvivorSquadBuild {
  mode: 'survivor_squad';
  /** Decides which rules apply, as in SoloSurvivorBuild. */
  againstKillerSlug?: string | null;
  /** Up to 4. */
  survivors: SurvivorBuildSlot[];
}

export type BuildLoadout = SoloKillerBuild | SoloSurvivorBuild | FullSquadBuild | SurvivorSquadBuild;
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
  | 'item_type_cap_exceeded'
  | 'team_perk_tag_cap_exceeded'
  | 'individual_perk_tag_cap_exceeded';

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
