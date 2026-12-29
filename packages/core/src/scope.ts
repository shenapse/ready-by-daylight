import type {
  ComboDoc,
  GeneralDoc,
  KillerDoc,
  KillerRulesDoc,
  RequireEntryDoc,
  RuleBlockDoc,
  SurvivorRulesDoc,
  TeamConstraintsDoc,
  GroupDoc,
} from './schema.js';
import type { YamlPath, YamlSource } from './source.js';
import type {
  ComboBan,
  KillerConstraintValues,
  PerkRepetitionException,
  RequiredEntry,
  RuleBlock,
  RuleCategory,
  ScopeRules,
  TeamConstraintValues,
} from './types.js';

/** A successfully parsed YAML file. */
export interface SourceDoc<T> {
  file: string;
  data: T;
  source: YamlSource;
}

export const COMBO_KINDS = ['survivorCombos', 'survivorTeamCombos', 'killerCombos'] as const;
export type ComboKind = (typeof COMBO_KINDS)[number];

/** Whose perks a kind of combination is made of. */
export const COMBO_CATEGORIES = {
  survivorCombos: 'survivor_perks',
  survivorTeamCombos: 'survivor_perks',
  killerCombos: 'killer_perks',
} as const satisfies Record<ComboKind, RuleCategory>;

/** The balance rules of one file, with enough context to trace each rule back to its source. */
export interface AuthoredScope {
  layer: 'general' | 'group' | 'killer';
  /** The group a group file belongs to. */
  group?: string;
  file: string;
  source: YamlSource;
  rules: ScopeRules;
  blockPaths: Partial<Record<RuleCategory, YamlPath>>;
  comboPaths: Record<ComboKind, YamlPath>;
  killerConstraintPaths: { maxPerks: YamlPath; maxPowerAddons: YamlPath };
}

/** Where the rule blocks are in `general.yaml` and in group files. */
export const SHARED_BLOCK_PATHS: Record<RuleCategory, YamlPath> = {
  survivor_perks: ['survivor', 'perks'],
  survivor_items: ['survivor', 'items'],
  survivor_item_addons: ['survivor', 'item_addons'],
  survivor_offerings: ['survivor', 'offerings'],
  killer_perks: ['killer', 'perks'],
  killer_power_addons: ['killer', 'power_addons'],
  killer_offerings: ['killer', 'offerings'],
};

/** The positions that the slugs of a whitelist have in the file, where rarities may stand between them. */
export function listedSlugPositions({ whitelist, whitelistRarities = [] }: RuleBlock): number[] {
  const taken = new Set(whitelistRarities.map(({ index }) => index));
  return Array.from({ length: whitelist.length + taken.size }, (_, index) => index).filter((index) => !taken.has(index));
}

export const SHARED_COMBO_PATHS: Record<ComboKind, YamlPath> = {
  survivorCombos: ['survivor', 'combo_perks_ban'],
  survivorTeamCombos: ['survivor', 'team_combo_perks_ban'],
  killerCombos: ['killer', 'combo_perks_ban'],
};

function toRequired(doc: RequireEntryDoc): RequiredEntry {
  if (typeof doc === 'string') return { slugs: [doc], count: 1, except: [] };
  if ('slug' in doc) return { slugs: [doc.slug], count: doc.count ?? 1, except: doc.except ?? [] };
  return { slugs: doc.any_of, count: doc.count ?? 1, except: doc.except ?? [] };
}

function toBlock(doc: RuleBlockDoc): RuleBlock {
  const rarities = (doc.whitelist ?? []).flatMap((entry, index) =>
    typeof entry === 'string' ? [] : [{ rarity: entry.rarity, ...(entry.item_type !== undefined && { itemType: entry.item_type }), index }],
  );
  return {
    list: doc.whitelist ? 'whitelist' : doc.blacklist ? 'blacklist' : undefined,
    blacklist: (doc.blacklist ?? []).map((entry) =>
      typeof entry === 'string' ? { slug: entry, except: [] } : { slug: entry.slug, except: entry.except ?? [] },
    ),
    whitelist: (doc.whitelist ?? []).filter((entry) => typeof entry === 'string'),
    ...(rarities.length > 0 && { whitelistRarities: rarities }),
    whitelistExceptions: doc.except ?? [],
    banRarities: (doc.ban_rarities ?? []).map((ban) =>
      typeof ban === 'string' ? { rarity: ban, except: [] } : { rarity: ban.rarity, except: ban.except ?? [] },
    ),
    require: (doc.require ?? []).map(toRequired),
  };
}

const toCombos = (docs: ComboDoc[] | undefined): ComboBan[] =>
  (docs ?? []).map((doc) =>
    Array.isArray(doc) ? { perks: doc, except: [] } : { perks: doc.perks, except: doc.except ?? [] },
  );

const UNRESTRICTED_REPETITION = 4;

function toConstraints(doc: TeamConstraintsDoc): TeamConstraintValues {
  const perkRepetitionOverrides: Record<string, number> = {};
  const perkRepetitionExceptions: PerkRepetitionException[] = [];
  for (const [slug, raw] of Object.entries(doc.perk_repetition_overrides ?? {})) {
    if (typeof raw === 'number') {
      perkRepetitionOverrides[slug] = raw;
      continue;
    }
    if (raw.limit !== undefined) perkRepetitionOverrides[slug] = raw.limit;
    for (const entry of raw.except ?? []) {
      perkRepetitionExceptions.push({
        slug,
        limit: entry.limit ?? UNRESTRICTED_REPETITION,
        ...(entry.killer !== undefined && { killer: entry.killer }),
        ...(entry.group !== undefined && { group: entry.group }),
      });
    }
  }
  return {
    ...(doc.max_survivors !== undefined && { maxSurvivors: doc.max_survivors }),
    ...(doc.max_perks_per_survivor !== undefined && { maxPerksPerSurvivor: doc.max_perks_per_survivor }),
    ...(doc.max_total_perks !== undefined && { maxTotalPerks: doc.max_total_perks }),
    ...(doc.max_perk_repetition !== undefined && { maxPerkRepetition: doc.max_perk_repetition }),
    perkRepetitionOverrides,
    ...(perkRepetitionExceptions.length > 0 && { perkRepetitionExceptions }),
    itemTypeCaps: doc.item_type_caps ?? {},
  };
}

interface LocatedBlock {
  doc: RuleBlockDoc | undefined;
  path: YamlPath;
}

function buildScope(
  layer: AuthoredScope['layer'],
  { file, source }: SourceDoc<unknown>,
  shared: Pick<GroupDoc, 'notes' | 'team_constraints'>,
  survivor: SurvivorRulesDoc,
  killer: {
    perks: LocatedBlock;
    powerAddons: LocatedBlock;
    offerings: LocatedBlock;
    combos: ComboDoc[] | undefined;
    combosPath: YamlPath;
    maxPerks?: number;
    maxPerksPath: YamlPath;
    maxPowerAddons?: number;
    maxPowerAddonsPath: YamlPath;
  },
): AuthoredScope {
  const located: Record<RuleCategory, LocatedBlock> = {
    survivor_perks: { doc: survivor.perks, path: SHARED_BLOCK_PATHS.survivor_perks },
    survivor_items: { doc: survivor.items, path: SHARED_BLOCK_PATHS.survivor_items },
    survivor_item_addons: { doc: survivor.item_addons, path: SHARED_BLOCK_PATHS.survivor_item_addons },
    survivor_offerings: { doc: survivor.offerings, path: SHARED_BLOCK_PATHS.survivor_offerings },
    killer_perks: killer.perks,
    killer_power_addons: killer.powerAddons,
    killer_offerings: killer.offerings,
  };
  const rules: ScopeRules['rules'] = {};
  const blockPaths: AuthoredScope['blockPaths'] = {};
  for (const [category, { doc, path }] of Object.entries(located) as [RuleCategory, LocatedBlock][]) {
    if (!doc) continue;
    rules[category] = toBlock(doc);
    blockPaths[category] = path;
  }
  const killerConstraints: KillerConstraintValues | undefined =
    killer.maxPerks !== undefined || killer.maxPowerAddons !== undefined
      ? {
          ...(killer.maxPerks !== undefined && { maxPerks: killer.maxPerks }),
          ...(killer.maxPowerAddons !== undefined && { maxPowerAddons: killer.maxPowerAddons }),
        }
      : undefined;
  return {
    layer,
    file,
    source,
    rules: {
      notes: shared.notes,
      teamConstraints: shared.team_constraints && toConstraints(shared.team_constraints),
      ...(killerConstraints && { killerConstraints }),
      rules,
      survivorCombos: toCombos(survivor.combo_perks_ban),
      survivorTeamCombos: toCombos(survivor.team_combo_perks_ban),
      killerCombos: toCombos(killer.combos),
    },
    blockPaths,
    comboPaths: {
      ...SHARED_COMBO_PATHS,
      killerCombos: killer.combosPath,
    },
    killerConstraintPaths: {
      maxPerks: killer.maxPerksPath,
      maxPowerAddons: killer.maxPowerAddonsPath,
    },
  };
}

export function sharedScope(
  layer: 'general' | 'group',
  source: SourceDoc<GeneralDoc | GroupDoc>,
  group?: string,
): AuthoredScope {
  const { data } = source;
  const killer: KillerRulesDoc = data.killer ?? {};
  const scope = buildScope(layer, source, data, data.survivor ?? {}, {
    perks: { doc: killer.perks, path: SHARED_BLOCK_PATHS.killer_perks },
    powerAddons: { doc: killer.power_addons, path: SHARED_BLOCK_PATHS.killer_power_addons },
    offerings: { doc: killer.offerings, path: SHARED_BLOCK_PATHS.killer_offerings },
    combos: killer.combo_perks_ban,
    combosPath: SHARED_COMBO_PATHS.killerCombos,
    maxPerks: killer.max_perks,
    maxPerksPath: ['killer', 'max_perks'],
    maxPowerAddons: killer.max_power_addons,
    maxPowerAddonsPath: ['killer', 'max_power_addons'],
  });
  return group === undefined ? scope : { ...scope, group };
}

/** Top-level shorthand in a killer file -> the equivalent key of its `killer:` block. */
export const KILLER_SHORTHANDS = {
  killer_max_perks: 'max_perks',
  max_power_addons: 'max_power_addons',
  killer_perks: 'perks',
  power_addons: 'power_addons',
  killer_offerings: 'offerings',
  killer_combo_perks_ban: 'combo_perks_ban',
} as const satisfies Partial<Record<keyof KillerDoc, keyof KillerRulesDoc>>;

export function killerScope(source: SourceDoc<KillerDoc>): AuthoredScope {
  const { data } = source;
  const block: KillerRulesDoc = typeof data.killer === 'object' ? data.killer : {};
  const pick = (
    shorthand: 'killer_perks' | 'power_addons' | 'killer_offerings',
    key: 'perks' | 'power_addons' | 'offerings',
  ): LocatedBlock =>
    data[shorthand]
      ? { doc: data[shorthand], path: [shorthand] }
      : { doc: block[key], path: ['killer', key] };
  return buildScope('killer', source, data, data.survivor ?? {}, {
    perks: pick('killer_perks', 'perks'),
    powerAddons: pick('power_addons', 'power_addons'),
    offerings: pick('killer_offerings', 'offerings'),
    combos: data.killer_combo_perks_ban ?? block.combo_perks_ban,
    combosPath: data.killer_combo_perks_ban
      ? ['killer_combo_perks_ban']
      : ['killer', 'combo_perks_ban'],
    maxPerks: data.killer_max_perks ?? block.max_perks,
    maxPerksPath: data.killer_max_perks !== undefined ? ['killer_max_perks'] : ['killer', 'max_perks'],
    maxPowerAddons: data.max_power_addons ?? block.max_power_addons,
    maxPowerAddonsPath: data.max_power_addons !== undefined ? ['max_power_addons'] : ['killer', 'max_power_addons'],
  });
}
