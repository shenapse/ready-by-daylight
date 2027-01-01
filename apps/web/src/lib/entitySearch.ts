import { getCatalog, searchCatalog, type EntityCategory } from '@rbd/catalog';

export type SlugFilter = (slug: string) => boolean;

/** `searchCatalog` scores name, word and substring matches above this, and guessed typos below. */
const TYPO_SCORE = 520;

/**
 * Matches slugs the way the selection modal does: by localized name, English name, slug or alias.
 * Lists keep their own order instead of ranking by score, so typo guesses are only used when
 * nothing in `slugs` matches properly. Returns null for a blank query, meaning "no filter".
 */
export function createSlugFilter(
  query: string,
  category: EntityCategory | EntityCategory[],
  slugs: Iterable<string>,
  locale: string,
): SlugFilter | null {
  if (!query.trim()) return null;
  const listed = new Set(slugs);
  const results = searchCatalog(query, { category, locale, limit: Infinity }).filter((result) =>
    listed.has(result.slug),
  );
  const proper = results.filter((result) => result.score > TYPO_SCORE);
  const matches = new Set((proper.length > 0 ? proper : results).map((result) => result.slug));
  return (slug) => matches.has(slug);
}

/**
 * `createSlugFilter` for the add-ons of killers, which are also found by their killer: its name, slug or alias.
 * A typo is only guessed at when neither an add-on nor a killer matches properly.
 */
export function createPowerAddonFilter(query: string, slugs: Iterable<string>, locale: string): SlugFilter | null {
  if (!query.trim()) return null;
  const { powerAddons } = getCatalog();
  const listed = new Set(slugs);
  const ownerOf = (slug: string) => powerAddons[slug]?.killerSlug;
  const owners = new Set([...listed].map(ownerOf));
  const results = searchCatalog(query, { category: ['power_addon', 'killer'], locale, limit: Infinity }).filter(({ category, slug }) =>
    (category === 'killer' ? owners : listed).has(slug),
  );
  const proper = results.filter(({ score }) => score > TYPO_SCORE);
  const matches = new Set((proper.length > 0 ? proper : results).map(({ category, slug }) => `${category}|${slug}`));
  return (slug) => matches.has(`power_addon|${slug}`) || matches.has(`killer|${ownerOf(slug)}`);
}
