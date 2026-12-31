import { compareNames, getCatalog, resolveEntityName } from '@rbd/catalog';
import type { CompiledKiller } from '@rbd/core';

/** The maps of one killer's matches, emergency bans included. */
export interface KillerMaps {
  /** Every map of the pool can be played. */
  unrestricted: boolean;
  /** The maps that can be played. */
  allowed: string[];
  /** The maps that only the hotfix takes away: the killer could play them without it. */
  hotfixed: string[];
}

export function killerMaps({ mapsRestricted, mapList, maps }: Pick<CompiledKiller, 'mapsRestricted' | 'mapList' | 'maps'>): KillerMaps {
  return {
    // A blacklist of maps that are out of the pool anyway takes nothing away.
    unrestricted: maps.allowed.length > 0 && maps.banned.length === 0 && (!mapsRestricted || mapList?.list === 'blacklist'),
    allowed: maps.allowed,
    // The killer's own list is checked first, so the hotfix is named only where nothing else bans the map.
    hotfixed: maps.banned.filter((slug) => maps.provenance?.[slug]?.layer === 'hotfix'),
  };
}

export const mapName = (slug: string, locale: string): string => {
  const map = getCatalog().maps[slug];
  return map ? resolveEntityName(map, locale) : slug;
};

export const sortMaps = (slugs: readonly string[], locale: string): string[] =>
  [...slugs].sort((a, b) => compareNames(mapName(a, locale), mapName(b, locale), locale));
