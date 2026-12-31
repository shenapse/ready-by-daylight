import { type GameCatalog, getCatalog, ITEM_TYPES, type LocalizedText } from '@rbd/catalog';
import { z } from 'zod';
import { hotfixKey } from './hotfix.js';
import {
  admittingRarity,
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
import { splitFrontmatter } from './frontmatter.js';
import { canonicalizePerkRefs } from './perk-refs.js';
import { compareCatalogVersions, knownCatalogVersions, lockCatalog } from './catalog-lock.js';
import { poolMapList } from './map-list.js';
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
  type GroupDoc,
  groupSchema,
} from './schema.js';
import {
  type AuthoredScope,
  type ComboKind,
  KILLER_SHORTHANDS,
  killerScope,
  listedSlugPositions,
  type SourceDoc,
  sharedScope,
} from './scope.js';
import { type YamlPath, YamlSource } from './source.js';
import {
  type BalancingFileMap,
  type ChangelogEntry,
  type DiagnosticSubject,
  type DiagnosticCode,
  type HotfixOverlay,
  POOL_CATEGORIES,
  RULE_CATEGORIES,
  type RuleBlock,
  type RuleCategory,
  type RuleException,
  type ValidationDiagnostic,
} from './types.js';
import {
  comboKey,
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

const SEVERITY_ORDER = { error: 0, warning: 1, info: 2 } as const;

/** Errors first, then warnings, then information. */
export const compareSeverity = (a: ValidationDiagnostic, b: ValidationDiagnostic): number =>
  SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];

/** Collects diagnostics with separate caps per severity, so that lesser ones can never hide others. */
class DiagnosticCollector {
  readonly #items: ValidationDiagnostic[] = [];
  readonly #fileErrors = new Map<string, number>();
  readonly #fileWarnings = new Map<string, number>();
  readonly #fileSuggestions = new Map<string, number>();
  readonly #fileOmittedErrors = new Map<string, { count: number; skippedRemainder: boolean }>();
  readonly #fileOmittedWarnings = new Map<string, number>();
  readonly #fileInfos = new Map<string, number>();
  #totalInfos = 0;
  #omittedInfos = 0;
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
    if (severity === 'info') {
      const inFile = this.#fileInfos.get(file) ?? 0;
      if (inFile >= DIAGNOSTIC_LIMITS.maxPerFile || this.#totalInfos >= DIAGNOSTIC_LIMITS.maxTotal) {
        this.#omittedInfos += 1;
        return false;
      }
      this.#items.push(diagnostic);
      this.#fileInfos.set(file, inFile + 1);
      this.#totalInfos += 1;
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

    if (this.#omittedInfos > 0) {
      this.#items.push({
        severity: 'info',
        code: 'diagnostics_truncated',
        file: WORKSPACE_FILE,
        message: `${this.#omittedInfos} more ${plural(this.#omittedInfos, 'note')} omitted.`,
      });
    }

    const isWorkspaceTruncated = (d: ValidationDiagnostic) =>
      d.code === 'diagnostics_truncated' && d.file === WORKSPACE_FILE;
    const isFileTruncated = (d: ValidationDiagnostic) =>
      d.code === 'diagnostics_truncated' && d.file !== WORKSPACE_FILE;

    return this.#items.sort(
      (a, b) =>
        compareSeverity(a, b) ||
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
  /** Keyed by group slug. */
  groups: Map<string, AuthoredScope>;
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
  const report = (code: DiagnosticCode, message: string, suggestions: string[] = []) => {
    if (diagnostics.canEmitError(HOTFIX_FILE)) {
      diagnostics.add({ severity: 'error', code, file: HOTFIX_FILE, message: `${message}${didYouMean(suggestions)}`, ...(suggestions.length > 0 && { suggestions }) });
    } else diagnostics.recordOmittedErrors(HOTFIX_FILE, 1, true);
  };
  const suggest = (of: EntityKind, value: string) => (diagnostics.consumeSuggestion(HOTFIX_FILE) ? suggestEntitySlugs(catalog, of, value) : []);
  // A reason that belongs to nothing would vanish on the next edit, or show up once the killer is disabled.
  const disabled = new Set(parsed.data.disabledKillers);
  for (const killer of Object.keys(parsed.data.disabledKillerReasons ?? {})) {
    if (!checkEntity(catalog, 'killer', killer, {}, false).ok) {
      report('unknown_slug', `"${killer}" in disabledKillerReasons is not a killer.`, suggest('killer', killer));
    } else if (!disabled.has(killer)) {
      report('schema_violation', `"${killer}" in disabledKillerReasons is not among disabledKillers.`);
    }
  }
  const targets = new Set<string>();
  for (const [index, ruling] of (parsed.data.rulings ?? []).entries()) {
    const { category, slug, killer } = ruling;
    const where = `rulings.${index}`;
    const kind: EntityKind = category === 'maps' ? 'map' : category;
    if (killer !== undefined && !checkEntity(catalog, 'killer', killer, {}, false).ok) {
      report('unknown_slug', `"${killer}" in ${where} is not a killer.`, suggest('killer', killer));
      continue;
    }
    const check = checkEntity(catalog, kind, slug, killer === undefined ? {} : { killerSlug: killer }, false);
    if (!check.ok) {
      if (check.problem === 'wrong_killer') report('wrong_killer_addon', `"${slug}" in ${where} is not a power add-on of ${killer}.`);
      else report(check.problem === 'unknown' ? 'unknown_slug' : 'wrong_role', `"${slug}" in ${where} is not a ${entityLabel(kind)}.`, check.problem === 'unknown' ? suggest(kind, slug) : []);
      continue;
    }
    if (targets.has(hotfixKey(ruling))) report('duplicate_entry', `${where} rules on "${slug}" for the same killers as another entry.`);
    targets.add(hotfixKey(ruling));
  }
  return diagnostics.finalize();
}

const COMBO_KINDS: [ComboKind, EntityKind][] = [
  ['survivorCombos', 'survivor_perks'],
  ['survivorTeamCombos', 'survivor_perks'],
  ['killerCombos', 'killer_perks'],
];

const MAX_GROUP_SUGGESTION_CANDIDATES = 500;

/** The most groups one killer may belong to: every group adds a layer of rules to its matchup. */
export const MAX_GROUPS_PER_KILLER = 20;

/** Keys of schema versions 1 (later rules could override earlier bans) and 2 (one tier per killer). */
const LEGACY_KEYS: Record<string, string> = {
  tier: 'schema 3 replaces tiers with groups. Use "group".',
  tiers: 'schema 3 replaces tiers with groups. Use "groups", and list tiers a killer may hold only one of under "exclusive".',
  show_tiers: 'schema 3 replaces it with "show_groups".',
  show_tier_assignments: 'schema 3 has a single "show_groups" setting for groups and their members.',
  mode: 'use a "blacklist" or a "whitelist" list instead of "mode".',
  ban: 'bans are listed under "blacklist".',
  allow:
    'there is no "allow" list. A rule can no longer lift another scope\'s ban: record an exception on that ban ("except"), or use a "whitelist".',
  replace_combo_bans:
    'combination bans now always accumulate. Record an exception on the combination ban instead ("except").',
};

class WorkspaceParser {
  readonly #diagnostics = new DiagnosticCollector();
  #pool: ResolvedPool;
  #declaredGroups: ReadonlySet<string> | undefined;

  constructor(private catalog: GameCatalog) {
    this.#pool = resolvePool(catalog);
  }

  parse(rawFiles: BalancingFileMap): ParseResult {
    const files = this.#normalize(rawFiles);
    const remainingFiles = new Set<string>(files.keys());

    const read = <T>(path: string, schema: z.ZodType<T>) => {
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
    let declaredGroups: string[] = [];
    let declaredGroupSet = new Set<string>();
    const groups: ParsedWorkspace['groups'] = new Map();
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
        this.#checkPoolWhitelist(pool);
      }
    }
    if (checkBudget()) {
      assignment = read(ASSIGNMENT_PATH, assignmentSchema);
      declaredGroups = (assignment?.data.groups ?? []).map((group) => group.slug);
      declaredGroupSet = new Set(declaredGroups);
      if (assignment) this.#checkAssignment(assignment, declaredGroups, declaredGroupSet);
      // A broken assignment file already has its own errors; don't blame every exception too.
      this.#declaredGroups = files.has(ASSIGNMENT_PATH) && !assignment ? undefined : declaredGroupSet;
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
      if (type.kind === 'group') {
        // A broken assignment file already has its own errors; don't blame every group file too.
        const knownGroups = files.has(ASSIGNMENT_PATH) && !assignment ? undefined : declaredGroupSet;
        const scope = this.#readGroup(path, text, type.slug, knownGroups);
        if (scope) groups.set(type.slug, scope);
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
        groups,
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
    affected?: DiagnosticSubject,
  ): boolean {
    return this.#diagnostics.add({
      severity,
      code,
      file: source.file,
      ...position,
      message: message + didYouMean(suggestions),
      ...(suggestions.length > 0 && { suggestions }),
      ...(affected && { affected }),
    });
  }

  // --- Reading -------------------------------------------------------------

  #readYaml<T>(
    file: string,
    text: string,
    schema: z.ZodType<T>,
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

    // Changes this in-memory document only: the rest of the parser reads perk slugs.
    const { repeated, former } = canonicalizePerkRefs(this.catalog, source.doc);
    for (const { offset, written, slug } of former) {
      const name = this.catalog.perks[slug]?.names.en ?? slug;
      this.#report('info', 'former_name', source, source.positionAt(offset), `"${written}" is now "${name}" (${slug}).`, [], entryOnly(slug));
    }
    for (const { offset, written, slug } of repeated) {
      if (!this.#diagnostics.canEmitError(file)) {
        this.#diagnostics.recordOmittedErrors(file, 1, true);
        break;
      }
      this.#report('error', 'duplicate_definition', source, source.positionAt(offset), `"${written}" names "${slug}", which already has a limit here; keep only one.`);
    }

    let json: unknown;
    try {
      json = dropNullValues(source.doc.toJS() ?? {});
    } catch (error) {
      // e.g. excessive alias expansion
      this.#report('error', 'yaml_syntax_error', source, source.locate([]), `Invalid YAML: ${(error as Error).message}`);
      return undefined;
    }

    // The input is needed to suggest corrections for a misspelled value.
    const parsed = schema.safeParse(json, { reportInput: true });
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

  #reportSchemaIssue(source: YamlSource, schema: z.ZodType, issue: z.core.$ZodIssue): void {
    const path = issue.path as YamlPath;
    if (issue.code === 'invalid_union') {
      // Report the branch that got furthest into the value.
      const depth = (issues: z.core.$ZodIssue[]) =>
        Math.max(...issues.map((i) => i.path.length + Number(i.code === 'unrecognized_keys')));
      const best = issue.errors.reduce((a, b) => (depth(b) > depth(a) ? b : a));
      for (let i = 0; i < best.length; i++) {
        if (!this.#diagnostics.canEmitError(source.file)) {
          this.#diagnostics.recordOmittedErrors(source.file, best.length - i, true);
          return;
        }
        // Paths inside a union start at the union.
        this.#reportSchemaIssue(source, schema, { ...best[i]!, path: [...path, ...best[i]!.path] });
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
            `Power add-on rules cannot be set in ${GENERAL_PATH}; move "${key}" to groups/<group>.yaml or killers/<killer>.yaml.`,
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
      issue.code === 'invalid_value' && typeof issue.input === 'string' && this.#diagnostics.consumeSuggestion(source.file)
        ? suggestSlugs(issue.input, issue.values.map((slug) => ({ slug: String(slug) })))
        : [];
    const subject = path.length > 0 ? `${formatPath(path)}: ` : '';
    const isMissing = issue.code === 'invalid_type' && issue.input === undefined;
    const message = isMissing ? 'Required' : issue.message;
    this.#report(
      'error',
      'schema_violation',
      source,
      source.locate(path),
      `${subject}${message.replace(/\.$/, '')}.`,
      suggestions,
    );
  }

  #readGroup(
    path: string,
    text: string,
    slug: string,
    declaredGroups: ReadonlySet<string> | undefined,
  ): AuthoredScope | undefined {
    const doc = this.#readYaml<GroupDoc>(path, text, groupSchema);
    if (!doc) return undefined;
    const declared = doc.data.group ?? slug;
    if (declared !== slug) {
      this.#report('error', 'file_name_mismatch', doc.source, doc.source.locate(['group']), `File ${path} declares group "${declared}"; rename the file to groups/${declared}.yaml or fix the key.`);
    }
    if (declaredGroups && !declaredGroups.has(slug)) {
      const suggestions =
        declaredGroups.size <= MAX_GROUP_SUGGESTION_CANDIDATES && this.#diagnostics.consumeSuggestion(doc.source.file)
          ? suggestSlugs(slug, [...declaredGroups].map((group) => ({ slug: group })))
          : [];
      this.#report(
        'error',
        'undeclared_group',
        doc.source,
        doc.source.locate(['group']),
        `Group "${slug}" is not declared under "groups" in ${ASSIGNMENT_PATH}.`,
        suggestions,
      );
    }
    const scope = sharedScope('group', doc, slug);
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
        if (data[shorthand] !== undefined && block[key] !== undefined) {
          this.#report('error', 'duplicate_definition', source, source.locateKey([], shorthand), `"${shorthand}" and "killer.${key}" define the same rules; keep only one.`);
        }
      }
    }
    const scope = killerScope(doc);
    if (!this.#diagnostics.isFileErrorTruncated(source.file)) {
      if (this.#checkMapList(source, data.maps, 'every map for this killer')) return { doc, scope };
      this.#checkScope(scope, { killerSlug: slug });
    }
    return { doc, scope };
  }

  #readChangelog(path: string, text: string): ChangelogFile | undefined {
    const { version: fallbackVersion, locale } = parseChangelogPath(path);
    const parts = splitFrontmatter(text);
    if (!parts) return { version: fallbackVersion, body: text.trim(), file: path, locale };
    const doc = this.#readYaml(path, parts.yaml, changelogFrontmatterSchema, 1);
    if (!doc) return undefined;
    const { version, date, title } = doc.data as z.output<typeof changelogFrontmatterSchema>;
    return {
      version: version ?? fallbackVersion,
      date,
      title,
      body: parts.body.trim(),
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
    if (path.startsWith('tiers/')) {
      // Ignoring these would silently drop the restrictions of a schema 2 ruleset.
      const moved = path.replace(/\.yml$/, '.yaml').replace(/^tiers\//, 'groups/');
      this.#diagnostics.add({
        severity: 'error',
        code: 'unknown_file',
        file: path,
        message: `Schema 3 replaces tiers with groups: move this file to ${moved}.`,
        suggestions: [moved],
      });
      return;
    }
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

  #checkPool(pool: SourceDoc<PoolDoc>): void {
    const { data, source } = pool;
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
    this.#checkPoolMaps(pool);
  }

  /** Checks `maps` in pool.yaml or a killer file. Returns `true` when the file's error cap was exceeded. */
  #checkMapList(source: YamlSource, maps: KillerDoc['maps'], prohibited: string): boolean {
    if (!maps) return false;
    if (Array.isArray(maps)) return this.#checkReferences(source, ['maps'], 'map', maps);
    if (maps.whitelist && maps.blacklist) {
      if (!this.#diagnostics.canEmitError(source.file)) {
        this.#diagnostics.recordOmittedErrors(source.file, 1, true);
        return true;
      }
      this.#report('error', 'conflicting_rule', source, source.locateKey(['maps'], 'whitelist'), 'maps has both a blacklist and a whitelist. Keep only one.');
    }
    if (this.#checkReferences(source, ['maps', 'blacklist'], 'map', maps.blacklist)) return true;
    if (this.#checkReferences(source, ['maps', 'whitelist'], 'map', maps.whitelist)) return true;
    if (maps.whitelist?.length === 0) {
      this.#warn(source, ['maps', 'whitelist'], 'empty_whitelist', `The maps whitelist is empty, so it prohibits ${prohibited}. Confirm that this is intended.`);
    }
    return false;
  }

  /** `maps` of pool.yaml against the other map lists there. */
  #checkPoolMaps({ data, source }: SourceDoc<PoolDoc>): void {
    if (this.#checkMapList(source, data.maps, 'every map of the pool')) return;
    const { whitelist, blacklist } = data.maps ?? {};
    const problems: [ValidationDiagnostic['code'], { line: number; column: number }, string][] = [];
    if (data.disabled_maps?.length && (whitelist || blacklist)) {
      problems.push(
        whitelist
          ? ['conflicting_rule', source.locateKey([], 'disabled_maps'), '"disabled_maps" and "maps.whitelist" both decide which maps are in the pool; keep only one. A map that is not on the whitelist is already out of the pool.']
          : ['duplicate_definition', source.locateKey([], 'disabled_maps'), '"disabled_maps" and "maps.blacklist" define the same rule; keep only one.'],
      );
    }
    (data.include_maps ?? []).forEach((slug, index) => {
      const at = () => source.locate(['include_maps', index]);
      if (blacklist?.includes(slug)) problems.push(['conflicting_rule', at(), `"${slug}" is both included and listed in maps.blacklist; keep only one.`]);
      else if (whitelist && !whitelist.includes(slug)) {
        problems.push(['conflicting_rule', at(), `"${slug}" is included but not listed in maps.whitelist, which keeps it out of the pool; list it there or remove the inclusion.`]);
      }
    });
    for (const [code, position, message] of problems) {
      if (!this.#diagnostics.canEmitError(source.file)) {
        this.#diagnostics.recordOmittedErrors(source.file, 1, true);
        return;
      }
      this.#report('error', code, source, position, message);
    }
  }

  /** The pool's own whitelist does not adopt anything, so a listed map can still be left out by a cutoff. */
  #checkPoolWhitelist({ data, source }: SourceDoc<PoolDoc>): void {
    const mapList = poolMapList(data);
    if (mapList?.list !== 'whitelist') return;
    mapList.slugs.forEach((slug, index) => {
      const removed = this.#pool.removed.maps.get(slug);
      if (!removed) return;
      if (!this.#diagnostics.canEmitWarning(source.file)) {
        this.#diagnostics.recordOmittedWarnings(source.file, 1);
        return;
      }
      this.#report('warning', 'out_of_pool_reference', source, source.locate([...mapList.path, index]), `Map "${slug}" is on the maps whitelist, but a cutoff keeps it out of the pool (${removed.reason}). Add it to include_maps to adopt it.`, [], subjectOf('map', slug));
    });
  }

  #checkAssignment(
    { data, source }: SourceDoc<AssignmentDoc>,
    declaredGroups: string[],
    declaredGroupSet: ReadonlySet<string>,
  ): void {
    const seenGroups = new Set<string>();
    for (let index = 0; index < declaredGroups.length; index++) {
      const slug = declaredGroups[index]!;
      if (seenGroups.has(slug)) {
        if (!this.#diagnostics.canEmitError(source.file)) {
          this.#diagnostics.recordOmittedErrors(source.file, 1, true);
          return;
        }
        this.#report('error', 'duplicate_group', source, source.locate(['groups', index, 'slug']), `Group "${slug}" is declared more than once.`);
      } else {
        seenGroups.add(slug);
      }
    }

    let groupCandidates: PreparedCandidate[] | undefined;
    const suggestGroup = (groupSlug: string): string[] => {
      if (declaredGroupSet.size > MAX_GROUP_SUGGESTION_CANDIDATES || !this.#diagnostics.consumeSuggestion(source.file)) {
        return [];
      }
      groupCandidates ??= prepareSuggestionCandidates([...declaredGroupSet].map((slug) => ({ slug })));
      return suggestFromPrepared(groupSlug, groupCandidates);
    };

    const exclusiveSetsOf = new Map<string, number[]>();
    const exclusive = data.exclusive ?? [];
    for (let set = 0; set < exclusive.length; set++) {
      for (let index = 0; index < exclusive[set]!.length; index++) {
        const groupSlug = exclusive[set]![index]!;
        const sets = exclusiveSetsOf.get(groupSlug);
        if (sets) sets.push(set);
        else exclusiveSetsOf.set(groupSlug, [set]);
        if (declaredGroupSet.has(groupSlug)) continue;
        if (!this.#diagnostics.canEmitError(source.file)) {
          this.#diagnostics.recordOmittedErrors(source.file, 1, true);
          return;
        }
        this.#report(
          'error',
          'undeclared_group',
          source,
          source.locate(['exclusive', set, index]),
          `Group "${groupSlug}" is not declared under "groups".`,
          suggestGroup(groupSlug),
        );
      }
    }

    interface Membership {
      groups: Set<string>;
      /** Exclusive set -> the group that already takes it. */
      taken: Map<number, string>;
    }
    const memberships = new Map<string, Membership>();
    for (const [groupSlug, killers] of Object.entries(data.assignments ?? {})) {
      if (!declaredGroupSet.has(groupSlug)) {
        if (!this.#diagnostics.canEmitError(source.file)) {
          this.#diagnostics.recordOmittedErrors(source.file, 1, true);
          return;
        }
        this.#report(
          'error',
          'undeclared_group',
          source,
          source.locateKey(['assignments'], groupSlug),
          `Group "${groupSlug}" is not declared under "groups".`,
          suggestGroup(groupSlug),
        );
      }
      const sets = exclusiveSetsOf.get(groupSlug) ?? [];
      for (let index = 0; index < killers.length; index++) {
        const killerSlug = killers[index]!;
        const path = ['assignments', groupSlug, index];
        if (this.#checkReference(source, path, 'killer', killerSlug)) return;
        let membership = memberships.get(killerSlug);
        if (!membership) memberships.set(killerSlug, (membership = { groups: new Set(), taken: new Map() }));
        const { groups, taken } = membership;

        let problem: [ValidationDiagnostic['code'], string] | undefined;
        const conflict = sets.map((set) => taken.get(set)).find((other) => other !== undefined && other !== groupSlug);
        if (groups.has(groupSlug)) {
          problem = ['duplicate_group_assignment', `Killer "${killerSlug}" is listed twice in group "${groupSlug}".`];
        } else if (conflict !== undefined) {
          problem = [
            'exclusive_group_conflict',
            `Killer "${killerSlug}" is already in group "${conflict}", which is exclusive with "${groupSlug}"; keep only one.`,
          ];
        } else if (groups.size === MAX_GROUPS_PER_KILLER) {
          problem = ['too_many_groups', `Killer "${killerSlug}" is in more than ${MAX_GROUPS_PER_KILLER} groups.`];
        }
        if (problem) {
          if (!this.#diagnostics.canEmitError(source.file)) {
            this.#diagnostics.recordOmittedErrors(source.file, 1, true);
            return;
          }
          this.#report('error', problem[0], source, source.locate(path), problem[1]);
        }
        groups.add(groupSlug);
        for (const set of sets) if (!taken.has(set)) taken.set(set, groupSlug);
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
      this.#checkRepeats(
        source,
        block.blacklist.map(({ slug }) => slug),
        (index) => {
          const entryPath = [...path, 'blacklist', index];
          return typeof this.#rawAt(source, entryPath) === 'object' ? [...entryPath, 'slug'] : entryPath;
        },
      );
      if (raw.except != null && raw.whitelist == null) {
        this.#report('error', 'invalid_exception', source, source.locateKey(path, 'except'), `"except" in ${formatPath(path)} records exceptions to a whitelist. To exempt a blacklisted entry, write the exception on that entry: { slug: ..., except: [{ killer: ... }] }.`);
      }
      for (let index = 0; index < block.blacklist.length; index++) {
        const entry = block.blacklist[index]!;
        const entryPath = [...path, 'blacklist', index];
        if (this.#checkReference(source, entryPath, category, entry.slug, owner)) return;
        if (this.#checkTargets(scope, entry.except, [...entryPath, 'except'])) return;
      }
      if (this.#checkReferences(source, [...path, 'whitelist'], category, block.whitelist, owner, listedSlugPositions(block))) return;
      this.#checkAllowances(source, path, block);
      if (raw.whitelist != null && block.whitelist.length === 0 && !block.whitelistRarities) {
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
      if (this.#checkRequirements(scope, category, path, block, owner)) return;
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
    { layer, source, group: own }: AuthoredScope,
    exceptions: readonly RuleException[],
    path: YamlPath,
    firstIndex = 0,
  ): boolean {
    for (let offset = 0; offset < exceptions.length; offset++) {
      const index = firstIndex + offset;
      const { killer, group } = exceptions[offset]!;
      if (killer === undefined && group === undefined) continue;
      if (!this.#diagnostics.canEmitError(source.file)) {
        this.#diagnostics.recordOmittedErrors(source.file, 1, true);
        return true;
      }
      const at = source.locate([...path, index]);
      if (layer === 'killer') {
        this.#report('error', 'invalid_exception', source, at, 'A killer file applies to one killer only, so it cannot record exceptions for killers or groups. Change the rule itself instead.');
        continue;
      }
      if (group !== undefined) {
        if (group === own) {
          this.#report('error', 'invalid_exception', source, at, `This rule applies only to killers of group "${group}", so an exception for the whole group would cancel it. Remove the rule, or name a killer or another group.`);
          continue;
        }
        const declared = this.#declaredGroups;
        if (declared && !declared.has(group)) {
          const suggestions =
            declared.size <= MAX_GROUP_SUGGESTION_CANDIDATES && this.#diagnostics.consumeSuggestion(source.file)
              ? suggestSlugs(group, [...declared].map((slug) => ({ slug })))
              : [];
          this.#report('error', 'undeclared_group', source, source.locate([...path, index, 'group']), `Group "${group}" is not declared under "groups" in ${ASSIGNMENT_PATH}.`, suggestions);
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

  #checkRequirements(
    scope: AuthoredScope,
    category: RuleCategory,
    path: YamlPath,
    block: NonNullable<AuthoredScope['rules']['rules'][RuleCategory]>,
    owner: EntityScope,
  ): boolean {
    const { source } = scope;
    const isKillerCategory = category.startsWith('killer_');
    const killerSlotLimit =
      category === 'killer_offerings' ? 1 : category === 'killer_power_addons' ? 2 : 4;
    const isUnconditionallyBannedHere = (slug: string): boolean => {
      if (block.list === 'blacklist' && block.blacklist.some((entry) => entry.slug === slug && entry.except.length === 0)) {
        return true;
      }
      if (
        block.list === 'whitelist' &&
        !block.whitelist.includes(slug) &&
        admittingRarity(this.catalog, category, slug, block.whitelistRarities) < 0 &&
        !block.whitelistExceptions.some((exception) => exception.slug === slug)
      ) {
        return true;
      }
      const rarity =
        this.catalog.powerAddons[slug]?.rarity ?? this.catalog.itemAddons[slug]?.rarity;
      return (
        rarity !== undefined &&
        block.banRarities.some((ban) => ban.rarity === rarity && ban.except.length === 0)
      );
    };

    // The candidate set is the identity an edit (set/remove) keys on, so the same set must not
    // appear twice in one block: `set` would touch only the first and `remove` would drop both,
    // leaving the entry uneditable. Differing counts or exceptions do not disambiguate the key.
    const seenCandidates = new Map<string, number>();

    for (let index = 0; index < block.require.length; index++) {
      const req = block.require[index]!;
      const reqPath = [...path, 'require', index];
      const candidateKey = comboKey(req.slugs);
      const firstIndex = seenCandidates.get(candidateKey);
      if (firstIndex !== undefined) {
        if (!this.#diagnostics.canEmitError(source.file)) {
          this.#diagnostics.recordOmittedErrors(source.file, 1, true);
          return true;
        }
        const label = req.slugs.length === 1 ? `"${req.slugs[0]}"` : req.slugs.join(' / ');
        this.#report(
          'error',
          'duplicate_definition',
          source,
          source.locate(reqPath),
          `${formatPath(path)} requires ${label} more than once (also at require[${firstIndex}]); keep only one entry.`,
        );
        continue;
      }
      seenCandidates.set(candidateKey, index);
      const rawReq = this.#rawAt(source, reqPath);
      const isMapEntry = typeof rawReq === 'object' && rawReq !== null && !Array.isArray(rawReq);
      const hasAnyOf = isMapEntry && 'any_of' in rawReq;
      if (hasAnyOf) {
        if (this.#checkReferences(source, [...reqPath, 'any_of'], category, req.slugs, owner)) return true;
      } else {
        const slugPath = isMapEntry ? [...reqPath, 'slug'] : reqPath;
        if (this.#checkReference(source, slugPath, category, req.slugs[0]!, owner)) return true;
      }
      if (this.#checkTargets(scope, req.except, [...reqPath, 'except'])) return true;

      if (isKillerCategory) {
        const distinctCount = new Set(req.slugs).size;
        const maxAllowed = Math.min(killerSlotLimit, distinctCount);
        if (req.count > maxAllowed) {
          if (!this.#diagnostics.canEmitError(source.file)) {
            this.#diagnostics.recordOmittedErrors(source.file, 1, true);
            return true;
          }
          const why =
            distinctCount === 1
              ? `a Killer cannot equip "${req.slugs[0]}" more than once`
              : killerSlotLimit < req.count
                ? `a Killer has at most ${killerSlotLimit} slot${killerSlotLimit === 1 ? '' : 's'} in ${formatPath(path)}`
                : `only ${distinctCount} distinct candidates are listed`;
          this.#report(
            'error',
            'schema_violation',
            source,
            source.locate([...reqPath, 'count']),
            `${formatPath([...reqPath, 'count'])}: Required count ${req.count} cannot be met because ${why}.`,
          );
          continue;
        }
      }

      if (req.except.length === 0) {
        const availableHere = [...new Set(req.slugs)].filter((slug) => !isUnconditionallyBannedHere(slug));
        const neededHere = isKillerCategory ? req.count : 1;
        if (availableHere.length < neededHere) {
          if (!this.#diagnostics.canEmitError(source.file)) {
            this.#diagnostics.recordOmittedErrors(source.file, 1, true);
            return true;
          }
          const label = req.slugs.length === 1 ? `"${req.slugs[0]}"` : `require[${index}]`;
          this.#report(
            'error',
            'conflicting_rule',
            source,
            source.locate(reqPath),
            `${formatPath(path)} requires ${label} while banning ${availableHere.length === 0 ? (req.slugs.length === 1 ? 'it' : 'every candidate') : 'too many of its candidates'} in the same block.`,
          );
        }
      }
    }
    return false;
  }

  #checkConstraints(scope: AuthoredScope): void {
    const { source, rules: { teamConstraints } } = scope;
    if (!teamConstraints || this.#diagnostics.isFileErrorTruncated(source.file)) return;
    const base = ['team_constraints', 'perk_repetition_overrides'];
    const perkSlugs = new Set([
      ...Object.keys(teamConstraints.perkRepetitionOverrides),
      ...(teamConstraints.perkRepetitionExceptions ?? []).map((entry) => entry.slug),
    ]);
    for (const slug of perkSlugs) {
      if (this.#checkReference(source, [...base, slug], 'survivor_perks', slug, {}, () => source.locateKey(base, slug))) {
        return;
      }
    }
    const byPerk = new Map<string, RuleException[]>();
    for (const entry of teamConstraints.perkRepetitionExceptions ?? []) {
      const list = byPerk.get(entry.slug) ?? [];
      list.push({ ...(entry.killer !== undefined && { killer: entry.killer }), ...(entry.group !== undefined && { group: entry.group }) });
      byPerk.set(entry.slug, list);
    }
    for (const [slug, exceptions] of byPerk) {
      const exceptPath = [...base, slug, 'except'];
      if (this.#checkTargets(scope, exceptions, exceptPath)) return;
      const seenTargets = new Set<string>();
      for (let i = 0; i < exceptions.length; i++) {
        const { killer, group } = exceptions[i]!;
        const targetKey = killer !== undefined ? `killer:${killer}` : `group:${group}`;
        if (seenTargets.has(targetKey)) {
          if (!this.#diagnostics.canEmitError(source.file)) {
            this.#diagnostics.recordOmittedErrors(source.file, 1, true);
            return;
          }
          this.#report(
            'error',
            'duplicate_definition',
            source,
            source.locate([...exceptPath, i]),
            `Duplicate repetition exception for ${killer ?? `group "${group}"`} on "${slug}"; keep only one.`,
          );
        }
        seenTargets.add(targetKey);
      }
    }
    const known = new Set<string>(ITEM_TYPES);
    let candidates: PreparedCandidate[] | undefined;
    for (const name of Object.keys(teamConstraints.itemTypeCaps)) {
      if (known.has(name)) continue;
      if (!this.#diagnostics.canEmitError(source.file)) {
        this.#diagnostics.recordOmittedErrors(source.file, 1, true);
        return;
      }
      let suggestions: string[] = [];
      if (this.#diagnostics.consumeSuggestion(source.file)) {
        candidates ??= prepareSuggestionCandidates(ITEM_TYPES.map((slug) => ({ slug })));
        suggestions = suggestFromPrepared(name, candidates);
      }
      this.#report(
        'error',
        'unknown_item_type',
        source,
        source.locateKey(['team_constraints', 'item_type_caps'], name),
        `Unknown item type "${name}" in team_constraints.item_type_caps.`,
        suggestions,
      );
    }
  }

  /** Checks the rarities a whitelist lets through. An entry that also has its rarity listed is no mistake. */
  #checkAllowances(source: YamlSource, path: YamlPath, block: RuleBlock): void {
    const allowances = block.whitelistRarities ?? [];
    allowances.forEach(({ rarity, itemType, index: position }, index) => {
      const at = source.locate([...path, 'whitelist', position]);
      const earlier = allowances.slice(0, index).find((other) => other.rarity === rarity && (other.itemType === undefined || other.itemType === itemType));
      if (earlier) {
        this.#report('warning', 'duplicate_entry', source, at, `Rarity ${rarity}${itemType ? ` for ${itemType}` : ''} is already in this list. Remove one of them.`);
      }
      if (block.banRarities.some((ban) => ban.rarity === rarity && ban.except.length === 0)) {
        this.#report('error', 'conflicting_rule', source, at, `${formatPath(path)} both allows and bans rarity ${rarity}. Keep only one: "whitelist" or "ban_rarities".`);
      }
    });
  }

  /** Warns about entries that name what an earlier one of the same list does: only the first counts. */
  #checkRepeats(source: YamlSource, slugs: readonly string[], pathOf: (index: number) => YamlPath): void {
    const first = new Map<string, number>();
    slugs.forEach((slug, index) => {
      const earlier = first.get(slug);
      if (earlier === undefined) {
        first.set(slug, index);
        return;
      }
      if (!this.#diagnostics.canEmitWarning(source.file)) {
        this.#diagnostics.recordOmittedWarnings(source.file, 1);
        return;
      }
      const [was, now] = [earlier, index].map((at) => source.writtenAt(pathOf(at)) ?? slug);
      const what = was === now ? `"${now}" is already in this list` : `"${now}" and "${was}" in this list are the same entry (${slug})`;
      this.#report('warning', 'duplicate_entry', source, source.locate(pathOf(index)), `${what}. Remove one of them.`, [], entryOnly(slug));
    });
  }

  /** Returns `true` when the file's error cap was exceeded and remaining checks should stop. */
  #checkReferences(
    source: YamlSource,
    path: YamlPath,
    kind: EntityKind,
    slugs: readonly string[] | undefined,
    owner?: EntityScope,
    /** Where the entries are in the list, if it holds others as well. */
    positions?: readonly number[],
  ): boolean {
    if (!slugs) return false;
    const pathOf = (index: number) => [...path, positions?.[index] ?? index];
    this.#checkRepeats(source, slugs, pathOf);
    for (let index = 0; index < slugs.length; index++) {
      if (this.#checkReference(source, pathOf(index), kind, slugs[index]!, owner)) return true;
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
      this.#report('warning', 'out_of_pool_reference', source, locate(), `${label[0]!.toUpperCase()}${label.slice(1)} "${slug}" is out of the pool${onWhitelist ? ';' : ','} ${effect} (${removed.reason}).`, [], subjectOf(kind, slug));
    }
    return false;
  }
}

/** A note on how an entry is written, which concerns no killer in particular. */
const entryOnly = (slug: string): DiagnosticSubject => ({ killers: [], entities: [slug] });

/** What a reference names, for diagnostics about it. */
const subjectOf = (kind: EntityKind, slug: string): DiagnosticSubject =>
  kind === 'killer'
    ? { killers: [slug] }
    : { entities: [slug], ...((RULE_CATEGORIES as readonly string[]).includes(kind) && { category: kind as RuleCategory }) };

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
function knownKeys(schema: z.core.$ZodType, path: YamlPath): string[] {
  let options: z.core.$ZodType[] = [schema];
  const unwrap = (type: z.core.$ZodType): z.core.$ZodType[] => {
    if (type instanceof z.ZodOptional || type instanceof z.ZodNullable) return unwrap(type.unwrap());
    if (type instanceof z.ZodUnion) return type.options.flatMap(unwrap);
    return [type];
  };
  for (const segment of path) {
    options = options.flatMap(unwrap).flatMap((type) => {
      if (type instanceof z.ZodObject) return type.shape[segment] ? [type.shape[segment]] : [];
      if (type instanceof z.ZodRecord) return [type.valueType];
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
