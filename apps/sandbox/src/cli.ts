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
  exportRulesetText,
  importLegacyBbdJson,
  packBundleZip,
  type PublicationReview,
  reviewPublication,
  SAFE_SLUG,
  type ValidationDiagnostic,
} from '@rbd/core';
import { CATEGORIES, formatCheck, formatPublicationReview, formatRulesetDiff } from './diff-text.js';
import { SandboxError } from './errors.js';
import { runMcpStdioServer } from './mcp.js';
import {
  diagnosticsSummary,
  explainKiller,
  type ExplainedCategory,
  formatDiagnostic,
  type KillerExplanation,
} from './queries.js';
import { SANDBOX_DEFAULT_PORT, startSandboxServer } from './server.js';
import { readWorkspaceFromDisk, SandboxWorkspaceManager, writeWorkspaceToDisk } from './workspace.js';

const HELP = `Usage: rbd <command> [options]

[dir] defaults to $RBD_WORKSPACE, then to the current directory.

Author
  rbd init <dir> [--slug <slug>] [--name <name>]
  rbd import-bbd <bbdJsonFile> --out <dir>

Inspect
  rbd validate [dir] [--json]                    Exits with 1 if there are errors
  rbd explain [dir] --killer <killerSlug> [--entity <slug>]... [--locale <locale>]
  rbd diff <dirA> <dirB> [--locale <locale>] [--json]
  rbd review [<liveDir>] [dir] [--locale <locale>] [--json]
      What publishing <dir> over <liveDir> changes, newly allowed content first. Without <liveDir>,
      reviews a first publication. The live version on the server, hotfix included, is what
      rbd publish compares with.

Share
  rbd export [dir] [--format zip|json|markdown|text] [--out <file>] [--locale <locale>]
      zip is the default and is written to <slug>.zip; other formats go to standard output.
  rbd publish [dir] --url <apiBaseUrl> --org <orgSlug> --ruleset <rulesetSlug>
              --version <versionTag> [--api-key <key>] [--changelog <md>] [--acknowledge <token>]
      The key can also come from $RBD_API_KEY, which keeps it out of your shell history.
      --changelog takes a file or text; by default the workspace changelog for that version is used.
      When content becomes allowed, the server refuses and prints its review with a token: read the
      newly allowed list, then publish again with --acknowledge <token>.

Run
  rbd serve [dir] [--port ${SANDBOX_DEFAULT_PORT}] [--host 127.0.0.1]   Web sandbox, with MCP at /mcp
      Set RBD_ALLOWED_HOSTS to allow non-loopback IPs or external host names.
  rbd mcp [dir]                                  MCP server over stdio
`;

export interface CliIo {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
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
      io.stdout(`${summary.errorCount} errors, ${summary.warningCount} warnings\n`);
    }
    return summary.errorCount > 0 ? 1 : 0;
  },

  explain: async (args, io) => {
    const { values, positionals } = parse(args, ['killer', 'entity*', 'locale'], 1);
    const killerSlug = required(values.killer, '--killer <killerSlug>');
    const manager = await SandboxWorkspaceManager.open(workspaceDir(positionals));
    const explanation = explainKiller(manager.snapshot, {
      killerSlug,
      entitySlugs: values.entity,
      locale: values.locale ?? 'en',
    });
    io.stdout(formatExplanation(explanation));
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
    const { values, positionals } = parse(args, ['format', 'out', 'locale'], 1);
    const { format = 'zip', locale } = values;
    if (!['zip', 'json', 'markdown', 'text'].includes(format)) {
      throw new UsageError(`Unknown format: ${format}`);
    }
    const dir = workspaceDir(positionals);
    const files = await readWorkspaceFromDisk(dir);
    const ruleset = compileFiles(files, dir);
    if (format === 'zip') {
      const out = values.out ?? `${ruleset.slug}.zip`;
      await writeFile(out, packBundleZip(files));
      io.stderr(`Wrote ${out}\n`);
      return 0;
    }
    const text =
      format === 'json'
        ? JSON.stringify(ruleset, null, 2)
        : exportRulesetText(ruleset, {
            format: format === 'markdown' ? 'discord_markdown' : 'plain_text',
            locale,
          });
    const output = text.endsWith('\n') ? text : `${text}\n`;
    if (values.out === undefined) {
      io.stdout(output);
    } else {
      await writeFile(values.out, output);
      io.stderr(`Wrote ${values.out}\n`);
    }
    return 0;
  },

  publish: async (args, io) => {
    const { values, positionals } = parse(
      args,
      ['url', 'org', 'ruleset', 'version', 'api-key', 'changelog', 'acknowledge'],
      1,
    );
    const base = required(values.url, '--url <apiBaseUrl>');
    const org = required(values.org, '--org <orgSlug>');
    const slug = required(values.ruleset, '--ruleset <rulesetSlug>');
    const versionTag = required(values.version, '--version <versionTag>');
    const apiKey = required(values['api-key'] ?? process.env.RBD_API_KEY, '--api-key <key>');
    if (!URL.canParse(base) || !/^https?:$/.test(new URL(base).protocol)) {
      throw new UsageError(`--url must be an http(s) address: ${base}`);
    }

    const dir = workspaceDir(positionals);
    const files = await readWorkspaceFromDisk(dir);
    // The server would reject it anyway, but only after using up the key's publishing slot.
    compileFiles(files, dir);
    const changelog = values.changelog;
    const changelogMd =
      changelog !== undefined && existsSync(changelog) ? await readFile(changelog, 'utf8') : changelog;

    const path = `/api/v1/orgs/${encodeURIComponent(org)}/rulesets/${encodeURIComponent(slug)}/publish`;
    const response = await fetch(base.replace(/\/+$/, '') + path, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        zipBase64: Buffer.from(packBundleZip(files)).toString('base64'),
        versionTag,
        changelogMd,
        acknowledgeNewlyAllowed: values.acknowledge,
      }),
    });
    if (!response.ok) {
      const body = (await response.json().catch(() => ({}))) as {
        error?: string;
        message?: string;
        diagnostics?: ValidationDiagnostic[];
        review?: PublicationReview;
      };
      if (body.error === 'review_acknowledgement_required' && body.review) {
        io.stderr(`${formatPublicationReview(body.review)}\n\n`);
        io.stderr(
          `Nothing was published. ${values.acknowledge ? 'The newly allowed list changed since that token. ' : ''}` +
            `After reviewing the newly allowed list, run the same command with --acknowledge ${body.review.acknowledgement.token}\n`,
        );
        return 1;
      }
      io.stderr(`Publishing failed (${response.status}): ${body.message ?? response.statusText}\n`);
      printDiagnostics(body.diagnostics ?? [], io);
      return 1;
    }
    io.stdout(`Published ${org}/${slug}@${versionTag}\n`);
    return 0;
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

function formatExplanation(explanation: KillerExplanation): string {
  const { name, killerSlug, status, provenance, tier, maps, teamConstraints, comboBans } = explanation;
  const source = (entry: { file: string; reason?: string } | undefined): string =>
    entry ? `${entry.file}${entry.reason ? ` (${entry.reason})` : ''}` : 'unknown';
  const lines = [
    `${name} [${killerSlug}]`,
    `Status: ${status} - ${source(provenance)}`,
    `Tier: ${tier ? `${tier.name ?? tier.slug} [${tier.slug}]` : 'none'}`,
    `Maps: ${maps.restricted ? maps.allowed.map((map) => map.name).join(', ') : 'any'}`,
    `Anti-facecamp permitted: ${explanation.antiFacecampPermitted ? 'yes' : 'no'}`,
    ...Object.entries(explanation.notes).flatMap(([scope, text]) => (text ? [`Notes (${scope}): ${text}`] : [])),
  ];

  const limits = Object.entries(teamConstraints.provenance ?? {}).map(([key, entry]) => {
    const [group, item] = key.split('.');
    const values = {
      max_perk_repetition: teamConstraints.maxPerkRepetition,
      perk_repetition_overrides: teamConstraints.perkRepetitionOverrides,
      item_type_caps: teamConstraints.itemTypeCaps,
      team_perk_tag_caps: teamConstraints.teamPerkTagCaps,
      individual_perk_tag_caps: teamConstraints.individualPerkTagCaps,
    }[group!];
    const value = typeof values === 'object' ? (values as Record<string, number>)[item!] : values;
    return `  ${key}: ${value} - ${source(entry)}`;
  });
  if (limits.length > 0) lines.push('', 'Team constraints', ...limits);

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
