import { type CompiledKiller, type CompiledPool, compiledPoolMapList } from '@rbd/core';

/** Which maps can be played, in the shorter wording. `only` without any slug: no map at all. */
export interface MapRule {
  kind: 'all' | 'only' | 'except';
  slugs: string[];
}

/** The maps of one killer's matches, emergency bans included. Those outside the pool are not mentioned. */
export function killerMapRule({ mapsRestricted, mapList, maps }: Pick<CompiledKiller, 'mapsRestricted' | 'mapList' | 'maps'>): MapRule {
  if ((mapsRestricted && mapList?.list !== 'blacklist') || maps.allowed.length === 0) return { kind: 'only', slugs: maps.allowed };
  return maps.banned.length > 0 ? { kind: 'except', slugs: maps.banned } : { kind: 'all', slugs: [] };
}

/** What `pool.yaml` lists. Maps that a cutoff leaves out are not mentioned. */
export function poolMapRule(pool: Pick<CompiledPool, 'mapList' | 'disabled' | 'outOfPool'>): MapRule | undefined {
  const mapList = compiledPoolMapList(pool);
  if (mapList?.list === 'whitelist') return { kind: 'only', slugs: mapList.slugs.filter((slug) => !pool.outOfPool.maps.includes(slug)) };
  return mapList && mapList.slugs.length > 0 ? { kind: 'except', slugs: mapList.slugs } : undefined;
}
