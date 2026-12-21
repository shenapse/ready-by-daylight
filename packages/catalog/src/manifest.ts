import type { EntityCategory, GameCatalog } from './types.js';
import { CATALOG } from './data/catalog.js';

/** Killers also have a full-body portrait, drawn beside their build on the Build Sheets. */
export type IconManifestCategory = Exclude<EntityCategory, 'chapter'> | 'killer_portrait';

export interface IconManifestEntry {
  category: IconManifestCategory;
  slug: string;
  iconPath: string;
  name: string;
}

export interface IconManifest {
  catalogVersion: string;
  generatedAt: string;
  total: number;
  byCategory: Record<Exclude<EntityCategory, 'chapter'>, Record<string, string>>;
  /** Killer slug -> path of the full-body portrait. */
  killerPortraits: Record<string, string>;
  entries: IconManifestEntry[];
}

export function killerPortraitPath(killerSlug: string): string {
  return `killers/portrait/${killerSlug}.webp`;
}

export function buildIconManifest(catalog: GameCatalog = CATALOG): IconManifest {
  const byCategory: IconManifest['byCategory'] = {
    killer: {},
    survivor: {},
    perk: {},
    item: {},
    item_addon: {},
    power_addon: {},
    offering: {},
    map: {},
  };
  const killerPortraits: Record<string, string> = {};
  const entries: IconManifestEntry[] = [];

  for (const k of Object.values(catalog.killers)) {
    const iconPath = k.iconKey ?? `killers/${k.slug}.webp`;
    byCategory.killer[k.slug] = iconPath;
    entries.push({ category: 'killer', slug: k.slug, iconPath, name: k.names.en ?? k.slug });
  }
  for (const k of Object.values(catalog.killers)) {
    const iconPath = killerPortraitPath(k.slug);
    killerPortraits[k.slug] = iconPath;
    entries.push({ category: 'killer_portrait', slug: k.slug, iconPath, name: k.names.en ?? k.slug });
  }
  for (const s of Object.values(catalog.survivors)) {
    const iconPath = s.iconKey ?? `survivors/${s.slug}.webp`;
    byCategory.survivor[s.slug] = iconPath;
    entries.push({ category: 'survivor', slug: s.slug, iconPath, name: s.names.en ?? s.slug });
  }
  for (const p of Object.values(catalog.perks)) {
    const iconPath = p.iconKey ?? `perks/${p.role}/${p.slug}.webp`;
    byCategory.perk[p.slug] = iconPath;
    entries.push({ category: 'perk', slug: p.slug, iconPath, name: p.names.en ?? p.slug });
  }
  for (const i of Object.values(catalog.items)) {
    const iconPath = i.iconKey ?? `items/${i.slug}.webp`;
    byCategory.item[i.slug] = iconPath;
    entries.push({ category: 'item', slug: i.slug, iconPath, name: i.names.en ?? i.slug });
  }
  for (const a of Object.values(catalog.itemAddons)) {
    const iconPath = a.iconKey ?? `item_addons/${a.slug}.webp`;
    byCategory.item_addon[a.slug] = iconPath;
    entries.push({ category: 'item_addon', slug: a.slug, iconPath, name: a.names.en ?? a.slug });
  }
  for (const pa of Object.values(catalog.powerAddons)) {
    const iconPath = pa.iconKey ?? `power_addons/${pa.killerSlug}/${pa.slug}.webp`;
    byCategory.power_addon[pa.slug] = iconPath;
    entries.push({
      category: 'power_addon',
      slug: pa.slug,
      iconPath,
      name: pa.names.en ?? pa.slug,
    });
  }
  for (const o of Object.values(catalog.offerings)) {
    const iconPath = o.iconKey ?? `offerings/${o.slug}.webp`;
    byCategory.offering[o.slug] = iconPath;
    entries.push({ category: 'offering', slug: o.slug, iconPath, name: o.names.en ?? o.slug });
  }
  for (const m of Object.values(catalog.maps)) {
    const iconPath = `maps/${m.slug}.webp`;
    byCategory.map[m.slug] = iconPath;
    entries.push({ category: 'map', slug: m.slug, iconPath, name: m.names.en ?? m.slug });
  }

  return {
    catalogVersion: catalog.version,
    generatedAt: new Date().toISOString(),
    total: entries.length,
    byCategory,
    killerPortraits,
    entries,
  };
}
