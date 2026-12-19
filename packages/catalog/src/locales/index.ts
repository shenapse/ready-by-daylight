import enLocale from '../../data/locales/en.json' with { type: 'json' };
import jaLocale from '../../data/locales/ja.json' with { type: 'json' };
import koLocale from '../../data/locales/ko.json' with { type: 'json' };
import frLocale from '../../data/locales/fr.json' with { type: 'json' };
import deLocale from '../../data/locales/de.json' with { type: 'json' };
import esLocale from '../../data/locales/es.json' with { type: 'json' };
import ptBrLocale from '../../data/locales/pt-BR.json' with { type: 'json' };
import ruLocale from '../../data/locales/ru.json' with { type: 'json' };
import plLocale from '../../data/locales/pl.json' with { type: 'json' };
import zhHansLocale from '../../data/locales/zh-Hans.json' with { type: 'json' };
import zhHantLocale from '../../data/locales/zh-Hant.json' with { type: 'json' };
import itLocale from '../../data/locales/it.json' with { type: 'json' };
import trLocale from '../../data/locales/tr.json' with { type: 'json' };
import thLocale from '../../data/locales/th.json' with { type: 'json' };

import { SUPPORTED_GAME_LOCALES, type GameCatalog, type GameLocaleCode } from '../types.js';

export type CatalogSectionKey =
  | 'chapters'
  | 'killers'
  | 'survivors'
  | 'perks'
  | 'items'
  | 'itemAddons'
  | 'powerAddons'
  | 'offerings'
  | 'maps';

export const CATALOG_SECTION_KEYS: readonly CatalogSectionKey[] = [
  'chapters',
  'killers',
  'survivors',
  'perks',
  'items',
  'itemAddons',
  'powerAddons',
  'offerings',
  'maps',
] as const;

export type CatalogLocaleDictionary = Record<CatalogSectionKey, Record<string, string>>;

export const LOCALE_DICTIONARIES: Record<GameLocaleCode, CatalogLocaleDictionary> = {
  en: enLocale as CatalogLocaleDictionary,
  ja: jaLocale as CatalogLocaleDictionary,
  ko: koLocale as CatalogLocaleDictionary,
  fr: frLocale as CatalogLocaleDictionary,
  de: deLocale as CatalogLocaleDictionary,
  es: esLocale as CatalogLocaleDictionary,
  'pt-BR': ptBrLocale as CatalogLocaleDictionary,
  ru: ruLocale as CatalogLocaleDictionary,
  pl: plLocale as CatalogLocaleDictionary,
  'zh-Hans': zhHansLocale as CatalogLocaleDictionary,
  'zh-Hant': zhHantLocale as CatalogLocaleDictionary,
  it: itLocale as CatalogLocaleDictionary,
  tr: trLocale as CatalogLocaleDictionary,
  th: thLocale as CatalogLocaleDictionary,
};

export function getLocaleDictionary(locale: string): CatalogLocaleDictionary | undefined {
  if (locale in LOCALE_DICTIONARIES) {
    return LOCALE_DICTIONARIES[locale as GameLocaleCode];
  }
  const base = locale.split('-')[0];
  if (base && base in LOCALE_DICTIONARIES) {
    return LOCALE_DICTIONARIES[base as GameLocaleCode];
  }
  return undefined;
}

export interface LocaleSectionCoverage {
  translated: number;
  total: number;
  percentage: number;
}

export interface LocaleCoverageReport {
  locale: GameLocaleCode;
  translated: number;
  total: number;
  percentage: number;
  bySection: Record<CatalogSectionKey, LocaleSectionCoverage>;
  unknownKeys: string[];
  emptyValues: string[];
}

export interface CatalogLocaleValidationResult {
  valid: boolean;
  totalEntities: number;
  locales: Record<GameLocaleCode, LocaleCoverageReport>;
  errors: string[];
}

const SLUG_PATTERN = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;

export function validateCatalogLocalesWithCatalog(
  catalog: GameCatalog,
): CatalogLocaleValidationResult {
  const errors: string[] = [];
  let totalEntities = 0;

  for (const section of CATALOG_SECTION_KEYS) {
    totalEntities += Object.keys(catalog[section]).length;
  }

  const locales = {} as Record<GameLocaleCode, LocaleCoverageReport>;

  for (const locale of SUPPORTED_GAME_LOCALES) {
    const dict = LOCALE_DICTIONARIES[locale];
    const bySection = {} as Record<CatalogSectionKey, LocaleSectionCoverage>;
    const unknownKeys: string[] = [];
    const emptyValues: string[] = [];
    let translatedTotal = 0;

    if (!dict || typeof dict !== 'object') {
      errors.push(`Missing locale dictionary for "${locale}"`);
      continue;
    }

    for (const section of CATALOG_SECTION_KEYS) {
      const sectionEntities = catalog[section];
      const entitySlugs = Object.keys(sectionEntities);
      const sectionDict = dict[section];

      if (!sectionDict || typeof sectionDict !== 'object') {
        errors.push(`Locale "${locale}" is missing section "${section}"`);
        bySection[section] = { translated: 0, total: entitySlugs.length, percentage: 0 };
        continue;
      }

      for (const [key, value] of Object.entries(sectionDict)) {
        if (!SLUG_PATTERN.test(key)) {
          const msg = `${locale}:${section}.${key} (malformed slug)`;
          unknownKeys.push(msg);
          errors.push(`Malformed slug key in locale "${locale}": ${section}.${key}`);
        } else if (!(key in sectionEntities)) {
          const msg = `${locale}:${section}.${key}`;
          unknownKeys.push(msg);
          errors.push(`Unknown entity slug in locale "${locale}": ${section}.${key}`);
        }
        if (typeof value !== 'string' || value.trim().length === 0) {
          const msg = `${locale}:${section}.${key}`;
          emptyValues.push(msg);
          errors.push(`Empty or non-string translation in locale "${locale}": ${section}.${key}`);
        }
      }

      let translatedInSection = 0;
      for (const slug of entitySlugs) {
        const entity = sectionEntities[slug];
        const val = sectionDict[slug] ?? entity?.names[locale];
        if (typeof val === 'string' && val.trim().length > 0) {
          translatedInSection += 1;
        }
      }

      translatedTotal += translatedInSection;
      const pct =
        entitySlugs.length === 0
          ? 100
          : Math.round((translatedInSection / entitySlugs.length) * 10000) / 100;
      bySection[section] = {
        translated: translatedInSection,
        total: entitySlugs.length,
        percentage: pct,
      };
    }

    const percentage =
      totalEntities === 0 ? 100 : Math.round((translatedTotal / totalEntities) * 10000) / 100;

    locales[locale] = {
      locale,
      translated: translatedTotal,
      total: totalEntities,
      percentage,
      bySection,
      unknownKeys,
      emptyValues,
    };
  }

  return {
    valid: errors.length === 0,
    totalEntities,
    locales,
    errors,
  };
}
