import type { KillerDoc, MapListDoc, PoolDoc } from './schema.js';
import type { YamlPath } from './source.js';
import type { CompiledPool, MapList } from './types.js';

/** A list of maps as its file writes it. `path` leads to the list. */
export interface AuthoredMapList extends MapList {
  path: YamlPath;
}

const inBlock = ({ whitelist, blacklist }: MapListDoc): AuthoredMapList | undefined =>
  whitelist
    ? { list: 'whitelist', slugs: whitelist, path: ['maps', 'whitelist'] }
    : blacklist && { list: 'blacklist', slugs: blacklist, path: ['maps', 'blacklist'] };

/** The list of maps in a killer file. An empty plain list restricts nothing, so it does not count as one. */
export function killerMapList(maps: KillerDoc['maps']): AuthoredMapList | undefined {
  if (!Array.isArray(maps)) return maps && inBlock(maps);
  return maps.length > 0 ? { list: 'whitelist', slugs: maps, path: ['maps'] } : undefined;
}

/** The list of maps in `pool.yaml`. The parser refuses a `disabled_maps` with entries next to a list in `maps`. */
export function poolMapList({ maps, disabled_maps: disabled = [] }: Pick<PoolDoc, 'maps' | 'disabled_maps'>): AuthoredMapList | undefined {
  return (maps && inBlock(maps)) ?? (disabled.length > 0 ? { list: 'blacklist', slugs: disabled, path: ['disabled_maps'] } : undefined);
}

/** The list of maps of a compiled pool, also of one compiled before it was recorded. */
export const compiledPoolMapList = ({ mapList, disabled }: Pick<CompiledPool, 'mapList' | 'disabled'>): MapList | undefined =>
  mapList ?? (disabled.maps.length > 0 ? { list: 'blacklist', slugs: disabled.maps } : undefined);
