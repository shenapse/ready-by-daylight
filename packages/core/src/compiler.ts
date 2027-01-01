import { type GameCatalog, getCatalog, type ItemType, type Rarity } from '@rbd/catalog';
import { admittingRarity, belongsTo, type EntityKind, entitiesOf, entityPool } from './entities.js';
import { killerMapList } from './map-list.js';
import { applyRulings, disabledKillerEntries } from './hotfix.js';
import { currentHotfix } from './renamed-perks.js';
import { CATALOG_FILE, HOTFIX_FILE, killerPath, WORKSPACE_FILE } from './paths.js';
import { compareSeverity, hasErrors, type ParsedWorkspace, parseWorkspace, validateHotfix } from './parser.js';
import { type AuthoredScope, COMBO_CATEGORIES, COMBO_KINDS, type ComboKind, listedSlugPositions } from './scope.js';
import type { YamlPath, YamlSource } from './source.js';
import {
  type AppliedException,
  type BalancingFileMap,
  type ComboRule,
  type CompiledKiller,
  type CompiledRuleset,
  type CompiledGroup,
  type CompileResult,
  type DiagnosticSubject,
  type EffectiveKillerConstraints,
  type EffectiveRequirement,
  type EffectiveRules,
  type EffectiveScope,
  type EffectiveTeamConstraints,
  type HotfixOverlay,
  RARITY_CATEGORIES,
  RULE_CATEGORIES,
  type RestrictionCheck,
  type RuleBlock,
  type RuleCategory,
  type RuleException,
  type RuleLayer,
  type RuleProvenance,
  type ValidationDiagnostic,
} from './types.js';
import { comboKey, compareStrings, coversMatchup, groupMemberships, lookup, type Matchup, sortedRecord } from './util.js';
import { RULESET_SCHEMA_VERSION } from './version.js';
import { DEFAULT_VISIBILITY } from './visibility.js';

export interface CompileOptions {
  catalog?: GameCatalog;
  hotfix?: HotfixOverlay;
}

/** Maximum survivors on a standard team when nothing restricts team size. */
export const UNRESTRICTED_SURVIVORS = 4;
/** Perks allowed per survivor when nothing restricts them. */
export const UNRESTRICTED_PERKS_PER_SURVIVOR = 4;
/** Total perks allowed across a 4-survivor team when nothing restricts them. */
export const UNRESTRICTED_TOTAL_SURVIVOR_PERKS = 16;
/** Perk copies allowed across a 4-survivor team when nothing restricts them. */
export const UNRESTRICTED_PERK_REPETITION = 4;
/** Perks allowed on the killer when nothing restricts them. */
export const UNRESTRICTED_KILLER_PERKS = 4;
/** Power add-ons allowed on the killer when nothing restricts them. */
export const UNRESTRICTED_KILLER_ADDONS = 2;

/**
 * Compiles a workspace into its effective per-killer rules.
 *
 * An entity is allowed in a matchup when it is in the locked catalog and the pool and passes every
 * restriction that applies: `general.yaml`, the file of every group the killer belongs to, the
 * killer file and the bans of a hotfix. The order of groups never matters. A single active ban prohibits it.
 * An exception lifts only the restriction it is recorded on, and nothing lifts a hotfix ban.
 *
 * The rulings of a hotfix then replace the result for the entities they name: see `applyRulings`.
 */
export function compileRuleset(
  files: BalancingFileMap,
  { catalog = getCatalog(), hotfix: overlay }: CompileOptions = {},
): CompileResult {
  const { workspace, diagnostics } = parseWorkspace(files, catalog);
  const hotfix = overlay && currentHotfix(overlay, catalog);
  if (hotfix) diagnostics.push(...validateHotfix(hotfix, catalog));
  const { manifest, general } = workspace;
  if (hasErrors(diagnostics) || !manifest || !general) {
    return { ok: false, ruleset: null, diagnostics };
  }
  const compiler = new Compiler(workspace.catalog, workspace, hotfix);
  const ruleset = compiler.compile(manifest.data, general);
  // The rulings of a hotfix come last and replace results only, so the analysis is about the files alone.
  return {
    ok: true,
    ruleset: applyRulings(ruleset, catalog),
    diagnostics: [...diagnostics, ...compiler.analyze(ruleset)].sort(compareSeverity),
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

interface EmptiedCategory {
  category: RuleCategory;
  /** One ban of every file involved, General first and the killer file last. */
  checks: RestrictionCheck[];
  killers: Set<string>;
}

const CATEGORY_LABELS: Record<RuleCategory, string> = {
  survivor_perks: 'survivor perks',
  killer_perks: 'killer perks',
  survivor_items: 'items',
  survivor_item_addons: 'item add-ons',
  killer_power_addons: 'power add-ons',
  survivor_offerings: 'survivor offerings',
  killer_offerings: 'killer offerings',
};

/** Analysis findings of each severity are capped so that a large ruleset cannot flood the list. */
const MAX_ANALYSIS_FINDINGS = 100;

/** How many entries a message about a whole list names. */
const MAX_NAMED_ENTRIES = 5;

const LAYER_RANK: Partial<Record<RuleLayer, number>> = { general: 0, group: 1, killer: 2 };

/** Resolves the rules of one workspace. {@link compileRuleset} is the way in; group-stack.ts reuses the resolution. */
export class Compiler {
  /** Exceptions (by `file#path`) that lifted a restriction somewhere. */
  readonly #usedExceptions = new Set<string>();
  /** Authored team/killer limits a stricter limit elsewhere overrules, with the killers concerned. */
  readonly #overruledLimits = new Map<string, OverruledLimit & { killers: Set<string> }>();
  /** Authored perk repetition exceptions overruled by another scope's stricter limit. */
  readonly #ineffectiveRepetitionExceptions = new Map<
    string,
    { file: string; path: YamlPath; slug: string; killers: Set<string>; remaining: Set<string> }
  >();

  constructor(
    private readonly catalog: GameCatalog,
    private readonly workspace: ParsedWorkspace,
    private readonly hotfix: HotfixOverlay | undefined,
  ) {}

  compile(manifest: Manifest, general: AuthoredScope): CompiledRuleset {
    const { workspace, catalog, hotfix } = this;
    const groups = this.#groups();
    const groupsOf = groupMemberships(groups);
    const visibility = manifest.visibility ?? {};
    const exclusiveGroups = workspace.assignment?.data.exclusive;

    return {
      kind: 'compiled',
      schemaVersion: RULESET_SCHEMA_VERSION,
      catalogVersion: catalog.version,
      slug: manifest.slug,
      name: manifest.name,
      description: manifest.description,
      version: workspace.changelog[0]?.version,
      visibility: {
        showGeneralRules: visibility.show_general_rules ?? DEFAULT_VISIBILITY.showGeneralRules,
        showGroups: visibility.show_groups ?? DEFAULT_VISIBILITY.showGroups,
        showKillerOverrides:
          visibility.show_killer_overrides ?? DEFAULT_VISIBILITY.showKillerOverrides,
        showNotesInCrafter:
          visibility.show_notes_in_crafter ?? DEFAULT_VISIBILITY.showNotesInCrafter,
        allowTextExport: visibility.allow_text_export ?? DEFAULT_VISIBILITY.allowTextExport,
        allowDataDownload: visibility.allow_data_download ?? DEFAULT_VISIBILITY.allowDataDownload,
      },
      pool: workspace.resolvedPool.compiled,
      general: {
        ...general.rules,
        notes: hotfix?.globalNotesOverride ?? general.rules.notes,
      },
      baseline: this.#effectiveScope([general], { groups: [] }),
      groups,
      ...(exclusiveGroups?.length && { exclusiveGroups }),
      killers: Object.fromEntries(
        Object.keys(catalog.killers)
          .sort(compareStrings)
          .map((slug) => [slug, this.#killer(slug, general, groupsOf.get(slug) ?? [])]),
      ),
      changelog: workspace.changelog,
      hotfix,
    };
  }

  /** What a killer that belongs to exactly these groups, and has no file of its own, would face. */
  groupStack(general: AuthoredScope, groupSlugs: string[]): EffectiveScope & { maps: EffectiveRules } {
    const groups = groupSlugs.map((group) => this.workspace.groups.get(group)).filter((scope) => scope !== undefined);
    return { ...this.#effectiveScope([general, ...groups], { groups: groupSlugs }), maps: this.#maps() };
  }

  #groups(): CompiledGroup[] {
    const assignment = this.workspace.assignment?.data;
    return (assignment?.groups ?? []).map(({ slug, name, color }) => ({
      ...(this.workspace.groups.get(slug)?.rules ?? {
        rules: {},
        survivorCombos: [],
        survivorTeamCombos: [],
        killerCombos: [],
      }),
      slug,
      name: name ?? slug,
      color,
      killerSlugs: lookup(assignment?.assignments, slug) ?? [],
    }));
  }

  #killer(slug: string, general: AuthoredScope, groupSlugs: string[]): CompiledKiller {
    const groups = groupSlugs.map((group) => this.workspace.groups.get(group));
    const killer = this.workspace.killers.get(slug);
    const layers = [general, ...groups, killer?.scope].filter((layer) => layer !== undefined);
    const provenance = this.#killerProvenance(slug);
    const mapList = killerMapList(killer?.doc.data.maps);
    return {
      killerSlug: slug,
      status: provenance.status,
      provenance,
      groupSlugs,
      antiFacecampPermitted: killer?.doc.data.anti_facecamp_permitted ?? false,
      notes: killer?.doc.data.notes,
      mapsRestricted: mapList !== undefined && (mapList.list === 'whitelist' || mapList.slugs.length > 0),
      ...(mapList && { mapList: { list: mapList.list, slugs: mapList.slugs } }),
      maps: this.#maps(slug),
      overrides: killer?.scope.rules,
      ...this.#effectiveScope(layers, { killer: slug, groups: groupSlugs }),
    };
  }

  #killerProvenance(slug: string): RuleProvenance {
    const removed = this.workspace.resolvedPool.removed.killers.get(slug);
    if (removed) return removed;
    const checks: RestrictionCheck[] = [];
    const doc = this.workspace.killers.get(slug)?.doc;
    if (doc?.data.disabled) {
      checks.push({
        kind: 'killer_disabled',
        outcome: 'banned',
        layer: 'killer',
        file: doc.file,
        path: ['disabled'],
        reason: doc.source.commentAt(['disabled']) ?? 'Killer is disabled',
      });
    }
    if (this.hotfix?.disabledKillers?.includes(slug)) checks.push(this.#hotfixCheck('disabledKillers', disabledKillerEntries(this.hotfix).find(({ killer }) => killer === slug)?.reason));
    return checks.length > 0 ? verdict(checks) : catalogDefault();
  }

  #maps(killerSlug?: string): EffectiveRules {
    const doc = killerSlug === undefined ? undefined : this.workspace.killers.get(killerSlug)?.doc;
    const mapList = killerMapList(doc?.data.maps);
    const listedIndex = new Map<string, number>();
    mapList?.slugs.forEach((slug, i) => {
      if (!listedIndex.has(slug)) listedIndex.set(slug, i);
    });
    const banned = new Set(this.hotfix?.bannedMaps);
    return this.#resolve('map', undefined, (slug) => {
      const checks: RestrictionCheck[] = [];
      const index = listedIndex.get(slug);
      // A blacklist says nothing about the maps it does not name.
      if (doc && mapList && (mapList.list === 'whitelist' || index !== undefined)) {
        const { list, path } = mapList;
        const entryPath = index !== undefined ? [...path, index] : [...path];
        checks.push({
          kind: 'maps',
          outcome: list === 'whitelist' && index !== undefined ? 'listed' : 'banned',
          layer: 'killer',
          file: doc.file,
          path: entryPath,
          reason:
            index !== undefined
              ? (doc.source.commentAt(entryPath) ?? `Listed in ${path.join('.')}`)
              : `Not listed in ${path.join('.')}`,
        });
      }
      if (banned.has(slug)) checks.push(this.#hotfixCheck('bannedMaps'));
      return checks;
    });
  }

  #effectiveScope(layers: AuthoredScope[], matchup: Matchup): EffectiveScope {
    const rules = {} as Record<RuleCategory, EffectiveRules>;
    const requirements: Partial<Record<RuleCategory, EffectiveRequirement[]>> = {};
    let hasRequirements = false;
    for (const category of RULE_CATEGORIES) {
      rules[category] = this.#effectiveRules(category, layers, matchup);
      const reqs = this.#requirements(layers, category, matchup);
      if (reqs.length > 0) {
        requirements[category] = reqs;
        hasRequirements = true;
      }
    }
    const recordOverruled = (limit: OverruledLimit) => {
      const key = `${limit.file}#${limit.path.join('.')}`;
      const entry = this.#overruledLimits.get(key) ?? { ...limit, killers: new Set<string>() };
      if (matchup.killer) entry.killers.add(matchup.killer);
      this.#overruledLimits.set(key, entry);
    };
    return {
      rules,
      ...(hasRequirements && { requirements }),
      survivorCombos: this.#combos(layers, 'survivorCombos', matchup),
      survivorTeamCombos: this.#combos(layers, 'survivorTeamCombos', matchup),
      killerCombos: this.#combos(layers, 'killerCombos', matchup),
      teamConstraints: mergeConstraints(
        layers,
        matchup,
        recordOverruled,
        (usedKey) => this.#usedExceptions.add(usedKey),
        (overruledExc) => {
          if (!matchup.killer) return;
          const key = `${overruledExc.file}#${overruledExc.path.join('.')}#${overruledExc.slug}`;
          let finding = this.#ineffectiveRepetitionExceptions.get(key);
          if (!finding) {
            finding = {
              file: overruledExc.file,
              path: overruledExc.path,
              slug: overruledExc.slug,
              killers: new Set(),
              remaining: new Set(),
            };
            this.#ineffectiveRepetitionExceptions.set(key, finding);
          }
          finding.killers.add(matchup.killer);
          finding.remaining.add(overruledExc.by);
        },
      ),
      killerConstraints: mergeKillerConstraints(layers, recordOverruled),
    };
  }

  /** Killers governed by the same rule blocks and exceptions share one result object. */
  #effectiveRules(
    category: RuleCategory,
    allLayers: AuthoredScope[],
    matchup: Matchup,
  ): EffectiveRules {
    const layers = allLayers.filter((layer) => layer.rules.rules[category]);
    const capped = category === 'survivor_items' ? allLayers.filter(bansItemType) : [];
    const itemless = category === 'survivor_item_addons' ? this.#itemlessTypes(this.#effectiveRules('survivor_items', allLayers, matchup)) : undefined;
    const owner = category === 'killer_power_addons' ? matchup.killer : undefined;
    // Only exceptions that name this killer or one of its groups can make killers with the same files differ.
    const applying = layers.flatMap((layer) => {
      const block = layer.rules.rules[category]!;
      const targeted = [
        ...block.blacklist.flatMap((entry) => entry.except),
        ...block.whitelistExceptions,
        ...block.banRarities.flatMap((ban) => ban.except),
      ].filter((exception) => (exception.killer ?? exception.group) !== undefined);
      return targeted.filter((exception) => coversMatchup(exception, matchup)).map((exception) => `${layer.file}:${exception.killer ?? ''}:${exception.group ?? ''}`);
    });
    const key = [category, owner, ...layers.map((layer) => layer.file), ...new Set(applying), ...capped.map(({ file }) => `cap:${file}`), itemless?.key].join('|');
    let rules = this.#resolved.get(key);
    if (!rules) {
      const hotfixBans = new Set(this.hotfix?.[HOTFIX_BANS[category]] as string[] | undefined);
      rules = this.#resolve(category, owner, (slug) => {
        const checks: RestrictionCheck[] = [];
        for (const layer of allLayers) {
          if (layer.rules.rules[category]) checks.push(...this.#checkBlock(layer, category, slug, matchup));
          if (capped.includes(layer)) checks.push(...this.#checkItemTypeCap(layer, slug));
        }
        const addonType = itemless && lookup(this.catalog.itemAddons, slug)?.itemType;
        if (addonType) checks.push(...(itemless.types.get(addonType) ?? []));
        if (hotfixBans.has(slug)) checks.push(this.#hotfixCheck(HOTFIX_BANS[category]));
        return checks;
      });
      this.#resolved.set(key, rules);
    }
    return rules;
  }

  readonly #resolved = new Map<string, EffectiveRules>();

  /** A limit of 0 bans every item of the type. */
  #checkItemTypeCap({ rules, layer, file, source }: AuthoredScope, slug: string): RestrictionCheck[] {
    const itemType = lookup(this.catalog.items, slug)?.itemType;
    if (!itemType || lookup(rules.teamConstraints?.itemTypeCaps, itemType) !== 0) return [];
    const path = ['team_constraints', 'item_type_caps', itemType];
    return [
      {
        kind: 'item_type_cap',
        outcome: 'banned',
        layer,
        file,
        path,
        reason: source.commentAt(path) ?? `Set by ${path.join('.')}`,
      },
    ];
  }

  /**
   * The item types of which these rules allow no item, each with the checks that its add-ons fail: one
   * for every rule that bans the whole type or, if none does alone, for every rule that bans some of it.
   * `key` tells the results for different rules apart.
   */
  #itemlessTypes(items: EffectiveRules): { key: string; types: ReadonlyMap<ItemType, RestrictionCheck[]> } {
    let found = this.#itemless.get(items);
    if (!found) {
      const typeOf = (slug: string) => lookup(this.catalog.items, slug)?.itemType;
      const usable = new Set(items.allowed.map(typeOf));
      const types = new Map<ItemType, RestrictionCheck[]>();
      for (const itemType of new Set(Object.values(this.catalog.itemAddons).map((addon) => addon.itemType))) {
        if (usable.has(itemType)) continue;
        const reason = 'No item of its type is allowed';
        const sources = new Map<string, { check: RestrictionCheck; slugs: Set<string> }>();
        const banned = items.banned.filter((slug) => typeOf(slug) === itemType);
        for (const slug of banned) {
          for (const { outcome, layer, file, path } of items.provenance?.[slug]?.checks ?? []) {
            if (outcome !== 'banned') continue;
            // The list, not the entry of one of the items.
            const list = typeof path?.at(-1) === 'number' ? path.slice(0, -1) : path;
            const check: RestrictionCheck = { kind: 'no_item', outcome, layer, file, ...(list && { path: list }), reason };
            const source = sources.get(describeCheck(check)) ?? { check, slugs: new Set() };
            source.slugs.add(slug);
            sources.set(describeCheck(check), source);
          }
        }
        const rank = ({ layer }: RestrictionCheck) => LAYER_RANK[layer] ?? Infinity;
        const whole = [...sources.values()].filter(({ slugs }) => slugs.size === banned.length);
        const checks = (whole.length > 0 ? whole : [...sources.values()]).map(({ check }) => check).sort((a, b) => (rank(a) === rank(b) ? 0 : rank(a) - rank(b)));
        if (checks.length === 0) {
          const pooled = items.outOfPool.find((slug) => typeOf(slug) === itemType);
          const { layer, file } = (pooled !== undefined && items.provenance?.[pooled]) || catalogDefault();
          checks.push({ kind: 'no_item', outcome: 'banned', layer, file, reason });
        }
        types.set(itemType, checks);
      }
      found = { key: types.size > 0 ? `itemless:${this.#itemlessCount++}` : '', types };
      this.#itemless.set(items, found);
    }
    return found;
  }

  readonly #itemless = new Map<EffectiveRules, { key: string; types: ReadonlyMap<ItemType, RestrictionCheck[]> }>();
  #itemlessCount = 0;

  /** One block is checked for every entity of every killer, so its entries are looked up once. */
  #indexOf(block: RuleBlock): BlockIndex {
    let indexed = this.#blockIndexes.get(block);
    if (!indexed) {
      indexed = indexBlock(block);
      this.#blockIndexes.set(block, indexed);
    }
    return indexed;
  }

  readonly #blockIndexes = new Map<RuleBlock, BlockIndex>();

  /** Every check one rule block makes on one entity. */
  #checkBlock(
    scope: AuthoredScope,
    category: RuleCategory,
    slug: string,
    matchup: Matchup,
  ): RestrictionCheck[] {
    const block = scope.rules.rules[category]!;
    const path = scope.blockPaths[category]!;
    const label = path.join('.');
    const { source, layer, file } = scope;
    const indexed = this.#indexOf(block);
    const checks: RestrictionCheck[] = [];
    const exempted = (
      exceptions: readonly RuleException[],
      exceptPath: YamlPath,
      applies: (exception: RuleException) => boolean,
    ): AppliedException | undefined => {
      const index = exceptions.findIndex((exception) => applies(exception) && coversMatchup(exception, matchup));
      if (index < 0) return undefined;
      const exception = exceptions[index]!;
      const at = [...exceptPath, index];
      this.#usedExceptions.add(`${file}#${at.join('.')}`);
      const key = exception.killer !== undefined ? 'killer' : exception.group !== undefined ? 'group' : 'slug';
      return {
        ...exception,
        path: at,
        reason: entryComment(source, at, key),
      };
    };

    if (block.list === 'blacklist') {
      const index = indexed.blacklist.get(slug);
      if (index !== undefined) {
        const entryPath = [...path, 'blacklist', index];
        const exception = exempted(block.blacklist[index]!.except, [...entryPath, 'except'], () => true);
        checks.push({
          kind: 'blacklist',
          outcome: exception ? 'exempt' : 'banned',
          layer,
          file,
          path: entryPath,
          reason: indexed.reason(index, () => entryComment(source, entryPath, 'slug') ?? `Listed in ${label}.blacklist`),
          ...(exception && { exception }),
        });
      }
    } else if (block.list === 'whitelist') {
      const index = indexed.whitelist.get(slug);
      const byRarity = index === undefined ? admittingRarity(this.catalog, category, slug, block.whitelistRarities) : -1;
      if (byRarity >= 0) {
        const { rarity, index: rarityAt } = block.whitelistRarities![byRarity]!;
        const entryPath = [...path, 'whitelist', rarityAt];
        checks.push({
          kind: 'whitelist',
          outcome: 'listed',
          layer,
          file,
          path: entryPath,
          rarity,
          reason: indexed.reason(
            `allowed:${byRarity}`,
            () => entryComment(source, entryPath, 'rarity') ?? `Rarity ${rarity} is listed in ${label}.whitelist`,
          ),
        });
      } else if (index !== undefined) {
        const entryPath = [...path, 'whitelist', indexed.slugPositions[index]!];
        checks.push({
          kind: 'whitelist',
          outcome: 'listed',
          layer,
          file,
          path: entryPath,
          reason: indexed.reason(index, () => source.commentAt(entryPath) ?? `Listed in ${label}.whitelist`),
        });
      } else {
        const exception = exempted(
          block.whitelistExceptions,
          [...path, 'except'],
          (candidate) => candidate.slug === slug,
        );
        checks.push({
          kind: 'whitelist',
          outcome: exception ? 'exempt' : 'banned',
          layer,
          file,
          path: [...path, 'whitelist'],
          reason: `Not on the ${label} whitelist`,
          ...(exception && { exception }),
        });
      }
    }
    const rarity = this.#rarityOf(slug);
    if (rarity) {
      block.banRarities.forEach((ban, index) => {
        if (ban.rarity !== rarity) return;
        const banPath = [...path, 'ban_rarities', index];
        const exception = exempted(
          ban.except,
          [...banPath, 'except'],
          (candidate) => candidate.slug === undefined || candidate.slug === slug,
        );
        checks.push({
          kind: 'rarity',
          outcome: exception ? 'exempt' : 'banned',
          layer,
          file,
          path: banPath,
          rarity,
          reason: indexed.reason(
            `rarity:${index}`,
            () => entryComment(source, banPath, 'rarity') ?? `Rarity ${rarity} is listed in ${label}.ban_rarities`,
          ),
          ...(exception && { exception }),
        });
      });
    }
    return checks;
  }

  readonly #rarityOf = (slug: string): Rarity | undefined =>
    lookup(this.catalog.powerAddons, slug)?.rarity ?? lookup(this.catalog.itemAddons, slug)?.rarity;

  /** Applies `checksOf` to every in-pool entity of a kind. */
  #resolve(
    kind: EntityKind,
    killerSlug: string | undefined,
    checksOf: (slug: string) => RestrictionCheck[],
  ): EffectiveRules {
    const removed = this.workspace.resolvedPool.removed[entityPool(kind)!];
    const allowed = catalogDefault();
    const verdicts = new Map<string, RuleProvenance>();
    for (const slug of this.#slugsOf(kind, killerSlug)) {
      const out = removed.get(slug);
      if (out) {
        verdicts.set(slug, out);
        continue;
      }
      const checks = checksOf(slug);
      verdicts.set(slug, checks.length > 0 ? verdict(checks) : allowed);
    }
    return toEffectiveRules(verdicts);
  }

  /** The sorted slugs of a kind. The catalog is searched and sorted once, not again for every killer. */
  #slugsOf(kind: EntityKind, killerSlug: string | undefined): string[] {
    let entities = this.#entities.get(kind);
    if (!entities) {
      entities = entitiesOf(this.catalog, kind).sort((a, b) => compareStrings(a.slug, b.slug));
      this.#entities.set(kind, entities);
    }
    return entities.filter((entity) => belongsTo(entity, { killerSlug })).map((entity) => entity.slug);
  }

  readonly #entities = new Map<EntityKind, ReturnType<typeof entitiesOf>>();

  #hotfixCheck(key: keyof HotfixOverlay, reason = this.hotfix?.reason): RestrictionCheck {
    return {
      kind: 'hotfix',
      outcome: 'banned',
      layer: 'hotfix',
      file: HOTFIX_FILE,
      reason: reason || `Emergency hotfix (${key})`,
    };
  }

  /** Equipment requirements accumulate across scopes; identical candidate sets take the higher required count. */
  #requirements(layers: AuthoredScope[], category: RuleCategory, matchup: Matchup): EffectiveRequirement[] {
    const merged = new Map<string, EffectiveRequirement>();
    for (const layer of layers) {
      const block = layer.rules.rules[category];
      const blockPath = layer.blockPaths[category];
      if (!block || !blockPath || block.require.length === 0) continue;
      const reqListPath: YamlPath = [...blockPath, 'require'];
      block.require.forEach((req, index) => {
        const exception = req.except.findIndex((candidate) => coversMatchup(candidate, matchup));
        if (exception >= 0) {
          this.#usedExceptions.add(`${layer.file}#${[...reqListPath, index, 'except', exception].join('.')}`);
          return;
        }
        const key = comboKey(req.slugs);
        const existing = merged.get(key);
        if (existing && existing.count >= req.count) return;
        const entryPath = [...reqListPath, index];
        const keyName = req.slugs.length > 1 ? 'any_of' : 'slug';
        merged.set(key, {
          slugs: [...new Set(req.slugs)],
          count: req.count,
          provenance: {
            status: 'banned',
            layer: layer.layer,
            file: layer.file,
            path: entryPath,
            reason:
              entryComment(layer.source, entryPath, keyName) ?? `Required by ${reqListPath.join('.')}`,
          } as RuleProvenance,
        });
      });
    }
    return [...merged.values()].map(({ provenance, ...rest }) => {
      if (!provenance) return rest;
      const { status, layer, file, reason } = provenance;
      return { ...rest, provenance: { status, layer, file, reason } };
    });
  }

  /** Combination bans accumulate; an exception lifts only the combination ban it is recorded on. */
  #combos(layers: AuthoredScope[], kind: ComboKind, matchup: Matchup): ComboRule[] {
    const merged = new Map<string, ComboRule>();
    for (const layer of layers) {
      const path: YamlPath = layer.comboPaths[kind];
      layer.rules[kind].forEach((combo, index) => {
        const exception = combo.except.findIndex((candidate) => coversMatchup(candidate, matchup));
        if (exception >= 0) {
          this.#usedExceptions.add(`${layer.file}#${[...path, index, 'except', exception].join('.')}`);
          return;
        }
        const key = comboKey(combo.perks);
        if (merged.has(key)) return;
        merged.set(key, {
          perks: [...new Set(combo.perks)],
          provenance: {
            status: 'banned',
            layer: layer.layer,
            file: layer.file,
            reason:
              entryComment(layer.source, [...path, index], 'perks') ?? `Listed in ${path.join('.')}`,
          },
        });
      });
    }
    return [...merged.values()];
  }

  // --- Analysis --------------------------------------------------------------

  /** Warnings and notes about rules whose effect differs from what they seem to say. */
  analyze(ruleset: CompiledRuleset): ValidationDiagnostic[] {
    const sources = new Map<string, YamlSource>();
    const scopes = [
      this.workspace.general,
      ...this.workspace.groups.values(),
      ...[...this.workspace.killers.values()].map(({ scope }) => scope),
    ].filter((scope) => scope !== undefined);
    for (const scope of scopes) sources.set(scope.file, scope.source);

    interface Finding {
      file: string;
      path: YamlPath;
      slug: string;
      category: RuleCategory;
      killers: Set<string>;
      remaining: Set<string>;
    }
    const ineffective = new Map<string, Finding>();
    const overruled = new Map<string, Finding>();
    /** Whitelist entry -> the playable killers it is meant for. */
    const listedFor = new Map<string, Set<string>>();
    const redundant = new Map<string, Finding>();
    const redundantRarities = new Map<string, Finding>();
    /** Blacklist entries and banned rarities that decide something for a killer. */
    const effective = new Set<string>();
    const emptied = new Map<string, EmptiedCategory>();
    /** Entries that allow an add-on for which no item is allowed. */
    const itemless = new Map<string, Finding>();
    /** Such entries that do have an effect for a killer. */
    const usable = new Set<string>();
    const findingKey = (file: string, path: YamlPath, slug: string) => `${file}#${path.join('.')}#${slug}`;
    const note = (
      findings: Map<string, Finding>,
      file: string,
      path: YamlPath,
      slug: string,
      category: RuleCategory,
      killer: string,
      remaining: RestrictionCheck[],
    ) => {
      const key = findingKey(file, path, slug);
      let finding = findings.get(key);
      if (!finding) {
        finding = { file, path, slug, category, killers: new Set(), remaining: new Set() };
        findings.set(key, finding);
      }
      finding.killers.add(killer);
      for (const check of remaining) finding.remaining.add(describeCheck(check));
    };

    for (const killer of Object.values(ruleset.killers)) {
      if (killer.status === 'out_of_pool') continue;
      for (const category of RULE_CATEGORIES) {
        const rules = killer.rules[category];
        for (const slug of rules.banned) {
          const checks = rules.provenance?.[slug]?.checks ?? [];
          const banning = checks.filter((check) => check.outcome === 'banned' && !isDerived(check));
          if (banning.length === 0) continue;
          for (const check of checks) {
            if (check.outcome === 'exempt' && check.exception) {
              note(ineffective, check.file, check.exception.path, slug, category, killer.killerSlug, banning);
            }
          }
        }
        if (killer.status === 'allowed') {
          // A hotfix is deliberate and temporary; it says nothing about the files.
          for (const slug of [...rules.allowed, ...rules.banned]) {
            const all = (rules.provenance?.[slug]?.checks ?? []).filter(({ layer }) => layer !== 'hotfix');
            const checks = all.filter((check) => !isDerived(check));
            const noItem = all.filter(({ kind }) => kind === 'no_item');
            const banning = checks.filter((check) => check.outcome === 'banned');
            for (const check of checks) {
              // A rarity covers many add-ons that nobody chose one by one.
              const chosen =
                check.outcome === 'listed' && check.rarity === undefined
                  ? check.path
                  : check.outcome === 'exempt' && (check.kind !== 'rarity' || check.exception?.slug !== undefined)
                    ? check.exception?.path
                    : undefined;
              if (chosen && category === 'survivor_item_addons') {
                if (noItem.length > 0 && banning.length === 0) note(itemless, check.file, chosen, slug, category, killer.killerSlug, noItem);
                else usable.add(findingKey(check.file, chosen, slug));
              }
              if (!check.path) continue;
              const key = findingKey(check.file, check.path, slug);
              if (check.outcome === 'listed') {
                // A rarity covers many entries that nobody chose one by one: see #idleAllowances.
                if (check.rarity !== undefined) continue;
                const killers = listedFor.get(key) ?? new Set();
                listedFor.set(key, killers.add(killer.killerSlug));
                if (banning.length > 0) note(overruled, check.file, check.path, slug, category, killer.killerSlug, banning);
              } else if (check.outcome === 'banned' && check.kind === 'blacklist') {
                const broader = banning.filter(({ layer }) => LAYER_RANK[layer]! < LAYER_RANK[check.layer]!);
                if (broader.length > 0) note(redundant, check.file, check.path, slug, category, killer.killerSlug, broader);
                else effective.add(key);
              } else if (check.outcome === 'banned' && check.kind === 'rarity') {
                // One entry for many add-ons: it repeats other bans only if they cover every one of them.
                const broader = banning.filter(({ layer }) => LAYER_RANK[layer]! < LAYER_RANK[check.layer]!);
                if (broader.length > 0) note(redundantRarities, check.file, check.path, '', category, killer.killerSlug, broader);
                else effective.add(findingKey(check.file, check.path, ''));
              }
            }
          }
        }
        this.#noteFullyBanned(emptied, category, rules, killer.killerSlug);
      }
    }

    const diagnostics: ValidationDiagnostic[] = [];
    const counts = { warning: 0, info: 0 };
    const push = (
      file: string,
      path: YamlPath,
      code: ValidationDiagnostic['code'],
      message: string,
      affected: DiagnosticSubject,
      severity: keyof typeof counts = 'warning',
    ) => {
      counts[severity] += 1;
      if (counts[severity] > MAX_ANALYSIS_FINDINGS) return;
      const source = sources.get(file);
      diagnostics.push({ severity, code, file, ...source?.locate(path), message, affected });
    };
    const sorted = (values: Iterable<string>) => [...values].sort(compareStrings);
    const subject = ({ slug, category, killers, remaining }: Finding): DiagnosticSubject => ({
      killers: sorted(killers),
      entities: [slug],
      category,
      blockedBy: [...remaining],
    });
    const killerNames = (killers: Set<string>) => {
      const names = [...killers].sort(compareStrings);
      return names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
    };
    for (const finding of ineffective.values()) {
      push(finding.file, finding.path, 'ineffective_exception', `This exception lifts one ban on "${finding.slug}", but it stays prohibited for ${killerNames(finding.killers)} by ${[...finding.remaining].join('; ')}. Review the other restrictions.`, subject(finding));
    }
    for (const finding of this.#ineffectiveRepetitionExceptions.values()) {
      push(
        finding.file,
        finding.path,
        'ineffective_exception',
        `This repetition exception loosens the limit on "${finding.slug}", but a stricter limit remains in force for ${killerNames(finding.killers)} by ${[...finding.remaining].join('; ')}.`,
        {
          killers: sorted(finding.killers),
          entities: [finding.slug],
          category: 'survivor_perks',
          blockedBy: [...finding.remaining],
        },
      );
    }
    // Lists narrowed step by step are the normal case: only an entry that no killer is left for stands out.
    const narrowed = new Map<string, Finding[]>();
    for (const [key, finding] of overruled) {
      if (finding.killers.size < listedFor.get(key)!.size) {
        const list = findingKey(finding.file, finding.path.slice(0, -1), '');
        narrowed.set(list, [...(narrowed.get(list) ?? []), finding]);
        continue;
      }
      push(finding.file, finding.path, 'whitelist_entry_banned', `"${finding.slug}" is on this whitelist, but stays banned for ${killerNames(finding.killers)} by ${[...finding.remaining].join('; ')}. Check whether an exception was intended.`, subject(finding));
    }

    /** List -> its entries that only allow add-ons without an item. */
    const itemlessLists = new Map<string, { file: string; path: YamlPath; names: string[]; entities: Set<string>; killers: Set<string>; blockedBy: Set<string> }>();
    const noteItemless = (file: string, entry: YamlPath, name: string, entities: string[], killers: Set<string>, blockedBy: Set<string>) => {
      const path = entry.slice(0, -1);
      const key = findingKey(file, path, '');
      const list = itemlessLists.get(key) ?? { file, path, names: [], entities: new Set(), killers: new Set(), blockedBy: new Set() };
      list.names.push(name);
      for (const slug of entities) list.entities.add(slug);
      for (const killer of killers) list.killers.add(killer);
      for (const rule of blockedBy) list.blockedBy.add(rule);
      itemlessLists.set(key, list);
    };
    for (const [key, { file, path, slug, killers, remaining }] of itemless) {
      if (!usable.has(key)) noteItemless(file, path, `"${slug}"`, [slug], killers, remaining);
    }

    for (const { scope, path, category, allowance, killers, blockedBy, itemless } of this.#idleAllowances(ruleset, scopes)) {
      const what = `${allowance.itemType ? `${allowance.itemType} add-on` : 'add-on'} of rarity ${allowance.rarity}`;
      if (itemless.entities.size > 0) {
        noteItemless(scope.file, path, `every ${what}`, [...itemless.entities], killers, itemless.blockedBy);
        continue;
      }
      const why = blockedBy.size > 0 ? `every one stays banned by ${[...blockedBy].join('; ')}` : 'the pool has none';
      push(scope.file, path, 'whitelist_entry_banned', `This entry lets no ${what} through for ${killerNames(killers)}: ${why}.`, {
        killers: sorted(killers),
        category,
        ...(blockedBy.size > 0 && { blockedBy: [...blockedBy] }),
      });
    }

    for (const { file, path, names, entities, killers, blockedBy } of itemlessLists.values()) {
      const more = names.length > MAX_NAMED_ENTRIES ? ` and ${names.length - MAX_NAMED_ENTRIES} more` : '';
      push(
        file,
        path,
        'addon_item_banned',
        `This list allows add-ons that cannot be used against ${killerNames(killers)}, because no item of their type is allowed (${[...blockedBy].join('; ')}): ${names.slice(0, MAX_NAMED_ENTRIES).join(', ')}${more}.`,
        { killers: sorted(killers), entities: sorted(entities), category: 'survivor_item_addons', blockedBy: [...blockedBy] },
        'info',
      );
    }

    for (const findings of narrowed.values()) {
      const { file, path, category } = findings[0]!;
      const slugs = findings.map(({ slug }) => slug).sort(compareStrings);
      const named = slugs.slice(0, MAX_NAMED_ENTRIES).map((slug) => `"${slug}"`).join(', ');
      const more = slugs.length > MAX_NAMED_ENTRIES ? ` and ${slugs.length - MAX_NAMED_ENTRIES} more` : '';
      push(
        file,
        path.slice(0, -1),
        'whitelist_narrowed',
        `Other rules ban ${slugs.length === 1 ? 'one entry' : `${slugs.length} entries`} of this whitelist for some of its killers: ${named}${more}.`,
        {
          killers: sorted(new Set(findings.flatMap(({ killers }) => [...killers]))),
          entities: slugs,
          category,
          blockedBy: [...new Set(findings.flatMap(({ remaining }) => [...remaining]))],
        },
        'info',
      );
    }
    for (const [key, finding] of redundant) {
      if (effective.has(key)) continue;
      const block = scopes.find(({ file }) => file === finding.file)!.rules.rules[finding.category]!;
      // Its exceptions may be the point of such an entry.
      if (block.blacklist[Number(finding.path.at(-1))]!.except.length > 0) continue;
      push(finding.file, finding.path, 'redundant_ban', `"${finding.slug}" is already banned for ${killerNames(finding.killers)} by ${[...finding.remaining].join('; ')}. This entry has no effect.`, subject(finding), 'info');
    }
    for (const [key, { file, path, category, killers, remaining }] of redundantRarities) {
      if (effective.has(key)) continue;
      const ban = scopes.find((scope) => scope.file === file)!.rules.rules[category]!.banRarities[Number(path.at(-1))]!;
      if (ban.except.length > 0) continue;
      push(file, path, 'redundant_ban', `Every add-on of rarity ${ban.rarity} is already banned for ${killerNames(killers)} by ${[...remaining].join('; ')}. This entry has no effect.`, { killers: sorted(killers), category, blockedBy: [...remaining] }, 'info');
    }
    for (const { file, path, category, perks, killers, blockedBy } of this.#repeatedCombos(ruleset, scopes)) {
      push(file, path, 'redundant_ban', `The combination ${perks.map((slug) => `"${slug}"`).join(' + ')} is already banned for ${killerNames(killers)} by ${[...blockedBy].join('; ')}. This entry has no effect.`, { killers: sorted(killers), entities: perks, category, blockedBy: [...blockedBy] }, 'info');
    }

    // Whitelists of several scopes intersect, so together they can leave nothing to choose from.
    for (const { category, checks, killers } of emptied.values()) {
      const { file, path } = checks.at(-1)!;
      push(file, path!, 'category_fully_banned', `No ${CATEGORY_LABELS[category]} are left for ${killerNames(killers)}: ${[...new Set(checks.map(describeCheck))].join('; ')} together prohibit every one, although no single file does. Check how these rules overlap.`, {
        killers: sorted(killers),
        category,
        blockedBy: [...new Set(checks.map(describeCheck))],
      });
    }

    // Team limits only tighten: a looser value than another applicable scope's has no effect there.
    for (const limit of this.#overruledLimits.values()) {
      push(
        limit.file,
        limit.path,
        'overruled_team_limit',
        `This team limit (${limit.value}) is looser than ${limit.by} (${limit.effective})${limit.killers.size > 0 ? ` for ${killerNames(limit.killers)}` : ''}; the stricter limit applies. Team limits can only tighten.`,
        {
          killers: sorted(limit.killers),
          ...(limit.path[1] === 'perk_repetition_overrides' && { entities: [String(limit.path[2])], category: 'survivor_perks' as const }),
          blockedBy: [limit.by],
        },
      );
    }

    // Exceptions that never lift anything.
    const membersOf = new Map(ruleset.groups.map((group) => [group.slug, new Set(group.killerSlugs)]));
    const overlaps = (a: string, b: string) => {
      const others = membersOf.get(b);
      return [...(membersOf.get(a) ?? [])].some((killer) => others?.has(killer));
    };
    for (const scope of scopes) {
      const unused = (
        exception: RuleException,
        path: YamlPath,
        { hint, category, entities = exception.slug === undefined ? [] : [exception.slug] }: { hint?: string; category?: RuleCategory; entities?: string[] } = {},
      ) => {
        if (this.#usedExceptions.has(`${scope.file}#${path.join('.')}`)) return;
        let why = hint ?? 'nothing it covers is prohibited by this rule';
        if (scope.group !== undefined) {
          if (exception.killer !== undefined && !membersOf.get(scope.group)?.has(exception.killer)) {
            why = `${exception.killer} is not assigned to this group`;
          } else if (exception.group !== undefined && !overlaps(scope.group, exception.group)) {
            why = `no killer belongs to both "${scope.group}" and "${exception.group}"`;
          }
        }
        push(scope.file, path, 'unused_exception', `This exception has no effect: ${why}.`, {
          killers: exception.killer !== undefined ? [exception.killer] : exception.group !== undefined ? sorted(membersOf.get(exception.group) ?? []) : [],
          entities,
          category,
        });
      };
      for (const [category, blockPath] of Object.entries(scope.blockPaths) as [RuleCategory, YamlPath][]) {
        const block = scope.rules.rules[category]!;
        block.blacklist.forEach((entry, i) =>
          entry.except.forEach((exception, j) =>
            unused(exception, [...blockPath, 'blacklist', i, 'except', j], {
              hint: `"${entry.slug}" is not banned here for that matchup (out of pool, or not covered)`,
              category,
              entities: [entry.slug],
            }),
          ),
        );
        block.whitelistExceptions.forEach((exception, j) =>
          unused(exception, [...blockPath, 'except', j], {
            hint: block.whitelist.includes(exception.slug!)
              ? `"${exception.slug}" is already on the whitelist`
              : admittingRarity(this.catalog, category, exception.slug!, block.whitelistRarities) >= 0
                ? `the whitelist already allows the rarity of "${exception.slug}"`
                : undefined,
            category,
          }),
        );
        block.banRarities.forEach((ban, i) =>
          ban.except.forEach((exception, j) =>
            unused(exception, [...blockPath, 'ban_rarities', i, 'except', j], {
              hint:
                exception.slug !== undefined && this.#rarityOf(exception.slug) !== ban.rarity
                  ? `"${exception.slug}" is not of rarity ${ban.rarity}`
                  : undefined,
              category,
            }),
          ),
        );
        block.require.forEach((req, i) =>
          req.except.forEach((exception, j) =>
            unused(exception, [...blockPath, 'require', i, 'except', j], {
              category,
              entities: req.slugs,
            }),
          ),
        );
      }
      for (const kind of ['survivorCombos', 'survivorTeamCombos', 'killerCombos'] as const) {
        scope.rules[kind].forEach((combo, i) =>
          combo.except.forEach((exception, j) => unused(exception, [...scope.comboPaths[kind], i, 'except', j], { category: COMBO_CATEGORIES[kind], entities: combo.perks })),
        );
      }
      const tc = scope.rules.teamConstraints;
      if (tc?.perkRepetitionExceptions?.length) {
        const bySlug = new Map<string, typeof tc.perkRepetitionExceptions>();
        for (const exc of tc.perkRepetitionExceptions) {
          const list = bySlug.get(exc.slug) ?? [];
          list.push(exc);
          bySlug.set(exc.slug, list);
        }
        for (const [slug, list] of bySlug) {
          const baseLimit = lookup(tc.perkRepetitionOverrides, slug) ?? tc.maxPerkRepetition;
          list.forEach((exc, j) =>
            unused(exc, ['team_constraints', 'perk_repetition_overrides', slug, 'except', j], {
              hint:
                baseLimit === undefined
                  ? `this scope sets no repetition limit on "${slug}" to exempt`
                  : exc.limit <= baseLimit
                    ? `exception limit (${exc.limit}) is not looser than this scope's limit (${baseLimit})`
                    : undefined,
              category: 'survivor_perks',
              entities: [slug],
            }),
          );
        }
      }
    }

    for (const warning of this.#analyzeRequirements(ruleset)) {
      push(warning.file, warning.path, 'unsatisfiable_requirement', warning.message, warning.affected);
    }

    diagnostics.sort(
      (a, b) => compareStrings(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0),
    );
    for (const severity of ['warning', 'info'] as const) {
      const omitted = counts[severity] - MAX_ANALYSIS_FINDINGS;
      if (omitted <= 0) continue;
      const noun = `${severity === 'info' ? 'note' : 'warning'}${omitted === 1 ? '' : 's'}`;
      diagnostics.push({
        severity,
        code: 'diagnostics_truncated',
        file: WORKSPACE_FILE,
        message: `${omitted} more ${noun} about how the rules combine omitted (limit: ${MAX_ANALYSIS_FINDINGS}).`,
      });
    }
    return diagnostics;
  }

  /** The rarities on whitelists that let nothing through for any playable killer the file covers. */
  #idleAllowances(ruleset: CompiledRuleset, scopes: readonly AuthoredScope[]) {
    const killers = Object.values(ruleset.killers).filter(({ status }) => status === 'allowed');
    return scopes.flatMap((scope) => {
      const covered = killers.filter((killer) => coversKiller(scope, killer));
      if (covered.length === 0) return [];
      return RARITY_CATEGORIES.flatMap((category) =>
        (scope.rules.rules[category]?.whitelistRarities ?? []).flatMap((allowance) => {
          const matches = (slug: string) => admittingRarity(this.catalog, category, slug, [allowance]) >= 0;
          const blockedBy = new Set<string>();
          /** Add-ons that only lack an item to go with. */
          const itemless = { entities: new Set<string>(), blockedBy: new Set<string>() };
          for (const { rules } of covered) {
            const { allowed, banned, provenance } = rules[category];
            if (allowed.some(matches)) return [];
            for (const slug of banned.filter(matches)) {
              const bans = (provenance?.[slug]?.checks ?? []).filter((check) => check.outcome === 'banned');
              const own = bans.filter(({ kind }) => kind !== 'no_item');
              for (const check of own) blockedBy.add(describeCheck(check));
              if (own.length > 0) continue;
              itemless.entities.add(slug);
              for (const check of bans) itemless.blockedBy.add(describeCheck(check));
            }
          }
          const path: YamlPath = [...scope.blockPaths[category]!, 'whitelist', allowance.index];
          return [{ scope, path, category, allowance, killers: new Set(covered.map(({ killerSlug }) => killerSlug)), blockedBy, itemless }];
        }),
      );
    });
  }

  /** Combination bans that broader files already make for every playable killer the file covers. */
  #repeatedCombos(ruleset: CompiledRuleset, scopes: readonly AuthoredScope[]) {
    const killers = Object.values(ruleset.killers).filter(({ status }) => status === 'allowed');
    return scopes.flatMap((scope) => {
      const covered = killers.filter((killer) => coversKiller(scope, killer));
      const broader = scopes.filter(({ layer }) => LAYER_RANK[layer]! < LAYER_RANK[scope.layer]!);
      if (covered.length === 0 || broader.length === 0) return [];
      return COMBO_KINDS.flatMap((kind) =>
        scope.rules[kind].flatMap((combo, index) => {
          // Its exceptions may be the point of such an entry.
          if (combo.except.length > 0) return [];
          const key = comboKey(combo.perks);
          const blockedBy = new Set<string>();
          for (const killer of covered) {
            const matchup: Matchup = { killer: killer.killerSlug, groups: killer.groupSlugs ?? [] };
            const bans = broader.filter(
              (other) =>
                coversKiller(other, killer) &&
                other.rules[kind].some(({ perks, except }) => comboKey(perks) === key && !except.some((exception) => coversMatchup(exception, matchup))),
            );
            if (bans.length === 0) return [];
            for (const { file, comboPaths } of bans) blockedBy.add(`${file} ${comboPaths[kind].join('.')}`);
          }
          const path: YamlPath = [...scope.comboPaths[kind], index];
          return [{ file: scope.file, path, category: COMBO_CATEGORIES[kind], perks: [...new Set(combo.perks)], killers: new Set(covered.map(({ killerSlug }) => killerSlug)), blockedBy }];
        }),
      );
    });
  }

  /** Records a category whose every entry is banned by several files, none of which bans them all. */
  #noteFullyBanned(
    emptied: Map<string, EmptiedCategory>,
    category: RuleCategory,
    rules: EffectiveRules,
    killer: string,
  ): void {
    if (rules.allowed.length > 0 || rules.banned.length === 0) return;
    /** File -> how many entries it bans, and one of the bans. */
    const files = new Map<string, { count: number; check: RestrictionCheck }>();
    for (const slug of rules.banned) {
      const banning = (rules.provenance?.[slug]?.checks ?? []).filter(
        (check) => check.outcome === 'banned' && !isDerived(check),
      );
      if (banning.length === 0) return;
      for (const file of new Set(banning.map((check) => check.file))) {
        const entry = files.get(file) ?? { count: 0, check: banning.find((check) => check.file === file)! };
        entry.count++;
        files.set(file, entry);
      }
    }
    if ([...files.values()].some(({ count }) => count === rules.banned.length)) return;
    // A hotfix is deliberate and temporary; it is no reason to change the files.
    if (files.has(HOTFIX_FILE)) return;
    const rank = ({ layer }: RestrictionCheck) => ['general', 'group', 'killer'].indexOf(layer);
    const checks = [...files.values()]
      .map(({ check }) => check)
      .sort((a, b) => rank(a) - rank(b) || compareStrings(a.file, b.file));
    const key = [category, ...checks.map((check) => check.file)].join('|');
    const found = emptied.get(key);
    if (found) found.killers.add(killer);
    else emptied.set(key, { category, checks, killers: new Set([killer]) });
  }

  /** Checks that every equipment requirement in force for playable killers can be legally satisfied. */
  #analyzeRequirements(ruleset: CompiledRuleset): {
    file: string;
    path: YamlPath;
    message: string;
    affected: DiagnosticSubject;
  }[] {
    interface UnsatisfiableFinding {
      file: string;
      path: YamlPath;
      category: RuleCategory;
      entities: string[];
      why: string;
      killers: Set<string>;
      blockedBy: Set<string>;
    }
    const findings = new Map<string, UnsatisfiableFinding>();
    const scopesByFile = new Map<string, AuthoredScope>();
    for (const scope of [
      this.workspace.general,
      ...this.workspace.groups.values(),
      ...[...this.workspace.killers.values()].map(({ scope }) => scope),
    ]) {
      if (scope) scopesByFile.set(scope.file, scope);
    }

    const locateReqPath = (file: string, category: RuleCategory, slugs: readonly string[]): YamlPath => {
      const scope = scopesByFile.get(file);
      const blockPath = scope?.blockPaths[category];
      const block = scope?.rules.rules[category];
      if (!blockPath || !block) return [];
      const wanted = comboKey(slugs);
      const idx = block.require.findIndex((r) => comboKey(r.slugs) === wanted);
      return idx >= 0 ? [...blockPath, 'require', idx] : [...blockPath, 'require'];
    };

    const record = (
      file: string,
      path: YamlPath,
      category: RuleCategory,
      entities: string[],
      why: string,
      killerSlug: string,
      blockers: string[],
    ) => {
      const key = `${file}#${path.join('.')}#${category}#${why}`;
      let finding = findings.get(key);
      if (!finding) {
        finding = { file, path, category, entities, why, killers: new Set(), blockedBy: new Set() };
        findings.set(key, finding);
      }
      finding.killers.add(killerSlug);
      for (const b of blockers) if (b) finding.blockedBy.add(b);
    };

    const blockerOfEntity = (rules: EffectiveRules, slug: string): string[] => {
      const prov = rules.provenance?.[slug];
      if (!prov) return [];
      if (prov.status === 'out_of_pool') return [`${prov.file} (out of pool)`];
      return (prov.checks ?? []).filter((c) => c.outcome === 'banned').map(describeCheck);
    };

    const constraintBlocker = (
      constraints: { provenance?: Record<string, { file: string }> },
      key: string,
    ): string[] => {
      const src = lookup(constraints.provenance, key);
      return src ? [`${src.file} ${key.startsWith('killer.') ? key : `team_constraints.${key}`}`] : [];
    };

    for (const killer of Object.values(ruleset.killers)) {
      if (killer.status !== 'allowed' || !killer.requirements) continue;
      const { teamConstraints: tc, killerConstraints: kc } = killer;

      for (const category of RULE_CATEGORIES) {
        const reqs = killer.requirements[category];
        if (!reqs || reqs.length === 0) continue;
        const catRules = killer.rules[category];
        const allowedSet = new Set(catRules.allowed);
        const isKiller = category.startsWith('killer_');

        for (const req of reqs) {
          const file = req.provenance?.file ?? 'general.yaml';
          const path = locateReqPath(file, category, req.slugs);
          const allowedCandidates = req.slugs.filter((s) => allowedSet.has(s));
          const label = req.slugs.length === 1 ? `"${req.slugs[0]}"` : `one of [${req.slugs.join(', ')}]`;

          if (isKiller) {
            const slotMax =
              category === 'killer_offerings'
                ? 1
                : category === 'killer_power_addons'
                  ? kc.maxPowerAddons
                  : kc.maxPerks;
            if (req.count > slotMax) {
              const limitKey = category === 'killer_power_addons' ? 'killer.max_power_addons' : 'killer.max_perks';
              record(
                file,
                path,
                category,
                req.slugs,
                `requires ${req.count} equipped, but the Killer limit is ${slotMax}`,
                killer.killerSlug,
                constraintBlocker(kc, limitKey),
              );
              continue;
            }
            if (allowedCandidates.length < req.count) {
              const bannedSlugs = req.slugs.filter((s) => !allowedSet.has(s));
              record(
                file,
                path,
                category,
                req.slugs,
                req.slugs.length === 1
                  ? `requires "${req.slugs[0]}", which is not allowed`
                  : `requires ${req.count} from [${req.slugs.join(', ')}], but only ${allowedCandidates.length} candidate(s) are allowed`,
                killer.killerSlug,
                bannedSlugs.flatMap((s) => blockerOfEntity(catRules, s)),
              );
            }
          } else {
            if (req.count > tc.maxSurvivors) {
              record(
                file,
                path,
                category,
                req.slugs,
                `requires ${req.count} Survivors with ${label}, but max_survivors is ${tc.maxSurvivors}`,
                killer.killerSlug,
                constraintBlocker(tc, 'max_survivors'),
              );
              continue;
            }
            if (allowedCandidates.length === 0) {
              record(
                file,
                path,
                category,
                req.slugs,
                `requires ${label}, which is not allowed`,
                killer.killerSlug,
                req.slugs.flatMap((s) => blockerOfEntity(catRules, s)),
              );
              continue;
            }
            if (category === 'survivor_perks') {
              if (tc.maxPerksPerSurvivor === 0) {
                record(
                  file,
                  path,
                  category,
                  req.slugs,
                  `requires ${label}, but max_perks_per_survivor is 0`,
                  killer.killerSlug,
                  constraintBlocker(tc, 'max_perks_per_survivor'),
                );
                continue;
              }
              if (tc.maxTotalPerks < req.count) {
                record(
                  file,
                  path,
                  category,
                  req.slugs,
                  `requires ${req.count} Survivors with ${label}, but max_total_perks is ${tc.maxTotalPerks}`,
                  killer.killerSlug,
                  constraintBlocker(tc, 'max_total_perks'),
                );
                continue;
              }
              const maxCopies = allowedCandidates.reduce((sum, slug) => {
                const cap = lookup(tc.perkRepetitionOverrides, slug) ?? tc.maxPerkRepetition;
                return sum + Math.min(tc.maxSurvivors, cap);
              }, 0);
              if (maxCopies < req.count) {
                const blockers = [
                  ...allowedCandidates.flatMap((slug) =>
                    lookup(tc.perkRepetitionOverrides, slug) !== undefined
                      ? constraintBlocker(tc, `perk_repetition_overrides.${slug}`)
                      : constraintBlocker(tc, 'max_perk_repetition'),
                  ),
                  ...req.slugs.filter((s) => !allowedSet.has(s)).flatMap((s) => blockerOfEntity(catRules, s)),
                ];
                record(
                  file,
                  path,
                  category,
                  req.slugs,
                  `requires ${req.count} Survivors with ${label}, but perk repetition limits allow at most ${maxCopies}`,
                  killer.killerSlug,
                  blockers,
                );
              }
            } else if (category === 'survivor_items') {
              const byType = new Set(
                allowedCandidates.map((s) => lookup(this.catalog.items, s)?.itemType).filter((t) => t !== undefined),
              );
              const maxItems = [...byType].reduce(
                (sum, type) => sum + Math.min(tc.maxSurvivors, lookup(tc.itemTypeCaps as Record<string, number>, type!) ?? tc.maxSurvivors),
                0,
              );
              if (maxItems < req.count) {
                const blockers = [
                  ...[...byType].flatMap((type) => constraintBlocker(tc, `item_type_caps.${type}`)),
                  ...req.slugs.filter((s) => !allowedSet.has(s)).flatMap((s) => blockerOfEntity(catRules, s)),
                ];
                record(
                  file,
                  path,
                  category,
                  req.slugs,
                  `requires ${req.count} Survivors with ${label}, but item_type_caps allow at most ${maxItems}`,
                  killer.killerSlug,
                  blockers,
                );
              }
            } else if (category === 'survivor_item_addons') {
              const allowedItemTypes = new Set(
                killer.rules.survivor_items.allowed
                  .map((s) => lookup(this.catalog.items, s)?.itemType)
                  .filter((t) => t !== undefined),
              );
              const usableTypes = new Set(
                allowedCandidates
                  .map((s) => lookup(this.catalog.itemAddons, s)?.itemType)
                  .filter((t) => t !== undefined && allowedItemTypes.has(t)),
              );
              const maxCarriers = [...usableTypes].reduce(
                (sum, type) => sum + Math.min(tc.maxSurvivors, lookup(tc.itemTypeCaps as Record<string, number>, type!) ?? tc.maxSurvivors),
                0,
              );
              if (maxCarriers < req.count) {
                const blockers = [...usableTypes].flatMap((type) => constraintBlocker(tc, `item_type_caps.${type}`));
                record(
                  file,
                  path,
                  category,
                  req.slugs,
                  `requires ${req.count} Survivors with ${label}, but compatible allowed items allow at most ${maxCarriers}`,
                  killer.killerSlug,
                  blockers,
                );
              }
            }
          }
        }

        // Check disjoint requirements exceeding total slot capacity of the category
        if (reqs.length > 1) {
          const disjoint: EffectiveRequirement[] = [];
          const usedSlugs = new Set<string>();
          for (const req of reqs) {
            if (req.slugs.every((s) => !usedSlugs.has(s))) {
              disjoint.push(req);
              for (const s of req.slugs) usedSlugs.add(s);
            }
          }
          const requiredTotal = disjoint.reduce((sum, r) => sum + r.count, 0);
          const categoryCapacity =
            category === 'killer_offerings'
              ? 1
              : category === 'killer_power_addons'
                ? kc.maxPowerAddons
                : category === 'killer_perks'
                  ? kc.maxPerks
                  : category === 'survivor_items' || category === 'survivor_offerings'
                    ? tc.maxSurvivors
                    : category === 'survivor_perks'
                      ? Math.min(tc.maxTotalPerks, tc.maxSurvivors * tc.maxPerksPerSurvivor)
                      : tc.maxSurvivors * 2;
          if (requiredTotal > categoryCapacity) {
            const last = disjoint.at(-1)!;
            const file = last.provenance?.file ?? 'general.yaml';
            const path = locateReqPath(file, category, last.slugs);
            record(
              file,
              path,
              category,
              disjoint.flatMap((r) => r.slugs),
              `together require ${requiredTotal} ${CATEGORY_LABELS[category]}, exceeding the maximum capacity of ${categoryCapacity}`,
              killer.killerSlug,
              disjoint.map((r) => r.provenance?.file ?? '').filter(Boolean),
            );
          }
        }
      }
    }

    const killerNames = (killers: Set<string>) => {
      const names = [...killers].sort(compareStrings);
      return names.length > 3 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : names.join(', ');
    };

    return [...findings.values()].map((f) => {
      const blockers = [...f.blockedBy];
      const byText = blockers.length > 0 ? ` (${blockers.join('; ')})` : '';
      return {
        file: f.file,
        path: f.path,
        message: `Requirement ${f.why} for ${killerNames(f.killers)}${byText}.`,
        affected: {
          killers: [...f.killers].sort(compareStrings),
          entities: f.entities,
          category: f.category,
          ...(blockers.length > 0 && { blockedBy: blockers }),
        },
      };
    });
  }
}

const catalogDefault = (): RuleProvenance => ({
  status: 'allowed',
  layer: 'catalog',
  file: CATALOG_FILE,
  reason: 'Allowed: no restriction covers it',
});

/** The ruling of a set of checks: any active ban prohibits; otherwise the entity is allowed. */
function verdict(checks: RestrictionCheck[]): RuleProvenance {
  const ban = checks.find((check) => check.outcome === 'banned');
  if (ban) return { status: 'banned', layer: ban.layer, file: ban.file, reason: ban.reason, checks };
  const exempt = checks.findLast((check) => check.outcome === 'exempt');
  if (exempt) {
    const { killer, group, slug } = exempt.exception ?? {};
    const who = killer ?? (group ? `group ${group}` : slug ? `"${slug}"` : 'this matchup');
    return {
      status: 'allowed',
      layer: exempt.layer,
      file: exempt.file,
      reason: exempt.exception?.reason ?? `Exception for ${who} on ${exempt.file}`,
      checks,
    };
  }
  const listed = checks.findLast((check) => check.outcome === 'listed')!;
  return { status: 'allowed', layer: listed.layer, file: listed.file, reason: listed.reason, checks };
}

/** "general.yaml survivor.perks.blacklist" and similar, for messages. */
export function describeCheck(check: RestrictionCheck): string {
  if (check.layer === 'hotfix') return 'the emergency hotfix';
  const path = (check.path ?? []).filter((segment) => typeof segment === 'string').join('.');
  return path ? `${check.file} ${path}` : check.file;
}

/**
 * Whether the ban follows from a team limit or from the bans of other entities. Such bans are no overlap
 * of lists, which is what most findings are about: a limit of 0 is deliberate, and add-ons follow their items.
 */
export const isDerived = ({ kind }: RestrictionCheck): boolean => kind === 'item_type_cap' || kind === 'no_item';

/** Whether the file has rules for the killer. */
const coversKiller = (scope: AuthoredScope, { killerSlug, groupSlugs }: Pick<CompiledKiller, 'killerSlug' | 'groupSlugs'>): boolean =>
  scope.layer === 'general' || (scope.layer === 'group' ? !!groupSlugs?.includes(scope.group!) : scope.file === killerPath(killerSlug));

const bansItemType = ({ rules }: AuthoredScope): boolean => Object.values(rules.teamConstraints?.itemTypeCaps ?? {}).includes(0);

interface BlockIndex {
  /** Slug -> position of its first entry. */
  blacklist: ReadonlyMap<string, number>;
  whitelist: ReadonlyMap<string, number>;
  /** Position in `whitelist` -> position in the file's list. */
  slugPositions: readonly number[];
  /** The reason of an entry, read from the file the first time only. */
  reason(entry: number | string, read: () => string): string;
}

function indexBlock(block: RuleBlock): BlockIndex {
  const firstIndexes = (slugs: readonly string[]) => {
    const indexes = new Map<string, number>();
    slugs.forEach((slug, index) => {
      if (!indexes.has(slug)) indexes.set(slug, index);
    });
    return indexes;
  };
  const reasons = new Map<number | string, string>();
  return {
    blacklist: firstIndexes(block.blacklist.map((entry) => entry.slug)),
    whitelist: firstIndexes(block.whitelist),
    slugPositions: listedSlugPositions(block),
    reason(entry, read) {
      let reason = reasons.get(entry);
      if (reason === undefined) {
        reason = read();
        reasons.set(entry, reason);
      }
      return reason;
    },
  };
}

/** The comment on a list entry, which may be a plain value or a map such as `{ slug: ... }`. */
function entryComment(source: YamlSource, path: YamlPath, key: string): string | undefined {
  return source.commentAt(path) ?? source.commentAt([...path, key]);
}

function toEffectiveRules(verdicts: Map<string, RuleProvenance>): EffectiveRules {
  const slugs: Record<RuleProvenance['status'], string[]> = { allowed: [], banned: [], out_of_pool: [] };
  for (const [slug, { status }] of verdicts) slugs[status].push(slug);
  return {
    allowed: slugs.allowed,
    banned: slugs.banned,
    outOfPool: slugs.out_of_pool,
    provenance: Object.fromEntries(verdicts),
  };
}

/** An authored team limit that a stricter one in another scope overrules for one matchup. */
interface OverruledLimit {
  file: string;
  path: YamlPath;
  value: number;
  effective: number;
  by: string;
}

/**
 * Team limits can only tighten. Each scope first resolves its own per-perk caps (its override for
 * the perk, otherwise its own `max_perk_repetition`); across scopes the strictest value of every
 * key holds, so no group or killer file can loosen a General limit, and no override can bypass a
 * stricter `max_perk_repetition` set by another scope.
 */
function mergeConstraints(
  layers: AuthoredScope[],
  matchup: Matchup,
  overruled?: (limit: OverruledLimit) => void,
  onUsedException?: (key: string) => void,
  onIneffectiveException?: (info: { file: string; path: YamlPath; slug: string; by: string }) => void,
): EffectiveTeamConstraints {
  type Binding = { value: number; layer: AuthoredScope; path: YamlPath; isException?: boolean };
  const authored = layers.filter((layer) => layer.rules.teamConstraints !== undefined);
  const strictest = (candidates: Binding[]): Binding | undefined => {
    let best: Binding | undefined;
    for (const candidate of candidates) if (!best || candidate.value < best.value) best = candidate;
    return best;
  };
  // A more specific scope tightening a broader limit is the normal case, and groups are independent
  // of each other: only a limit looser than one of a broader scope is reported.
  const rank = ({ layer }: Binding) => ({ general: 0, group: 1, killer: 2 })[layer.layer];
  const report = (authoredLimits: Binding[], all: Binding[] = authoredLimits) => {
    if (!overruled) return;
    for (const limit of authoredLimits) {
      const broader = strictest(all.filter((other) => rank(other) < rank(limit)));
      if (broader && limit.value > broader.value) {
        overruled({
          file: limit.layer.file,
          path: ['team_constraints', ...limit.path],
          value: limit.value,
          effective: broader.value,
          by: `${broader.layer.file} team_constraints.${broader.path.join('.')}`,
        });
      }
    }
  };
  const provenance: NonNullable<EffectiveTeamConstraints['provenance']> = {};
  const trace = (key: string[], { layer, path }: Binding) => {
    provenance[key.join('.')] = {
      layer: layer.layer,
      file: layer.file,
      reason:
        entryComment(layer.source, ['team_constraints', ...path], 'killer') ??
        layer.source.commentAt(['team_constraints', ...path]) ??
        `Set by team_constraints.${path.filter((s) => typeof s === 'string').join('.')}`,
    };
  };

  const scalarLimit = (
    field: 'maxSurvivors' | 'maxPerksPerSurvivor' | 'maxTotalPerks' | 'maxPerkRepetition',
    yamlKey: string,
    fallback: number,
  ): number => {
    const candidates: Binding[] = authored.flatMap((layer) => {
      const value = layer.rules.teamConstraints![field];
      return value === undefined ? [] : [{ value, layer, path: [yamlKey] }];
    });
    const best = strictest(candidates);
    report(candidates);
    if (best) trace([yamlKey], best);
    return best?.value ?? fallback;
  };

  const maxSurvivors = scalarLimit('maxSurvivors', 'max_survivors', UNRESTRICTED_SURVIVORS);
  const maxPerksPerSurvivor = scalarLimit('maxPerksPerSurvivor', 'max_perks_per_survivor', UNRESTRICTED_PERKS_PER_SURVIVOR);
  const maxTotalPerks = scalarLimit('maxTotalPerks', 'max_total_perks', UNRESTRICTED_TOTAL_SURVIVOR_PERKS);
  const maxPerkRepetition = scalarLimit('maxPerkRepetition', 'max_perk_repetition', UNRESTRICTED_PERK_REPETITION);

  // Per-perk caps: resolved within each scope (applying targeted exceptions first), then strictest across scopes.
  const perkRepetitionOverrides: Record<string, number> = {};
  const perks = new Set(
    authored.flatMap((layer) => [
      ...Object.keys(layer.rules.teamConstraints!.perkRepetitionOverrides),
      ...(layer.rules.teamConstraints!.perkRepetitionExceptions ?? []).map((e) => e.slug),
    ]),
  );
  for (const perk of perks) {
    const caps: Binding[] = authored.flatMap((layer): Binding[] => {
      const own = layer.rules.teamConstraints!;
      const baseOverride = lookup(own.perkRepetitionOverrides, perk);
      const baseCap = baseOverride ?? own.maxPerkRepetition;
      const ownExceptions = (own.perkRepetitionExceptions ?? []).filter((e) => e.slug === perk);
      if (baseCap !== undefined && ownExceptions.length > 0) {
        let bestExc: { limit: number; index: number } | undefined;
        ownExceptions.forEach((exc, idx) => {
          if (!coversMatchup(exc, matchup) || exc.limit <= baseCap) return;
          onUsedException?.(
            `${layer.file}#${['team_constraints', 'perk_repetition_overrides', perk, 'except', idx].join('.')}`,
          );
          if (!bestExc || exc.limit > bestExc.limit) bestExc = { limit: exc.limit, index: idx };
        });
        if (bestExc) {
          return [
            {
              value: bestExc.limit,
              layer,
              path: ['perk_repetition_overrides', perk, 'except', bestExc.index],
              isException: true,
            },
          ];
        }
      }
      if (baseOverride !== undefined) return [{ value: baseOverride, layer, path: ['perk_repetition_overrides', perk] }];
      return own.maxPerkRepetition === undefined ? [] : [{ value: own.maxPerkRepetition, layer, path: ['max_perk_repetition'] }];
    });
    if (caps.length === 0) continue;
    const cap = strictest(caps)!;
    // Only non-exception overrides are reported as overruled limits; overruled exceptions get `ineffective_exception`.
    report(
      caps.filter((binding) => binding.path[0] === 'perk_repetition_overrides' && !binding.isException),
      caps,
    );
    if (onIneffectiveException) {
      for (const binding of caps) {
        if (binding.isException && binding.value > cap.value) {
          const blockers = caps.filter((other) => other.value === cap.value && other !== binding);
          for (const blocker of blockers) {
            onIneffectiveException({
              file: binding.layer.file,
              path: ['team_constraints', ...binding.path],
              slug: perk,
              by: `${blocker.layer.file} team_constraints.${blocker.path.filter((s) => typeof s === 'string').join('.')}`,
            });
          }
        }
      }
    }
    if (cap.value !== maxPerkRepetition) {
      perkRepetitionOverrides[perk] = cap.value;
      trace(['perk_repetition_overrides', perk], cap);
    }
  }

  // Item caps: the strictest per key; an absent key adds no cap.
  const maps = [
    ['itemTypeCaps', 'item_type_caps'],
  ] as const;
  const capped = {} as Record<(typeof maps)[number][0], Record<string, number>>;
  for (const [field, key] of maps) {
    capped[field] = {};
    const names = new Set(authored.flatMap((layer) => Object.keys(layer.rules.teamConstraints![field])));
    for (const name of names) {
      const candidates: Binding[] = authored.flatMap((layer) => {
        const value = lookup(layer.rules.teamConstraints![field] as Record<string, number>, name);
        return value === undefined ? [] : [{ value, layer, path: [key, name] }];
      });
      const best = strictest(candidates)!;
      report(candidates);
      capped[field][name] = best.value;
      trace([key, name], best);
    }
  }

  return {
    maxSurvivors,
    maxPerksPerSurvivor,
    maxTotalPerks,
    maxPerkRepetition,
    perkRepetitionOverrides: sortedRecord(perkRepetitionOverrides),
    itemTypeCaps: sortedRecord(capped.itemTypeCaps),
    provenance: sortedRecord(provenance),
  };
}

function mergeKillerConstraints(
  layers: AuthoredScope[],
  overruled?: (limit: OverruledLimit) => void,
): EffectiveKillerConstraints {
  type Binding = { value: number; layer: AuthoredScope; path: YamlPath };
  const authored = layers.filter((layer) => layer.rules.killerConstraints !== undefined);
  const strictest = (candidates: Binding[]): Binding | undefined => {
    let best: Binding | undefined;
    for (const candidate of candidates) if (!best || candidate.value < best.value) best = candidate;
    return best;
  };
  const rank = ({ layer }: Binding) => ({ general: 0, group: 1, killer: 2 })[layer.layer];
  const provenance: NonNullable<EffectiveKillerConstraints['provenance']> = {};

  const resolve = (
    field: 'maxPerks' | 'maxPowerAddons',
    traceKey: 'killer.max_perks' | 'killer.max_power_addons',
    fallback: number,
  ): number => {
    const candidates: Binding[] = authored.flatMap((layer) => {
      const value = layer.rules.killerConstraints![field];
      return value === undefined ? [] : [{ value, layer, path: layer.killerConstraintPaths[field] }];
    });
    const best = strictest(candidates);
    if (overruled) {
      for (const limit of candidates) {
        const broader = strictest(candidates.filter((other) => rank(other) < rank(limit)));
        if (broader && limit.value > broader.value) {
          overruled({
            file: limit.layer.file,
            path: limit.path,
            value: limit.value,
            effective: broader.value,
            by: `${broader.layer.file} ${broader.path.join('.')}`,
          });
        }
      }
    }
    if (best) {
      provenance[traceKey] = {
        layer: best.layer.layer,
        file: best.layer.file,
        reason: best.layer.source.commentAt(best.path) ?? `Set by ${best.path.join('.')}`,
      };
    }
    return best?.value ?? fallback;
  };

  return {
    maxPerks: resolve('maxPerks', 'killer.max_perks', UNRESTRICTED_KILLER_PERKS),
    maxPowerAddons: resolve('maxPowerAddons', 'killer.max_power_addons', UNRESTRICTED_KILLER_ADDONS),
    provenance: sortedRecord(provenance),
  };
}
