import type { GameCatalog } from '@rbd/catalog';

/**
 * Locking a ruleset to a catalog version.
 *
 * `manifest.yaml` names the catalog version an event uses. A newer catalog can reproduce an older
 * version's set of entries through each entry's `catalogSince`, so content added later stays unknown
 * to the event until the organizer updates the lock.
 */

const versionParts = (version: string): (number | string)[] =>
  version.split(/[.\-+]/).map((part) => (/^\d+$/.test(part) ? Number(part) : part));

/** Orders catalog versions such as `2026.12.1` < `2026.12.10`. */
export function compareCatalogVersions(a: string, b: string): number {
  const [left, right] = [versionParts(a), versionParts(b)];
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const [x, y] = [left[i], right[i]];
    if (x === y) continue;
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    return String(x) < String(y) ? -1 : 1;
  }
  return 0;
}

/** Versions the catalog can reproduce, oldest first. */
export const knownCatalogVersions = (catalog: GameCatalog): string[] =>
  catalog.versions && catalog.versions.length > 0 ? catalog.versions : [catalog.version];

/** Whether an entry first appeared in a catalog newer than `version`. */
export const addedAfter = (entity: { catalogSince?: string }, version: string): boolean =>
  entity.catalogSince !== undefined && compareCatalogVersions(entity.catalogSince, version) > 0;

const locked = new WeakMap<GameCatalog, Map<string, GameCatalog>>();

/** The catalog as of `version`, or `undefined` when this catalog cannot reproduce that version. */
export function lockCatalog(catalog: GameCatalog, version: string): GameCatalog | undefined {
  if (!knownCatalogVersions(catalog).includes(version)) return undefined;
  if (version === catalog.version) return catalog;
  let byVersion = locked.get(catalog);
  if (!byVersion) {
    byVersion = new Map();
    locked.set(catalog, byVersion);
  }
  let result = byVersion.get(version);
  if (!result) {
    const keep = <T extends { catalogSince?: string }>(record: Record<string, T>): Record<string, T> =>
      Object.fromEntries(Object.entries(record).filter(([, entity]) => !addedAfter(entity, version)));
    result = {
      ...catalog,
      version,
      versions: knownCatalogVersions(catalog).filter(
        (known) => compareCatalogVersions(known, version) <= 0,
      ),
      chapters: keep(catalog.chapters),
      killers: keep(catalog.killers),
      survivors: keep(catalog.survivors),
      perks: keep(catalog.perks),
      items: keep(catalog.items),
      itemAddons: keep(catalog.itemAddons),
      powerAddons: keep(catalog.powerAddons),
      offerings: keep(catalog.offerings),
      maps: keep(catalog.maps),
    };
    byVersion.set(version, result);
  }
  return result;
}
