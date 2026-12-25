import type { GameCatalog, LocalizedText } from './types.js';
import { CATALOG, validateCatalogLocales } from './data/catalog.js';

export * from './types.js';

export {
  CATALOG_SECTION_KEYS,
  CATEGORY_SECTIONS,
  ENTITY_CATEGORIES,
  LOCALE_ALIASES,
  LOCALE_DICTIONARIES,
  LOCALE_READINGS,
  getAllEntityAliases,
  getLocaleAliases,
  getLocaleDictionary,
  getLocaleReadings,
  type CatalogLocaleDictionary,
  type CatalogLocaleValidationResult,
  type CatalogSectionKey,
  type EntityAlias,
  type LocaleAliases,
  type LocaleCoverageReport,
  type LocaleReadings,
  type LocaleSectionCoverage,
} from './locales/index.js';

export { lookupLocale } from './locales/lookup.js';

export {
  searchCatalog,
  findClosestEntitySlugs,
  normalizeSearchText,
  compactSearchText,
  foldKana,
  levenshteinDistance,
} from './search.js';

export { getEntityTerms, type EntityTerm, type EntityTermKind } from './search-terms.js';

export {
  resolveLegacyBbdSlug,
  normalizeLookupKey,
  compactLookupKey,
  ENTITY_ALIASES,
} from './legacy-bbd.js';

export { getFormerPerkNames, PERK_FORMER_NAMES, PERK_NAMES, perkNameKey, resolvePerkName } from './perk-names.js';

export { compareNames } from './name-order.js';

export { renderEntityIconSvg, getEntitySvgDataUri } from './icons.js';

export {
  buildIconManifest,
  killerPortraitPath,
  type IconManifest,
  type IconManifestCategory,
  type IconManifestEntry,
} from './manifest.js';

export { validateCatalogLocales };

export function getCatalog(): GameCatalog {
  return CATALOG;
}

export function resolveLocalizedText(
  text: LocalizedText | undefined | null,
  locale = 'en',
  fallbackLocale = 'en',
): string {
  if (!text) return '';
  if (typeof text === 'string') return text;
  if (text[locale]) return text[locale];
  const baseLang = locale.split('-')[0];
  if (baseLang && text[baseLang]) return text[baseLang];
  if (text[fallbackLocale]) return text[fallbackLocale];
  const first = Object.values(text)[0];
  return first ?? '';
}

export function resolveEntityName(
  entity: { slug: string; names: Record<string, string> },
  locale = 'en',
): string {
  return resolveLocalizedText(entity.names, locale, 'en') || entity.slug;
}
