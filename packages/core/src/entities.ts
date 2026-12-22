import { type GameCatalog, resolveEntityName } from '@rbd/catalog';
import type { PoolCategory, RuleCategory } from './types.js';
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
  records: (catalog: GameCatalog) => Record<string, CatalogEntity>[];
  /** Restricts the records to entities usable by one side. */
  role?: 'survivor' | 'killer';
}

const KINDS: Record<EntityKind, KindSpec> = {
  survivor_perks: { label: 'Survivor perk', pool: 'perks', records: (c) => [c.perks], role: 'survivor' },
  killer_perks: { label: 'Killer perk', pool: 'perks', records: (c) => [c.perks], role: 'killer' },
  survivor_items: { label: 'item', pool: 'items', records: (c) => [c.items] },
  survivor_item_addons: { label: 'item add-on', pool: 'addons', records: (c) => [c.itemAddons] },
  killer_power_addons: { label: 'power add-on', pool: 'addons', records: (c) => [c.powerAddons] },
  survivor_offerings: { label: 'Survivor offering', pool: 'offerings', records: (c) => [c.offerings], role: 'survivor' },
  killer_offerings: { label: 'Killer offering', pool: 'offerings', records: (c) => [c.offerings], role: 'killer' },
  killer: { label: 'killer', pool: 'killers', records: (c) => [c.killers] },
  map: { label: 'map', pool: 'maps', records: (c) => [c.maps] },
  chapter: { label: 'chapter', records: (c) => [c.chapters] },
  perk: { label: 'perk', pool: 'perks', records: (c) => [c.perks] },
  item: { label: 'item', pool: 'items', records: (c) => [c.items] },
  addon: { label: 'add-on', pool: 'addons', records: (c) => [c.itemAddons, c.powerAddons] },
  offering: { label: 'offering', pool: 'offerings', records: (c) => [c.offerings] },
};

export const entityLabel = (kind: EntityKind): string => KINDS[kind].label;
export const entityPool = (kind: EntityKind): PoolCategory | undefined => KINDS[kind].pool;

/** The display name of an entity, or its slug when the catalog does not know it. */
export function entityName(catalog: GameCatalog, kind: EntityKind, slug: string, locale = 'en'): string {
  const entity = KINDS[kind].records(catalog).map((record) => lookup(record, slug)).find(Boolean);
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

const belongsTo = (entity: CatalogEntity, { killerSlug }: EntityScope): boolean => {
  const owner = (entity as { killerSlug?: string }).killerSlug;
  return !killerSlug || !owner || owner === killerSlug;
};

/** All catalog entities valid for `kind`. */
export function entitiesOf(
  catalog: GameCatalog,
  kind: EntityKind,
  scope: EntityScope = {},
): CatalogEntity[] {
  const { records, role } = KINDS[kind];
  return records(catalog)
    .flatMap((record) => Object.values(record))
    .filter((entity) => usableBy(entity, role) && belongsTo(entity, scope));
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
    const candidates: SuggestionCandidate[] = entitiesOf(catalog, kind, scope).map((entity) => {
      const { codeName, legacyBbdName } = entity as { codeName?: string; legacyBbdName?: string };
      const aliases = Object.values(entity.names);
      if (codeName) aliases.push(codeName);
      if (legacyBbdName) aliases.push(legacyBbdName);
      return { slug: entity.slug, aliases };
    });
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
  const { records, role } = KINDS[kind];
  for (const record of records(catalog)) {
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
