import { type GameCatalog, getCatalog, ITEM_TYPES, type LocalizedText, PERK_TAGS } from '@rbd/catalog';
import { z } from 'zod';
import { checkEntity, type EntityKind, type EntityScope, entityLabel, entityPool } from './entities.js';
import {
  ASSIGNMENT_PATH,
  classifyPath,
  GENERAL_PATH,
  HOTFIX_FILE,
  MANIFEST_PATH,
  normalizeWorkspacePath,
  parseChangelogPath,
  POOL_PATH,
} from './paths.js';
import { type ResolvedPool, resolvePool } from './pool.js';
import {
  type AssignmentDoc,
  assignmentSchema,
  changelogFrontmatterSchema,
  generalSchema,
  hotfixOverlaySchema,
  type KillerDoc,
  killerSchema,
  type ManifestDoc,
  manifestSchema,
  type PoolDoc,
  poolSchema,
  type TierDoc,
  tierSchema,
} from './schema.js';
import {
  type AuthoredScope,
  type ComboKind,
  KILLER_SHORTHANDS,
  killerScope,
  type SourceDoc,
  sharedScope,
} from './scope.js';
import { type YamlPath, YamlSource } from './source.js';
import {
  type BalancingFileMap,
  type ChangelogEntry,
  type HotfixOverlay,
  type RuleCategory,
  type ValidationDiagnostic,
} from './types.js';
import { compareStrings, didYouMean, suggestSlugs } from './util.js';

export interface ParsedWorkspace {
  manifest?: SourceDoc<ManifestDoc>;
  pool?: SourceDoc<PoolDoc>;
  assignment?: SourceDoc<AssignmentDoc>;
  general?: AuthoredScope;
  /** Keyed by tier slug. */
  tiers: Map<string, AuthoredScope>;
  /** Keyed by killer slug. */
  killers: Map<string, { doc: SourceDoc<KillerDoc>; scope: AuthoredScope }>;
  /** Newest first. */
  changelog: ChangelogEntry[];
  resolvedPool: ResolvedPool;
}

/** One changelog file, before the languages of a version are merged. */
interface ChangelogFile extends ChangelogEntry {
  body: string;
  /** From the file name. */
  locale?: string;
}

export interface ParseResult {
  workspace: ParsedWorkspace;
  diagnostics: ValidationDiagnostic[];
}

export const hasErrors = (diagnostics: readonly ValidationDiagnostic[]): boolean =>
  diagnostics.some((d) => d.severity === 'error');

/** Parses every file of a workspace and checks syntax, schema, and references between files. */
export function parseWorkspace(
  files: BalancingFileMap,
  catalog: GameCatalog = getCatalog(),
): ParseResult {
  return new WorkspaceParser(catalog).parse(files);
}

/** Diagnostics only: errors first, then by file and position. */
export function validateWorkspace(
  files: BalancingFileMap,
  catalog: GameCatalog = getCatalog(),
): ValidationDiagnostic[] {
  return parseWorkspace(files, catalog).diagnostics;
}

/** Checks a hotfix overlay's shape and slugs. Problems are reported against the file `hotfix`. */
export function validateHotfix(
  hotfix: unknown,
  catalog: GameCatalog = getCatalog(),
): ValidationDiagnostic[] {
  const parsed = hotfixOverlaySchema.safeParse(hotfix);
  if (!parsed.success) {
    return parsed.error.issues.map((issue) => ({
      severity: 'error',
      code: 'schema_violation',
      file: HOTFIX_FILE,
      message: `${issue.path.join('.') || 'hotfix'}: ${issue.message}`,
    }));
  }
  const kinds: Partial<Record<keyof HotfixOverlay, EntityKind>> = {
    disabledKillers: 'killer',
    bannedSurvivorPerks: 'survivor_perks',
    bannedKillerPerks: 'killer_perks',
    bannedItems: 'item',
    bannedAddons: 'addon',
    bannedOfferings: 'offering',
    bannedMaps: 'map',
  };
  const diagnostics: ValidationDiagnostic[] = [];
  for (const [key, kind] of Object.entries(kinds) as [keyof HotfixOverlay, EntityKind][]) {
    for (const slug of (parsed.data[key] as string[] | undefined) ?? []) {
      const check = checkEntity(catalog, kind, slug);
      if (check.ok) continue;
      const suggestions = check.problem === 'unknown' ? check.suggestions : [];
      diagnostics.push({
        severity: 'error',
        code: check.problem === 'unknown' ? 'unknown_slug' : 'wrong_role',
        file: HOTFIX_FILE,
        message: `"${slug}" in ${key} is not a ${entityLabel(kind)}.${didYouMean(suggestions)}`,
        ...(suggestions.length > 0 && { suggestions }),
      });
    }
  }
  return diagnostics;
}

const COMBO_KINDS: [ComboKind, EntityKind][] = [
  ['survivorCombos', 'survivor_perks'],
  ['survivorTeamCombos', 'survivor_perks'],
  ['killerCombos', 'killer_perks'],
];

class WorkspaceParser {
  readonly #diagnostics: ValidationDiagnostic[] = [];
  #pool: ResolvedPool;

  constructor(private readonly catalog: GameCatalog) {
    this.#pool = resolvePool(catalog);
  }

  parse(rawFiles: BalancingFileMap): ParseResult {
    const files = this.#normalize(rawFiles);
    const read = <T>(path: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>) =>
      files.has(path) ? this.#readYaml(path, files.get(path)!, schema) : undefined;

    for (const path of [MANIFEST_PATH, GENERAL_PATH]) {
      if (files.has(path)) continue;
      this.#diagnostics.push({
        severity: 'error',
        code: 'missing_file',
        file: path,
        message: `Required file ${path} is missing.`,
      });
    }

    const manifest = read(MANIFEST_PATH, manifestSchema);
    const pool = read(POOL_PATH, poolSchema);
    if (pool) {
      this.#checkPool(pool);
      this.#pool = resolvePool(this.catalog, pool.data, pool.source);
    }

    const generalDoc = read(GENERAL_PATH, generalSchema);
    const general = generalDoc && sharedScope('general', generalDoc);
    if (general) this.#checkScope(general);

    const assignment = read(ASSIGNMENT_PATH, assignmentSchema);
    const declaredTiers = (assignment?.data.tiers ?? []).map((tier) => tier.slug);
    if (assignment) this.#checkAssignment(assignment, declaredTiers);

    const tiers: ParsedWorkspace['tiers'] = new Map();
    const killers: ParsedWorkspace['killers'] = new Map();
    const changelogFiles: ChangelogFile[] = [];

    for (const [path, text] of files) {
      const type = classifyPath(path);
      if (type.kind === 'tier') {
        // A broken assignment file already has its own errors; don't blame every tier file too.
        const knownTiers = files.has(ASSIGNMENT_PATH) && !assignment ? undefined : declaredTiers;
        const scope = this.#readTier(path, text, type.slug, knownTiers);
        if (scope) tiers.set(type.slug, scope);
      } else if (type.kind === 'killer') {
        const killer = this.#readKiller(path, text, type.slug);
        if (killer) killers.set(type.slug, killer);
      } else if (type.kind === 'changelog') {
        const entry = this.#readChangelog(path, text);
        if (entry) changelogFiles.push(entry);
      } else if (type.kind === 'other') {
        this.#checkUnknownFile(path);
      }
    }

    const changelog = this.#mergeChangelog(changelogFiles).sort(compareChangelog);
    this.#diagnostics.sort(
      (a, b) =>
        Number(b.severity === 'error') - Number(a.severity === 'error') ||
        compareStrings(a.file, b.file) ||
        (a.line ?? 0) - (b.line ?? 0) ||
        (a.column ?? 0) - (b.column ?? 0),
    );
    return {
      workspace: {
        manifest,
        pool,
        assignment,
        general,
        tiers,
        killers,
        changelog,
        resolvedPool: this.#pool,
      },
      diagnostics: this.#diagnostics,
    };
  }

  #normalize(files: BalancingFileMap): Map<string, string> {
    const result = new Map<string, string>();
    for (const path of Object.keys(files).sort(compareStrings)) {
      const normalized = normalizeWorkspacePath(path);
      if (normalized) {
        result.set(normalized, files[path]!);
      } else {
        this.#diagnostics.push({
          severity: 'error',
          code: 'invalid_path',
          file: path,
          message: 'File path must be relative and stay inside the workspace.',
        });
      }
    }
    return result;
  }

  #report(
    severity: ValidationDiagnostic['severity'],
    code: ValidationDiagnostic['code'],
    source: YamlSource,
    position: { line: number; column: number },
    message: string,
    suggestions: string[] = [],
  ): void {
    this.#diagnostics.push({
      severity,
      code,
      file: source.file,
      ...position,
      message: message + didYouMean(suggestions),
      ...(suggestions.length > 0 && { suggestions }),
    });
  }

  // --- Reading -------------------------------------------------------------

  #readYaml<T>(
    file: string,
    text: string,
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
    lineOffset = 0,
  ): SourceDoc<T> | undefined {
    const source = new YamlSource(file, text, lineOffset);
    const syntax = source.syntaxDiagnostics();
    this.#diagnostics.push(...syntax);
    if (hasErrors(syntax)) return undefined;

    let json: unknown;
    try {
      json = dropNullValues(source.doc.toJS() ?? {});
    } catch (error) {
      // e.g. excessive alias expansion
      this.#report('error', 'yaml_syntax_error', source, source.locate([]), `Invalid YAML: ${(error as Error).message}`);
      return undefined;
    }

    const parsed = schema.safeParse(json);
    if (parsed.success) return { file, data: parsed.data, source };
    for (const issue of parsed.error.issues) this.#reportSchemaIssue(source, schema, issue);
    return undefined;
  }

  #reportSchemaIssue(source: YamlSource, schema: z.ZodTypeAny, issue: z.ZodIssue): void {
    const path = issue.path;
    if (issue.code === 'invalid_union') {
      // Report the branch that got furthest into the value.
      const depth = (error: z.ZodError) => Math.max(...error.issues.map((i) => i.path.length + Number(i.code === 'unrecognized_keys')));
      const best = issue.unionErrors.reduce((a, b) => (depth(b) > depth(a) ? b : a));
      for (const nested of best.issues) this.#reportSchemaIssue(source, schema, nested);
      return;
    }
    if (issue.code === 'unrecognized_keys') {
      const known = knownKeys(schema, path);
      for (const key of issue.keys) {
        const inKillerRules = path.length === 0 || (path.length === 1 && path[0] === 'killer');
        if (source.file === GENERAL_PATH && key === 'power_addons' && inKillerRules) {
          this.#report(
            'error',
            'misplaced_key',
            source,
            source.locateKey(path, key),
            `Power add-on rules cannot be set in ${GENERAL_PATH}; move "${key}" to tiers/<tier>.yaml or killers/<killer>.yaml.`,
          );
          continue;
        }
        const where = path.length > 0 ? ` in ${formatPath(path)}` : '';
        this.#report(
          'error',
          'unknown_key',
          source,
          source.locateKey(path, key),
          `Unknown key "${key}"${where}.`,
          suggestSlugs(key, known.map((slug) => ({ slug }))),
        );
      }
      return;
    }
    const suggestions =
      issue.code === 'invalid_enum_value'
        ? suggestSlugs(String(issue.received), issue.options.map((slug) => ({ slug: String(slug) })))
        : [];
    const subject = path.length > 0 ? `${formatPath(path)}: ` : '';
    this.#report(
      'error',
      'schema_violation',
      source,
      source.locate(path),
      `${subject}${issue.message.replace(/\.$/, '')}.`,
      suggestions,
    );
  }

  #readTier(
    path: string,
    text: string,
    slug: string,
    declaredTiers: string[] | undefined,
  ): AuthoredScope | undefined {
    const doc = this.#readYaml<TierDoc>(path, text, tierSchema);
    if (!doc) return undefined;
    const declared = doc.data.tier ?? slug;
    if (declared !== slug) {
      this.#report('error', 'file_name_mismatch', doc.source, doc.source.locate(['tier']), `File ${path} declares tier "${declared}"; rename the file to tiers/${declared}.yaml or fix the key.`);
    }
    if (declaredTiers && !declaredTiers.includes(slug)) {
      this.#report(
        'error',
        'undeclared_tier',
        doc.source,
        doc.source.locate(['tier']),
        `Tier "${slug}" is not declared under "tiers" in ${ASSIGNMENT_PATH}.`,
        suggestSlugs(slug, declaredTiers.map((tier) => ({ slug: tier }))),
      );
    }
    const scope = sharedScope('tier', doc);
    this.#checkScope(scope);
    return scope;
  }

  #readKiller(path: string, text: string, slug: string) {
    const doc = this.#readYaml<KillerDoc>(path, text, killerSchema);
    if (!doc) return undefined;
    const { data, source } = doc;
    const block = typeof data.killer === 'object' ? data.killer : undefined;
    const slugPath = block ? ['killer', 'slug'] : ['killer'];
    const declared = (block ? block.slug : (data.killer as string | undefined)) ?? slug;
    if (declared !== slug) {
      this.#report('error', 'file_name_mismatch', source, source.locate(slugPath), `File ${path} declares killer "${declared}"; rename the file to killers/${declared}.yaml or fix the key.`);
      return undefined;
    }
    this.#checkReference(source, slugPath, 'killer', slug);
    if (block) {
      for (const [shorthand, key] of Object.entries(KILLER_SHORTHANDS) as [keyof typeof KILLER_SHORTHANDS, (typeof KILLER_SHORTHANDS)[keyof typeof KILLER_SHORTHANDS]][]) {
        if (data[shorthand] && block[key]) {
          this.#report('error', 'duplicate_definition', source, source.locateKey([], shorthand), `"${shorthand}" and "killer.${key}" define the same rules; keep only one.`);
        }
      }
    }
    this.#checkReferences(source, ['maps'], 'map', data.maps);
    const scope = killerScope(doc);
    this.#checkScope(scope, { killerSlug: slug });
    return { doc, scope };
  }

  #readChangelog(path: string, text: string): ChangelogFile | undefined {
    const { version: fallbackVersion, locale } = parseChangelogPath(path);
    const match = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)(?<=\n)---[ \t]*(?:\r?\n|$)/.exec(text);
    if (!match) return { version: fallbackVersion, body: text.trim(), file: path, locale };
    const doc = this.#readYaml(path, match[1]!, changelogFrontmatterSchema, 1);
    if (!doc) return undefined;
    const { version, date, title } = doc.data as z.output<typeof changelogFrontmatterSchema>;
    return {
      version: version ?? fallbackVersion,
      date,
      title,
      body: text.slice(match[0].length).trim(),
      file: path,
      locale,
    };
  }

  /** Turns the language files of each version into one entry. The file without a suffix is `en`. */
  #mergeChangelog(files: ChangelogFile[]): ChangelogEntry[] {
    const versions = new Map<string, ChangelogFile[]>();
    for (const file of files) versions.set(file.version, [...(versions.get(file.version) ?? []), file]);

    return [...versions].flatMap(([version, group]): ChangelogEntry[] => {
      if (group.every((file) => file.locale === undefined)) {
        return group.map(({ locale: _, ...entry }) => entry);
      }
      // Unsuffixed first, so that the result does not depend on how the names happen to sort.
      group.sort((a, b) => Number(a.locale !== undefined) - Number(b.locale !== undefined));
      const byLocale = new Map<string, ChangelogFile>();
      for (const file of group) {
        const locale = file.locale ?? 'en';
        const other = byLocale.get(locale);
        if (!other) {
          byLocale.set(locale, file);
          continue;
        }
        this.#diagnostics.push({
          severity: 'error',
          code: 'duplicate_definition',
          file: file.file,
          message: `${other.file} already contains the "${locale}" text of ${version}; keep only one.`,
        });
      }
      const written = [...byLocale].filter(([, { body }]) => body !== '');
      return [
        {
          version,
          date: group.find(({ date }) => date !== undefined)?.date,
          title: mergeTitles(byLocale),
          body: written.length > 0 ? Object.fromEntries(written.map(([locale, { body }]) => [locale, body])) : '',
          file: group[0]!.file,
        },
      ];
    });
  }

  #checkUnknownFile(path: string): void {
    if (!/\.ya?ml$/.test(path) || path.split('/').some((segment) => segment.startsWith('.'))) return;
    const asYaml = path.replace(/\.yml$/, '.yaml');
    const suggestions =
      classifyPath(asYaml).kind !== 'other'
        ? [asYaml]
        : suggestSlugs(path, [MANIFEST_PATH, POOL_PATH, GENERAL_PATH, ASSIGNMENT_PATH].map((slug) => ({ slug })));
    this.#diagnostics.push({
      severity: 'warning',
      code: 'unknown_file',
      file: path,
      message: `This file is not part of the balancing layout and is ignored.${didYouMean(suggestions)}`,
      ...(suggestions.length > 0 && { suggestions }),
    });
  }

  // --- References ----------------------------------------------------------

  #checkPool({ data, source }: SourceDoc<PoolDoc>): void {
    if (data.until_chapter) this.#checkReference(source, ['until_chapter'], 'chapter', data.until_chapter);
    this.#checkReferences(source, ['exclude_chapters'], 'chapter', data.exclude_chapters);
    this.#checkReferences(source, ['disabled_killers'], 'killer', data.disabled_killers);
    this.#checkReferences(source, ['disabled_perks'], 'perk', data.disabled_perks);
    this.#checkReferences(source, ['disabled_items'], 'item', data.disabled_items);
    this.#checkReferences(source, ['disabled_addons'], 'addon', data.disabled_addons);
    this.#checkReferences(source, ['disabled_offerings'], 'offering', data.disabled_offerings);
    this.#checkReferences(source, ['disabled_maps'], 'map', data.disabled_maps);
  }

  #checkAssignment({ data, source }: SourceDoc<AssignmentDoc>, declaredTiers: string[]): void {
    declaredTiers.forEach((slug, index) => {
      if (declaredTiers.indexOf(slug) !== index) {
        this.#report('error', 'duplicate_tier', source, source.locate(['tiers', index, 'slug']), `Tier "${slug}" is declared more than once.`);
      }
    });
    const assignedTo = new Map<string, string>();
    for (const [tierSlug, killers] of Object.entries(data.assignments ?? {})) {
      if (!declaredTiers.includes(tierSlug)) {
        this.#report(
          'error',
          'undeclared_tier',
          source,
          source.locateKey(['assignments'], tierSlug),
          `Tier "${tierSlug}" is not declared under "tiers".`,
          suggestSlugs(tierSlug, declaredTiers.map((slug) => ({ slug }))),
        );
      }
      killers.forEach((killerSlug, index) => {
        const path = ['assignments', tierSlug, index];
        this.#checkReference(source, path, 'killer', killerSlug);
        const previous = assignedTo.get(killerSlug);
        if (previous !== undefined) {
          const message =
            previous === tierSlug
              ? `Killer "${killerSlug}" is listed twice in tier "${tierSlug}".`
              : `Killer "${killerSlug}" is already assigned to tier "${previous}"; a killer can belong to only one tier.`;
          this.#report('error', 'duplicate_tier_assignment', source, source.locate(path), message);
        }
        assignedTo.set(killerSlug, previous ?? tierSlug);
      });
    }
  }

  #checkScope(scope: AuthoredScope, owner: EntityScope = {}): void {
    const { source, rules } = scope;
    for (const [category, path] of Object.entries(scope.blockPaths) as [RuleCategory, YamlPath][]) {
      const block = rules.rules[category]!;
      this.#checkReferences(source, [...path, 'ban'], category, block.ban, owner);
      this.#checkReferences(source, [...path, 'allow'], category, block.allow, owner);
      block.allow.forEach((slug, index) => {
        if (!block.ban.includes(slug)) return;
        const winner = block.mode === 'whitelist' ? 'the ban' : 'the allow';
        this.#report('warning', 'conflicting_rule', source, source.locate([...path, 'allow', index]), `"${slug}" is both banned and allowed in ${formatPath(path)}; ${winner} wins.`);
      });
    }
    for (const [combos, kind] of COMBO_KINDS) {
      rules[combos].forEach((combo, index) => {
        this.#checkReferences(source, [...scope.comboPaths[combos], index], kind, combo);
      });
    }
    this.#checkConstraints(scope);
  }

  #checkConstraints({ source, rules: { teamConstraints } }: AuthoredScope): void {
    if (!teamConstraints) return;
    const base = ['team_constraints', 'perk_repetition_overrides'];
    for (const slug of Object.keys(teamConstraints.perkRepetitionOverrides)) {
      this.#checkReference(source, [...base, slug], 'survivor_perks', slug, {}, source.locateKey(base, slug));
    }
    const checkKeys = (
      key: string,
      values: object,
      known: readonly string[],
      code: 'unknown_item_type' | 'unknown_perk_tag',
    ) => {
      for (const name of Object.keys(values)) {
        if (known.includes(name)) continue;
        this.#report(
          'error',
          code,
          source,
          source.locateKey(['team_constraints', key], name),
          `Unknown ${code === 'unknown_item_type' ? 'item type' : 'perk tag'} "${name}" in team_constraints.${key}.`,
          suggestSlugs(name, known.map((slug) => ({ slug }))),
        );
      }
    };
    checkKeys('item_type_caps', teamConstraints.itemTypeCaps, ITEM_TYPES, 'unknown_item_type');
    checkKeys('team_perk_tag_caps', teamConstraints.teamPerkTagCaps, PERK_TAGS, 'unknown_perk_tag');
    checkKeys('individual_perk_tag_caps', teamConstraints.individualPerkTagCaps, PERK_TAGS, 'unknown_perk_tag');
  }

  #checkReferences(
    source: YamlSource,
    path: YamlPath,
    kind: EntityKind,
    slugs: readonly string[] | undefined,
    owner?: EntityScope,
  ): void {
    slugs?.forEach((slug, index) => this.#checkReference(source, [...path, index], kind, slug, owner));
  }

  #checkReference(
    source: YamlSource,
    path: YamlPath,
    kind: EntityKind,
    slug: string,
    owner: EntityScope = {},
    position = source.locate(path),
  ): void {
    const check = checkEntity(this.catalog, kind, slug, owner);
    const label = entityLabel(kind);
    if (!check.ok) {
      if (check.problem === 'unknown') {
        this.#report('error', 'unknown_slug', source, position, `Unknown ${label} "${slug}".`, check.suggestions);
      } else if (check.problem === 'wrong_role') {
        this.#report('error', 'wrong_role', source, position, `"${slug}" is not a ${label}.`);
      } else {
        this.#report('error', 'wrong_killer_addon', source, position, `Power add-on "${slug}" does not belong to ${owner.killerSlug}.`);
      }
      return;
    }
    const pool = entityPool(kind);
    const removed = pool && source.file !== POOL_PATH && this.#pool.removed[pool].get(slug);
    if (removed) {
      this.#report('warning', 'out_of_pool_reference', source, position, `${label[0]!.toUpperCase()}${label.slice(1)} "${slug}" is out of the pool, so this entry has no effect (${removed.reason}).`);
    }
  }
}

/** `key:` with nothing after it means "not set", so empty lists can be left blank while editing. */
function dropNullValues(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(dropNullValues);
  if (typeof value !== 'object' || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([, child]) => child !== null)
      .map(([key, child]) => [key, dropNullValues(child)]),
  );
}

function formatPath(path: YamlPath): string {
  return path
    .map((segment, i) => (typeof segment === 'number' ? `[${segment}]` : i > 0 ? `.${segment}` : segment))
    .join('');
}

/** Keys the schema accepts at `path`, for suggestions. */
function knownKeys(schema: z.ZodTypeAny, path: YamlPath): string[] {
  let options: z.ZodTypeAny[] = [schema];
  const unwrap = (type: z.ZodTypeAny): z.ZodTypeAny[] => {
    if (type instanceof z.ZodOptional || type instanceof z.ZodNullable) return unwrap(type.unwrap());
    if (type instanceof z.ZodEffects) return unwrap(type.innerType());
    if (type instanceof z.ZodUnion) return (type.options as z.ZodTypeAny[]).flatMap(unwrap);
    return [type];
  };
  for (const segment of path) {
    options = options.flatMap(unwrap).flatMap((type) => {
      if (type instanceof z.ZodObject) return type.shape[segment] ? [type.shape[segment]] : [];
      if (type instanceof z.ZodRecord) return [type.valueSchema];
      if (type instanceof z.ZodArray) return [type.element];
      return [];
    });
  }
  return options
    .flatMap(unwrap)
    .flatMap((type) => (type instanceof z.ZodObject ? Object.keys(type.shape) : []));
}

/** A plain title belongs to its file's language, where it wins over maps written in other files. */
function mergeTitles(files: Map<string, ChangelogFile>): LocalizedText | undefined {
  const titles = [...files].flatMap(([locale, { title }]) => (title ? [{ locale, title }] : []));
  const [only, ...others] = titles;
  if (!only) return undefined;
  if (others.length === 0 && (typeof only.title !== 'string' || !files.get(only.locale)!.locale)) {
    return only.title;
  }
  const merged = new Map<string, string>();
  for (const { title } of titles) {
    if (typeof title === 'string') continue;
    for (const [locale, text] of Object.entries(title)) if (!merged.has(locale)) merged.set(locale, text);
  }
  for (const { locale, title } of titles) if (typeof title === 'string') merged.set(locale, title);
  return Object.fromEntries(merged);
}

/** Newest first: by version number (releases before their pre-releases), then date, then file name. */
function compareChangelog(a: ChangelogEntry, b: ChangelogEntry): number {
  const parse = (version: string) => {
    const [release = '', ...prerelease] = version.split('-');
    const numbers = (text: string) => (text.match(/\d+/g) ?? []).map(Number);
    return {
      release: numbers(release),
      isPrerelease: prerelease.length > 0,
      prerelease: numbers(prerelease.join('-')),
    };
  };
  const compareDescending = (left: number[], right: number[]) => {
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
      const difference = (right[i] ?? 0) - (left[i] ?? 0);
      if (difference) return difference;
    }
    return 0;
  };
  const [left, right] = [parse(a.version), parse(b.version)];
  return (
    compareDescending(left.release, right.release) ||
    Number(left.isPrerelease) - Number(right.isPrerelease) ||
    compareDescending(left.prerelease, right.prerelease) ||
    compareStrings(b.date ?? '', a.date ?? '') ||
    compareStrings(b.file, a.file)
  );
}
