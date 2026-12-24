import { compareNames, getCatalog, ITEM_TYPES, type ItemType, type Rarity, resolveEntityName } from '@rbd/catalog';

/** Higher rarities first; seasonal event items come after standard tiers. */
const RARITY_RANK: Record<Rarity, number> = {
  ultra_rare: 0,
  very_rare: 1,
  rare: 2,
  uncommon: 3,
  common: 4,
  event: 5,
};

const ITEM_TYPE_RANK: Record<ItemType, number> = {
  med_kit: 0,
  toolbox: 1,
  flashlight: 2,
  key: 3,
  map: 4,
  firecracker: 5,
};

const STATUS_RANK = {
  allowed: 0,
  banned: 1,
  out_of_pool: 2,
} as const;

export const ITEM_TYPE_ICON_SLUGS: Record<ItemType, string> = {
  med_kit: 'first_aid_kit',
  toolbox: 'toolbox',
  flashlight: 'flashlight',
  key: 'skeleton_key',
  map: 'map',
  firecracker: 'chinese_firecracker',
};

export function rarityRank(rarity?: Rarity): number {
  return rarity ? RARITY_RANK[rarity] : 6;
}

export function itemTypeRank(itemType?: ItemType): number {
  return itemType ? ITEM_TYPE_RANK[itemType] : ITEM_TYPES.length;
}

export function compareRarityDesc(a?: Rarity, b?: Rarity): number {
  return rarityRank(a) - rarityRank(b);
}

/** Killers by the name shown in `locale`. Rulesets hold them in the order of the catalog or of a file. */
export function sortKillerSlugs(slugs: readonly string[], locale: string): string[] {
  return [...slugs].sort((a, b) => compareKillers(a, b, locale));
}

/** `sortKillerSlugs` for entries that are each about one killer. */
export function sortByKiller<T extends { killerSlug: string }>(entries: readonly T[], locale: string): T[] {
  return [...entries].sort((a, b) => compareKillers(a.killerSlug, b.killerSlug, locale));
}

function compareKillers(a: string, b: string, locale: string): number {
  const { killers } = getCatalog();
  const name = (slug: string) => (Object.hasOwn(killers, slug) ? resolveEntityName(killers[slug]!, locale) : slug);
  return compareNames(name(a), name(b), locale);
}

export interface OrderablePickerItem {
  slug: string;
  displayName: string;
  score: number;
  status: 'allowed' | 'banned' | 'out_of_pool';
  rarity?: Rarity;
  itemType?: ItemType;
}

/**
 * Orders slot picker entries: grouped by item type (when present), then by rule status (or search
 * relevance when a query is active), then higher rarity first, then localized name.
 */
export function sortPickerItems<T extends OrderablePickerItem>(
  items: readonly T[],
  hasSearchQuery: boolean,
  locale: string,
): T[] {
  return [...items].sort((a, b) => {
    if (hasSearchQuery && b.score !== a.score) {
      return b.score - a.score;
    }
    return (
      itemTypeRank(a.itemType) - itemTypeRank(b.itemType) ||
      (!hasSearchQuery ? STATUS_RANK[a.status] - STATUS_RANK[b.status] : 0) ||
      compareRarityDesc(a.rarity, b.rarity) ||
      compareNames(a.displayName, b.displayName, locale) ||
      a.slug.localeCompare(b.slug)
    );
  });
}

export interface ItemTypeGroup<T> {
  itemType: ItemType;
  items: T[];
}

/** Buckets entries in canonical `ITEM_TYPES` order, omitting empty types. */
export function groupByItemType<T>(
  items: readonly T[],
  getItemType: (item: T) => ItemType | undefined,
): ItemTypeGroup<T>[] {
  const buckets = new Map<ItemType, T[]>();
  for (const item of items) {
    const type = getItemType(item);
    if (!type) continue;
    const list = buckets.get(type);
    if (list) list.push(item);
    else buckets.set(type, [item]);
  }
  return ITEM_TYPES.flatMap((itemType) => {
    const grouped = buckets.get(itemType);
    return grouped && grouped.length > 0 ? [{ itemType, items: grouped }] : [];
  });
}
