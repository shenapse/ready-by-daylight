import { searchCatalog, type EntityCategory } from '@rbd/catalog';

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
