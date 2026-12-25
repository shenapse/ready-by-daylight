import type { EntityCategory } from './types.js';
import { getAllEntityAliases, LOCALE_READINGS } from './locales/index.js';
import { PERK_FORMER_NAMES, PERK_NAMES } from './perk-names.js';

/**
 * - `name`: the name on display in one language.
 * - `reading`: how that name is read, where `data/readings` tells.
 * - `alias`: anything else players write: nicknames, former names and abbreviations.
 */
export type EntityTermKind = 'name' | 'reading' | 'alias';

export interface EntityTerm {
  kind: EntityTermKind;
  locale: string;
  text: string;
}

const own = <T>(record: Readonly<Record<string, T>>, key: string): T | undefined =>
  Object.hasOwn(record, key) ? record[key] : undefined;

/**
 * Every way to write an entity besides its slug, in every registered language. Search and "did you
 * mean" suggestions both read this, so data added under `packages/catalog/data` reaches both.
 */
export function getEntityTerms(
  category: EntityCategory,
  { slug, names }: { slug: string; names: Readonly<Record<string, string>> },
): EntityTerm[] {
  const terms: EntityTerm[] = [];
  for (const [locale, text] of Object.entries(names)) {
    terms.push({ kind: 'name', locale, text });
  }
  for (const [locale, readings] of Object.entries(LOCALE_READINGS)) {
    const name = own(names, locale);
    const reading = name === undefined ? undefined : own(readings, name);
    if (reading !== undefined) terms.push({ kind: 'reading', locale, text: reading });
  }
  for (const { locale, alias } of getAllEntityAliases(category, slug)) {
    terms.push({ kind: 'alias', locale, text: alias });
  }
  if (category === 'perk') {
    for (const [locale, former] of Object.entries(own(PERK_FORMER_NAMES, slug) ?? {})) {
      for (const text of former) terms.push({ kind: 'alias', locale, text });
    }
    for (const text of own(PERK_NAMES, slug) ?? []) terms.push({ kind: 'alias', locale: 'en', text });
  }
  return terms;
}
