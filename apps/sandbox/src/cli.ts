import { existsSync, realpathSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, type ParseArgsConfig } from 'node:util';
import {
  type BalancingFileMap,
  type CompiledRuleset,
  compileRuleset,
  createStarterWorkspace,
  diffCompiledRulesets,
  exportEffectiveCsv,
  exportEffectiveRules,
  exportRulesetText,
  type ExportTextOptions,
  hasRulesBeyondCsv,
  importLegacyBbdJson,
  packBundleZip,
  reviewPublication,
  SAFE_SLUG,
  type ValidationDiagnostic,
} from '@rbd/core';
import {
  CATEGORIES,
  diagnosticsSummary,
  type ExplainedCategory,
  explainKiller,
  formatCheck,
  formatDiagnostic,
  formatPublicationReview,
  formatRulesetDiff,
  type KillerExplanation,
  SandboxError,
} from '@rbd/mcp';
import {
  type CheckBuildsFormat,
  type CheckBuildsTarget,
  checkBuilds,
  checkBuildsExitCode,
  CheckBuildsError,
  DEFAULT_API_URL,
  formatCheckBuildsReport,
} from './check-builds.js';
import { runMcpStdioServer } from './mcp.js';
import { SANDBOX_DEFAULT_PORT, startSandboxServer } from './server.js';
import { readWorkspaceFromDisk, SandboxWorkspaceManager, writeWorkspaceToDisk } from './workspace.js';

const HELP = `Usage: rbd <command> [options]

[dir] defaults to $RBD_WORKSPACE, then to the current directory.

Author
  rbd init <dir> [--slug <slug>] [--name <name>]
  rbd import-bbd <bbdJsonFile> --out <dir>

Inspect
  rbd validate [dir] [--json]                    Exits with 1 if there are errors
  rbd explain [dir] --killer <killerSlug> [--entity <slug>]... [--locale <locale>] [--json]
      --json lists every entity with its status and the rules that decided it.
  rbd diff <dirA> <dirB> [--locale <locale>] [--json]
  rbd review [<liveDir>] [dir] [--locale <locale>] [--json]
      What publishing <dir> over <liveDir> changes, newly allowed content first. Without <liveDir>,
      reviews a first publication. The live version on the server, hotfix included, is what a
      publication (Web upload or GitHub sync) compares with.

Check
  rbd check-builds <inputs...> <target> [--format text|json|markdown] [--locale <locale>]
                   [--api-url <url>] [--no-fail-on-invalid]
      Inputs are PNG Build Sheets, JSON or YAML build files, or folders of them.
      A JSON or YAML file holds one build or { title?, externalId?, build }, or a list of
      either (also as { builds: [...] }).
      <target> is exactly one of:
        --dir <workspaceDir>          Local rules (--rules is the same)
        --ruleset <org>/<slug>        Published ruleset; --version <tag> pins a version
        --event <eventId>             Temporary event
        --from-sheet                  The latest rules named by each PNG Build Sheet
      --api-url defaults to $RBD_API_URL, then ${DEFAULT_API_URL}.
      Exits with 0 if all builds are valid, 1 if any is invalid (unless --no-fail-on-invalid),
      2 on usage, input or fetch errors.

Share
  rbd export [dir] [--format <format>] [--out <file>] [--locale <locale>] [--author]
      zip (default)    The YAML files, written to <slug>.zip; other formats go to standard output
      markdown, text   A rulebook for players. It leaves out what "visibility" in manifest.yaml
                       hides, such as groups; --author includes everything
      effective-json   What is allowed for each playable killer, and the limits, as slugs
      effective-csv    The same as a table: one row per entry, one column per killer
      json             The complete compiled ruleset with the origin of every rule (large)

Publish
  The CLI does not publish. Upload the exported zip on the Organizer page, or link a GitHub
  repository there (Organizer → GitHub) so that pushes or releases sync through a read-only
  GitHub App. Publications that newly allow content always wait for a person's approval.

Run
  rbd serve [dir] [--port ${SANDBOX_DEFAULT_PORT}] [--host 127.0.0.1]   Review-only web Studio, with MCP editing at /mcp
      Set RBD_ALLOWED_HOSTS to allow non-loopback IPs or external host names.
  rbd mcp [dir]                                  MCP server over stdio
`;

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  /** Replaces the network in tests. */
  fetch?: typeof fetch;
}

const processIo: CliIo = {
  stdout: (text) => void process.stdout.write(text),
  stderr: (text) => void process.stderr.write(text),
};

class UsageError extends Error {}

/** Runs one command and returns its exit code. Never exits the process itself. */
export async function runCli(argv: string[], io: CliIo = processIo): Promise<number> {
  const [command, ...args] = argv;
  if (command === undefined || command === 'help' || args.includes('--help') || /^(?:--help|-h)$/.test(command)) {
    (command === undefined ? io.stderr : io.stdout)(HELP);
    return command === undefined ? 2 : 0;
  }
  try {
    if (!Object.hasOwn(COMMANDS, command)) throw new UsageError(`Unknown command: ${command}`);
    return await COMMANDS[command]!(args, io);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (error instanceof UsageError) {
      io.stderr(`${message}\nRun "rbd --help" to see all commands.\n`);
      return 2;
    }
    io.stderr(`${message}\n`);
    const { diagnostics } = error instanceof SandboxError ? error.details : {};
    if (diagnostics) printDiagnostics(diagnostics as ValidationDiagnostic[], io);
    return 1;
  }
}

const rulebook =
  (format: ExportTextOptions['format']) =>
  (ruleset: CompiledRuleset, options: ExportTextOptions): string =>
    exportRulesetText(ruleset, { ...options, format });

/** The formats of `rbd export` that can go to standard output. */
const TEXT_EXPORTS: Record<string, (ruleset: CompiledRuleset, options: ExportTextOptions) => string> = {
  json: (ruleset) => JSON.stringify(ruleset, null, 2),
  markdown: rulebook('discord_markdown'),
  text: rulebook('plain_text'),
  'effective-json': (ruleset) => JSON.stringify(exportEffectiveRules(ruleset), null, 2),
  'effective-csv': (ruleset, { locale }) => exportEffectiveCsv(ruleset, { locale }),
};

type Command = (args: string[], io: CliIo) => Promise<number>;

const COMMANDS: Record<string, Command> = {
  init: async (args, io) => {
    const { values, positionals } = parse(args, ['slug', 'name'], 1);
    const dir = required(positionals[0], '<dir>');
    const folder = basename(resolve(dir));
    const slug = values.slug ?? (SAFE_SLUG.test(folder) ? folder : undefined);
    await writeNewWorkspace(dir, createStarterWorkspace({ slug, name: values.name }));
    io.stdout(`Created a ruleset in ${dir}\nNext: rbd serve ${dir}\n`);
    return 0;
  },

  'import-bbd': async (args, io) => {
    const { values, positionals } = parse(args, ['out'], 1);
    const source = required(positionals[0], '<bbdJsonFile>');
    const out = required(values.out, '--out <dir>');
    let preset: unknown;
    try {
      preset = JSON.parse(await readFile(source, 'utf8'));
    } catch (error) {
      throw new Error(`Cannot read ${source}: ${(error as Error).message}`);
    }
    const { files, warnings } = importLegacyBbdJson(preset);
    await writeNewWorkspace(out, files);
    for (const warning of warnings) io.stderr(`warning: ${warning}\n`);
    io.stdout(`Imported ${Object.keys(files).length} files into ${out}\n`);
    return 0;
  },

  validate: async (args, io) => {
    const { values, positionals } = parse(args, ['json!'], 1);
    const result = compileRuleset(await readWorkspaceFromDisk(workspaceDir(positionals)));
    const summary = diagnosticsSummary(result);
    if (values.json) {
      io.stdout(`${JSON.stringify(summary, null, 2)}\n`);
    } else {
      for (const diagnostic of result.diagnostics) io.stdout(`${formatDiagnostic(diagnostic)}\n`);
      io.stdout(`${summary.errorCount} errors, ${summary.warningCount} warnings${summary.infoCount > 0 ? `, ${summary.infoCount} info` : ''}\n`);
    }
    return summary.errorCount > 0 ? 1 : 0;
  },

  explain: async (args, io) => {
    const { values, positionals } = parse(args, ['killer', 'entity*', 'locale', 'json!'], 1);
    const killerSlug = required(values.killer, '--killer <killerSlug>');
    const manager = await SandboxWorkspaceManager.open(workspaceDir(positionals));
    const explanation = explainKiller(
      manager.snapshot,
      { killerSlug, entitySlugs: values.entity, locale: values.locale ?? 'en' },
      // One shape for scripts, whichever options are given.
      values.json ? 'entities' : 'groups',
    );
    io.stdout(values.json ? `${JSON.stringify(explanation, null, 2)}\n` : formatExplanation(explanation));
    return explanation.unmatchedEntities.length > 0 ? 1 : 0;
  },

  diff: async (args, io) => {
    const { values, positionals } = parse(args, ['locale', 'json!'], 2);
    const before = await compileDir(required(positionals[0], '<dirA>'));
    const after = await compileDir(required(positionals[1], '<dirB>'));
    const diff = diffCompiledRulesets(before, after);
    io.stdout(`${values.json ? JSON.stringify(diff, null, 2) : formatRulesetDiff(diff, values.locale)}\n`);
    return 0;
  },

  review: async (args, io) => {
    const { values, positionals } = parse(args, ['locale', 'json!'], 2);
    const [liveDir, nextDir] = positionals.length > 1 ? positionals : [undefined, positionals[0]];
    const dir = workspaceDir(nextDir === undefined ? [] : [nextDir]);
    const files = await readWorkspaceFromDisk(dir);
    const { ruleset, diagnostics } = compileRuleset(files);
    if (!ruleset) throw new SandboxError(409, 'invalid_ruleset', `${dir} has errors:`, { diagnostics });
    const live = liveDir === undefined ? null : await compileDir(liveDir);
    const review = reviewPublication(live, ruleset, { diagnostics });
    io.stdout(`${values.json ? JSON.stringify(review, null, 2) : formatPublicationReview(review, values.locale)}\n`);
    return 0;
  },

  export: async (args, io) => {
    const { values, positionals } = parse(args, ['format', 'out', 'locale', 'author!'], 1);
    const { format = 'zip', locale } = values;
    if (!['zip', ...Object.keys(TEXT_EXPORTS)].includes(format)) throw new UsageError(`Unknown format: ${format}`);
    const isRulebook = format === 'markdown' || format === 'text';
    if (values.author && !isRulebook) throw new UsageError('--author only applies to the formats markdown and text');
    const dir = workspaceDir(positionals);
    const files = await readWorkspaceFromDisk(dir);
    const ruleset = compileFiles(files, dir);
    if (format === 'zip') {
      const out = values.out ?? `${ruleset.slug}.zip`;
      await writeFile(out, packBundleZip(files));
      io.stderr(`Wrote ${out}\n`);
      return 0;
    }
    const text = TEXT_EXPORTS[format]!(ruleset, { locale, audience: values.author ? 'author' : 'public' });
    const { showGeneralRules, showGroups, showKillerOverrides } = ruleset.visibility;
    if (isRulebook && !(showGeneralRules && showGroups && showKillerOverrides)) {
      io.stderr(
        values.author
          ? 'Note: this rulebook includes rules that "visibility" in manifest.yaml hides from players.\n'
          : 'Note: "visibility" in manifest.yaml hides some rules, so they are left out. Use --author to include them.\n',
      );
    }
    if (format === 'effective-csv' && hasRulesBeyondCsv(ruleset)) {
      io.stderr('Note: the table has no room for banned combinations and required equipment. Use effective-json for them.\n');
    }
    const output = text.endsWith('\n') ? text : `${text}\n`;
    if (values.out === undefined) {
      io.stdout(output);
    } else {
      await writeFile(values.out, output);
      io.stderr(`Wrote ${values.out}\n`);
    }
    return 0;
  },

  'check-builds': async (args, io) => {
    const { values, positionals } = parse(
      args,
      [
        'dir',
        'rules',
        'ruleset',
        'version',
        'event',
        'from-sheet!',
        'api-url',
        'format',
        'locale',
        'fail-on-invalid!',
        'no-fail-on-invalid!',
      ],
      Infinity,
    );
    if (positionals.length === 0) throw new UsageError('Missing <inputs...>');
    const format = values.format ?? 'text';
    if (!['text', 'json', 'markdown'].includes(format)) {
      throw new UsageError(`Unknown format: ${format}`);
    }
    const target = checkBuildsTarget(values);
    if (values['fail-on-invalid'] && values['no-fail-on-invalid']) {
      throw new UsageError('Use either --fail-on-invalid or --no-fail-on-invalid');
    }
    try {
      const report = await checkBuilds({
        inputs: positionals,
        target,
        apiUrl: values['api-url'] ?? (process.env.RBD_API_URL || DEFAULT_API_URL),
        locale: values.locale,
        fetch: io.fetch,
      });
      io.stdout(formatCheckBuildsReport(report, format as CheckBuildsFormat));
      return checkBuildsExitCode(report, !values['no-fail-on-invalid']);
    } catch (error) {
      io.stderr(`${(error as Error).message}\n`);
      if (error instanceof CheckBuildsError && error.diagnostics) {
        printDiagnostics(error.diagnostics, io);
      }
      return 2;
    }
  },

  publish: async (_args, io) => {
    io.stderr(
      'rbd publish was removed together with machine API keys.\n' +
        'Publish by uploading `rbd export` output on the Organizer page, or link a GitHub repository\n' +
        'there (Organizer → GitHub) to sync pushes or releases through the read-only GitHub App.\n',
    );
    return 2;
  },

  mcp: async (args, io) => {
    const { positionals } = parse(args, [], 1);
    const manager = await SandboxWorkspaceManager.open(workspaceDir(positionals));
    io.stderr(`[rbd] MCP server ready for ${manager.snapshot.dirPath}\n`);
    await runMcpStdioServer(manager);
    return 0;
  },

  serve: async (args, io) => {
    const { values, positionals } = parse(args, ['port', 'host'], 1);
    const port = Number(values.port ?? (process.env.PORT || SANDBOX_DEFAULT_PORT));
    if (!Number.isInteger(port) || port < 0 || port > 65535) {
      throw new UsageError(`Invalid port: ${values.port ?? process.env.PORT}`);
    }
    const manager = await SandboxWorkspaceManager.open(workspaceDir(positionals));
    const server = await startSandboxServer(manager, { port, host: values.host });
    const { errorCount, warningCount } = diagnosticsSummary(manager.snapshot.compileResult);
    io.stdout(
      `Sandbox: ${server.url}\nMCP:     ${server.url}/mcp\nFiles:   ${manager.snapshot.dirPath} (${errorCount} errors, ${warningCount} warnings)\n`,
    );
    await new Promise<void>((stop) => {
      process.once('SIGINT', () => stop());
      process.once('SIGTERM', () => stop());
    });
    await server.close();
    return 0;
  },
};

// ---------------------------------------------------------------------------
// Arguments
// ---------------------------------------------------------------------------

/** `name` takes a value, `name!` is a flag, `name*` can be repeated. */
type OptionSpec = `${string}!` | `${string}*` | (string & {});
type Parsed<Spec extends string> = {
  [S in Spec as S extends `${infer Name}!` | `${infer Name}*` ? Name : S]?: S extends `${string}!`
    ? boolean
    : S extends `${string}*`
      ? string[]
      : string;
};

function parse<const Spec extends OptionSpec>(
  args: string[],
  specs: Spec[],
  maxPositionals: number,
): { values: Parsed<Spec>; positionals: string[] } {
  const options: NonNullable<ParseArgsConfig['options']> = {};
  for (const spec of specs) {
    options[spec.replace(/[!*]$/, '')] = {
      type: spec.endsWith('!') ? 'boolean' : 'string',
      multiple: spec.endsWith('*'),
    };
  }
  try {
    const { values, positionals } = parseArgs({ args, options, allowPositionals: true });
    if (positionals.length > maxPositionals) {
      throw new UsageError(`Unexpected argument: ${positionals[maxPositionals]}`);
    }
    return { values: values as Parsed<Spec>, positionals };
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
}

/** Exactly one way of naming the rules, so that a build is never checked against a guess. */
function checkBuildsTarget(values: {
  dir?: string;
  rules?: string;
  ruleset?: string;
  version?: string;
  event?: string;
  'from-sheet'?: boolean;
  'api-url'?: string;
}): CheckBuildsTarget {
  const { dir, rules, ruleset, version, event } = values;
  const given = [dir, rules, ruleset, event, values['from-sheet']].filter((v) => v !== undefined);
  if (given.length !== 1) {
    throw new UsageError(
      `${given.length === 0 ? 'No target ruleset.' : 'Too many targets.'} Give exactly one of --dir, --ruleset, --event or --from-sheet`,
    );
  }
  if (version !== undefined && ruleset === undefined) {
    throw new UsageError('--version only applies to --ruleset');
  }
  const local = dir ?? rules;
  if (local !== undefined) {
    if (values['api-url'] !== undefined) throw new UsageError('--api-url does not apply to --dir');
    return { kind: 'dir', dir: local };
  }
  if (ruleset !== undefined) {
    const [org, slug, ...rest] = ruleset.split('/');
    if (!org || !slug || rest.length > 0) throw new UsageError('--ruleset takes <org>/<slug>');
    return { kind: 'ruleset', org, slug, ...(version !== undefined && { version }) };
  }
  if (event !== undefined) return { kind: 'event', eventId: event };
  return { kind: 'from-sheet' };
}

function required(value: string | undefined, name: string): string {
  if (!value) throw new UsageError(`Missing ${name}`);
  return value;
}

const workspaceDir = ([dir]: string[]): string => dir ?? (process.env.RBD_WORKSPACE || '.');

// ---------------------------------------------------------------------------
// Files and output
// ---------------------------------------------------------------------------

/** Refuses to mix generated files into an existing ruleset. */
async function writeNewWorkspace(dir: string, files: BalancingFileMap): Promise<void> {
  if (existsSync(dir)) {
    const existing = Object.keys(await readWorkspaceFromDisk(dir)).find(
      (path) => path.endsWith('.yaml') || Object.hasOwn(files, path),
    );
    if (existing) throw new Error(`${dir} already contains ${existing}; choose an empty folder`);
  }
  await writeWorkspaceToDisk(dir, files);
}

function compileFiles(files: BalancingFileMap, dir: string): CompiledRuleset {
  const { ruleset, diagnostics } = compileRuleset(files);
  if (ruleset) return ruleset;
  throw new SandboxError(409, 'invalid_ruleset', `${dir} has errors:`, { diagnostics });
}

const compileDir = async (dir: string): Promise<CompiledRuleset> =>
  compileFiles(await readWorkspaceFromDisk(dir), dir);

function printDiagnostics(diagnostics: ValidationDiagnostic[], io: CliIo): void {
  for (const diagnostic of diagnostics) io.stderr(`${formatDiagnostic(diagnostic)}\n`);
}

function formatMaps({ restricted, list, allowed, banned }: KillerExplanation['maps']): string {
  const names = (maps: { name: string }[]) => maps.map((map) => map.name).join(', ');
  if (!restricted) return 'any';
  return list?.kind === 'blacklist' ? `any except ${names(banned) || 'none'}` : names(allowed) || 'none';
}

function formatExplanation(explanation: KillerExplanation): string {
  const { name, killerSlug, status, provenance, groups, maps, teamConstraints, comboBans } = explanation;
  const source = (entry: { file: string; reason?: string } | undefined): string =>
    entry ? `${entry.file}${entry.reason ? ` (${entry.reason})` : ''}` : 'unknown';
  const lines = [
    `${name} [${killerSlug}]`,
    `Status: ${status} - ${source(provenance)}`,
    `Groups: ${groups.map((group) => `${group.name ?? group.slug} [${group.slug}]`).join(', ') || 'none'}`,
    `Maps: ${formatMaps(maps)}`,
    `Anti-facecamp permitted: ${explanation.antiFacecampPermitted ? 'yes' : 'no'}`,
    ...[
      ['general', explanation.notes.general],
      ...groups.map((group) => [group.slug, group.notes]),
      ['killer', explanation.notes.killer],
    ].flatMap(([scope, text]) => (text ? [`Notes (${scope}): ${text}`] : [])),
  ];

  const limits = Object.entries(teamConstraints.provenance ?? {}).map(([key, entry]) => {
    const [group, item] = key.split('.');
    const values = {
      max_survivors: teamConstraints.maxSurvivors,
      max_perks_per_survivor: teamConstraints.maxPerksPerSurvivor,
      max_total_perks: teamConstraints.maxTotalPerks,
      max_perk_repetition: teamConstraints.maxPerkRepetition,
      perk_repetition_overrides: teamConstraints.perkRepetitionOverrides,
      item_type_caps: teamConstraints.itemTypeCaps,
    }[group!];
    const value = typeof values === 'object' ? (values as Record<string, number>)[item!] : values;
    return `  ${key}: ${value} - ${source(entry)}`;
  });
  if (limits.length > 0) lines.push('', 'Team constraints', ...limits);

  const killerConstraints = explanation.killerConstraints;
  const killerLimits = Object.entries(killerConstraints?.provenance ?? {}).map(([key, entry]) => {
    const value = key === 'killer.max_perks' ? killerConstraints.maxPerks : killerConstraints.maxPowerAddons;
    return `  ${key}: ${value} - ${source(entry)}`;
  });
  if (killerLimits.length > 0) lines.push('', 'Killer constraints', ...killerLimits);

  const reqLines = Object.entries(explanation.requirements ?? {}).flatMap(([cat, list]) =>
    list.map(
      (req) =>
        `  ${CATEGORIES[cat as keyof typeof CATEGORIES].label}: ${req.names.join(' / ')}${req.count > 1 || cat.startsWith('survivor_') ? ` x${req.count}` : ''} - ${source(req.provenance)}`,
    ),
  );
  if (reqLines.length > 0) lines.push('', 'Requirements', ...reqLines);

  const combos = Object.entries({
    Survivor: comboBans.survivor,
    'Survivor team': comboBans.survivorTeam,
    Killer: comboBans.killer,
  }).flatMap(([label, rules]) =>
    rules.map((rule) => `  ${label}: ${rule.names.join(' + ')} - ${source(rule.provenance)}`),
  );
  if (combos.length > 0) lines.push('', 'Combo bans', ...combos);

  for (const [key, rules] of Object.entries(explanation.rules) as [keyof typeof CATEGORIES, ExplainedCategory][]) {
    const { allowed, banned, outOfPool } = rules.counts;
    lines.push('', `${CATEGORIES[key].label} (${allowed} allowed, ${banned} banned, ${outOfPool} out of pool)`);
    for (const { status, slugs, ...entry } of rules.groups ?? []) {
      lines.push(`  ${status} - ${source(entry)}: ${slugs.join(', ')}`);
    }
    for (const entity of rules.entities ?? []) {
      lines.push(`  ${entity.status} - ${entity.name} [${entity.slug}] - ${source(entity.provenance)}`);
      // Every restriction that applies, including those an exception lifts.
      for (const check of entity.provenance?.checks ?? []) lines.push(`      ${formatCheck(check)}`);
    }
  }
  for (const { slug, message, suggestions } of explanation.unmatchedEntities) {
    lines.push('', `${slug}: ${message}${suggestions[0] ? `. Did you mean ${suggestions[0]}?` : ''}`);
  }
  return `${lines.join('\n')}\n`;
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/** False when imported, for example by a test. The `rbd` command is a symlink, hence `realpath`. */
function isEntryPoint(): boolean {
  const script = process.argv[1];
  return script !== undefined && existsSync(script) && realpathSync(script) === fileURLToPath(import.meta.url);
}

if (isEntryPoint()) process.exitCode = await runCli(process.argv.slice(2));
