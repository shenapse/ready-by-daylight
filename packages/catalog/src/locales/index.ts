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

import enAliases from '../../data/aliases/en.json' with { type: 'json' };
import jaAliases from '../../data/aliases/ja.json' with { type: 'json' };
import koAliases from '../../data/aliases/ko.json' with { type: 'json' };
import frAliases from '../../data/aliases/fr.json' with { type: 'json' };
import deAliases from '../../data/aliases/de.json' with { type: 'json' };
import esAliases from '../../data/aliases/es.json' with { type: 'json' };
import ptBrAliases from '../../data/aliases/pt-BR.json' with { type: 'json' };
import ruAliases from '../../data/aliases/ru.json' with { type: 'json' };
import plAliases from '../../data/aliases/pl.json' with { type: 'json' };
import zhHansAliases from '../../data/aliases/zh-Hans.json' with { type: 'json' };
import zhHantAliases from '../../data/aliases/zh-Hant.json' with { type: 'json' };
import itAliases from '../../data/aliases/it.json' with { type: 'json' };
import trAliases from '../../data/aliases/tr.json' with { type: 'json' };
import thAliases from '../../data/aliases/th.json' with { type: 'json' };

import jaReadings from '../../data/readings/ja.json' with { type: 'json' };

import {
  SUPPORTED_GAME_LOCALES,
  type EntityCategory,
  type GameCatalog,
  type GameLocaleCode,
} from '../types.js';
import { lookupLocale } from './lookup.js';

/*
 * The only place where the data of a language is registered. Names (`data/locales`) and aliases
 * (`data/aliases`, `{}` while there are none) have a file for every supported locale, both kept up to
 * date by `pnpm catalog:sync`; readings (`data/readings`) are optional. To add readings, write the JSON
 * file, then import and list it here. `pnpm i18n:check` validates them all.
 */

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
  return lookupLocale<CatalogLocaleDictionary>(LOCALE_DICTIONARIES, locale);
}

/** The section of the catalog and of the locale dictionaries that holds each category. */
export const CATEGORY_SECTIONS = {
  chapter: 'chapters',
  killer: 'killers',
  survivor: 'survivors',
  perk: 'perks',
  item: 'items',
  item_addon: 'itemAddons',
  power_addon: 'powerAddons',
  offering: 'offerings',
  map: 'maps',
} as const satisfies Record<EntityCategory, CatalogSectionKey>;

export const ENTITY_CATEGORIES = Object.keys(CATEGORY_SECTIONS) as EntityCategory[];

/** Category -> slug -> what players of one language call the entity besides its name. */
export type LocaleAliases = Readonly<
  Partial<Record<EntityCategory, Readonly<Record<string, readonly string[]>>>>
>;

/** Name as displayed -> how it is read, for names whose spelling does not tell their order. */
export type LocaleReadings = Readonly<Record<string, string>>;

export const LOCALE_ALIASES: Readonly<Record<GameLocaleCode, LocaleAliases>> = {
  en: enAliases,
  ja: jaAliases,
  ko: koAliases,
  fr: frAliases,
  de: deAliases,
  es: esAliases,
  'pt-BR': ptBrAliases,
  ru: ruAliases,
  pl: plAliases,
  'zh-Hans': zhHansAliases,
  'zh-Hant': zhHantAliases,
  it: itAliases,
  tr: trAliases,
  th: thAliases,
};

export const LOCALE_READINGS: Readonly<Partial<Record<GameLocaleCode, LocaleReadings>>> = {
  ja: jaReadings,
};

export function getLocaleAliases(locale: string): LocaleAliases | undefined {
  return lookupLocale<LocaleAliases>(LOCALE_ALIASES, locale);
}

export function getLocaleReadings(locale: string): LocaleReadings | undefined {
  return lookupLocale<LocaleReadings>(LOCALE_READINGS, locale);
}

export interface EntityAlias {
  locale: GameLocaleCode;
  alias: string;
}

/** The aliases of one entity in every registered language. */
export function getAllEntityAliases(category: EntityCategory, slug: string): EntityAlias[] {
  return (Object.entries(LOCALE_ALIASES) as [GameLocaleCode, LocaleAliases][]).flatMap(
    ([locale, aliases]) => {
      const bySlug = aliases[category];
      if (!bySlug || !Object.hasOwn(bySlug, slug)) return [];
      return bySlug[slug]!.map((alias) => ({ locale, alias }));
    },
  );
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

const isBlank = (value: unknown): boolean => typeof value !== 'string' || value.trim().length === 0;

/** Ignores case, width and punctuation, in any script. */
export const aliasKey = (alias: string): string =>
  alias.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, '');

/** Problems of the alias files: unknown categories or slugs, empty, repeated or ambiguous aliases. */
export function validateLocaleAliases(
  catalog: GameCatalog,
  registry: Readonly<Record<string, LocaleAliases>> = LOCALE_ALIASES,
): string[] {
  const errors: string[] = [];
  for (const [locale, categories] of Object.entries(registry)) {
    for (const [category, bySlug] of Object.entries(categories)) {
      if (!Object.hasOwn(CATEGORY_SECTIONS, category)) {
        errors.push(`Unknown category in aliases of "${locale}": ${category}`);
        continue;
      }
      const entities = catalog[CATEGORY_SECTIONS[category as EntityCategory]];
      const owners = new Map<string, string>();
      for (const [slug, aliases] of Object.entries(bySlug)) {
        const at = `${category}.${slug}`;
        if (!Object.hasOwn(entities, slug)) {
          errors.push(`Unknown entity slug in aliases of "${locale}": ${at}`);
        }
        if (!Array.isArray(aliases) || aliases.length === 0) {
          errors.push(`Expected a list of aliases in "${locale}": ${at}`);
          continue;
        }
        if (new Set(aliases).size !== aliases.length) {
          errors.push(`Repeated alias in "${locale}": ${at}`);
        }
        for (const alias of aliases) {
          const key = isBlank(alias) ? '' : aliasKey(alias);
          if (!key) {
            errors.push(`Empty or non-string alias in "${locale}": ${at}`);
            continue;
          }
          const owner = owners.get(key);
          if (owner !== undefined && owner !== slug) {
            errors.push(`Alias "${alias}" in "${locale}" names both ${category}.${owner} and ${at}`);
          }
          owners.set(key, slug);
        }
      }
    }
  }
  return errors;
}

/** Problems of the reading files: names that no entity has in that language, and empty readings. */
export function validateLocaleReadings(
  catalog: GameCatalog,
  registry: Readonly<Record<string, LocaleReadings>> = LOCALE_READINGS,
): string[] {
  const errors: string[] = [];
  for (const [locale, readings] of Object.entries(registry)) {
    const names = new Set(
      CATALOG_SECTION_KEYS.flatMap((section) =>
        Object.values(catalog[section]).map((entity) => entity.names[locale]),
      ),
    );
    for (const [name, reading] of Object.entries(readings)) {
      if (!names.has(name)) errors.push(`Reading of an unknown name in "${locale}": ${name}`);
      if (isBlank(reading)) errors.push(`Empty or non-string reading in "${locale}": ${name}`);
    }
  }
  return errors;
}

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

  errors.push(...validateLocaleAliases(catalog), ...validateLocaleReadings(catalog));

  return {
    valid: errors.length === 0,
    totalEntities,
    locales,
    errors,
  };
}
