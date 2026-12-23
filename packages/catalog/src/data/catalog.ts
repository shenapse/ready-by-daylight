import {
  SUPPORTED_GAME_LOCALES,
  type ChapterEntity,
  type GameCatalog,
  type ItemAddonEntity,
  type ItemEntity,
  type KillerEntity,
  type MapEntity,
  type OfferingEntity,
  type PerkEntity,
  type PowerAddonEntity,
  type SurvivorEntity,
} from '../types.js';
import {
  LOCALE_DICTIONARIES,
  validateCatalogLocalesWithCatalog,
  type CatalogLocaleValidationResult,
  type CatalogSectionKey,
} from '../locales/index.js';
import { CHAPTERS } from './chapters.js';
import { KILLERS } from './killers.js';
import { SURVIVORS } from './survivors.js';
import { PERKS } from './perks.js';
import { ITEMS, ITEM_ADDONS } from './items.js';
import { POWER_ADDONS } from './power-addons.js';
import { OFFERINGS } from './offerings.js';
import { MAPS } from './maps.js';
import generated from '../../data/dbd-assets.generated.json' with { type: 'json' };

/**
 * Game data from github.com/shenapse/dbd-assets that the lists above do not have, written by
 * `pnpm catalog:sync`. It never repeats an entry of the lists above.
 */
const GENERATED = generated as unknown as {
  chapters: ChapterEntity[];
  killers: KillerEntity[];
  perks: PerkEntity[];
  powerAddons: PowerAddonEntity[];
  maps: MapEntity[];
};

function withGenerated<T extends { slug: string }>(base: Record<string, T>, added: readonly T[]): Record<string, T> {
  const merged = { ...base };
  for (const entity of added) {
    if (entity.slug in merged) throw new Error(`dbd-assets.generated.json repeats ${entity.slug}`);
    merged[entity.slug] = entity;
  }
  return merged;
}

function applyLocaleOverlays<T extends { slug: string; names: Record<string, string> }>(
  section: CatalogSectionKey,
  base: Record<string, T>,
): Record<string, T> {
  const result: Record<string, T> = {};

  for (const [slug, entity] of Object.entries(base)) {
    const names: Record<string, string> = { ...entity.names };
    for (const locale of SUPPORTED_GAME_LOCALES) {
      const translated = LOCALE_DICTIONARIES[locale]?.[section]?.[slug];
      if (translated && translated.trim().length > 0) {
        names[locale] = translated;
      }
    }
    result[slug] = {
      ...entity,
      names,
    };
  }

  return result;
}

export const CATALOG: GameCatalog = {
  version: '2026.9.30',
  versions: ['2026.9.30'],
  updatedAt: '2026-09-30',
  chapters: applyLocaleOverlays<ChapterEntity>('chapters', withGenerated(CHAPTERS, GENERATED.chapters)),
  killers: applyLocaleOverlays<KillerEntity>('killers', withGenerated(KILLERS, GENERATED.killers)),
  survivors: applyLocaleOverlays<SurvivorEntity>('survivors', SURVIVORS),
  perks: applyLocaleOverlays<PerkEntity>('perks', withGenerated(PERKS, GENERATED.perks)),
  items: applyLocaleOverlays<ItemEntity>('items', ITEMS),
  itemAddons: applyLocaleOverlays<ItemAddonEntity>('itemAddons', ITEM_ADDONS),
  powerAddons: applyLocaleOverlays<PowerAddonEntity>('powerAddons', withGenerated(POWER_ADDONS, GENERATED.powerAddons)),
  offerings: applyLocaleOverlays<OfferingEntity>('offerings', OFFERINGS),
  maps: applyLocaleOverlays<MapEntity>('maps', withGenerated(MAPS, GENERATED.maps)),
};

export function validateCatalogLocales(): CatalogLocaleValidationResult {
  return validateCatalogLocalesWithCatalog(CATALOG);
}
