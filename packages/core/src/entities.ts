import { CATEGORY_SECTIONS, type EntityCategory, type GameCatalog, getEntityTerms, resolveEntityName } from '@rbd/catalog';
import type { PoolCategory, RarityAllowance, RuleCategory } from './types.js';
import {
  lookup,
  type PreparedCandidate,
  prepareSuggestionCandidates,
  suggestFromPrepared,
  type SuggestionCandidate,
} from './util.js';

/** Everything a workspace file may reference by slug. */
export type EntityKind = RuleCategory | 'killer' | 'map' | 'chapter' | 'perk' | 'item' | 'addon' | 'offering';

interface CatalogEntity {
  slug: string;
  names: Record<string, string>;
}

interface KindSpec {
  label: string;
  pool?: PoolCategory;
  /** The parts of the catalog that hold them. */
  categories: readonly EntityCategory[];
  /** Restricts the records to entities usable by one side. */
  role?: 'survivor' | 'killer';
}

const KINDS: Record<EntityKind, KindSpec> = {
  survivor_perks: { label: 'Survivor perk', pool: 'perks', categories: ['perk'], role: 'survivor' },
  killer_perks: { label: 'Killer perk', pool: 'perks', categories: ['perk'], role: 'killer' },
  survivor_items: { label: 'item', pool: 'items', categories: ['item'] },
  survivor_item_addons: { label: 'item add-on', pool: 'addons', categories: ['item_addon'] },
  killer_power_addons: { label: 'power add-on', pool: 'addons', categories: ['power_addon'] },
  survivor_offerings: { label: 'Survivor offering', pool: 'offerings', categories: ['offering'], role: 'survivor' },
  killer_offerings: { label: 'Killer offering', pool: 'offerings', categories: ['offering'], role: 'killer' },
  killer: { label: 'killer', pool: 'killers', categories: ['killer'] },
  map: { label: 'map', pool: 'maps', categories: ['map'] },
  chapter: { label: 'chapter', categories: ['chapter'] },
  perk: { label: 'perk', pool: 'perks', categories: ['perk'] },
  item: { label: 'item', pool: 'items', categories: ['item'] },
  addon: { label: 'add-on', pool: 'addons', categories: ['item_addon', 'power_addon'] },
  offering: { label: 'offering', pool: 'offerings', categories: ['offering'] },
};

export const entityLabel = (kind: EntityKind): string => KINDS[kind].label;
export const entityPool = (kind: EntityKind): PoolCategory | undefined => KINDS[kind].pool;

const recordsOf = (catalog: GameCatalog, kind: EntityKind): Record<string, CatalogEntity>[] =>
  KINDS[kind].categories.map((category) => catalog[CATEGORY_SECTIONS[category]]);

/** The display name of an entity, or its slug when the catalog does not know it. */
export function entityName(catalog: GameCatalog, kind: EntityKind, slug: string, locale = 'en'): string {
  const entity = recordsOf(catalog, kind).map((record) => lookup(record, slug)).find(Boolean);
  return entity ? resolveEntityName(entity, locale) : slug;
}

function usableBy(entity: CatalogEntity, role: 'survivor' | 'killer' | undefined): boolean {
  const entityRole = (entity as { role?: string }).role;
  return !role || !entityRole || entityRole === role || entityRole === 'shared';
}

export interface EntityScope {
  /** Limits power add-ons to one killer. */
  killerSlug?: string;
}

/** Whether an entity is usable by the killer of the scope. Only power add-ons have an owner. */
export const belongsTo = (entity: CatalogEntity, { killerSlug }: EntityScope): boolean => {
  const owner = (entity as { killerSlug?: string }).killerSlug;
  return !killerSlug || !owner || owner === killerSlug;
};

/** All catalog entities valid for `kind`. */
export function entitiesOf(
  catalog: GameCatalog,
  kind: EntityKind,
  scope: EntityScope = {},
): CatalogEntity[] {
  return KINDS[kind].categories.flatMap((category) => entitiesIn(catalog, kind, category, scope));
}

const entitiesIn = (
  catalog: GameCatalog,
  kind: EntityKind,
  category: EntityCategory,
  scope: EntityScope,
): CatalogEntity[] =>
  Object.values<CatalogEntity>(catalog[CATEGORY_SECTIONS[category]]).filter(
    (entity) => usableBy(entity, KINDS[kind].role) && belongsTo(entity, scope),
  );

/** The first of a whitelist's rarity entries that lets an add-on through, or -1. */
export function admittingRarity(
  catalog: GameCatalog,
  category: EntityKind,
  slug: string,
  allowances: readonly RarityAllowance[] | undefined,
): number {
  if (!allowances?.length) return -1;
  const entity = recordsOf(catalog, category).map((record) => lookup(record, slug)).find(Boolean) as
    | { rarity?: string; itemType?: string }
    | undefined;
  if (!entity?.rarity) return -1;
  return allowances.findIndex(({ rarity, itemType }) => rarity === entity.rarity && (itemType === undefined || itemType === entity.itemType));
}

export type EntityCheck =
  | { ok: true }
  | { ok: false; problem: 'unknown'; suggestions: string[] }
  | { ok: false; problem: 'wrong_role' | 'wrong_killer' };

const suggestionCache = new WeakMap<GameCatalog, Map<string, PreparedCandidate[]>>();

function preparedCandidatesFor(
  catalog: GameCatalog,
  kind: EntityKind,
  scope: EntityScope,
): PreparedCandidate[] {
  let byKey = suggestionCache.get(catalog);
  if (!byKey) {
    byKey = new Map<string, PreparedCandidate[]>();
    suggestionCache.set(catalog, byKey);
  }
  const cacheKey = scope.killerSlug ? `${kind}:${scope.killerSlug}` : kind;
  let cached = byKey.get(cacheKey);
  if (!cached) {
    const candidates: SuggestionCandidate[] = KINDS[kind].categories.flatMap((category) =>
      entitiesIn(catalog, kind, category, scope).map((entity) => {
        const { codeName, legacyBbdName } = entity as { codeName?: string; legacyBbdName?: string };
        // Names, readings, nicknames, former names and abbreviations, in every registered language.
        const aliases = getEntityTerms(category, entity).map(({ text }) => text);
        if (codeName) aliases.push(codeName);
        if (legacyBbdName) aliases.push(legacyBbdName);
        return { slug: entity.slug, aliases };
      }),
    );
    cached = prepareSuggestionCandidates(candidates);
    byKey.set(cacheKey, cached);
  }
  return cached;
}

export function suggestEntitySlugs(
  catalog: GameCatalog,
  kind: EntityKind,
  slug: string,
  scope: EntityScope = {},
): string[] {
  return suggestFromPrepared(slug, preparedCandidatesFor(catalog, kind, scope));
}

export function checkEntity(
  catalog: GameCatalog,
  kind: EntityKind,
  slug: string,
  scope: EntityScope = {},
  suggest = true,
): EntityCheck {
  const { role } = KINDS[kind];
  for (const record of recordsOf(catalog, kind)) {
    const entity = lookup(record, slug);
    if (!entity) continue;
    if (!usableBy(entity, role)) return { ok: false, problem: 'wrong_role' };
    if (!belongsTo(entity, scope)) return { ok: false, problem: 'wrong_killer' };
    return { ok: true };
  }
  return {
    ok: false,
    problem: 'unknown',
    suggestions: suggest ? suggestEntitySlugs(catalog, kind, slug, scope) : [],
  };
}
