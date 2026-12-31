import { type GameCatalog, getCatalog } from '@rbd/catalog';
import { lockCatalog } from './catalog-lock.js';
import { Compiler } from './compiler.js';
import { applyGlobalRulings, normalProvenance } from './hotfix.js';
import type { ParsedWorkspace } from './parser.js';
import { GENERAL_PATH, groupPath, POOL_PATH } from './paths.js';
import type { ResolvedPool } from './pool.js';
import { type AuthoredScope, COMBO_KINDS, type ComboKind, SHARED_BLOCK_PATHS, SHARED_COMBO_PATHS } from './scope.js';
import { type YamlPath, YamlSource } from './source.js';
import {
  type CompiledRuleset,
  type EffectiveRules,
  type EffectiveScope,
  POOL_CATEGORIES,
  type PoolCategory,
  RULE_CATEGORIES,
  type RuleProvenance,
  type ScopeRules,
} from './types.js';
import { comboKey, lookup } from './util.js';

/*
 * What a combination of groups amounts to, whether or not a killer has it.
 *
 * The combination is judged as a killer that belongs to exactly these groups and has no file of its
 * own, by the same code that compiles real killers. Exceptions for one of the groups therefore
 * apply; exceptions that name a killer never do, because this killer has no name.
 */

/** The rules of a virtual killer. Its power add-ons are those of every killer, so ignore them. */
export interface GroupStackScope extends EffectiveScope {
  maps: EffectiveRules;
}

/**
 * The rules of `general.yaml` plus the given groups. No groups is the General rules alone. The order
 * of `groupSlugs` never matters, and sets that `exclusive` rules out are composed all the same: see
 * {@link exclusiveGroupConflicts}.
 */
export function composeGroupStack(
  ruleset: CompiledRuleset,
  groupSlugs: readonly string[],
  catalog: GameCatalog = getCatalog(),
): GroupStackScope {
  const wanted = new Set(groupSlugs);
  const declared = ruleset.groups.map(({ slug }) => slug).filter((slug) => wanted.has(slug));
  if (declared.length < wanted.size) {
    const unknown = [...wanted].filter((slug) => !declared.includes(slug));
    throw new Error(`Unknown group: ${unknown.join(', ')}`);
  }
  let cached = composers.get(ruleset);
  if (cached?.catalog !== catalog) {
    cached = { catalog, ...createComposer(ruleset, catalog) };
    composers.set(ruleset, cached);
  }
  return applyGlobalRulings(cached.compiler.groupStack(cached.general, declared), ruleset, catalog);
}

/** For every exclusive set of which more than one group is given, the groups that conflict. */
export function exclusiveGroupConflicts(
  { exclusiveGroups = [] }: Pick<CompiledRuleset, 'exclusiveGroups'>,
  groupSlugs: readonly string[],
): string[][] {
  const wanted = new Set(groupSlugs);
  return exclusiveGroups.map((set) => set.filter((slug) => wanted.has(slug))).filter((clash) => clash.length > 1);
}

interface Composer {
  compiler: Compiler;
  general: AuthoredScope;
}

const composers = new WeakMap<CompiledRuleset, Composer & { catalog: GameCatalog }>();

function createComposer(ruleset: CompiledRuleset, catalog: GameCatalog): Composer {
  const comments = recordedComments(ruleset);
  const general = authoredScope('general', GENERAL_PATH, ruleset.general, comments);
  const workspace: ParsedWorkspace = {
    catalog: lockCatalog(catalog, ruleset.catalogVersion) ?? catalog,
    general,
    groups: new Map(
      ruleset.groups.map((group) => [
        group.slug,
        { ...authoredScope('group', groupPath(group.slug), group, comments), group: group.slug },
      ]),
    ),
    killers: new Map(),
    changelog: [],
    resolvedPool: resolvedPool(ruleset),
  };
  return { compiler: new Compiler(workspace.catalog, workspace, ruleset.hotfix), general };
}

/** Rebuilds a parsed `general.yaml` or group file from the compiled ruleset. */
function authoredScope(
  layer: 'general' | 'group',
  file: string,
  compiled: ScopeRules,
  comments: ReadonlyMap<string, string>,
): AuthoredScope {
  // Rulesets compiled before equipment requirements existed have none recorded.
  const rules: ScopeRules = {
    ...compiled,
    rules: Object.fromEntries(Object.entries(compiled.rules).map(([category, block]) => [category, { ...block, require: block.require ?? [] }])),
  };
  const own = new Map(comments);
  // Compiled combination bans carry no path, so find the entry each comment belongs to.
  for (const kind of COMBO_KINDS) {
    rules[kind].forEach((combo, index) => {
      const comment = comments.get(comboCommentKey(file, kind, combo.perks));
      if (comment !== undefined) own.set(commentKey(file, [...SHARED_COMBO_PATHS[kind], index]), comment);
    });
  }
  for (const category of RULE_CATEGORIES) {
    rules.rules[category]?.require.forEach((req, index) => {
      const comment = comments.get(requireCommentKey(file, category, req.slugs));
      if (comment !== undefined) {
        own.set(commentKey(file, [...SHARED_BLOCK_PATHS[category], 'require', index]), comment);
      }
    });
  }
  return {
    layer,
    file,
    source: new RecordedSource(file, own),
    rules,
    blockPaths: Object.fromEntries(
      RULE_CATEGORIES.filter((category) => rules.rules[category]).map((category) => [category, SHARED_BLOCK_PATHS[category]]),
    ),
    comboPaths: SHARED_COMBO_PATHS,
    killerConstraintPaths: {
      maxPerks: ['killer', 'max_perks'],
      maxPowerAddons: ['killer', 'max_power_addons'],
    },
  };
}

const commentKey = (file: string, path: YamlPath): string => `${file}#${path.join('.')}`;
const comboCommentKey = (file: string, kind: ComboKind, perks: readonly string[]): string => `${file}#${kind}#${comboKey(perks)}`;
const requireCommentKey = (file: string, category: string, slugs: readonly string[]): string =>
  `${file}#require:${category}#${comboKey(slugs)}`;

/** Answers with the comments that the compiled ruleset quotes; the file itself is not at hand. */
class RecordedSource extends YamlSource {
  constructor(
    file: string,
    private readonly comments: ReadonlyMap<string, string>,
  ) {
    super(file, '');
  }

  override commentAt(path: YamlPath): string | undefined {
    return this.comments.get(commentKey(this.file, path));
  }
}

/** The reasons recorded in the provenance of every matchup, by the rule they belong to. */
function recordedComments(ruleset: CompiledRuleset): Map<string, string> {
  const comments = new Map<string, string>();
  const record = (key: string, reason: string | undefined) => {
    if (reason !== undefined && !comments.has(key)) comments.set(key, reason);
  };
  const scopesByFile = new Map<string, ScopeRules>([
    [GENERAL_PATH, ruleset.general],
    ...ruleset.groups.map((group): [string, ScopeRules] => [groupPath(group.slug), group]),
  ]);
  for (const scope of [ruleset.baseline, ...Object.values(ruleset.killers)]) {
    for (const category of RULE_CATEGORIES) {
      for (const { checks = [] } of Object.values(scope.rules[category].provenance ?? {}).map((entry) => normalProvenance(entry)!)) {
        for (const check of checks) {
          if (check.path) record(commentKey(check.file, check.path), check.reason);
          if (check.exception) record(commentKey(check.file, check.exception.path), check.exception.reason);
        }
      }
    }
    for (const kind of COMBO_KINDS) {
      for (const { perks, provenance } of scope[kind]) {
        if (provenance) record(comboCommentKey(provenance.file, kind, perks), provenance.reason);
      }
    }
    for (const category of RULE_CATEGORIES) {
      for (const { slugs, provenance } of scope.requirements?.[category] ?? []) {
        if (provenance) record(requireCommentKey(provenance.file, category, slugs), provenance.reason);
      }
    }
    for (const [key, { file, reason }] of Object.entries(scope.teamConstraints.provenance ?? {})) {
      // A perk limit may come from the `max_perk_repetition` of its file: then it quotes that key's comment.
      const [group, perk] = key.split('.');
      const limits = scopesByFile.get(file)?.teamConstraints;
      if (group === 'perk_repetition_overrides' && lookup(limits?.perkRepetitionOverrides, perk!) === undefined) continue;
      record(commentKey(file, ['team_constraints', ...key.split('.')]), reason);
    }
    for (const [key, { file, reason }] of Object.entries(scope.killerConstraints?.provenance ?? {})) {
      record(commentKey(file, key.split('.')), reason);
    }
  }
  return comments;
}

function resolvedPool(ruleset: CompiledRuleset): ResolvedPool {
  const { rules } = ruleset.baseline;
  const killers = Object.values(ruleset.killers);
  const sources: Record<PoolCategory, (slug: string) => RuleProvenance | undefined> = {
    killers: (slug) => lookup(ruleset.killers, slug)?.provenance,
    perks: (slug) => lookup(rules.survivor_perks.provenance, slug) ?? lookup(rules.killer_perks.provenance, slug),
    items: (slug) => lookup(rules.survivor_items.provenance, slug),
    addons: (slug) => lookup(rules.survivor_item_addons.provenance, slug) ?? lookup(rules.killer_power_addons.provenance, slug),
    offerings: (slug) => lookup(rules.survivor_offerings.provenance, slug) ?? lookup(rules.killer_offerings.provenance, slug),
    maps: (slug) => lookup(killers[0]?.maps.provenance, slug),
  };
  const unexplained: RuleProvenance = { status: 'out_of_pool', layer: 'pool', file: POOL_PATH };
  return {
    compiled: ruleset.pool,
    removed: Object.fromEntries(
      POOL_CATEGORIES.map((category) => [
        category,
        new Map(ruleset.pool.outOfPool[category].map((slug) => [slug, normalProvenance(sources[category](slug)) ?? unexplained])),
      ]),
    ) as ResolvedPool['removed'],
  };
}
