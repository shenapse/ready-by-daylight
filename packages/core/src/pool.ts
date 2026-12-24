import type { GameCatalog } from '@rbd/catalog';
import { poolMapList } from './map-list.js';
import { POOL_PATH } from './paths.js';
import type { PoolDoc } from './schema.js';
import type { YamlSource } from './source.js';
import {
  type CompiledPool,
  POOL_CATEGORIES,
  type PoolCategory,
  type RuleProvenance,
} from './types.js';
import { addedAfter } from './catalog-lock.js';
import { compareStrings, lookup } from './util.js';

export interface ResolvedPool {
  compiled: CompiledPool;
  /** Why each removed entity is out of the pool, keyed by slug. */
  removed: Record<PoolCategory, Map<string, RuleProvenance>>;
}

interface PooledEntity {
  slug: string;
  chapterSlug: string;
  releaseDate: string;
  catalogSince?: string;
}

/** Everything the pool can hold or leave out. */
export const pooledEntities = (catalog: GameCatalog): Record<PoolCategory, PooledEntity[]> => ({
  killers: Object.values(catalog.killers),
  perks: Object.values(catalog.perks),
  items: Object.values(catalog.items),
  addons: [...Object.values(catalog.itemAddons), ...Object.values(catalog.powerAddons)],
  offerings: Object.values(catalog.offerings),
  maps: Object.values(catalog.maps),
});

const byCategory = <T>(make: (category: PoolCategory) => T): Record<PoolCategory, T> =>
  Object.fromEntries(POOL_CATEGORIES.map((c) => [c, make(c)])) as Record<PoolCategory, T>;

const firstIndexMap = (values: readonly string[]): Map<string, number> => {
  const index = new Map<string, number>();
  for (let i = 0; i < values.length; i++) {
    const value = values[i]!;
    if (!index.has(value)) index.set(value, i);
  }
  return index;
};

export function resolvePool(
  catalog: GameCatalog,
  pool: PoolDoc = {},
  source?: YamlSource,
): ResolvedPool {
  const untilChapter = pool.until_chapter ? lookup(catalog.chapters, pool.until_chapter) : undefined;
  const excluded = pool.exclude_chapters ?? [];
  const excludedIndex = firstIndexMap(excluded);
  const disabled = byCategory((category) => pool[`disabled_${category}`] ?? []);
  const included = byCategory((category) => pool[`include_${category}`] ?? []);
  const mapList = poolMapList(pool);
  if (mapList?.list === 'blacklist') disabled.maps = mapList.slugs;
  const mapWhitelist = mapList?.list === 'whitelist' ? new Set(mapList.slugs) : undefined;
  const selectedFromCatalog = pool.selected_from_catalog ?? catalog.version;
  const removed = byCategory(() => new Map<string, RuleProvenance>());
  const entities = pooledEntities(catalog);

  const cutoffReason = (entity: PooledEntity): string | undefined => {
    if (addedAfter(entity, selectedFromCatalog)) {
      return `Added in catalog ${entity.catalogSince}, after the pool selection (selected_from_catalog ${selectedFromCatalog}); include it to adopt it`;
    }
    const chapter = lookup(catalog.chapters, entity.chapterSlug);
    if (untilChapter) {
      const tooNew = chapter
        ? chapter.order > untilChapter.order
        : entity.releaseDate > untilChapter.releaseDate;
      if (tooNew) return `Released in ${entity.chapterSlug}, after until_chapter ${untilChapter.slug}`;
    }
    if (pool.until_date && entity.releaseDate > pool.until_date) {
      return `Released on ${entity.releaseDate}, after until_date ${pool.until_date}`;
    }
    const excludedPos = excludedIndex.get(entity.chapterSlug);
    if (excludedPos !== undefined) {
      const comment = source?.commentAt(['exclude_chapters', excludedPos]);
      return comment ?? `Chapter ${entity.chapterSlug} is listed in exclude_chapters`;
    }
    return undefined;
  };

  for (const category of POOL_CATEGORIES) {
    const path = category === 'maps' && mapList?.list === 'blacklist' ? mapList.path : [`disabled_${category}`];
    const disabledIndex = firstIndexMap(disabled[category]);
    const includedSet = new Set(included[category]);
    for (const entity of entities[category]) {
      const index = disabledIndex.get(entity.slug);
      // An explicit exclusion wins; an inclusion (pool exception) overrides every cutoff. The map
      // whitelist only narrows the pool: a listed map must still pass the cutoffs or be included.
      const reason =
        index !== undefined
          ? (source?.commentAt([...path, index]) ?? `Listed in ${path.join('.')}`)
          : category === 'maps' && mapWhitelist && !mapWhitelist.has(entity.slug)
            ? 'Not listed in maps.whitelist'
            : includedSet.has(entity.slug)
              ? undefined
              : cutoffReason(entity);
      if (reason) {
        removed[category].set(entity.slug, {
          status: 'out_of_pool',
          layer: 'pool',
          file: POOL_PATH,
          reason,
        });
      }
    }
  }

  return {
    removed,
    compiled: {
      selectedFromCatalog,
      untilChapter: pool.until_chapter,
      untilDate: pool.until_date,
      excludeChapters: excluded,
      disabled,
      included,
      ...(mapList && { mapList: { list: mapList.list, slugs: mapList.slugs } }),
      outOfPool: byCategory((category) => [...removed[category].keys()].sort(compareStrings)),
    },
  };
}
