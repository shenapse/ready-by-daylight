import { compareNames, getCatalog, resolveEntityName } from '@rbd/catalog';
import { type CompiledKiller, isTemporaryChange, normalStatus } from '@rbd/core';

/** The maps of one killer's matches, emergency bans included. */
export interface KillerMaps {
  /** Every map of the pool can be played. */
  unrestricted: boolean;
  /** The maps that can be played. */
  allowed: string[];
  /** The maps that only the hotfix takes away: the killer could play them without it. */
  hotfixed: string[];
  /** The maps that only the hotfix lets the killer play, among `allowed`. */
  permitted: string[];
}

export function killerMaps({ mapsRestricted, mapList, maps }: Pick<CompiledKiller, 'mapsRestricted' | 'mapList' | 'maps'>): KillerMaps {
  // What the files say about a map that the hotfix rules on.
  const normally = (slug: string) => normalStatus('banned', maps.provenance?.[slug]);
  const byHotfix = (slug: string) => maps.provenance?.[slug]?.layer === 'hotfix';
  const banned = maps.banned.filter((slug) => !byHotfix(slug) || normally(slug) !== 'out_of_pool');
  return {
    // A blacklist of maps that are out of the pool anyway takes nothing away.
    unrestricted: maps.allowed.length > 0 && banned.length === 0 && (!mapsRestricted || mapList?.list === 'blacklist'),
    allowed: maps.allowed,
    // The killer's own list is checked first, so the hotfix is named only where nothing else bans the map.
    hotfixed: banned.filter((slug) => byHotfix(slug) && normally(slug) === 'allowed'),
    permitted: maps.allowed.filter((slug) => isTemporaryChange('allowed', maps.provenance?.[slug])),
  };
}

export const mapName = (slug: string, locale: string): string => {
  const map = getCatalog().maps[slug];
  return map ? resolveEntityName(map, locale) : slug;
};

export const sortMaps = (slugs: readonly string[], locale: string): string[] =>
  [...slugs].sort((a, b) => compareNames(mapName(a, locale), mapName(b, locale), locale));
