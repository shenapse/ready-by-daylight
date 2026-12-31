/**
 * `rbd check-builds`: validates a collection of builds (PNG Build Sheets, JSON and YAML files)
 * against a local workspace or a published ruleset. See docs/build-watch.md.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { extname, join, resolve } from 'node:path';
import {
  type AnyRuleset,
  type BuildLoadout,
  type BuildViolation,
  compileRuleset,
  projectPublicRuleset,
  type RuntimeEnvironment,
  runtimeEnvironment,
  SAFE_SLUG,
  validateBuild,
  type ValidationDiagnostic,
} from '@rbd/core';
import { z } from 'zod';
// Not exported by @rbd/core; it parses YAML with the `yaml` package that only core depends on.
import { YamlSource } from '../../../packages/core/src/source.js';
// The codec alone: the @rbd/sheet entry point also pulls in the browser renderer.
import {
  type BuildSheetBalancingContext,
  extractBuildMetadataFromPng,
} from '../../../packages/sheet/src/png-codec.js';
// The same wording players see in the web app.
import ja from '../../web/src/i18n/locales/ja.json' with { type: 'json' };
import { readWorkspaceFromDisk } from './workspace.js';

export const DEFAULT_API_URL = 'https://ready-by-daylight.shena47.workers.dev';
const FETCH_TIMEOUT_MS = 30_000;

export type CheckBuildsTarget =
  | { kind: 'dir'; dir: string }
  | { kind: 'ruleset'; org: string; slug: string; version?: string }
  | { kind: 'event'; eventId: string }
  /** Each Build Sheet is checked against the latest rules of the ruleset or event it names. */
  | { kind: 'from-sheet' };

export interface CheckBuildsOptions {
  inputs: string[];
  target: CheckBuildsTarget;
  apiUrl?: string;
  locale?: string;
  fetch?: typeof fetch;
}

export interface CheckedRuleset {
  /** Where the rules came from: a folder, `org/slug` or `event <id>`. */
  source: string;
  slug: string;
  name: string;
  version: string;
  /** The catalog the rules are locked to, which may be older than the one of `environment`. */
  catalogVersion: string;
}

export interface CheckedViolation {
  code: BuildViolation['code'];
  message: string;
  slot: string;
  slotRef: BuildViolation['slotRef'];
  entitySlugs: string[];
}

export interface CheckedBuild {
  status: 'valid' | 'invalid';
  source: string;
  title?: string;
  externalId?: string;
  ruleset: CheckedRuleset;
  violations: CheckedViolation[];
}

export interface CheckBuildsReport {
  summary: { total: number; valid: number; invalid: number; errors: number };
  builds: CheckedBuild[];
  /** Files or entries that could not be checked. */
  errors: { source: string; message: string }[];
  /** Skipped files and limits of the check; none of them fails the run. */
  warnings: string[];
  /** What judged the builds: this command, not the server the rules came from. */
  environment: RuntimeEnvironment;
}

/** The run could not be carried out (bad target or inputs); exit code 2. */
export class CheckBuildsError extends Error {
  constructor(
    message: string,
    readonly diagnostics?: ValidationDiagnostic[],
  ) {
    super(message);
  }
}

export const checkBuildsExitCode = (report: CheckBuildsReport, failOnInvalid = true): number => {
  if (report.summary.errors > 0) return 2;
  return failOnInvalid && report.summary.invalid > 0 ? 1 : 0;
};

export async function checkBuilds(options: CheckBuildsOptions): Promise<CheckBuildsReport> {
  const { target, locale = 'en' } = options;
  const errors: CheckBuildsReport['errors'] = [];
  const warnings: string[] = [];
  const entries = await readInputs(options.inputs, errors, warnings);
  if (entries.length === 0 && errors.length === 0) {
    throw new CheckBuildsError(
      ['No builds found in the inputs', ...warnings.map((warning) => `warning: ${warning}`)].join('\n'),
    );
  }

  const loaded = new Map<string, Promise<LoadedRuleset>>();
  const load = (wanted: ResolvedTarget): Promise<LoadedRuleset> => {
    const key = JSON.stringify(wanted);
    let pending = loaded.get(key);
    if (!pending) {
      pending = loadRuleset(wanted, options);
      loaded.set(key, pending);
    }
    return pending;
  };
  // A bad target fails the run even when no build could be read.
  if (target.kind !== 'from-sheet') await load(target);

  const builds: CheckedBuild[] = [];
  let limited = false;
  for (const entry of entries) {
    let rules: LoadedRuleset;
    try {
      rules = await load(target.kind === 'from-sheet' ? sheetTarget(entry) : target);
    } catch (error) {
      if (target.kind !== 'from-sheet') throw error;
      errors.push({ source: entry.source, message: (error as Error).message });
      continue;
    }
    const { build } = entry;
    if (!rules.ruleset.baseline && !hasKiller(build)) limited = true;
    const result = validateBuild(build, rules.ruleset, undefined, { locale });
    builds.push({
      status: result.isValid ? 'valid' : 'invalid',
      source: entry.source,
      ...(entry.title !== undefined && { title: entry.title }),
      ...(entry.externalId !== undefined && { externalId: entry.externalId }),
      ruleset: rules.info,
      violations: result.violations.map((violation) => ({
        code: violation.code,
        message: localizeMessage(violation, locale),
        slot: slotLabel(violation.slotRef),
        slotRef: violation.slotRef,
        entitySlugs: violation.entitySlugs,
      })),
    });
  }
  if (limited) {
    warnings.push(
      'The organizer hides the general rules, so builds without a Killer are only partly checked.',
    );
  }

  const invalid = builds.filter((build) => build.status === 'invalid').length;
  return {
    summary: {
      total: builds.length,
      valid: builds.length - invalid,
      invalid,
      errors: errors.length,
    },
    builds,
    errors,
    warnings,
    environment: runtimeEnvironment(),
  };
}

const hasKiller = (build: BuildLoadout): boolean =>
  build.mode === 'solo_killer' || Boolean(build.againstKillerSlug);

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

interface BuildEntry {
  source: string;
  title?: string;
  externalId?: string;
  build: BuildLoadout;
  balancing?: BuildSheetBalancingContext | null;
}

const EXTENSIONS = new Set(['.png', '.json', '.yaml', '.yml']);

async function readInputs(
  inputs: string[],
  errors: CheckBuildsReport['errors'],
  warnings: string[],
): Promise<BuildEntry[]> {
  const files = new Map<string, string>();
  const add = (path: string): void => {
    const key = resolve(path);
    if (!files.has(key)) files.set(key, path);
  };
  const scan = async (dir: string): Promise<void> => {
    const children = await readdir(dir, { withFileTypes: true });
    for (const child of children.sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
      if (child.name.startsWith('.') || child.name === 'node_modules') continue;
      const path = join(dir, child.name);
      if (child.isDirectory()) await scan(path);
      else if (child.isFile() && EXTENSIONS.has(extname(child.name).toLowerCase())) add(path);
    }
  };
  for (const input of inputs) {
    try {
      if ((await stat(input)).isDirectory()) await scan(input);
      else add(input);
    } catch (error) {
      throw new CheckBuildsError(`Cannot read ${input}: ${(error as Error).message}`);
    }
  }

  const entries: BuildEntry[] = [];
  for (const path of files.values()) {
    const extension = extname(path).toLowerCase();
    try {
      if (!EXTENSIONS.has(extension)) throw new Error('Expected a .png, .json, .yaml or .yml file');
      if (extension === '.png') {
        const sheet = extractBuildMetadataFromPng(await readFile(path));
        if (!sheet) {
          warnings.push(`${path}: skipped, not an rbd Build Sheet`);
          continue;
        }
        const build = parseBuild(sheet.build, 'build');
        entries.push({ source: path, title: sheet.title, build, balancing: sheet.balancing });
      } else {
        const text = await readFile(path, 'utf8');
        const data = extension === '.json' ? (JSON.parse(text) as unknown) : parseYaml(path, text);
        readDocument(path, data, entries, errors);
      }
    } catch (error) {
      errors.push({ source: path, message: (error as Error).message });
    }
  }
  return entries;
}

function parseYaml(path: string, text: string): unknown {
  const source = new YamlSource(path, text);
  const problem = source.syntaxDiagnostics().find((diagnostic) => diagnostic.severity === 'error');
  if (problem) throw new Error(`line ${problem.line}: ${problem.message}`);
  return source.doc.toJS();
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A single build, a list of builds or `{ builds: [...] }`. A bad entry does not stop the others. */
function readDocument(
  path: string,
  data: unknown,
  entries: BuildEntry[],
  errors: CheckBuildsReport['errors'],
): void {
  const collection = isRecord(data) && 'builds' in data ? data.builds : data;
  if (isRecord(data) && 'builds' in data && !Array.isArray(collection)) {
    throw new Error('"builds" must be a list');
  }
  if (!Array.isArray(collection)) {
    entries.push({ source: path, ...parseEntry(collection) });
    return;
  }
  if (collection.length === 0) throw new Error('The list of builds is empty');
  collection.forEach((value: unknown, index) => {
    const source = `${path}#${index + 1}`;
    try {
      entries.push({ source, ...parseEntry(value) });
    } catch (error) {
      errors.push({ source, message: (error as Error).message });
    }
  });
}

const label = z.string().max(2000).nullish();

function parseEntry(value: unknown): Omit<BuildEntry, 'source'> {
  if (!isRecord(value)) throw new Error('Expected a build object');
  if (!('build' in value)) return { build: parseBuild(value, '') };
  const meta = z.object({ title: label, externalId: label }).safeParse(value);
  if (!meta.success) throw new Error(describeIssues(meta.error, ''));
  const { title, externalId } = meta.data;
  return {
    ...(title && { title }),
    ...(externalId && { externalId }),
    build: parseBuild(value.build, 'build'),
  };
}

const slug = z.string().nullable();
const slots = z.array(slug).default([]);
// Strict, so that a misspelt key such as `perk:` cannot make a build pass as empty.
const killerSlot = z.strictObject({
  killerSlug: z.string(),
  perks: slots,
  addons: slots,
  offering: slug.optional(),
  playerLabel: z.string().optional(),
});
const survivorSlot = z.strictObject({
  perks: slots,
  item: slug.optional(),
  addons: slots,
  offering: slug.optional(),
  playerLabel: z.string().optional(),
});
const survivorSlots = z.array(survivorSlot).min(1, 'Provide at least one survivor.');
const buildSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('solo_killer'), killer: killerSlot }),
  z.strictObject({
    mode: z.literal('solo_survivor'),
    againstKillerSlug: slug.optional(),
    survivor: survivorSlot,
  }),
  z.strictObject({
    mode: z.literal('survivor_squad'),
    againstKillerSlug: slug.optional(),
    survivors: survivorSlots,
  }),
]);

function parseBuild(value: unknown, path: string): BuildLoadout {
  const parsed = buildSchema.safeParse(value);
  if (!parsed.success) throw new Error(`Invalid build: ${describeIssues(parsed.error, path)}`);
  return parsed.data;
}

const describeIssues = (error: z.ZodError, path: string): string =>
  error.issues
    .slice(0, 5)
    .map((issue) => {
      const at = [path, ...issue.path.map(String)].filter(Boolean).join('.');
      return at ? `${at}: ${issue.message}` : issue.message;
    })
    .join('; ');

// ---------------------------------------------------------------------------
// Rulesets
// ---------------------------------------------------------------------------

type ResolvedTarget = Exclude<CheckBuildsTarget, { kind: 'from-sheet' }>;

interface LoadedRuleset {
  ruleset: AnyRuleset;
  info: CheckedRuleset;
}

function sheetTarget({ balancing }: BuildEntry): ResolvedTarget {
  if (balancing?.eventId) return { kind: 'event', eventId: balancing.eventId };
  if (balancing?.orgSlug) {
    return { kind: 'ruleset', org: balancing.orgSlug, slug: balancing.rulesetSlug };
  }
  throw new Error('--from-sheet needs a Build Sheet that names a published ruleset or event');
}

async function loadRuleset(
  target: ResolvedTarget,
  { apiUrl = DEFAULT_API_URL, fetch: fetcher = fetch }: CheckBuildsOptions,
): Promise<LoadedRuleset> {
  if (target.kind === 'dir') {
    let files;
    try {
      files = await readWorkspaceFromDisk(target.dir);
    } catch (error) {
      throw new CheckBuildsError(`Cannot read ${target.dir}: ${(error as Error).message}`);
    }
    const { ruleset, diagnostics } = compileRuleset(files);
    if (!ruleset) throw new CheckBuildsError(`${target.dir} has errors:`, diagnostics);
    // What visitors see, so that messages never name hidden groups or rule sources.
    return loadedRuleset(projectPublicRuleset(ruleset), target.dir);
  }

  // The values may come from a Build Sheet, so they must not be able to change the path.
  const segment = (value: string, what: string, pattern: RegExp = SAFE_SLUG): string => {
    if (!pattern.test(value)) throw new CheckBuildsError(`Invalid ${what}: ${value}`);
    return encodeURIComponent(value);
  };
  let path: string;
  let source: string;
  if (target.kind === 'event') {
    path = `events/${segment(target.eventId, 'event ID', /^[A-Za-z0-9_-]+$/)}`;
    source = `event ${target.eventId}`;
  } else {
    path = `rulesets/${segment(target.org, 'organization')}/${segment(target.slug, 'ruleset')}`;
    source = `${target.org}/${target.slug}`;
    if (target.version !== undefined) {
      path += `/versions/${segment(target.version, 'version', /^(?!\.+$)[A-Za-z0-9._+-]+$/)}`;
    }
  }
  const url = `${apiUrl.replace(/\/+$/, '')}/api/public/${path}`;

  let status: number;
  let body: unknown;
  try {
    const response = await fetcher(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    status = response.status;
    body = await response.json().catch(() => undefined);
  } catch (error) {
    throw new CheckBuildsError(`Cannot fetch ${url}: ${(error as Error).message}`);
  }
  if (status !== 200) {
    const message = isRecord(body) && typeof body.message === 'string' ? `: ${body.message}` : '';
    throw new CheckBuildsError(`Cannot fetch ${url} (HTTP ${status})${message}`);
  }
  const projection = isRecord(body) ? body.projection : undefined;
  if (!isRecord(projection) || !isRecord(projection.killers) || !isRecord(projection.pool)) {
    throw new CheckBuildsError(`${url} did not return a ruleset`);
  }
  // A published version is known by its tag, which the manifest's own version need not match.
  const tag = isRecord(body) && typeof body.versionTag === 'string' ? body.versionTag : undefined;
  return loadedRuleset(projection as unknown as AnyRuleset, source, tag);
}

const loadedRuleset = (ruleset: AnyRuleset, source: string, tag?: string): LoadedRuleset => ({
  ruleset,
  info: {
    source,
    slug: ruleset.slug,
    name: localized(ruleset.name),
    version: tag ?? ruleset.version ?? 'unversioned',
    catalogVersion: ruleset.catalogVersion,
  },
});

const localized = (text: AnyRuleset['name']): string =>
  typeof text === 'string' ? text : (text.en ?? Object.values(text)[0] ?? '');

// ---------------------------------------------------------------------------
// Messages and output
// ---------------------------------------------------------------------------

const JA: Record<string, string> = ja;

/** The validator's English is kept as is; it also names unknown slugs, which players need not see. */
function localizeMessage(violation: BuildViolation, locale: string): string {
  const template = JA[violation.i18nKey];
  if (!/^ja\b/i.test(locale) || !template || violation.code === 'unknown_entity') {
    return violation.message;
  }
  const params = { ...violation.i18nParams };
  if ('role' in params) params.role = JA[`crafter.role.${params.role}`] ?? params.role;
  if ('itemType' in params) {
    params.itemType = JA[`explorer.itemType.${params.itemType}`] ?? params.itemType;
  }
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(params[key] ?? ''));
}

function slotLabel({ role, survivorIndex, slotType, slotIndex }: BuildViolation['slotRef']): string {
  const player = role === 'killer' ? 'Killer' : `Survivor ${(survivorIndex ?? 0) + 1}`;
  return `${player} ${slotType}${slotIndex === undefined ? '' : ` ${slotIndex + 1}`}`;
}

export type CheckBuildsFormat = 'text' | 'json' | 'markdown';

/** Titles and IDs come from other people's files: no line breaks or terminal escapes. */
const plain = (value: string): string => value.replace(/[\u0000-\u001f\u007f-\u009f]+/g, ' ');
const md = (value: string): string => plain(value).replace(/[\\`*_[\]<>|#@~]/g, '\\$&');

export function formatCheckBuildsReport(
  report: CheckBuildsReport,
  format: CheckBuildsFormat,
): string {
  if (format === 'json') return `${JSON.stringify(report, null, 2)}\n`;
  const markdown = format === 'markdown';
  const text = markdown ? md : plain;
  const { total, valid, invalid, errors } = report.summary;
  const summary = `${total} builds: ${valid} valid, ${invalid} invalid, ${errors} errors`;
  const lines = markdown ? ['# Build check', '', summary, ''] : [];

  for (const build of report.builds) {
    const name = [build.title, build.externalId && `[${build.externalId}]`]
      .filter(Boolean)
      .join(' ');
    const heading = `${text(build.source)}${name ? ` — ${text(name)}` : ''}`;
    const { ruleset } = build;
    const against = text(`${ruleset.source}, version ${ruleset.version}`);
    if (markdown) {
      lines.push(`## ${build.status === 'valid' ? '✅' : '❌'} ${heading}`, '');
      lines.push(`**${build.status}** against ${against}`, '');
    } else {
      lines.push(`${build.status.toUpperCase().padEnd(7)} ${heading} (${against})`);
    }
    for (const { slot, message } of build.violations) {
      lines.push(`${markdown ? '-' : '  -'} ${slot}: ${text(message)}`);
    }
    if (markdown && build.violations.length > 0) lines.push('');
  }

  const problems = [
    ...report.errors.map(({ source, message }) => `error: ${source}: ${message}`),
    ...report.warnings.map((warning) => `warning: ${warning}`),
  ];
  if (problems.length > 0) {
    if (markdown) lines.push('## Problems', '');
    lines.push(...problems.map((problem) => (markdown ? `- ${md(problem)}` : plain(problem))));
    if (markdown) lines.push('');
  }
  if (!markdown) lines.push(summary);
  return `${lines.join('\n').trimEnd()}\n`;
}
