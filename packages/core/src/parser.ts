import { type GameCatalog, getCatalog, ITEM_TYPES, type LocalizedText, PERK_TAGS } from '@rbd/catalog';
import { z } from 'zod';
import {
  checkEntity,
  type EntityKind,
  type EntityScope,
  entityLabel,
  entityPool,
  suggestEntitySlugs,
} from './entities.js';
import {
  ASSIGNMENT_PATH,
  classifyPath,
  GENERAL_PATH,
  HOTFIX_FILE,
  MANIFEST_PATH,
  normalizeWorkspacePath,
  parseChangelogPath,
  POOL_PATH,
  WORKSPACE_FILE,
} from './paths.js';
import { compareCatalogVersions, knownCatalogVersions, lockCatalog } from './catalog-lock.js';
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
  POOL_CATEGORIES,
  type RuleCategory,
  type RuleException,
  type ValidationDiagnostic,
} from './types.js';
import {
  compareStrings,
  didYouMean,
  type PreparedCandidate,
  prepareSuggestionCandidates,
  suggestFromPrepared,
  suggestSlugs,
} from './util.js';

export const DIAGNOSTIC_LIMITS = {
  maxPerFile: 100,
  maxTotal: 300,
  maxSuggestionsPerFile: 20,
  maxTotalSuggestions: 50,
} as const;

const plural = (count: number, noun: string): string => (count === 1 ? noun : `${noun}s`);

/** Collects diagnostics with separate error/warning caps so warnings can never hide errors. */
class DiagnosticCollector {
  readonly #items: ValidationDiagnostic[] = [];
  readonly #fileErrors = new Map<string, number>();
  readonly #fileWarnings = new Map<string, number>();
  readonly #fileSuggestions = new Map<string, number>();
  readonly #fileOmittedErrors = new Map<string, { count: number; skippedRemainder: boolean }>();
  readonly #fileOmittedWarnings = new Map<string, number>();
  #totalErrors = 0;
  #totalWarnings = 0;
  #totalSuggestions = 0;
  #totalOmittedErrors = 0;
  #totalOmittedWarnings = 0;
  #totalStoppedEarly = false;
  #skippedFiles = 0;

  remainingErrors(file: string): number {
    return Math.max(
      0,
      Math.min(
        DIAGNOSTIC_LIMITS.maxPerFile - (this.#fileErrors.get(file) ?? 0),
        DIAGNOSTIC_LIMITS.maxTotal - this.#totalErrors,
      ),
    );
  }

  remainingWarnings(file: string): number {
    return Math.max(
      0,
      Math.min(
        DIAGNOSTIC_LIMITS.maxPerFile - (this.#fileWarnings.get(file) ?? 0),
        DIAGNOSTIC_LIMITS.maxTotal - this.#totalWarnings,
      ),
    );
  }

  canEmitError(file: string): boolean {
    return this.remainingErrors(file) > 0;
  }

  canEmitWarning(file: string): boolean {
    return this.remainingWarnings(file) > 0;
  }

  isFileErrorTruncated(file: string): boolean {
    return !this.canEmitError(file);
  }

  isTotalErrorCapReached(): boolean {
    return this.#totalErrors >= DIAGNOSTIC_LIMITS.maxTotal;
  }

  consumeSuggestion(file: string): boolean {
    const fileCount = this.#fileSuggestions.get(file) ?? 0;
    if (
      fileCount >= DIAGNOSTIC_LIMITS.maxSuggestionsPerFile ||
      this.#totalSuggestions >= DIAGNOSTIC_LIMITS.maxTotalSuggestions
    ) {
      return false;
    }
    this.#fileSuggestions.set(file, fileCount + 1);
    this.#totalSuggestions += 1;
    return true;
  }

  add(diagnostic: ValidationDiagnostic): boolean {
    const { file, severity } = diagnostic;
    if (severity === 'error') {
      if (!this.canEmitError(file)) {
        this.recordOmittedErrors(file, 1, false);
        return false;
      }
      this.#items.push(diagnostic);
      this.#fileErrors.set(file, (this.#fileErrors.get(file) ?? 0) + 1);
      this.#totalErrors += 1;
      return true;
    }
    if (!this.canEmitWarning(file)) {
      this.recordOmittedWarnings(file, 1);
      return false;
    }
    this.#items.push(diagnostic);
    this.#fileWarnings.set(file, (this.#fileWarnings.get(file) ?? 0) + 1);
    this.#totalWarnings += 1;
    return true;
  }

  recordOmittedErrors(file: string, count: number, skippedRemainder: boolean): void {
    if (count <= 0 && !skippedRemainder) return;
    if ((this.#fileErrors.get(file) ?? 0) >= DIAGNOSTIC_LIMITS.maxPerFile) {
      const prev = this.#fileOmittedErrors.get(file) ?? { count: 0, skippedRemainder: false };
      this.#fileOmittedErrors.set(file, {
        count: prev.count + count,
        skippedRemainder: prev.skippedRemainder || skippedRemainder,
      });
    } else {
      this.#totalOmittedErrors += count;
      this.#totalStoppedEarly ||= skippedRemainder;
    }
  }

  recordOmittedWarnings(file: string, count: number): void {
    if (count <= 0) return;
    if ((this.#fileWarnings.get(file) ?? 0) >= DIAGNOSTIC_LIMITS.maxPerFile) {
      this.#fileOmittedWarnings.set(file, (this.#fileOmittedWarnings.get(file) ?? 0) + count);
    } else {
      this.#totalOmittedWarnings += count;
    }
  }

  recordSkippedFiles(count: number): void {
    if (count > 0) this.#skippedFiles += count;
  }

  finalize(): ValidationDiagnostic[] {
    for (const [file, { count, skippedRemainder }] of this.#fileOmittedErrors) {
      const message = skippedRemainder
        ? `At least ${count} more ${plural(count, 'error')} omitted in ${file} (limit: ${DIAGNOSTIC_LIMITS.maxPerFile} per file); remaining checks were skipped.`
        : `${count} more ${plural(count, 'error')} omitted in ${file} (limit: ${DIAGNOSTIC_LIMITS.maxPerFile} per file).`;
      this.#items.push({ severity: 'error', code: 'diagnostics_truncated', file, message });
    }
    for (const [file, count] of this.#fileOmittedWarnings) {
      this.#items.push({
        severity: 'warning',
        code: 'diagnostics_truncated',
        file,
        message: `${count} more ${plural(count, 'warning')} omitted in ${file} (limit: ${DIAGNOSTIC_LIMITS.maxPerFile} per file).`,
      });
    }
    if (this.#skippedFiles > 0 || this.#totalOmittedErrors > 0 || this.#totalStoppedEarly) {
      const message =
        this.#skippedFiles > 0
          ? `Error limit (${DIAGNOSTIC_LIMITS.maxTotal}) reached; ${this.#skippedFiles} remaining ${plural(this.#skippedFiles, 'file')} ${this.#skippedFiles === 1 ? 'was' : 'were'} not checked.`
          : this.#totalStoppedEarly
            ? `At least ${this.#totalOmittedErrors} more ${plural(this.#totalOmittedErrors, 'error')} omitted (limit: ${DIAGNOSTIC_LIMITS.maxTotal} total); remaining checks were skipped.`
            : `${this.#totalOmittedErrors} more ${plural(this.#totalOmittedErrors, 'error')} omitted (limit: ${DIAGNOSTIC_LIMITS.maxTotal} total).`;
      this.#items.push({
        severity: 'error',
        code: 'diagnostics_truncated',
        file: WORKSPACE_FILE,
        message,
      });
    }
    if (this.#totalOmittedWarnings > 0) {
      this.#items.push({
        severity: 'warning',
        code: 'diagnostics_truncated',
        file: WORKSPACE_FILE,
        message: `${this.#totalOmittedWarnings} more ${plural(this.#totalOmittedWarnings, 'warning')} omitted (limit: ${DIAGNOSTIC_LIMITS.maxTotal} total).`,
      });
    }

    const isWorkspaceTruncated = (d: ValidationDiagnostic) =>
      d.code === 'diagnostics_truncated' && d.file === WORKSPACE_FILE;
    const isFileTruncated = (d: ValidationDiagnostic) =>
      d.code === 'diagnostics_truncated' && d.file !== WORKSPACE_FILE;

    return this.#items.sort(
      (a, b) =>
        Number(b.severity === 'error') - Number(a.severity === 'error') ||
        Number(isWorkspaceTruncated(a)) - Number(isWorkspaceTruncated(b)) ||
        compareStrings(a.file, b.file) ||
        Number(isFileTruncated(a)) - Number(isFileTruncated(b)) ||
        (a.line ?? 0) - (b.line ?? 0) ||
        (a.column ?? 0) - (b.column ?? 0),
    );
  }
}

export interface ParsedWorkspace {
  /** The catalog as of the version `manifest.yaml` locks the workspace to. */
  catalog: GameCatalog;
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
  const diagnostics = new DiagnosticCollector();
  const parsed = hotfixOverlaySchema.safeParse(hotfix);
  if (!parsed.success) {
    for (let i = 0; i < parsed.error.issues.length; i++) {
      if (!diagnostics.canEmitError(HOTFIX_FILE)) {
        diagnostics.recordOmittedErrors(HOTFIX_FILE, parsed.error.issues.length - i, true);
        break;
      }
      const issue = parsed.error.issues[i]!;
      diagnostics.add({
        severity: 'error',
        code: 'schema_violation',
        file: HOTFIX_FILE,
        message: `${issue.path.join('.') || 'hotfix'}: ${issue.message}`,
      });
    }
    return diagnostics.finalize();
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
  outer: for (const [key, kind] of Object.entries(kinds) as [keyof HotfixOverlay, EntityKind][]) {
    const slugs = (parsed.data[key] as string[] | undefined) ?? [];
    for (const slug of slugs) {
      const check = checkEntity(catalog, kind, slug, {}, false);
      if (check.ok) continue;
      if (!diagnostics.canEmitError(HOTFIX_FILE)) {
        diagnostics.recordOmittedErrors(HOTFIX_FILE, 1, true);
        break outer;
      }
      const suggestions =
        check.problem === 'unknown' && diagnostics.consumeSuggestion(HOTFIX_FILE)
          ? suggestEntitySlugs(catalog, kind, slug)
          : [];
      diagnostics.add({
        severity: 'error',
        code: check.problem === 'unknown' ? 'unknown_slug' : 'wrong_role',
        file: HOTFIX_FILE,
        message: `"${slug}" in ${key} is not a ${entityLabel(kind)}.${didYouMean(suggestions)}`,
        ...(suggestions.length > 0 && { suggestions }),
      });
    }
  }
  return diagnostics.finalize();
}

const COMBO_KINDS: [ComboKind, EntityKind][] = [
  ['survivorCombos', 'survivor_perks'],
  ['survivorTeamCombos', 'survivor_perks'],
  ['killerCombos', 'killer_perks'],
];

const MAX_TIER_SUGGESTION_CANDIDATES = 500;

/** Keys of schema version 1, which let later rules override earlier bans. */
const LEGACY_KEYS: Record<string, string> = {
  mode: 'schema 2 replaces "mode" with a "blacklist" or a "whitelist" list.',
  ban: 'schema 2 lists bans under "blacklist".',
  allow:
    'schema 2 has no "allow" list. A rule can no longer lift another scope\'s ban: record an exception on that ban ("except"), or use a "whitelist".',
  replace_combo_bans:
    'combination bans now always accumulate. Record an exception on the combination ban instead ("except").',
};

class WorkspaceParser {
  readonly #diagnostics = new DiagnosticCollector();
  #pool: ResolvedPool;
  #declaredTiers: ReadonlySet<string> | undefined;

  constructor(private catalog: GameCatalog) {
    this.#pool = resolvePool(catalog);
  }

  parse(rawFiles: BalancingFileMap): ParseResult {
    const files = this.#normalize(rawFiles);
    const remainingFiles = new Set<string>(files.keys());

    const read = <T>(path: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>) => {
      remainingFiles.delete(path);
      return files.has(path) ? this.#readYaml(path, files.get(path)!, schema) : undefined;
    };

    for (const path of [MANIFEST_PATH, GENERAL_PATH]) {
      if (files.has(path)) continue;
      this.#diagnostics.add({
        severity: 'error',
        code: 'missing_file',
        file: path,
        message: `Required file ${path} is missing.`,
      });
    }

    let manifest: SourceDoc<ManifestDoc> | undefined;
    let pool: SourceDoc<PoolDoc> | undefined;
    let general: AuthoredScope | undefined;
    let assignment: SourceDoc<AssignmentDoc> | undefined;
    let declaredTiers: string[] = [];
    let declaredTierSet = new Set<string>();
    const tiers: ParsedWorkspace['tiers'] = new Map();
    const killers: ParsedWorkspace['killers'] = new Map();
    const changelogFiles: ChangelogFile[] = [];

    const checkBudget = (): boolean => {
      if (!this.#diagnostics.isTotalErrorCapReached()) return true;
      this.#diagnostics.recordSkippedFiles(remainingFiles.size);
      remainingFiles.clear();
      return false;
    };

    if (checkBudget()) {
      manifest = read(MANIFEST_PATH, manifestSchema);
      if (manifest) this.#lockCatalog(manifest);
    }
    if (checkBudget()) {
      pool = read(POOL_PATH, poolSchema);
      if (pool) {
        this.#checkPool(pool);
        this.#pool = resolvePool(this.catalog, pool.data, pool.source);
      }
    }
    if (checkBudget()) {
      assignment = read(ASSIGNMENT_PATH, assignmentSchema);
      declaredTiers = (assignment?.data.tiers ?? []).map((tier) => tier.slug);
      declaredTierSet = new Set(declaredTiers);
      if (assignment) this.#checkAssignment(assignment, declaredTiers, declaredTierSet);
      // A broken assignment file already has its own errors; don't blame every exception too.
      this.#declaredTiers = files.has(ASSIGNMENT_PATH) && !assignment ? undefined : declaredTierSet;
    }
    if (checkBudget()) {
      const generalDoc = read(GENERAL_PATH, generalSchema);
      general = generalDoc && sharedScope('general', generalDoc);
      if (general) this.#checkScope(general);
    }

    for (const [path, text] of files) {
      const type = classifyPath(path);
      if (
        type.kind === 'manifest' ||
        type.kind === 'pool' ||
        type.kind === 'general' ||
        type.kind === 'assignment'
      ) {
        continue;
      }
      if (!checkBudget()) break;
      remainingFiles.delete(path);
      if (type.kind === 'tier') {
        // A broken assignment file already has its own errors; don't blame every tier file too.
        const knownTiers = files.has(ASSIGNMENT_PATH) && !assignment ? undefined : declaredTierSet;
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
    return {
      workspace: {
        catalog: this.catalog,
        manifest,
        pool,
        assignment,
        general,
        tiers,
        killers,
        changelog,
        resolvedPool: this.#pool,
      },
      diagnostics: this.#diagnostics.finalize(),
    };
  }

  #normalize(files: BalancingFileMap): Map<string, string> {
    const result = new Map<string, string>();
    for (const path of Object.keys(files).sort(compareStrings)) {
      const normalized = normalizeWorkspacePath(path);
      if (normalized) {
        result.set(normalized, files[path]!);
      } else {
        this.#diagnostics.add({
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
  ): boolean {
    return this.#diagnostics.add({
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
    const syntax = source.collectSyntaxDiagnostics({
      maxErrors: this.#diagnostics.remainingErrors(file),
      maxWarnings: this.#diagnostics.remainingWarnings(file),
    });
    for (const diagnostic of syntax.diagnostics) this.#diagnostics.add(diagnostic);
    this.#diagnostics.recordOmittedErrors(file, syntax.omittedErrors, false);
    this.#diagnostics.recordOmittedWarnings(file, syntax.omittedWarnings);
    if (syntax.hasErrors) return undefined;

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
    for (let i = 0; i < parsed.error.issues.length; i++) {
      if (!this.#diagnostics.canEmitError(file)) {
        this.#diagnostics.recordOmittedErrors(file, parsed.error.issues.length - i, true);
        break;
      }
      this.#reportSchemaIssue(source, schema, parsed.error.issues[i]!);
    }
    return undefined;
  }

  #reportSchemaIssue(source: YamlSource, schema: z.ZodTypeAny, issue: z.ZodIssue): void {
    const path = issue.path;
    if (issue.code === 'invalid_union') {
      // Report the branch that got furthest into the value.
      const depth = (error: z.ZodError) => Math.max(...error.issues.map((i) => i.path.length + Number(i.code === 'unrecognized_keys')));
      const best = issue.unionErrors.reduce((a, b) => (depth(b) > depth(a) ? b : a));
      for (let i = 0; i < best.issues.length; i++) {
        if (!this.#diagnostics.canEmitError(source.file)) {
          this.#diagnostics.recordOmittedErrors(source.file, best.issues.length - i, true);
          return;
        }
        this.#reportSchemaIssue(source, schema, best.issues[i]!);
      }
      return;
    }
    if (issue.code === 'unrecognized_keys') {
      const known = knownKeys(schema, path);
      const candidates = prepareSuggestionCandidates(known.map((slug) => ({ slug })));
      for (let i = 0; i < issue.keys.length; i++) {
        if (!this.#diagnostics.canEmitError(source.file)) {
          this.#diagnostics.recordOmittedErrors(source.file, issue.keys.length - i, false);
          return;
        }
        const key = issue.keys[i]!;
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
        const legacy = LEGACY_KEYS[key];
        if (legacy) {
          this.#report('error', 'unknown_key', source, source.locateKey(path, key), `Unknown key "${key}"${where}: ${legacy}`);
          continue;
        }
        const suggestions = this.#diagnostics.consumeSuggestion(source.file)
          ? suggestFromPrepared(key, candidates)
          : [];
        this.#report(
          'error',
          'unknown_key',
          source,
          source.locateKey(path, key),
          `Unknown key "${key}"${where}.`,
          suggestions,
        );
      }
      return;
    }
    if (!this.#diagnostics.canEmitError(source.file)) {
      this.#diagnostics.recordOmittedErrors(source.file, 1, false);
      return;
    }
    const suggestions =
      issue.code === 'invalid_enum_value' && this.#diagnostics.consumeSuggestion(source.file)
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
    declaredTiers: ReadonlySet<string> | undefined,
  ): AuthoredScope | undefined {
    const doc = this.#readYaml<TierDoc>(path, text, tierSchema);
    if (!doc) return undefined;
    const declared = doc.data.tier ?? slug;
    if (declared !== slug) {
      this.#report('error', 'file_name_mismatch', doc.source, doc.source.locate(['tier']), `File ${path} declares tier "${declared}"; rename the file to tiers/${declared}.yaml or fix the key.`);
    }
    if (declaredTiers && !declaredTiers.has(slug)) {
      const suggestions =
        declaredTiers.size <= MAX_TIER_SUGGESTION_CANDIDATES && this.#diagnostics.consumeSuggestion(doc.source.file)
          ? suggestSlugs(slug, [...declaredTiers].map((tier) => ({ slug: tier })))
          : [];
      this.#report(
        'error',
        'undeclared_tier',
        doc.source,
        doc.source.locate(['tier']),
        `Tier "${slug}" is not declared under "tiers" in ${ASSIGNMENT_PATH}.`,
        suggestions,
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
    if (this.#checkReference(source, slugPath, 'killer', slug)) return { doc, scope: killerScope(doc) };
    if (block) {
      for (const [shorthand, key] of Object.entries(KILLER_SHORTHANDS) as [keyof typeof KILLER_SHORTHANDS, (typeof KILLER_SHORTHANDS)[keyof typeof KILLER_SHORTHANDS]][]) {
        if (this.#diagnostics.isFileErrorTruncated(source.file)) break;
        if (data[shorthand] && block[key]) {
          this.#report('error', 'duplicate_definition', source, source.locateKey([], shorthand), `"${shorthand}" and "killer.${key}" define the same rules; keep only one.`);
        }
      }
    }
    const scope = killerScope(doc);
    if (!this.#diagnostics.isFileErrorTruncated(source.file)) {
      if (this.#checkReferences(source, ['maps'], 'map', data.maps)) return { doc, scope };
      this.#checkScope(scope, { killerSlug: slug });
    }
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
    for (const file of files) {
      let group = versions.get(file.version);
      if (!group) {
        group = [];
        versions.set(file.version, group);
      }
      group.push(file);
    }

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
        this.#diagnostics.add({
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
    if (!this.#diagnostics.canEmitWarning(path)) {
      this.#diagnostics.recordOmittedWarnings(path, 1);
      return;
    }
    const asYaml = path.replace(/\.yml$/, '.yaml');
    const suggestions =
      classifyPath(asYaml).kind !== 'other'
        ? [asYaml]
        : this.#diagnostics.consumeSuggestion(path)
          ? suggestSlugs(path, [MANIFEST_PATH, POOL_PATH, GENERAL_PATH, ASSIGNMENT_PATH].map((slug) => ({ slug })))
          : [];
    this.#diagnostics.add({
      severity: 'warning',
      code: 'unknown_file',
      file: path,
      message: `This file is not part of the balancing layout and is ignored.${didYouMean(suggestions)}`,
      ...(suggestions.length > 0 && { suggestions }),
    });
  }

  // --- References ----------------------------------------------------------

  #lockCatalog({ data, source }: SourceDoc<ManifestDoc>): void {
    const version = data.catalog_version;
    const lockedCatalog = lockCatalog(this.catalog, version);
    const known = knownCatalogVersions(this.catalog);
    if (!lockedCatalog) {
      this.#report(
        'error',
        'unknown_catalog_version',
        source,
        source.locate(['catalog_version']),
        `Catalog version "${version}" is not available in this software (known: ${known.join(', ')}). Update the software or lock the ruleset to a known version.`,
        suggestSlugs(version, known.map((slug) => ({ slug }))),
      );
      return;
    }
    this.catalog = lockedCatalog;
    this.#pool = resolvePool(lockedCatalog);
    const newest = known[known.length - 1]!;
    if (compareCatalogVersions(newest, version) > 0) {
      this.#report(
        'warning',
        'catalog_update_available',
        source,
        source.locate(['catalog_version']),
        `This ruleset is locked to catalog ${version}; catalog ${newest} is available. Updating keeps the pool selection: review new content and changed entries, then adopt what the event should use.`,
      );
    }
  }

  #checkPool({ data, source }: SourceDoc<PoolDoc>): void {
    const selected = data.selected_from_catalog;
    if (
      selected !== undefined &&
      (!knownCatalogVersions(this.catalog).includes(selected) ||
        compareCatalogVersions(selected, this.catalog.version) > 0)
    ) {
      this.#report(
        'error',
        'unknown_catalog_version',
        source,
        source.locate(['selected_from_catalog']),
        `selected_from_catalog "${selected}" must be a catalog version up to the locked catalog ${this.catalog.version}.`,
      );
    }
    if (data.until_chapter && this.#checkReference(source, ['until_chapter'], 'chapter', data.until_chapter)) return;
    if (this.#checkReferences(source, ['exclude_chapters'], 'chapter', data.exclude_chapters)) return;
    const kinds = { killers: 'killer', perks: 'perk', items: 'item', addons: 'addon', offerings: 'offering', maps: 'map' } as const;
    for (const category of POOL_CATEGORIES) {
      if (this.#checkReferences(source, [`disabled_${category}`], kinds[category], data[`disabled_${category}`])) return;
      const included = data[`include_${category}`] ?? [];
      if (this.#checkReferences(source, [`include_${category}`], kinds[category], included)) return;
      const disabled = new Set(data[`disabled_${category}`] ?? []);
      for (let index = 0; index < included.length; index++) {
        const slug = included[index]!;
        if (!disabled.has(slug)) continue;
        if (!this.#diagnostics.canEmitError(source.file)) {
          this.#diagnostics.recordOmittedErrors(source.file, 1, true);
          return;
        }
        this.#report('error', 'conflicting_rule', source, source.locate([`include_${category}`, index]), `"${slug}" is both included and listed in disabled_${category}; keep only one.`);
      }
    }
  }

  #checkAssignment(
    { data, source }: SourceDoc<AssignmentDoc>,
    declaredTiers: string[],
    declaredTierSet: ReadonlySet<string>,
  ): void {
    const seenTiers = new Set<string>();
    for (let index = 0; index < declaredTiers.length; index++) {
      const slug = declaredTiers[index]!;
      if (seenTiers.has(slug)) {
        if (!this.#diagnostics.canEmitError(source.file)) {
          this.#diagnostics.recordOmittedErrors(source.file, 1, true);
          return;
        }
        this.#report('error', 'duplicate_tier', source, source.locate(['tiers', index, 'slug']), `Tier "${slug}" is declared more than once.`);
      } else {
        seenTiers.add(slug);
      }
    }

    let tierCandidates: PreparedCandidate[] | undefined;
    const suggestTier = (tierSlug: string): string[] => {
      if (declaredTierSet.size > MAX_TIER_SUGGESTION_CANDIDATES || !this.#diagnostics.consumeSuggestion(source.file)) {
        return [];
      }
      tierCandidates ??= prepareSuggestionCandidates([...declaredTierSet].map((slug) => ({ slug })));
      return suggestFromPrepared(tierSlug, tierCandidates);
    };

    const assignedTo = new Map<string, string>();
    for (const [tierSlug, killers] of Object.entries(data.assignments ?? {})) {
      if (!declaredTierSet.has(tierSlug)) {
        if (!this.#diagnostics.canEmitError(source.file)) {
          this.#diagnostics.recordOmittedErrors(source.file, 1, true);
          return;
        }
        this.#report(
          'error',
          'undeclared_tier',
          source,
          source.locateKey(['assignments'], tierSlug),
          `Tier "${tierSlug}" is not declared under "tiers".`,
          suggestTier(tierSlug),
        );
      }
      for (let index = 0; index < killers.length; index++) {
        const killerSlug = killers[index]!;
        const path = ['assignments', tierSlug, index];
        if (this.#checkReference(source, path, 'killer', killerSlug)) return;
        const previous = assignedTo.get(killerSlug);
        if (previous !== undefined) {
          if (!this.#diagnostics.canEmitError(source.file)) {
            this.#diagnostics.recordOmittedErrors(source.file, 1, true);
            return;
          }
          const message =
            previous === tierSlug
              ? `Killer "${killerSlug}" is listed twice in tier "${tierSlug}".`
              : `Killer "${killerSlug}" is already assigned to tier "${previous}"; a killer can belong to only one tier.`;
          this.#report('error', 'duplicate_tier_assignment', source, source.locate(path), message);
        }
        assignedTo.set(killerSlug, previous ?? tierSlug);
      }
    }
  }

  #checkScope(scope: AuthoredScope, owner: EntityScope = {}): void {
    const { source, rules } = scope;
    const stop = () => this.#diagnostics.isFileErrorTruncated(source.file);
    for (const [category, path] of Object.entries(scope.blockPaths) as [RuleCategory, YamlPath][]) {
      const block = rules.rules[category]!;
      const raw = this.#rawBlock(source, path) ?? {};
      if (raw.blacklist != null && raw.whitelist != null) {
        this.#report('error', 'conflicting_rule', source, source.locateKey(path, 'whitelist'), `${formatPath(path)} has both a blacklist and a whitelist. Each scope answers with one list: keep only one.`);
      }
      if (raw.except != null && raw.whitelist == null) {
        this.#report('error', 'invalid_exception', source, source.locateKey(path, 'except'), `"except" in ${formatPath(path)} records exceptions to a whitelist. To exempt a blacklisted entry, write the exception on that entry: { slug: ..., except: [{ killer: ... }] }.`);
      }
      for (let index = 0; index < block.blacklist.length; index++) {
        const entry = block.blacklist[index]!;
        const entryPath = [...path, 'blacklist', index];
        if (this.#checkReference(source, entryPath, category, entry.slug, owner)) return;
        if (this.#checkTargets(scope, entry.except, [...entryPath, 'except'])) return;
      }
      if (this.#checkReferences(source, [...path, 'whitelist'], category, block.whitelist, owner)) return;
      if (raw.whitelist != null && block.whitelist.length === 0) {
        this.#warn(source, [...path, 'whitelist'], 'empty_whitelist', `The ${formatPath(path)} whitelist is empty, so it prohibits every entry of this category. Confirm that this is intended.`);
      }
      for (let index = 0; index < block.whitelistExceptions.length; index++) {
        const exception = block.whitelistExceptions[index]!;
        const exceptionPath = [...path, 'except', index];
        if (this.#checkReference(source, [...exceptionPath, 'slug'], category, exception.slug!, owner)) return;
        if (this.#checkTargets(scope, [exception], [...path, 'except'], index)) return;
      }
      for (let index = 0; index < block.banRarities.length; index++) {
        const ban = block.banRarities[index]!;
        const exceptPath = [...path, 'ban_rarities', index, 'except'];
        for (let j = 0; j < ban.except.length; j++) {
          const slug = ban.except[j]!.slug;
          if (slug !== undefined && this.#checkReference(source, [...exceptPath, j, 'slug'], category, slug, owner)) return;
        }
        if (this.#checkTargets(scope, ban.except, exceptPath)) return;
      }
      if (stop()) return;
    }
    for (const [combos, kind] of COMBO_KINDS) {
      for (let index = 0; index < rules[combos].length; index++) {
        const comboPath = [...scope.comboPaths[combos], index];
        const combo = rules[combos][index]!;
        const perksPath = Array.isArray(this.#rawAt(source, comboPath)) ? comboPath : [...comboPath, 'perks'];
        if (this.#checkReferences(source, perksPath, kind, combo.perks)) return;
        if (this.#checkTargets(scope, combo.except, [...comboPath, 'except'])) return;
      }
    }
    this.#checkConstraints(scope);
  }

  /** Checks who exceptions are recorded for. Returns `true` when the file's error cap was exceeded. */
  #checkTargets(
    { layer, source }: AuthoredScope,
    exceptions: readonly RuleException[],
    path: YamlPath,
    firstIndex = 0,
  ): boolean {
    for (let offset = 0; offset < exceptions.length; offset++) {
      const index = firstIndex + offset;
      const { killer, tier } = exceptions[offset]!;
      if (killer === undefined && tier === undefined) continue;
      if (!this.#diagnostics.canEmitError(source.file)) {
        this.#diagnostics.recordOmittedErrors(source.file, 1, true);
        return true;
      }
      const at = source.locate([...path, index]);
      if (layer === 'killer') {
        this.#report('error', 'invalid_exception', source, at, 'A killer file applies to one killer only, so it cannot record exceptions for killers or tiers. Change the rule itself instead.');
        continue;
      }
      if (tier !== undefined) {
        if (layer === 'tier') {
          this.#report('error', 'invalid_exception', source, at, `A tier rule cannot record an exception for a tier. Name a killer of this tier, or record the tier exception on the general rule.`);
          continue;
        }
        const declared = this.#declaredTiers;
        if (declared && !declared.has(tier)) {
          const suggestions =
            declared.size <= MAX_TIER_SUGGESTION_CANDIDATES && this.#diagnostics.consumeSuggestion(source.file)
              ? suggestSlugs(tier, [...declared].map((slug) => ({ slug })))
              : [];
          this.#report('error', 'undeclared_tier', source, source.locate([...path, index, 'tier']), `Tier "${tier}" is not declared under "tiers" in ${ASSIGNMENT_PATH}.`, suggestions);
        }
        continue;
      }
      if (this.#checkReference(source, [...path, index, 'killer'], 'killer', killer!)) return true;
    }
    return false;
  }

  #rawAt(source: YamlSource, path: YamlPath): unknown {
    let node: unknown = this.#json.get(source);
    if (node === undefined) {
      node = source.doc.toJS();
      this.#json.set(source, node);
    }
    for (const segment of path) {
      if (typeof node !== 'object' || node === null) return undefined;
      node = (node as Record<string | number, unknown>)[segment];
    }
    return node;
  }

  readonly #json = new WeakMap<YamlSource, unknown>();

  #rawBlock(source: YamlSource, path: YamlPath): Record<string, unknown> | undefined {
    const value = this.#rawAt(source, path);
    return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : undefined;
  }

  #warn(source: YamlSource, path: YamlPath, code: ValidationDiagnostic['code'], message: string): void {
    if (!this.#diagnostics.canEmitWarning(source.file)) {
      this.#diagnostics.recordOmittedWarnings(source.file, 1);
      return;
    }
    this.#report('warning', code, source, source.locate(path), message);
  }

  #checkConstraints({ source, rules: { teamConstraints } }: AuthoredScope): void {
    if (!teamConstraints || this.#diagnostics.isFileErrorTruncated(source.file)) return;
    const base = ['team_constraints', 'perk_repetition_overrides'];
    for (const slug of Object.keys(teamConstraints.perkRepetitionOverrides)) {
      if (this.#checkReference(source, [...base, slug], 'survivor_perks', slug, {}, () => source.locateKey(base, slug))) {
        return;
      }
    }
    const checkKeys = (
      key: string,
      values: object,
      known: readonly string[],
      code: 'unknown_item_type' | 'unknown_perk_tag',
    ): boolean => {
      const knownSet = new Set(known);
      let candidates: PreparedCandidate[] | undefined;
      for (const name of Object.keys(values)) {
        if (knownSet.has(name)) continue;
        if (!this.#diagnostics.canEmitError(source.file)) {
          this.#diagnostics.recordOmittedErrors(source.file, 1, true);
          return true;
        }
        let suggestions: string[] = [];
        if (this.#diagnostics.consumeSuggestion(source.file)) {
          candidates ??= prepareSuggestionCandidates(known.map((slug) => ({ slug })));
          suggestions = suggestFromPrepared(name, candidates);
        }
        this.#report(
          'error',
          code,
          source,
          source.locateKey(['team_constraints', key], name),
          `Unknown ${code === 'unknown_item_type' ? 'item type' : 'perk tag'} "${name}" in team_constraints.${key}.`,
          suggestions,
        );
      }
      return false;
    };
    if (checkKeys('item_type_caps', teamConstraints.itemTypeCaps, ITEM_TYPES, 'unknown_item_type')) return;
    if (checkKeys('team_perk_tag_caps', teamConstraints.teamPerkTagCaps, PERK_TAGS, 'unknown_perk_tag')) return;
    checkKeys('individual_perk_tag_caps', teamConstraints.individualPerkTagCaps, PERK_TAGS, 'unknown_perk_tag');
  }

  /** Returns `true` when the file's error cap was exceeded and remaining checks should stop. */
  #checkReferences(
    source: YamlSource,
    path: YamlPath,
    kind: EntityKind,
    slugs: readonly string[] | undefined,
    owner?: EntityScope,
  ): boolean {
    if (!slugs) return false;
    for (let index = 0; index < slugs.length; index++) {
      if (this.#checkReference(source, [...path, index], kind, slugs[index]!, owner)) return true;
    }
    return false;
  }

  /** Returns `true` when the file's error cap was exceeded and remaining checks should stop. */
  #checkReference(
    source: YamlSource,
    path: YamlPath,
    kind: EntityKind,
    slug: string,
    owner: EntityScope = {},
    locate: () => { line: number; column: number } = () => source.locate(path),
  ): boolean {
    const check = checkEntity(this.catalog, kind, slug, owner, false);
    const label = entityLabel(kind);
    if (!check.ok) {
      if (!this.#diagnostics.canEmitError(source.file)) {
        this.#diagnostics.recordOmittedErrors(source.file, 1, true);
        return true;
      }
      if (check.problem === 'unknown') {
        const suggestions = this.#diagnostics.consumeSuggestion(source.file)
          ? suggestEntitySlugs(this.catalog, kind, slug, owner)
          : [];
        this.#report('error', 'unknown_slug', source, locate(), `Unknown ${label} "${slug}".`, suggestions);
      } else if (check.problem === 'wrong_role') {
        this.#report('error', 'wrong_role', source, locate(), `"${slug}" is not a ${label}.`);
      } else {
        this.#report('error', 'wrong_killer_addon', source, locate(), `Power add-on "${slug}" does not belong to ${owner.killerSlug}.`);
      }
      return false;
    }
    const pool = entityPool(kind);
    const removed = pool && source.file !== POOL_PATH && this.#pool.removed[pool].get(slug);
    if (removed) {
      if (!this.#diagnostics.canEmitWarning(source.file)) {
        this.#diagnostics.recordOmittedWarnings(source.file, 1);
        return false;
      }
      const onWhitelist = path.includes('whitelist');
      const effect = onWhitelist
        ? 'it remains out of pool. Review the pool selection'
        : 'so this entry has no effect';
      this.#report('warning', 'out_of_pool_reference', source, locate(), `${label[0]!.toUpperCase()}${label.slice(1)} "${slug}" is out of the pool${onWhitelist ? ';' : ','} ${effect} (${removed.reason}).`);
    }
    return false;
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
