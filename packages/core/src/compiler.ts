import { type GameCatalog, getCatalog, type Rarity } from '@rbd/catalog';
import { type EntityKind, entitiesOf, entityPool } from './entities.js';
import { killerMapList } from './map-list.js';
import { currentHotfix } from './renamed-perks.js';
import { CATALOG_FILE, HOTFIX_FILE } from './paths.js';
import { hasErrors, type ParsedWorkspace, parseWorkspace, validateHotfix } from './parser.js';
import { type AuthoredScope, COMBO_CATEGORIES, type ComboKind } from './scope.js';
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
  type EffectiveRules,
  type EffectiveScope,
  type EffectiveTeamConstraints,
  type HotfixOverlay,
  RULE_CATEGORIES,
  type RestrictionCheck,
  type RuleCategory,
  type RuleException,
  type RuleProvenance,
  type ValidationDiagnostic,
  type VisibilityPolicy,
} from './types.js';
import { comboKey, compareStrings, coversMatchup, groupMemberships, lookup, type Matchup, sortedRecord } from './util.js';

export interface CompileOptions {
  catalog?: GameCatalog;
  hotfix?: HotfixOverlay;
}

/** Applied when `manifest.yaml` omits a flag: hide groups and raw data unless opted in. */
export const DEFAULT_VISIBILITY: VisibilityPolicy = {
  showGeneralRules: true,
  showGroups: false,
  showKillerOverrides: true,
  showNotesInCrafter: true,
  allowDataDownload: false,
};

/** Perk copies allowed across a 4-survivor team when nothing restricts them. */
export const UNRESTRICTED_PERK_REPETITION = 4;

/**
 * Compiles a workspace into its effective per-killer rules.
 *
 * An entity is allowed in a matchup when it is in the locked catalog and the pool and passes every
 * restriction that applies: `general.yaml`, the file of every group the killer belongs to, the
 * killer file and the hotfix. The order of groups never matters. A single active ban prohibits it.
 * An exception lifts only the restriction it is recorded on, and nothing lifts a hotfix ban.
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
  return { ok: true, ruleset, diagnostics: [...diagnostics, ...compiler.analyze(ruleset)] };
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

/** Analysis warnings are capped so that a large ruleset cannot flood the list. */
const MAX_ANALYSIS_WARNINGS = 100;

/** Resolves the rules of one workspace. {@link compileRuleset} is the way in; group-stack.ts reuses the resolution. */
export class Compiler {
  /** Exceptions (by `file#path`) that lifted a restriction somewhere. */
  readonly #usedExceptions = new Set<string>();
  /** Authored team limits a stricter limit elsewhere overrules, with the killers concerned. */
  readonly #overruledLimits = new Map<string, OverruledLimit & { killers: Set<string> }>();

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
      schemaVersion: 3,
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
    if (this.hotfix?.disabledKillers?.includes(slug)) checks.push(this.#hotfixCheck('disabledKillers'));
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
    for (const category of RULE_CATEGORIES) {
      rules[category] = this.#effectiveRules(category, layers, matchup);
    }
    return {
      rules,
      survivorCombos: this.#combos(layers, 'survivorCombos', matchup),
      survivorTeamCombos: this.#combos(layers, 'survivorTeamCombos', matchup),
      killerCombos: this.#combos(layers, 'killerCombos', matchup),
      teamConstraints: mergeConstraints(layers, (limit) => {
        const key = `${limit.file}#${limit.path.join('.')}`;
        const entry = this.#overruledLimits.get(key) ?? { ...limit, killers: new Set<string>() };
        if (matchup.killer) entry.killers.add(matchup.killer);
        this.#overruledLimits.set(key, entry);
      }),
    };
  }

  /** Killers governed by the same rule blocks and exceptions share one result object. */
  #effectiveRules(
    category: RuleCategory,
    allLayers: AuthoredScope[],
    matchup: Matchup,
  ): EffectiveRules {
    const layers = allLayers.filter((layer) => layer.rules.rules[category]);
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
    const key = [category, owner, ...layers.map((layer) => layer.file), ...new Set(applying)].join('|');
    let rules = this.#resolved.get(key);
    if (!rules) {
      const hotfixBans = new Set(this.hotfix?.[HOTFIX_BANS[category]] as string[] | undefined);
      rules = this.#resolve(category, owner, (slug) => {
        const checks: RestrictionCheck[] = [];
        for (const layer of layers) checks.push(...this.#checkBlock(layer, category, slug, matchup));
        if (hotfixBans.has(slug)) checks.push(this.#hotfixCheck(HOTFIX_BANS[category]));
        return checks;
      });
      this.#resolved.set(key, rules);
    }
    return rules;
  }

  readonly #resolved = new Map<string, EffectiveRules>();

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
      const index = indexOf(block.blacklist.map((entry) => entry.slug), slug);
      if (index !== undefined) {
        const entryPath = [...path, 'blacklist', index];
        const exception = exempted(block.blacklist[index]!.except, [...entryPath, 'except'], () => true);
        checks.push({
          kind: 'blacklist',
          outcome: exception ? 'exempt' : 'banned',
          layer,
          file,
          path: entryPath,
          reason: entryComment(source, entryPath, 'slug') ?? `Listed in ${label}.blacklist`,
          ...(exception && { exception }),
        });
      }
    } else if (block.list === 'whitelist') {
      const index = indexOf(block.whitelist, slug);
      if (index !== undefined) {
        const entryPath = [...path, 'whitelist', index];
        checks.push({
          kind: 'whitelist',
          outcome: 'listed',
          layer,
          file,
          path: entryPath,
          reason: source.commentAt(entryPath) ?? `Listed in ${label}.whitelist`,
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
          reason: entryComment(source, banPath, 'rarity') ?? `Rarity ${rarity} is listed in ${label}.ban_rarities`,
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
    for (const slug of entitiesOf(this.catalog, kind, { killerSlug })
      .map((entity) => entity.slug)
      .sort(compareStrings)) {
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

  #hotfixCheck(key: keyof HotfixOverlay): RestrictionCheck {
    return {
      kind: 'hotfix',
      outcome: 'banned',
      layer: 'hotfix',
      file: HOTFIX_FILE,
      reason: this.hotfix?.reason || `Emergency hotfix (${key})`,
    };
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

  /** Warnings about rules whose effect differs from what they seem to say. */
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
    const emptied = new Map<string, EmptiedCategory>();
    const note = (
      findings: Map<string, Finding>,
      file: string,
      path: YamlPath,
      slug: string,
      category: RuleCategory,
      killer: string,
      remaining: RestrictionCheck[],
    ) => {
      const key = `${file}#${path.join('.')}#${slug}`;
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
          const banning = checks.filter((check) => check.outcome === 'banned');
          for (const check of checks) {
            if (check.outcome === 'exempt' && check.exception) {
              note(ineffective, check.file, check.exception.path, slug, category, killer.killerSlug, banning);
            } else if (check.outcome === 'listed' && check.path) {
              note(overruled, check.file, check.path, slug, category, killer.killerSlug, banning);
            }
          }
        }
        this.#noteFullyBanned(emptied, category, rules, killer.killerSlug);
      }
    }

    const diagnostics: ValidationDiagnostic[] = [];
    const push = (file: string, path: YamlPath, code: ValidationDiagnostic['code'], message: string, affected: DiagnosticSubject) => {
      if (diagnostics.length >= MAX_ANALYSIS_WARNINGS) return;
      const source = sources.get(file);
      diagnostics.push({ severity: 'warning', code, file, ...source?.locate(path), message, affected });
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
    for (const finding of overruled.values()) {
      push(finding.file, finding.path, 'whitelist_entry_banned', `"${finding.slug}" is on this whitelist, but stays banned for ${killerNames(finding.killers)} by ${[...finding.remaining].join('; ')}. Check whether an exception was intended.`, subject(finding));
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
            hint: block.whitelist.includes(exception.slug!) ? `"${exception.slug}" is already on the whitelist` : undefined,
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
      }
      for (const kind of ['survivorCombos', 'survivorTeamCombos', 'killerCombos'] as const) {
        scope.rules[kind].forEach((combo, i) =>
          combo.except.forEach((exception, j) => unused(exception, [...scope.comboPaths[kind], i, 'except', j], { category: COMBO_CATEGORIES[kind], entities: combo.perks })),
        );
      }
    }
    return diagnostics.sort(
      (a, b) => compareStrings(a.file, b.file) || (a.line ?? 0) - (b.line ?? 0) || (a.column ?? 0) - (b.column ?? 0),
    );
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
      const banning = (rules.provenance?.[slug]?.checks ?? []).filter((check) => check.outcome === 'banned');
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
  if (check.kind === 'hotfix') return 'the emergency hotfix';
  const path = (check.path ?? []).filter((segment) => typeof segment === 'string').join('.');
  return path ? `${check.file} ${path}` : check.file;
}

const indexOf = (values: readonly string[], value: string): number | undefined => {
  const index = values.indexOf(value);
  return index < 0 ? undefined : index;
};

/** The comment on a list entry, which may be a plain value or a map such as `{ slug: ... }`. */
function entryComment(source: YamlSource, path: YamlPath, key: string): string | undefined {
  return source.commentAt(path) ?? source.commentAt([...path, key]);
}

function toEffectiveRules(verdicts: Map<string, RuleProvenance>): EffectiveRules {
  const withStatus = (status: RuleProvenance['status']) =>
    [...verdicts].filter(([, verdict]) => verdict.status === status).map(([slug]) => slug);
  return {
    allowed: withStatus('allowed'),
    banned: withStatus('banned'),
    outOfPool: withStatus('out_of_pool'),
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
function mergeConstraints(layers: AuthoredScope[], overruled?: (limit: OverruledLimit) => void): EffectiveTeamConstraints {
  type Binding = { value: number; layer: AuthoredScope; path: string[] };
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
        overruled({ file: limit.layer.file, path: ['team_constraints', ...limit.path], value: limit.value, effective: broader.value, by: `${broader.layer.file} team_constraints.${broader.path.join('.')}` });
      }
    }
  };
  const provenance: NonNullable<EffectiveTeamConstraints['provenance']> = {};
  const trace = (key: string[], { layer, path }: Binding) => {
    provenance[key.join('.')] = {
      layer: layer.layer,
      file: layer.file,
      reason: layer.source.commentAt(['team_constraints', ...path]) ?? `Set by team_constraints.${path.join('.')}`,
    };
  };

  // max_perk_repetition
  const maxima: Binding[] = authored.flatMap((layer) => {
    const value = layer.rules.teamConstraints!.maxPerkRepetition;
    return value === undefined ? [] : [{ value, layer, path: ['max_perk_repetition'] }];
  });
  const max = strictest(maxima);
  report(maxima);
  if (max) trace(['max_perk_repetition'], max);
  const maxPerkRepetition = max?.value ?? UNRESTRICTED_PERK_REPETITION;

  // Per-perk caps: resolved within each scope, then the strictest across scopes.
  const perkRepetitionOverrides: Record<string, number> = {};
  const perks = new Set(authored.flatMap((layer) => Object.keys(layer.rules.teamConstraints!.perkRepetitionOverrides)));
  for (const perk of perks) {
    const caps: Binding[] = authored.flatMap((layer) => {
      const own = layer.rules.teamConstraints!;
      const override = lookup(own.perkRepetitionOverrides, perk);
      if (override !== undefined) return [{ value: override, layer, path: ['perk_repetition_overrides', perk] }];
      return own.maxPerkRepetition === undefined ? [] : [{ value: own.maxPerkRepetition, layer, path: ['max_perk_repetition'] }];
    });
    const cap = strictest(caps)!;
    // Only overrides are reported here: a looser max_perk_repetition is reported once, above.
    report(caps.filter((binding) => binding.path[0] === 'perk_repetition_overrides'), caps);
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
    maxPerkRepetition,
    perkRepetitionOverrides: sortedRecord(perkRepetitionOverrides),
    itemTypeCaps: sortedRecord(capped.itemTypeCaps),
    provenance: sortedRecord(provenance),
  };
}
