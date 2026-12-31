import {
  type EntityCategory,
  type GameCatalog,
  getCatalog,
  type ItemType,
  RARITIES,
  resolveLegacyBbdSlug,
} from '@rbd/catalog';
import { Document, isPair, isScalar, isSeq, visit } from 'yaml';
import { z } from 'zod';
import { type EntityKind, entitiesOf, entityLabel } from './entities.js';
import { MAX_GROUPS_PER_KILLER } from './parser.js';
import {
  ASSIGNMENT_PATH,
  GENERAL_PATH,
  killerPath,
  MANIFEST_PATH,
  SAFE_SLUG,
  groupPath,
} from './paths.js';
import type { BalancingFileMap } from './types.js';
import { comboKey, compareStrings, slugify } from './util.js';
import { DEFAULT_VISIBILITY } from './visibility.js';

const legacyId = z.union([z.string(), z.number()]);
const ids = z.array(legacyId).default([]);
const combos = z.array(z.array(legacyId)).default([]);

const legacyPresetSchema = z.object({
  Name: z.string().default(''),
  MaxPerkRepetition: z.coerce.number().default(1),
  GlobalNotes: z.string().default(''),
  Tiers: z.array(
    z.object({
      Name: z.string().default(''),
      SurvivorIndvPerkBans: ids,
      KillerIndvPerkBans: ids,
      SurvivorComboPerkBans: combos,
      KillerComboPerkBans: combos,
    }),
  ),
  KillerOverride: z.array(
    z.object({
      Name: z.string(),
      KillerNotes: z.string().default(''),
      IsDisabled: z.boolean().default(false),
      Map: ids,
      BalanceTiers: z.array(z.coerce.number()).default([]),
      SurvivorBalanceTiers: z.array(z.coerce.number()).default([]),
      AntiFacecampPermitted: z.boolean().default(false),
      KillerIndvPerkBans: ids,
      KillerComboPerkBans: combos,
      SurvivorIndvPerkBans: ids,
      SurvivorComboPerkBans: combos,
      SurvivorWhitelistedPerks: ids,
      SurvivorWhitelistedComboPerks: combos,
      KillerWhitelistedPerks: ids,
      KillerWhitelistedComboPerks: combos,
      AddonTiersBanned: z.array(z.coerce.number()).default([]),
      IndividualAddonBans: ids,
      ItemWhitelist: z.array(legacyId).optional(),
      AddonWhitelist: z.record(z.string(), z.object({ Addons: ids })).optional(),
      SurvivorOfferings: z.array(legacyId).optional(),
      KillerOfferings: z.array(legacyId).optional(),
    }),
  ),
});

type LegacyPreset = z.infer<typeof legacyPresetSchema>;
type LegacyKiller = LegacyPreset['KillerOverride'][number];
type LegacyId = z.infer<typeof legacyId>;
type Role = 'survivor' | 'killer';

export interface BbdImportResult {
  files: BalancingFileMap;
  /** Everything that could not be carried over exactly. */
  warnings: string[];
}

/**
 * Converts a Balanced by Daylight preset (the `DEBUG.json` format) into a multi-file workspace.
 *
 * Legacy presets repeat item, add-on and offering whitelists for every killer and let a killer use
 * any number of tiers. Here the most common whitelist moves to `general.yaml`, each tier becomes a
 * group that keeps all of its killers, and killer files record only additional restrictions. Where a
 * killer was spared an inherited ban, the ban gets an exception for that killer, so the effective
 * rules stay the same.
 *
 * Throws for invalid presets or too many groups per killer. Unknown IDs are skipped with a warning.
 */
export function importLegacyBbdJson(
  rawBbdPreset: unknown,
  catalog: GameCatalog = getCatalog(),
): BbdImportResult {
  const parsed = legacyPresetSchema.safeParse(rawBbdPreset);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    throw new Error(
      `Not a Balanced by Daylight preset: ${issue.path.join('.') || 'root'}: ${issue.message}`,
    );
  }
  return new BbdImporter(parsed.data, catalog).run();
}

interface TierRules {
  bans: Record<Role, Set<string>>;
  combos: Record<Role, Combos>;
}

type Combos = Map<string, string[]>;
/** Entry (perk slug or combo key) -> killers exempt from it. */
type Exemptions = Map<string, Set<string>>;

interface Lifts {
  perks: Record<Role, Exemptions>;
  combos: Record<Role, Exemptions>;
}

const emptyLifts = (): Lifts => ({
  perks: { survivor: new Map(), killer: new Map() },
  combos: { survivor: new Map(), killer: new Map() },
});

const exempt = (map: Exemptions, key: string, killer: string) =>
  map.set(key, (map.get(key) ?? new Set()).add(killer));

interface ResolvedTier extends TierRules {
  index: number;
  slug: string;
  name: string;
}

const WHITELISTS = [
  ['survivor', 'items'],
  ['survivor', 'item_addons'],
  ['survivor', 'offerings'],
  ['killer', 'offerings'],
] as const;
type WhitelistKey = `${(typeof WHITELISTS)[number][0]}.${(typeof WHITELISTS)[number][1]}`;

interface ResolvedKiller extends TierRules {
  slug: string;
  legacy: LegacyKiller;
  /** Every tier applied to either side, except the one that became `general.yaml`. */
  tiers: ResolvedTier[];
  /** Sorted slugs; absent when the preset does not define the list. */
  whitelists: Partial<Record<WhitelistKey, string[]>>;
}

class BbdImporter {
  readonly #warnings = new Set<string>();
  /** Unknown entity -> every place that referenced it, so each one is reported once. */
  readonly #unknown = new Map<string, Set<string>>();

  constructor(
    private readonly preset: LegacyPreset,
    private readonly catalog: GameCatalog,
  ) {}

  run(): BbdImportResult {
    const { preset } = this;
    const tiers = this.#tiers();
    const generalIndex = this.#generalTierIndex();
    const general = tiers.find((tier) => tier.index === generalIndex);
    const ranked = tiers.filter((tier) => tier !== general);
    const killers = this.#killers(tiers, general);
    const shared = this.#sharedWhitelists(killers);
    const lifts = this.#lifts(killers, general, shared);

    const name = preset.Name.trim() || 'Imported balancing';
    const files: BalancingFileMap = {
      [MANIFEST_PATH]: toYaml(
        {
          schema_version: 3,
          slug: fileSlug(name) ?? 'imported-balancing',
          name,
          catalog_version: this.catalog.version,
        },
        {
          visibility: {
            show_general_rules: DEFAULT_VISIBILITY.showGeneralRules,
            show_groups: DEFAULT_VISIBILITY.showGroups,
            show_killer_overrides: DEFAULT_VISIBILITY.showKillerOverrides,
            show_notes_in_crafter: DEFAULT_VISIBILITY.showNotesInCrafter,
            allow_text_export: DEFAULT_VISIBILITY.allowTextExport,
            allow_data_download: DEFAULT_VISIBILITY.allowDataDownload,
          },
        },
      ),
      [GENERAL_PATH]: this.#generalYaml(general, shared, lifts),
    };

    if (ranked.length > 0) {
      files[ASSIGNMENT_PATH] = toYaml(
        { groups: ranked.map(({ slug, name }) => ({ slug, name })) },
        {
          assignments: Object.fromEntries(
            ranked.map((tier) => [
              tier.slug,
              killers.filter((killer) => killer.tiers.includes(tier)).map((killer) => killer.slug),
            ]),
          ),
        },
      );
    }
    for (const tier of ranked) {
      files[groupPath(tier.slug)] = groupYaml(tier, general, lifts.tiers.get(tier.slug) ?? emptyLifts());
    }
    for (const killer of killers) {
      const yaml = this.#killerYaml(killer, general, shared);
      if (yaml) files[killerPath(killer.slug)] = yaml;
    }

    const missing = Object.keys(this.catalog.killers).filter(
      (slug) => !killers.some((killer) => killer.slug === slug),
    );
    if (missing.length > 0) {
      this.#warnings.add(
        `The preset has no rules for ${missing.sort(compareStrings).join(', ')}; they inherit the general rules. Set until_chapter in pool.yaml to exclude newer content.`,
      );
    }
    const unknown = [...this.#unknown].map(([entity, places]) => {
      const [first, ...others] = places;
      const more = others.length > 0 ? ` and ${others.length} more` : '';
      return `Skipped unknown ${entity}, used in ${first}${more}.`;
    });
    return { files, warnings: [...this.#warnings, ...unknown] };
  }

  // --- Resolving legacy data -----------------------------------------------

  #tiers(): ResolvedTier[] {
    const used = new Set<string>();
    return this.preset.Tiers.map((tier, index) => {
      const name = tier.Name.trim() || `Tier ${index}`;
      const base = fileSlug(name) ?? `tier-${index}`;
      const slug = used.has(base) || base === 'assignment' ? `${base}-${index}` : base;
      used.add(slug);
      const where = `tier "${name}"`;
      return {
        index,
        name,
        slug,
        bans: {
          survivor: new Set(this.#resolveAll('survivor_perks', tier.SurvivorIndvPerkBans, where)),
          killer: new Set(this.#resolveAll('killer_perks', tier.KillerIndvPerkBans, where)),
        },
        combos: {
          survivor: this.#combos('survivor_perks', tier.SurvivorComboPerkBans, where),
          killer: this.#combos('killer_perks', tier.KillerComboPerkBans, where),
        },
      };
    });
  }

  /** The tier that plays the role of `general.yaml`: named "General", or applied to every killer. */
  #generalTierIndex(): number {
    const { Tiers, KillerOverride } = this.preset;
    const named = Tiers.findIndex((tier) => tier.Name.trim().toLowerCase() === 'general');
    if (named >= 0) return named;
    return Tiers.findIndex(
      (_, index) =>
        KillerOverride.length > 0 &&
        KillerOverride.every(
          (killer) =>
            killer.BalanceTiers.includes(index) && killer.SurvivorBalanceTiers.includes(index),
        ),
    );
  }

  #killers(tiers: ResolvedTier[], general: ResolvedTier | undefined): ResolvedKiller[] {
    const resolved = new Map<string, ResolvedKiller>();
    for (const legacy of this.preset.KillerOverride) {
      const name = legacy.Name.trim();
      const slug = this.#resolve('killer', name);
      if (!slug) {
        this.#warnings.add(`Skipped killer "${name}": not found in the catalog.`);
        continue;
      }
      if (resolved.has(slug)) {
        this.#warnings.add(`Skipped a second entry for killer "${name}".`);
        continue;
      }
      const pick = (indexes: number[]) => tiers.filter((tier) => indexes.includes(tier.index));
      const applied = { survivor: pick(legacy.SurvivorBalanceTiers), killer: pick(legacy.BalanceTiers) };
      // A tier may apply to one side only, while a group always applies to both. That only matters
      // when it has rules for the other side: those become exceptions for this killer.
      const own = tiers.filter((entry) => entry !== general && (applied.survivor.includes(entry) || applied.killer.includes(entry)));
      if (own.length > MAX_GROUPS_PER_KILLER) {
        throw new Error(
          `Cannot import "${name}" with ${own.length} groups. Reduce the number of distinct non-general tiers across both sides to ${MAX_GROUPS_PER_KILLER} or fewer.`,
        );
      }
      const hasRules = (entry: TierRules, role: Role) => entry.bans[role].size > 0 || entry.combos[role].size > 0;
      const oneSided = (['survivor', 'killer'] as const).flatMap((role) =>
        [...(general ? [general] : []), ...own].filter((entry) => !applied[role].includes(entry) && hasRules(entry, role)).map((entry) => `"${entry.name}"`),
      );
      if (oneSided.length > 0) {
        this.#warnings.add(
          `${name} uses ${[...new Set(oneSided)].join(', ')} for one side only, which has no direct equivalent; the rules it was spared are recorded as exceptions for it.`,
        );
      }

      const where = `killer "${name}"`;
      const effective = (role: Role, extra: LegacyId[], allow: LegacyId[], ownCombos: LegacyId[][], allowCombos: LegacyId[][]) => {
        const kind = `${role}_perks` as const;
        const allowed = new Set(this.#resolveAll(kind, allow, where));
        const bans = new Set(
          applied[role].flatMap((entry) => [...entry.bans[role]]).filter((perk) => !allowed.has(perk)),
        );
        for (const perk of this.#resolveAll(kind, extra, where)) bans.add(perk);
        const combos: Combos = new Map(applied[role].flatMap((entry) => [...entry.combos[role]]));
        for (const key of this.#combos(kind, allowCombos, where).keys()) combos.delete(key);
        for (const [key, perks] of this.#combos(kind, ownCombos, where)) combos.set(key, perks);
        return { bans, combos };
      };
      const survivor = effective('survivor', legacy.SurvivorIndvPerkBans, legacy.SurvivorWhitelistedPerks, legacy.SurvivorComboPerkBans, legacy.SurvivorWhitelistedComboPerks);
      const killer = effective('killer', legacy.KillerIndvPerkBans, legacy.KillerWhitelistedPerks, legacy.KillerComboPerkBans, legacy.KillerWhitelistedComboPerks);

      resolved.set(slug, {
        slug,
        legacy,
        tiers: own,
        bans: { survivor: survivor.bans, killer: killer.bans },
        combos: { survivor: survivor.combos, killer: killer.combos },
        whitelists: {
          'survivor.items': this.#whitelist('survivor_items', legacy.ItemWhitelist, where),
          'survivor.item_addons': this.#itemAddonWhitelist(legacy, where),
          'survivor.offerings': this.#whitelist('survivor_offerings', legacy.SurvivorOfferings, where),
          'killer.offerings': this.#whitelist('killer_offerings', legacy.KillerOfferings, where),
        },
      });
    }
    return [...resolved.values()];
  }

  #whitelist(kind: EntityKind, values: LegacyId[] | undefined, where: string): string[] | undefined {
    return values && [...new Set(this.#resolveAll(kind, values, where))].sort(compareStrings);
  }

  #itemAddonWhitelist({ AddonWhitelist }: LegacyKiller, where: string): string[] | undefined {
    if (!AddonWhitelist) return undefined;
    const slugs = Object.entries(AddonWhitelist).flatMap(([typeName, { Addons }]) =>
      this.#resolveAll('survivor_item_addons', Addons, `${where}, ${typeName} add-ons`, {
        itemType: slugify(typeName) as ItemType,
      }),
    );
    return [...new Set(slugs)].sort(compareStrings);
  }

  #combos(kind: EntityKind, lists: LegacyId[][], where: string): Combos {
    const result: Combos = new Map();
    for (const list of lists) {
      const perks = [...new Set(this.#resolveAll(kind, list, where))];
      // Dropping an unknown perk from a combo would ban a smaller, unintended combination.
      if (perks.length < 2 || perks.length < new Set(list.map(String)).size) {
        this.#warnings.add(`Skipped combo ban [${list.join(', ')}] in ${where}: not all perks are known.`);
        continue;
      }
      result.set(comboKey(perks), perks);
    }
    return result;
  }

  #resolveAll(
    kind: EntityKind,
    values: LegacyId[],
    where: string,
    context: { killerSlug?: string; itemType?: ItemType } = {},
  ): string[] {
    return values.flatMap((value) => {
      const slug = this.#resolve(kind, value, context);
      if (slug) return [slug];
      const entity = `${entityLabel(kind)} ${JSON.stringify(String(value))}`;
      this.#unknown.set(entity, (this.#unknown.get(entity) ?? new Set()).add(where));
      return [];
    });
  }

  #resolve(
    kind: EntityKind,
    value: LegacyId,
    context: { killerSlug?: string; itemType?: ItemType } = {},
  ): string | undefined {
    const role = kind.startsWith('survivor') ? 'survivor' : kind.startsWith('killer_') ? 'killer' : undefined;
    const candidates = entitiesOf(this.catalog, kind, context).filter(
      (entity) =>
        !context.itemType || (entity as { itemType?: string }).itemType === context.itemType,
    ) as LegacyEntity[];

    // The bundled resolver knows extra aliases, but its IDs are only valid for the bundled catalog.
    if (this.catalog === getCatalog()) {
      const known = resolveLegacyBbdSlug(CATALOG_CATEGORY[kind]!, value, { ...context, role });
      if (known && candidates.some((entity) => entity.slug === known)) return known;
    }

    const id = String(value);
    const byId = candidates.filter(
      (entity) => String(entity.legacyBbdId ?? entity.legacyBbdGlobalId ?? '') === id,
    );
    // Legacy offering IDs are numbered separately per role, so a shared entity may collide.
    const match = byId.find((entity) => entity.role === role) ?? byId[0];
    if (match) return match.slug;
    if (/^\d*$/.test(id)) return undefined;
    const name = slugify(id);
    return candidates.find((entity) =>
      [entity.slug, entity.legacyBbdName, entity.names.en].some((label) => label && slugify(label) === name),
    )?.slug;
  }

  // --- Writing files ---------------------------------------------------------

  /** For each list, the whitelist used by most playable killers. */
  #sharedWhitelists(killers: ResolvedKiller[]): Partial<Record<WhitelistKey, string[]>> {
    const playable = killers.filter((killer) => !killer.legacy.IsDisabled);
    return Object.fromEntries(
      WHITELISTS.flatMap(([role, key]) => {
        const path: WhitelistKey = `${role}.${key}` as WhitelistKey;
        const votes = new Map<string, { list: string[]; count: number }>();
        for (const { whitelists } of playable.length > 0 ? playable : killers) {
          const list = whitelists[path];
          if (!list) continue;
          const vote = votes.get(list.join()) ?? { list, count: 0 };
          vote.count++;
          votes.set(list.join(), vote);
        }
        const winner = [...votes.values()].reduce<{ list: string[]; count: number } | undefined>(
          (best, vote) => (best && best.count >= vote.count ? best : vote),
          undefined,
        );
        return winner ? [[path, winner.list]] : [];
      }),
    );
  }

  /**
   * Bans a killer was spared become exceptions on the ban they were spared from; whitelist entries a
   * killer may use beyond the shared whitelist become whitelist exceptions.
   */
  #lifts(
    killers: ResolvedKiller[],
    general: ResolvedTier | undefined,
    shared: Partial<Record<WhitelistKey, string[]>>,
  ): Lifts & { tiers: Map<string, Lifts>; whitelists: Partial<Record<WhitelistKey, Exemptions>> } {
    const result = { ...emptyLifts(), tiers: new Map<string, Lifts>(), whitelists: {} as Partial<Record<WhitelistKey, Exemptions>> };
    for (const killer of killers) {
      const lifted: [ResolvedTier, Lifts][] = killer.tiers.map((tier) => {
        const lifts = result.tiers.get(tier.slug) ?? emptyLifts();
        result.tiers.set(tier.slug, lifts);
        return [tier, lifts];
      });
      for (const role of ['survivor', 'killer'] as const) {
        for (const perk of general?.bans[role] ?? []) {
          if (!killer.bans[role].has(perk)) exempt(result.perks[role], perk, killer.slug);
        }
        for (const key of general?.combos[role].keys() ?? []) {
          if (!killer.combos[role].has(key)) exempt(result.combos[role], key, killer.slug);
        }
        for (const [tier, lifts] of lifted) {
          for (const perk of tier.bans[role]) {
            if (!general?.bans[role].has(perk) && !killer.bans[role].has(perk)) exempt(lifts.perks[role], perk, killer.slug);
          }
          for (const key of tier.combos[role].keys()) {
            if (!general?.combos[role].has(key) && !killer.combos[role].has(key)) exempt(lifts.combos[role], key, killer.slug);
          }
        }
      }
      for (const [key, list] of Object.entries(shared) as [WhitelistKey, string[]][]) {
        const own = killer.whitelists[key];
        if (!own) continue;
        const exemptions = (result.whitelists[key] ??= new Map());
        for (const slug of own) if (!list.includes(slug)) exempt(exemptions, slug, killer.slug);
      }
    }
    return result;
  }

  #generalYaml(
    general: ResolvedTier | undefined,
    shared: Partial<Record<WhitelistKey, string[]>>,
    lifts: Lifts & { whitelists: Partial<Record<WhitelistKey, Exemptions>> },
  ): string {
    const { GlobalNotes, MaxPerkRepetition } = this.preset;
    const limit = Math.min(Math.max(Math.trunc(MaxPerkRepetition) || 1, 1), 4);
    if (limit !== MaxPerkRepetition) {
      this.#warnings.add(`MaxPerkRepetition ${MaxPerkRepetition} was changed to ${limit}.`);
    }
    const whitelist = (key: WhitelistKey) => whitelistBlock(shared[key], lifts.whitelists[key]);
    return toYaml(
      { notes: GlobalNotes.trim() || undefined },
      { team_constraints: { max_perk_repetition: limit } },
      {
        survivor: {
          perks: blacklistBlock(general?.bans.survivor, lifts.perks.survivor),
          combo_perks_ban: comboList(general?.combos.survivor, lifts.combos.survivor),
          items: whitelist('survivor.items'),
          item_addons: whitelist('survivor.item_addons'),
          offerings: whitelist('survivor.offerings'),
        },
      },
      {
        killer: {
          perks: blacklistBlock(general?.bans.killer, lifts.perks.killer),
          combo_perks_ban: comboList(general?.combos.killer, lifts.combos.killer),
          offerings: whitelist('killer.offerings'),
        },
      },
    );
  }

  #killerYaml(
    killer: ResolvedKiller,
    general: ResolvedTier | undefined,
    shared: Partial<Record<WhitelistKey, string[]>>,
  ): string | undefined {
    const { legacy, slug, tiers } = killer;
    const where = `killer "${legacy.Name.trim()}"`;
    const inherited = [...(general ? [general] : []), ...tiers];

    // Inherited bans the killer was spared are exceptions on those bans; only extra bans go here.
    const perks = (role: Role) => {
      const base = new Set(inherited.flatMap((entry) => [...entry.bans[role]]));
      return blacklistBlock([...killer.bans[role]].filter((perk) => !base.has(perk)));
    };
    const combos = (role: Role) => {
      const base = new Set(inherited.flatMap((entry) => [...entry.combos[role].keys()]));
      return comboList(new Map([...killer.combos[role]].filter(([key]) => !base.has(key))));
    };
    const whitelist = (key: WhitelistKey) => {
      const own = killer.whitelists[key];
      if (!own || own.join() === shared[key]?.join()) return undefined;
      return { whitelist: own };
    };

    const rarities = legacy.AddonTiersBanned.flatMap((index) => {
      const rarity = RARITIES[index];
      if (!rarity) this.#warnings.add(`Skipped unknown add-on rarity ${index} in ${where}.`);
      return rarity ?? [];
    });
    const addons = this.#resolveAll('killer_power_addons', legacy.IndividualAddonBans, where, {
      killerSlug: slug,
    });
    const maps = [...new Set(this.#resolveAll('map', legacy.Map, where))];

    const sections = [
      {
        disabled: legacy.IsDisabled || undefined,
        anti_facecamp_permitted: legacy.AntiFacecampPermitted || undefined,
      },
      { notes: legacy.KillerNotes.trim() || undefined },
      { maps: maps.length > 0 ? maps : undefined },
      {
        power_addons: {
          ban_rarities: rarities.length > 0 ? rarities : undefined,
          blacklist: addons.length > 0 ? addons : undefined,
        },
      },
      { killer_perks: perks('killer') },
      { killer_combo_perks_ban: combos('killer') },
      { killer_offerings: whitelist('killer.offerings') },
      {
        survivor: {
          perks: perks('survivor'),
          combo_perks_ban: combos('survivor'),
          items: whitelist('survivor.items'),
          item_addons: whitelist('survivor.item_addons'),
          offerings: whitelist('survivor.offerings'),
        },
      },
    ];
    return toYaml(...sections) ? toYaml({ killer: slug }, ...sections) : undefined;
  }
}

interface LegacyEntity {
  slug: string;
  names: Record<string, string>;
  role?: string;
  legacyBbdId?: string | number;
  legacyBbdGlobalId?: number;
  legacyBbdName?: string;
}

const CATALOG_CATEGORY: Partial<Record<EntityKind, EntityCategory>> = {
  killer: 'killer',
  map: 'map',
  survivor_perks: 'perk',
  killer_perks: 'perk',
  survivor_items: 'item',
  survivor_item_addons: 'item_addon',
  killer_power_addons: 'power_addon',
  survivor_offerings: 'offering',
  killer_offerings: 'offering',
};

function groupYaml(tier: ResolvedTier, general: ResolvedTier | undefined, lifts: Lifts): string {
  const rules = (role: Role) => ({
    perks: blacklistBlock(
      [...tier.bans[role]].filter((perk) => !general?.bans[role].has(perk)),
      lifts.perks[role],
    ),
    combo_perks_ban: comboList(
      new Map([...tier.combos[role]].filter(([key]) => !general?.combos[role].has(key))),
      lifts.combos[role],
    ),
  });
  return toYaml({ group: tier.slug }, { survivor: rules('survivor') }, { killer: rules('killer') });
}

const exceptList = (killers: Set<string> | undefined) =>
  killers && killers.size > 0 ? [...killers].sort(compareStrings).map((killer) => ({ killer })) : undefined;

function blacklistBlock(ban: Iterable<string> = [], exemptions?: Exemptions) {
  const banned = [...ban].sort(compareStrings);
  if (banned.length === 0) return undefined;
  return {
    blacklist: banned.map((slug) => {
      const except = exceptList(exemptions?.get(slug));
      return except ? { slug, except } : slug;
    }),
  };
}

function whitelistBlock(list: string[] | undefined, exemptions?: Exemptions) {
  if (!list) return undefined;
  const except = [...(exemptions ?? [])]
    .sort(([a], [b]) => compareStrings(a, b))
    .flatMap(([slug, killers]) => (exceptList(killers) ?? []).map((target) => ({ slug, ...target })));
  return { whitelist: list, except: except.length > 0 ? except : undefined };
}

const comboList = (combos: Combos | undefined, exemptions?: Exemptions) =>
  combos && combos.size > 0
    ? [...combos].map(([key, perks]) => {
        const except = exceptList(exemptions?.get(key));
        return except ? { perks, except } : perks;
      })
    : undefined;

function fileSlug(name: string): string | undefined {
  const slug = slugify(name).replaceAll('_', '-');
  return SAFE_SLUG.test(slug) ? slug : undefined;
}

/** Writes sections separated by blank lines, leaving out undefined values and empty sections. */
function toYaml(...sections: Record<string, unknown>[]): string {
  return sections
    .map(prune)
    .filter((section) => section !== undefined)
    .map((section) => {
      const doc = new Document(section);
      visit(doc, {
        // Nested lists are perk combinations: `- [lithe, balanced_landing]` or `perks: [...]`
        Seq: (_, node, ancestors) => {
          const parent = ancestors.at(-1);
          const isPerks = isPair(parent) && isScalar(parent.key) && parent.key.value === 'perks';
          if (isSeq(parent) || isPerks) node.flow = true;
        },
      });
      return doc.toString({ lineWidth: 0, flowCollectionPadding: false });
    })
    .join('\n');
}

function prune(value: unknown): unknown {
  if (Array.isArray(value) || typeof value !== 'object' || value === null) return value;
  const entries = Object.entries(value)
    .map(([key, child]) => [key, prune(child)] as const)
    .filter(([, child]) => child !== undefined);
  return entries.length > 0 ? Object.fromEntries(entries) : undefined;
}
