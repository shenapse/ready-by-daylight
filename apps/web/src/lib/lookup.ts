import { type EntityCategory, getCatalog, searchCatalog } from '@rbd/catalog';
import { entitiesOf, RULE_CATEGORIES, type RuledCategory } from '@rbd/core';
import { DEFAULT_RULE_CATEGORY, RULE_CATEGORY_INFO } from './ruleCategories';

// Finding one thing by name among everything that rules are about. Without any rendering.

/** What the lookup can be narrowed to. Offerings are one kind here, whoever burns them. */
export const LOOKUP_FILTERS = [
  'all',
  'killer_perks',
  'survivor_perks',
  'survivor_items',
  'survivor_item_addons',
  'killer_power_addons',
  'offerings',
  'maps',
] as const;
export type LookupFilter = (typeof LOOKUP_FILTERS)[number];
export type LookupKind = Exclude<LookupFilter, 'all'>;
export const LOOKUP_KINDS = LOOKUP_FILTERS.filter((filter): filter is LookupKind => filter !== 'all');

export const isOffering = (category: RuledCategory): category is 'killer_offerings' | 'survivor_offerings' =>
  category === 'killer_offerings' || category === 'survivor_offerings';

export const lookupKindOf = (category: RuledCategory): LookupKind => (isOffering(category) ? 'offerings' : category);

/** One thing of the game, once, with every category whose rules decide on it. */
export interface LookupEntry {
  kind: LookupKind;
  slug: string;
  /** Two for an offering that both sides can use: each side has rules of its own on it. The killer's first. */
  categories: readonly RuledCategory[];
}

const entityCategory = (category: RuledCategory): EntityCategory => (category === 'maps' ? 'map' : RULE_CATEGORY_INFO[category].entityCategory);

let known: readonly LookupEntry[] | undefined;

/** Everything that can be looked up. */
export function lookupEntries(): readonly LookupEntry[] {
  if (known) return known;
  const catalog = getCatalog();
  const entries = new Map<string, { kind: LookupKind; slug: string; categories: RuledCategory[] }>();
  for (const category of [...RULE_CATEGORIES, 'maps'] as const) {
    const kind = lookupKindOf(category);
    for (const { slug } of entitiesOf(catalog, category === 'maps' ? 'map' : category)) {
      const entry = entries.get(`${kind}:${slug}`);
      if (!entry) entries.set(`${kind}:${slug}`, { kind, slug, categories: [category] });
      else if (category === 'killer_offerings') entry.categories.unshift(category);
      else entry.categories.push(category);
    }
  }
  return (known = [...entries.values()]);
}

/** The entry that an address names. An offering is found under either side. */
export function findLookupEntry(category: RuledCategory = DEFAULT_RULE_CATEGORY, slug: string | undefined): LookupEntry | undefined {
  const kind = lookupKindOf(category);
  return lookupEntries().find((entry) => entry.slug === slug && entry.kind === kind);
}

/** The chosen filter. A link that names only a category, such as an older one, narrows to that category. */
export const lookupFilterOf = ({ filter, category, entity }: { filter?: LookupFilter; category?: RuledCategory; entity?: string }): LookupFilter =>
  filter ?? (category !== undefined && entity === undefined ? lookupKindOf(category) : 'all');

/** `searchCatalog` scores guessed typos below this. */
const TYPO_SCORE = 520;

/**
 * What a query finds in one or all kinds; `null` for a blank query. Guessed typos count only when
 * nothing matches properly in any of the kinds searched, so that one kind's guesses do not hide
 * among the matches of another.
 */
export function searchLookup(query: string, filter: LookupFilter, locale: string): LookupEntry[] | null {
  if (!query.trim()) return null;
  const entries = lookupEntries().filter(({ kind }) => filter === 'all' || kind === filter);
  const keyOf = (category: EntityCategory, slug: string) => `${category}:${slug}`;
  // A perk is one entity of the catalog, but only one of the two kinds of perks has it.
  const listed = new Map<string, LookupEntry>(entries.map((entry) => [keyOf(entityCategory(entry.categories[0]!), entry.slug), entry]));
  const categories = [...new Set(entries.map(({ categories: [first] }) => entityCategory(first!)))];
  const results = searchCatalog(query, { category: categories, locale, limit: Infinity }).flatMap(({ category, slug, score }) => {
    const entry = listed.get(keyOf(category, slug));
    return entry ? [{ entry, score }] : [];
  });
  const proper = results.filter(({ score }) => score > TYPO_SCORE);
  return (proper.length > 0 ? proper : results).map(({ entry }) => entry);
}
