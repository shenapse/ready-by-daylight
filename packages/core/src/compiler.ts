import { type GameCatalog, getCatalog, type Rarity } from '@rbd/catalog';
import { type EntityKind, entitiesOf, entityPool } from './entities.js';
import { CATALOG_FILE, HOTFIX_FILE } from './paths.js';
import { hasErrors, type ParsedWorkspace, parseWorkspace, validateHotfix } from './parser.js';
import type { AuthoredScope, ComboKind } from './scope.js';
import type { YamlPath } from './source.js';
import {
  type BalancingFileMap,
  type ComboRule,
  type CompiledKiller,
  type CompiledRuleset,
  type CompiledTier,
  type CompileResult,
  type EffectiveRules,
  type EffectiveScope,
  type EffectiveTeamConstraints,
  type HotfixOverlay,
  RULE_CATEGORIES,
  type RuleCategory,
  type RuleProvenance,
  type VisibilityPolicy,
} from './types.js';
import { comboKey, compareStrings, sortedRecord } from './util.js';

export interface CompileOptions {
  catalog?: GameCatalog;
  hotfix?: HotfixOverlay;
}

/** Applied when `manifest.yaml` omits a flag: hide tier structure and raw data unless opted in. */
export const DEFAULT_VISIBILITY: VisibilityPolicy = {
  showGeneralRules: true,
  showTiers: false,
  showTierAssignments: false,
  showKillerOverrides: true,
  allowDataDownload: false,
};

/** Perk copies allowed across a 4-survivor team when nothing restricts them. */
export const UNRESTRICTED_PERK_REPETITION = 4;

/**
 * Compiles a workspace into its effective per-killer rules.
 *
 * Layers apply in order: catalog, `pool.yaml`, `general.yaml`, tier file, killer file, hotfix.
 * Entities removed by the pool can never be re-enabled by a later layer.
 */
export function compileRuleset(
  files: BalancingFileMap,
  { catalog = getCatalog(), hotfix }: CompileOptions = {},
): CompileResult {
  const { workspace, diagnostics } = parseWorkspace(files, catalog);
  if (hotfix) diagnostics.push(...validateHotfix(hotfix, catalog));
  const { manifest, general } = workspace;
  if (hasErrors(diagnostics) || !manifest || !general) {
    return { ok: false, ruleset: null, diagnostics };
  }
  return {
    ok: true,
    ruleset: new Compiler(catalog, workspace, hotfix).compile(manifest.data, general),
    diagnostics,
  };
}

const HOTFIX_BANS: Record<RuleCategory, keyof HotfixOverlay> = {
  survivor_perks: 'bannedSurvivorPerks',
  killer_perks: 'bannedKillerPerks',
  survivor_items: 'bannedItems',
  survivor_item_addons: 'bannedAddons',
  killer_power_addons: 'bannedAddons',
  survivor_offerings: 'bannedOfferings',
  killer_offerings: 'bannedOfferings',
};

type Manifest = NonNullable<ParsedWorkspace['manifest']>['data'];

class Compiler {
  constructor(
    private readonly catalog: GameCatalog,
    private readonly workspace: ParsedWorkspace,
    private readonly hotfix: HotfixOverlay | undefined,
  ) {}

  compile(manifest: Manifest, general: AuthoredScope): CompiledRuleset {
    const { workspace, catalog, hotfix } = this;
    const tiers = this.#tiers();
    const tierOf = new Map(tiers.flatMap((tier) => tier.killerSlugs.map((k) => [k, tier.slug])));
    const visibility = manifest.visibility ?? {};

    return {
      kind: 'compiled',
      schemaVersion: 1,
      catalogVersion: catalog.version,
      slug: manifest.slug,
      name: manifest.name,
      description: manifest.description,
      version: workspace.changelog[0]?.version,
      visibility: {
        showGeneralRules: visibility.show_general_rules ?? DEFAULT_VISIBILITY.showGeneralRules,
        showTiers: visibility.show_tiers ?? DEFAULT_VISIBILITY.showTiers,
        showTierAssignments:
          visibility.show_tier_assignments ?? DEFAULT_VISIBILITY.showTierAssignments,
        showKillerOverrides:
          visibility.show_killer_overrides ?? DEFAULT_VISIBILITY.showKillerOverrides,
        allowDataDownload: visibility.allow_data_download ?? DEFAULT_VISIBILITY.allowDataDownload,
      },
      pool: workspace.resolvedPool.compiled,
      general: {
        ...general.rules,
        notes: hotfix?.globalNotesOverride ?? general.rules.notes,
      },
      baseline: this.#effectiveScope([general]),
      tiers,
      killers: Object.fromEntries(
        Object.keys(catalog.killers)
          .sort(compareStrings)
          .map((slug) => [slug, this.#killer(slug, general, tierOf.get(slug))]),
      ),
      changelog: workspace.changelog,
      hotfix,
    };
  }

  #tiers(): CompiledTier[] {
    const assignment = this.workspace.assignment?.data;
    return (assignment?.tiers ?? []).map(({ slug, name, color }) => ({
      ...(this.workspace.tiers.get(slug)?.rules ?? {
        rules: {},
        survivorCombos: [],
        survivorTeamCombos: [],
        killerCombos: [],
        replacesSurvivorCombos: false,
        replacesKillerCombos: false,
      }),
      slug,
      name: name ?? slug,
      color,
      killerSlugs: assignment?.assignments?.[slug] ?? [],
    }));
  }

  #killer(slug: string, general: AuthoredScope, tierSlug: string | undefined): CompiledKiller {
    const tier = tierSlug === undefined ? undefined : this.workspace.tiers.get(tierSlug);
    const killer = this.workspace.killers.get(slug);
    const layers = [general, tier, killer?.scope].filter((layer) => layer !== undefined);
    const provenance = this.#killerProvenance(slug);
    return {
      killerSlug: slug,
      status: provenance.status,
      provenance,
      tierSlug,
      antiFacecampPermitted: killer?.doc.data.anti_facecamp_permitted ?? false,
      notes: killer?.doc.data.notes,
      mapsRestricted: (killer?.doc.data.maps?.length ?? 0) > 0,
      maps: this.#maps(slug),
      overrides: killer?.scope.rules,
      ...this.#effectiveScope(layers, slug),
    };
  }

  #killerProvenance(slug: string): RuleProvenance {
    const removed = this.workspace.resolvedPool.removed.killers.get(slug);
    if (removed) return removed;
    if (this.hotfix?.disabledKillers?.includes(slug)) return this.#hotfixBan('disabledKillers');
    const doc = this.workspace.killers.get(slug)?.doc;
    if (doc?.data.disabled) {
      return {
        status: 'banned',
        layer: 'killer',
        file: doc.file,
        reason: doc.source.commentAt(['disabled']) ?? 'Killer is disabled',
      };
    }
    return catalogDefault();
  }

  #maps(killerSlug: string): EffectiveRules {
    const doc = this.workspace.killers.get(killerSlug)?.doc;
    const verdicts = this.#initialVerdicts('map');
    const listed = doc?.data.maps ?? [];
    if (doc && listed.length > 0) {
      const listedIndex = new Map<string, number>();
      for (let i = 0; i < listed.length; i++) {
        const slug = listed[i]!;
        if (!listedIndex.has(slug)) listedIndex.set(slug, i);
      }
      setVerdicts(verdicts, (slug) => {
        const index = listedIndex.get(slug);
        return {
          status: index !== undefined ? 'allowed' : 'banned',
          layer: 'killer',
          file: doc.file,
          reason:
            index !== undefined
              ? (doc.source.commentAt(['maps', index]) ?? 'Listed in maps')
              : 'Not listed in maps',
        };
      });
    }
    this.#applyHotfix(verdicts, 'bannedMaps');
    return toEffectiveRules(verdicts);
  }

  #effectiveScope(layers: AuthoredScope[], killerSlug?: string): EffectiveScope {
    const rules = {} as Record<RuleCategory, EffectiveRules>;
    for (const category of RULE_CATEGORIES) {
      rules[category] = this.#effectiveRules(category, layers, killerSlug);
    }
    return {
      rules,
      survivorCombos: mergeCombos(layers, 'survivorCombos'),
      survivorTeamCombos: mergeCombos(layers, 'survivorTeamCombos'),
      killerCombos: mergeCombos(layers, 'killerCombos'),
      teamConstraints: mergeConstraints(layers),
    };
  }

  /** Killers governed by the same rule blocks share one result object. */
  #effectiveRules(
    category: RuleCategory,
    allLayers: AuthoredScope[],
    killerSlug: string | undefined,
  ): EffectiveRules {
    const layers = allLayers.filter((layer) => layer.rules.rules[category]);
    const owner = category === 'killer_power_addons' ? killerSlug : undefined;
    const key = [category, owner, ...layers.map((layer) => layer.file)].join('|');
    let rules = this.#resolved.get(key);
    if (!rules) {
      const verdicts = this.#initialVerdicts(category, owner);
      for (const layer of layers) applyRuleBlock(verdicts, layer, category, this.#rarities);
      this.#applyHotfix(verdicts, HOTFIX_BANS[category]);
      rules = toEffectiveRules(verdicts);
      this.#resolved.set(key, rules);
    }
    return rules;
  }

  readonly #resolved = new Map<string, EffectiveRules>();

  readonly #rarities = (slug: string): Rarity | undefined =>
    (Object.hasOwn(this.catalog.powerAddons, slug) && this.catalog.powerAddons[slug]?.rarity) ||
    (Object.hasOwn(this.catalog.itemAddons, slug) && this.catalog.itemAddons[slug]?.rarity) ||
    undefined;

  #initialVerdicts(kind: EntityKind, killerSlug?: string): Verdicts {
    const removed = this.workspace.resolvedPool.removed[entityPool(kind)!];
    const allowed = catalogDefault();
    return new Map(
      entitiesOf(this.catalog, kind, { killerSlug })
        .map((entity) => entity.slug)
        .sort(compareStrings)
        .map((slug) => [slug, removed.get(slug) ?? allowed]),
    );
  }

  #hotfixBan(key: string): RuleProvenance {
    return {
      status: 'banned',
      layer: 'hotfix',
      file: HOTFIX_FILE,
      reason: this.hotfix?.reason || `Emergency hotfix (${key})`,
    };
  }

  #applyHotfix(verdicts: Verdicts, key: keyof HotfixOverlay): void {
    const banned = new Set(this.hotfix?.[key] as string[] | undefined);
    if (banned.size === 0) return;
    const ban = this.#hotfixBan(key);
    setVerdicts(verdicts, (slug) => (banned.has(slug) ? ban : undefined));
  }
}

const catalogDefault = (): RuleProvenance => ({
  status: 'allowed',
  layer: 'catalog',
  file: CATALOG_FILE,
  reason: 'Allowed by default; no rule restricts it',
});

// ---------------------------------------------------------------------------
// Layer resolution
// ---------------------------------------------------------------------------

type Verdicts = Map<string, RuleProvenance>;

/** Updates every in-pool entity for which `decide` returns a verdict. */
function setVerdicts(
  verdicts: Verdicts,
  decide: (slug: string) => RuleProvenance | undefined,
): void {
  for (const [slug, current] of verdicts) {
    if (current.status === 'out_of_pool') continue;
    const next = decide(slug);
    if (next) verdicts.set(slug, next);
  }
}

/**
 * - `delta`: `ban` and `ban_rarities` add to the inherited bans, then `allow` re-enables.
 * - `whitelist`: replaces everything inherited with `allow`, minus this block's own bans.
 */
function applyRuleBlock(
  verdicts: Verdicts,
  scope: AuthoredScope,
  category: RuleCategory,
  rarityOf: (slug: string) => Rarity | undefined,
): void {
  const block = scope.rules.rules[category];
  const path = scope.blockPaths[category];
  if (!block || !path) return;

  const label = path.join('.');
  const positions = (slugs: string[]) => new Map(slugs.map((slug, index) => [slug, index]));
  const bans = positions(block.ban);
  const allows = positions(block.allow);
  const verdict = (status: 'allowed' | 'banned', reason: string): RuleProvenance => ({
    status,
    layer: scope.layer,
    file: scope.file,
    reason,
  });
  const listed = (status: 'allowed' | 'banned', key: 'ban' | 'allow', index: number) =>
    verdict(
      status,
      scope.source.commentAt([...path, key, index]) ?? `Listed in ${label}.${key}`,
    );

  setVerdicts(verdicts, (slug) => {
    const allowIndex = allows.get(slug);
    const banIndex = bans.get(slug);
    const rarity = rarityOf(slug);
    const banned = (): RuleProvenance | undefined => {
      if (banIndex !== undefined) return listed('banned', 'ban', banIndex);
      if (rarity && block.banRarities.includes(rarity)) {
        return verdict('banned', `Rarity ${rarity} is listed in ${label}.ban_rarities`);
      }
      return undefined;
    };
    if (block.mode === 'whitelist') {
      if (allowIndex === undefined) return banned() ?? verdict('banned', `Not on the ${label} whitelist`);
      return banned() ?? listed('allowed', 'allow', allowIndex);
    }
    return allowIndex !== undefined ? listed('allowed', 'allow', allowIndex) : banned();
  });
}

function toEffectiveRules(verdicts: Verdicts): EffectiveRules {
  const withStatus = (status: RuleProvenance['status']) =>
    [...verdicts].filter(([, verdict]) => verdict.status === status).map(([slug]) => slug);
  return {
    allowed: withStatus('allowed'),
    banned: withStatus('banned'),
    outOfPool: withStatus('out_of_pool'),
    provenance: Object.fromEntries(verdicts),
  };
}

function mergeCombos(layers: AuthoredScope[], kind: ComboKind): ComboRule[] {
  let merged = new Map<string, ComboRule>();
  for (const layer of layers) {
    const replaces =
      kind === 'killerCombos'
        ? layer.rules.replacesKillerCombos
        : layer.rules.replacesSurvivorCombos;
    if (replaces) merged = new Map();
    const path: YamlPath = layer.comboPaths[kind];
    layer.rules[kind].forEach((perks, index) => {
      const key = comboKey(perks);
      if (merged.has(key)) return;
      merged.set(key, {
        perks: [...new Set(perks)],
        provenance: {
          status: 'banned',
          layer: layer.layer,
          file: layer.file,
          reason: layer.source.commentAt([...path, index]) ?? `Listed in ${path.join('.')}`,
        },
      });
    });
  }
  return [...merged.values()];
}

function mergeConstraints(layers: AuthoredScope[]): EffectiveTeamConstraints {
  const merged: EffectiveTeamConstraints = {
    maxPerkRepetition: UNRESTRICTED_PERK_REPETITION,
    perkRepetitionOverrides: {},
    itemTypeCaps: {},
    teamPerkTagCaps: {},
    individualPerkTagCaps: {},
  };
  const provenance: NonNullable<EffectiveTeamConstraints['provenance']> = {};

  for (const { layer, file, source, rules } of layers) {
    const authored = rules.teamConstraints;
    if (!authored) continue;
    const trace = (...path: string[]) => {
      provenance[path.join('.')] = {
        layer,
        file,
        reason:
          source.commentAt(['team_constraints', ...path]) ??
          `Set by team_constraints.${path.join('.')}`,
      };
    };
    if (authored.maxPerkRepetition !== undefined) {
      merged.maxPerkRepetition = authored.maxPerkRepetition;
      trace('max_perk_repetition');
    }
    const maps = [
      ['perkRepetitionOverrides', 'perk_repetition_overrides'],
      ['itemTypeCaps', 'item_type_caps'],
      ['teamPerkTagCaps', 'team_perk_tag_caps'],
      ['individualPerkTagCaps', 'individual_perk_tag_caps'],
    ] as const;
    for (const [field, key] of maps) {
      for (const name of Object.keys(authored[field])) trace(key, name);
      merged[field] = sortedRecord({ ...merged[field], ...authored[field] });
    }
  }
  return { ...merged, provenance: sortedRecord(provenance) };
}
