import {
  findClosestEntitySlugs,
  type GameCatalog,
  getCatalog,
  type CatalogSearchOptions,
  ENTITY_CATEGORIES,
  ITEM_TYPES,
  OFFERING_CATEGORIES,
  resolveLocalizedText,
  searchCatalog,
  SUPPORTED_GAME_LOCALES,
} from '@rbd/catalog';
import {
  type BalancingFileMap,
  catalogOfFiles,
  COMBO_KINDS,
  comboKey,
  compiledPoolMapList,
  type BuildLoadout,
  type BuildValidationResult,
  type ComboRule,
  type CompiledRuleset,
  type CompileResult,
  coversMatchup,
  diffCompiledRulesets,
  entryReasons,
  type EffectiveRules,
  type ExportTextOptions,
  exportRulesetText,
  isDerived,
  projectPublicRuleset,
  GENERAL_PATH,
  groupPath,
  knownCatalogVersions,
  POOL_CATEGORIES,
  reasonKey,
  type ReasonScope,
  type RestrictionCheck,
  reviewPublication,
  RULE_CATEGORIES,
  type PublicationReview,
  type RuleCategory,
  type RuleProvenance,
  type RulesetDiff,
  type RuleStatus,
  type RuntimeEnvironment,
  runtimeEnvironment,
  SHARED_COMBO_PATHS,
  validateBuild,
  type ValidationDiagnostic,
} from '@rbd/core';
import { z } from 'zod/v4';
import { CATEGORIES, formatPublicationReview, formatRulesetDiff, type ReviewTextOptions } from './diff-text.js';
import { SandboxError } from './errors.js';
import { entityName } from './names.js';
import type { WorkspaceSnapshot } from './workspace.js';

// ---------------------------------------------------------------------------
// Input schemas shared by MCP and HTTP
// ---------------------------------------------------------------------------

export const localeSchema = z
  .string()
  .default('en')
  .describe(`Language for names and notes: ${SUPPORTED_GAME_LOCALES.join(', ')}. Falls back to English.`);

export const EXPLAIN_CATEGORIES = [...RULE_CATEGORIES, 'maps'] as const;
type ExplainCategory = (typeof EXPLAIN_CATEGORIES)[number];

export const explainSchema = z.strictObject({
  killerSlug: z.string().describe('For example "the_nurse".'),
  category: z.enum(EXPLAIN_CATEGORIES).optional().describe('Limits the answer to one kind of entity.'),
  entitySlugs: z
    .array(z.string())
    .optional()
    .describe('Limits the answer to these perks, items, add-ons, offerings or maps.'),
  locale: localeSchema,
});
export type ExplainInput = z.output<typeof explainSchema>;

const slot = z.string().nullable();
const loadout = {
  perks: z.array(slot).default([]).describe('Up to 4 perk slugs.'),
  addons: z.array(slot).default([]).describe('Up to 2 add-on slugs.'),
  offering: slot.optional(),
  playerLabel: z.string().optional(),
};
const killerSlot = z.strictObject({ killerSlug: z.string(), ...loadout });
const survivorSlot = z.strictObject({
  item: slot.optional(),
  ...loadout,
});

const againstKillerSlug = slot
  .optional()
  .describe('The opposing killer. Without it only the general rules apply.');
const survivorSlots = z
  .array(survivorSlot)
  .min(1, 'Provide at least one survivor.')
  .describe('1 to 4 survivors.');

export const checkBuildSchema = z.strictObject({
  build: z.discriminatedUnion('mode', [
    z.strictObject({ mode: z.literal('solo_killer'), killer: killerSlot }),
    z.strictObject({
      mode: z.literal('solo_survivor'),
      againstKillerSlug,
      survivor: survivorSlot,
    }),
    z
      .strictObject({
        mode: z.literal('survivor_squad'),
        againstKillerSlug,
        survivors: survivorSlots,
      })
      .describe('A team of survivors.'),
  ]) satisfies z.ZodType<BuildLoadout>,
  locale: localeSchema,
});

// ---------------------------------------------------------------------------
// Rulesets
// ---------------------------------------------------------------------------

/** The ruleset to inspect: the current one, or the last valid one while there are errors. */
export function effectiveRuleset({ compileResult, lastGoodRuleset }: WorkspaceSnapshot): CompiledRuleset {
  const ruleset = compileResult.ruleset ?? lastGoodRuleset;
  if (ruleset) return ruleset;
  throw new SandboxError(409, 'invalid_ruleset', 'The workspace has not compiled yet; fix its errors first', {
    diagnostics: compileResult.diagnostics,
  });
}

/** For output that leaves the sandbox, which must never be based on an outdated ruleset. */
export function requireCompiled({ ruleset, diagnostics }: CompileResult): CompiledRuleset {
  if (ruleset) return ruleset;
  throw new SandboxError(409, 'invalid_ruleset', 'The workspace has errors', { diagnostics });
}

export const isUsingLastGood = ({ compileResult, lastGoodRuleset }: WorkspaceSnapshot): boolean =>
  compileResult.ruleset === null && lastGoodRuleset !== null;

export function diagnosticsSummary({ ok, diagnostics }: CompileResult): {
  ok: boolean;
  errorCount: number;
  warningCount: number;
  /** Notes on valid rules, which need no action. */
  infoCount: number;
  diagnostics: ValidationDiagnostic[];
} {
  const count = (wanted: ValidationDiagnostic['severity']) => diagnostics.filter(({ severity }) => severity === wanted).length;
  return { ok, errorCount: count('error'), warningCount: count('warning'), infoCount: count('info'), diagnostics };
}

export const formatDiagnostic = ({ severity, file, line, column, message }: ValidationDiagnostic): string =>
  `${[file, line, column].filter((part) => part !== undefined).join(':')}: ${severity}: ${message}`;

export function workspaceStatus(snapshot: WorkspaceSnapshot) {
  const { dirPath, files, revision, updatedAt, compileResult, lastGoodRuleset } = snapshot;
  const { ok, errorCount, warningCount, infoCount } = diagnosticsSummary(compileResult);
  const ruleset = compileResult.ruleset ?? lastGoodRuleset;
  const killers = Object.values(ruleset?.killers ?? {});
  const withStatus = (status: RuleStatus): string[] =>
    killers.filter((killer) => killer.status === status).map(({ killerSlug }) => killerSlug);
  return {
    dirPath,
    revision,
    updatedAt,
    ok,
    errorCount,
    warningCount,
    infoCount,
    usingLastGood: isUsingLastGood(snapshot),
    files: Object.keys(files),
    /** What the files are locked to, or the newest one while they name none that is known. */
    catalogVersion: catalogOfFiles(files).version,
    /** What mutate_catalog_version accepts, oldest first. */
    catalogVersions: knownCatalogVersions(getCatalog()),
    ruleset: ruleset && {
      slug: ruleset.slug,
      name: ruleset.name,
      version: ruleset.version,
      pool: {
        untilChapter: ruleset.pool.untilChapter,
        untilDate: ruleset.pool.untilDate,
        excludeChapters: ruleset.pool.excludeChapters,
        disabled: ruleset.pool.disabled,
        included: ruleset.pool.included,
        /** A blacklist repeats `disabled.maps`; a whitelist names the only maps the pool can have. */
        mapList: compiledPoolMapList(ruleset.pool) ?? null,
        outOfPoolCounts: Object.fromEntries(
          POOL_CATEGORIES.map((category) => [category, ruleset.pool.outOfPool[category].length]),
        ),
      },
      groups: ruleset.groups.map(({ slug, name, killerSlugs }) => ({ slug, name, killers: killerSlugs })),
      killers: {
        total: killers.length,
        playable: withStatus('allowed').length,
        disabled: withStatus('banned'),
        outOfPool: withStatus('out_of_pool'),
        playableWithoutGroup: killers
          .filter(({ status, groupSlugs }) => status === 'allowed' && !groupSlugs?.length)
          .map(({ killerSlug }) => killerSlug),
      },
    },
  };
}

// ---------------------------------------------------------------------------
// Rule inspection
// ---------------------------------------------------------------------------

export interface ExplainedEntity {
  slug: string;
  name: string;
  status: RuleStatus;
  provenance?: RuleProvenance;
}

/**
 * Entities that share a verdict for the same reason. The paths of its checks name the lists that
 * decided it, without the position of each entry in them. Bans of a whole item type are left out
 * where a rule bans the entry itself: with them, every type would need groups of its own.
 */
export interface ExplainedGroup extends RuleProvenance {
  slugs: string[];
}

export interface ExplainedCategory {
  counts: { allowed: number; banned: number; outOfPool: number };
  entities?: ExplainedEntity[];
  groups?: ExplainedGroup[];
}

const unknownSlug = (slug: string, what: string, suggestions: string[], details: object = {}) =>
  new SandboxError(
    404,
    'unknown_slug',
    `"${slug}" is not a known ${what}.${suggestions[0] ? ` Did you mean "${suggestions[0]}"?` : ''}`,
    { suggestions, ...details },
  );

export function requireKillerSlug(killerSlug: string, catalog: GameCatalog = getCatalog()): void {
  if (Object.hasOwn(catalog.killers, killerSlug)) return;
  throw unknownSlug(killerSlug, 'killer', findClosestEntitySlugs(killerSlug, 'killer', 3, catalog));
}

/** Refuses filters that name nothing in the catalog, whose empty answer would look like a result. */
function requireFilterSlugs(
  catalog: GameCatalog,
  { killerSlug, ownerSlug, chapterSlug, realmSlug }: Pick<CatalogSearchOptions, 'killerSlug' | 'ownerSlug' | 'chapterSlug' | 'realmSlug'>,
): void {
  if (killerSlug !== undefined) requireKillerSlug(killerSlug, catalog);
  if (ownerSlug !== undefined && !Object.hasOwn(catalog.killers, ownerSlug) && !Object.hasOwn(catalog.survivors, ownerSlug)) {
    const suggestions = searchCatalog(ownerSlug, { category: ['killer', 'survivor'], limit: 3, catalog });
    throw unknownSlug(ownerSlug, 'killer or survivor', suggestions.map(({ slug }) => slug));
  }
  if (chapterSlug !== undefined && !Object.hasOwn(catalog.chapters, chapterSlug)) {
    throw unknownSlug(chapterSlug, 'chapter', findClosestEntitySlugs(chapterSlug, 'chapter', 3, catalog));
  }
  const realms = new Set(Object.values(catalog.maps).map((map) => map.realmSlug));
  if (realmSlug !== undefined && !realms.has(realmSlug)) {
    throw unknownSlug(realmSlug, 'realm', [], { realms: [...realms] });
  }
}

export const catalogSearchSchema = z.strictObject({
  query: z.string(),
  category: z.enum(ENTITY_CATEGORIES).optional(),
  role: z.enum(['survivor', 'killer']).optional(),
  killerSlug: z.string().optional().describe('Only power add-ons of this killer.'),
  itemType: z.enum(ITEM_TYPES).optional(),
  ownerSlug: z.string().optional().describe('Only the perks of this killer or survivor.'),
  offeringCategory: z.enum(OFFERING_CATEGORIES).optional().describe('Only offerings of this kind.'),
  chapterSlug: z.string().optional().describe('Only content released with this chapter.'),
  realmSlug: z.string().optional().describe('Only maps of this realm, such as "macmillan_estate".'),
  locale: localeSchema,
  limit: z
    .number()
    .int()
    .min(1)
    .max(200)
    .optional()
    .describe('10 by default, or 200 when an empty query lists the chapters.'),
});

/** Searches the catalog version the workspace is locked to: what its files may name. */
export function searchWorkspaceCatalog(
  { files }: WorkspaceSnapshot,
  { query, limit, ...filters }: z.output<typeof catalogSearchSchema>,
) {
  const catalog = catalogOfFiles(files);
  requireFilterSlugs(catalog, filters);
  const listing = query.trim() === '';
  const results = searchCatalog(query, { ...filters, catalog, limit: Infinity });
  return {
    catalogVersion: catalog.version,
    // For a search this would count every distant guess.
    ...(listing && { total: results.length }),
    results: results.slice(0, limit ?? (listing && filters.category === 'chapter' ? 200 : 10)),
  };
}

/**
 * Explains what applies to one killer and which file decided it. `layout: 'groups'` is complete but
 * compact; `'entities'` lists every entity with its name. Asking for a category or specific entities
 * always lists them one by one.
 */
export function explainKiller(
  snapshot: WorkspaceSnapshot,
  { killerSlug, category, entitySlugs, locale }: ExplainInput,
  layout: 'groups' | 'entities' = 'groups',
) {
  const ruleset = effectiveRuleset(snapshot);
  const catalog = catalogOfFiles(snapshot.files);
  requireKillerSlug(killerSlug, catalog);
  const killer = ruleset.killers[killerSlug]!;
  const groups = ruleset.groups.filter(({ slug }) => killer.groupSlugs?.includes(slug));
  const wanted = entitySlugs?.length ? new Set(entitySlugs) : undefined;
  const oneByOne = layout === 'entities' || category !== undefined || wanted !== undefined;
  const text = (value: Parameters<typeof resolveLocalizedText>[0]) =>
    resolveLocalizedText(value, locale) || undefined;

  const matched = new Set<string>();
  const rules: Partial<Record<ExplainCategory, ExplainedCategory>> = {};
  for (const key of category ? [category] : EXPLAIN_CATEGORIES) {
    const effective = key === 'maps' ? killer.maps : killer.rules[key];
    const entities = listEntities(key, effective, locale).filter(({ slug }) => !wanted || wanted.has(slug));
    if (wanted && entities.length === 0) continue;
    for (const { slug } of entities) matched.add(slug);
    rules[key] = {
      counts: {
        allowed: effective.allowed.length,
        banned: effective.banned.length,
        outOfPool: effective.outOfPool.length,
      },
      ...(oneByOne ? { entities } : { groups: groupByProvenance(entities) }),
    };
  }
  const mapNames = (slugs: readonly string[]) => slugs.map((slug) => ({ slug, name: entityName(slug, locale, 'maps') }));
  const combos = (list: ComboRule[]) =>
    list.map(({ perks, provenance }) => ({
      perks,
      names: perks.map((slug) => entityName(slug, locale, 'perks')),
      provenance,
    }));
  const requirements = Object.fromEntries(
    Object.entries(killer.requirements ?? {})
      .filter(([, list]) => list && list.length > 0)
      .map(([cat, list]) => {
        const { section } = CATEGORIES[cat as RuleCategory];
        return [
          cat,
          list!.map(({ slugs, count, provenance }) => ({
            slugs,
            names: slugs.map((slug) => entityName(slug, locale, section)),
            count,
            provenance,
          })),
        ];
      }),
  );

  return {
    killerSlug,
    name: entityName(killerSlug, locale, 'killers'),
    usingLastGood: isUsingLastGood(snapshot),
    status: killer.status,
    provenance: killer.provenance,
    groups: groups.map((group) => ({ slug: group.slug, name: text(group.name), notes: text(group.notes) })),
    antiFacecampPermitted: killer.antiFacecampPermitted,
    notes: { general: text(ruleset.general.notes), killer: text(killer.notes) },
    maps: {
      restricted: killer.mapsRestricted,
      /** What the killer's file lists. `null`: it has no list of maps. */
      list: killer.mapList ? { kind: killer.mapList.list, maps: mapNames(killer.mapList.slugs) } : null,
      allowed: mapNames(killer.maps.allowed),
      banned: mapNames(killer.maps.banned),
    },
    teamConstraints: killer.teamConstraints,
    killerConstraints: killer.killerConstraints,
    ...(Object.keys(requirements).length > 0 && { requirements }),
    comboBans: {
      survivor: combos(killer.survivorCombos),
      survivorTeam: combos(killer.survivorTeamCombos),
      killer: combos(killer.killerCombos),
      /** Bans that an exception lifts here. `banned`: another scope still bans the combination. */
      exempt: exemptCombos(snapshot.files, ruleset, killerSlug, catalog).map((combo) => ({
        ...combo,
        names: combo.perks.map((slug) => entityName(slug, locale, 'perks')),
      })),
    },
    rules,
    unmatchedEntities: [...(wanted ?? [])]
      .filter((slug) => !matched.has(slug))
      .map((slug) => ({
        slug,
        message: 'Unknown, or not usable in matches with this killer and category',
        suggestions: findClosestEntitySlugs(slug, undefined, 3, catalog).filter((other) => other !== slug),
      })),
  };
}

/** The combination bans of General and the killer's groups that an exception lifts for this killer. */
function exemptCombos(files: BalancingFileMap, ruleset: CompiledRuleset, killerSlug: string, catalog: GameCatalog) {
  const killer = ruleset.killers[killerSlug]!;
  const groups = killer.groupSlugs ?? [];
  const scopes = [
    { scope: { kind: 'general' } as ReasonScope, layer: 'general' as const, file: GENERAL_PATH, rules: ruleset.general },
    ...ruleset.groups
      .filter(({ slug }) => groups.includes(slug))
      .map((rules) => ({ scope: { kind: 'group', groupSlug: rules.slug } as ReasonScope, layer: 'group' as const, file: groupPath(rules.slug), rules })),
  ];
  return scopes.flatMap(({ scope, layer, file, rules }) => {
    const lifted = COMBO_KINDS.flatMap((kind) =>
      rules[kind].flatMap((combo, index) => {
        const at = combo.except.findIndex((exception) => coversMatchup(exception, { killer: killerSlug, groups }));
        return at < 0 ? [] : [{ kind, perks: combo.perks, index, at, target: combo.except[at]! }];
      }),
    );
    if (lifted.length === 0) return [];
    const reasons = entryReasons(Object.hasOwn(files, file) ? { [file]: files[file]! } : {}, catalog);
    return lifted.map(({ kind, perks, index, at, target }) => {
      const key = comboKey(perks);
      const path = [...SHARED_COMBO_PATHS[kind], index];
      const reason = reasons.get(reasonKey(scope, { kind: 'combo', combo: kind, perks })) ?? `Listed in ${SHARED_COMBO_PATHS[kind].join('.')}`;
      const exceptionReason = reasons.get(reasonKey(scope, { kind: 'exception', restriction: { kind: 'combo', combo: kind, perks }, target }));
      const check: RestrictionCheck = {
        kind: 'combo',
        outcome: 'exempt',
        layer,
        file,
        path,
        reason,
        exception: { ...target, path: [...path, 'except', at], ...(exceptionReason !== undefined && { reason: exceptionReason }) },
      };
      const status: RuleStatus = killer[kind].some((ban) => comboKey(ban.perks) === key) ? 'banned' : 'allowed';
      return { kind, perks, status, provenance: { layer, file, checks: [check] } };
    });
  });
}
export type KillerExplanation = ReturnType<typeof explainKiller>;

function listEntities(
  category: ExplainCategory,
  { allowed, banned, outOfPool, provenance }: EffectiveRules,
  locale: string,
): ExplainedEntity[] {
  const { section } = CATEGORIES[category];
  const list = (slugs: string[], status: RuleStatus): ExplainedEntity[] =>
    slugs.map((slug) => ({
      slug,
      name: entityName(slug, locale, section),
      status,
      provenance: provenance?.[slug],
    }));
  return [...list(allowed, 'allowed'), ...list(banned, 'banned'), ...list(outOfPool, 'out_of_pool')];
}

/** The provenance without positions in lists and item types with a limit, which differ between entries that one rule decides alike. */
function withoutPositions(provenance: RuleProvenance): RuleProvenance {
  if (!provenance.checks) return provenance;
  const named = <T extends { path?: (string | number)[] }>(value: T): T => {
    if (!value.path) return value;
    const path = value.path.filter((segment) => typeof segment === 'string');
    return { ...value, path: path[1] === 'item_type_caps' ? path.slice(0, 2) : path };
  };
  return {
    ...provenance,
    checks: provenance.checks.map((check) => named(check.exception ? { ...check, exception: named(check.exception) } : check)),
  };
}

function groupByProvenance(entities: ExplainedEntity[]): ExplainedGroup[] {
  const groups = new Map<string, ExplainedGroup>();
  for (const { slug, provenance: own } of entities) {
    if (!own) continue;
    const { checks, ...rest } = withoutPositions(own);
    const direct = checks?.filter((check) => !isDerived(check));
    const provenance = checks ? { ...rest, checks: direct!.some(({ outcome }) => outcome === 'banned') ? direct! : checks } : rest;
    const key = JSON.stringify(provenance);
    const group = groups.get(key);
    if (group) group.slugs.push(slug);
    else groups.set(key, { ...provenance, slugs: [slug] });
  }
  return [...groups.values()];
}

// ---------------------------------------------------------------------------
// Builds, diffs, exports
// ---------------------------------------------------------------------------

export function checkBuild(
  snapshot: WorkspaceSnapshot,
  { build, locale }: z.output<typeof checkBuildSchema>,
): BuildValidationResult & { usingLastGood: boolean; environment: RuntimeEnvironment } {
  return {
    ...validateBuild(build, effectiveRuleset(snapshot), getCatalog(), { locale }),
    usingLastGood: isUsingLastGood(snapshot),
    environment: runtimeEnvironment(),
  };
}

/** What publishing over the baseline would newly allow or prohibit. `null` until it compiles once. */
export function reviewFromBaseline(snapshot: WorkspaceSnapshot): PublicationReview | null {
  const { baselineRuleset, compileResult, lastGoodRuleset, lastGoodDiagnostics } = snapshot;
  const current = compileResult.ruleset ?? lastGoodRuleset;
  return baselineRuleset && current
    ? reviewPublication(baselineRuleset, current, { diagnostics: (compileResult.ruleset ? undefined : lastGoodDiagnostics) ?? compileResult.diagnostics })
    : null;
}

/** `null` until the workspace has compiled at least once. */
export function diffFromBaseline(snapshot: WorkspaceSnapshot): RulesetDiff | null {
  const { baselineRuleset, compileResult, lastGoodRuleset } = snapshot;
  const current = compileResult.ruleset ?? lastGoodRuleset;
  return baselineRuleset && current ? diffCompiledRulesets(baselineRuleset, current) : null;
}

export function diffWorkspace(
  snapshot: WorkspaceSnapshot,
  locale: string,
  before?: CompiledRuleset,
  reviewText: ReviewTextOptions = { baseline: before ? 'the uploaded files' : 'the state when the sandbox started, or its latest snapshot' },
) {
  const current = effectiveRuleset(snapshot);
  const previous = before ?? snapshot.baselineRuleset ?? current;
  const diff = diffCompiledRulesets(previous, current);
  // Compared with the baseline or an upload, not with what is live on a server.
  const review = reviewPublication(previous, current, { diagnostics: snapshot.compileResult.diagnostics });
  return {
    hasChanges: diff.hasChanges,
    usingLastGood: isUsingLastGood(snapshot),
    summary: formatRulesetDiff(diff, locale),
    diff,
    review,
    reviewSummary: formatPublicationReview(review, locale, reviewText),
  };
}

/** For players unless `audience` is `author`: then hidden groups and rules are in it as well. */
export function exportRulebook(snapshot: WorkspaceSnapshot, options: ExportTextOptions): string {
  const ruleset = requireCompiled(snapshot.compileResult);
  return exportRulesetText(
    options.audience === 'author' ? ruleset : projectPublicRuleset(ruleset, snapshot.visibility),
    options,
  );
}

