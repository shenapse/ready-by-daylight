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
  version: '2026.12.1',
  versions: ['2026.12.1'],
  updatedAt: '2026-12-19',
  chapters: applyLocaleOverlays<ChapterEntity>('chapters', CHAPTERS),
  killers: applyLocaleOverlays<KillerEntity>('killers', KILLERS),
  survivors: applyLocaleOverlays<SurvivorEntity>('survivors', SURVIVORS),
  perks: applyLocaleOverlays<PerkEntity>('perks', PERKS),
  items: applyLocaleOverlays<ItemEntity>('items', ITEMS),
  itemAddons: applyLocaleOverlays<ItemAddonEntity>('itemAddons', ITEM_ADDONS),
  powerAddons: applyLocaleOverlays<PowerAddonEntity>('powerAddons', POWER_ADDONS),
  offerings: applyLocaleOverlays<OfferingEntity>('offerings', OFFERINGS),
  maps: applyLocaleOverlays<MapEntity>('maps', MAPS),
};

export function validateCatalogLocales(): CatalogLocaleValidationResult {
  return validateCatalogLocalesWithCatalog(CATALOG);
}
