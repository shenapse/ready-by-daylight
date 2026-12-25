import {
  type CatalogSearchOptions,
  type CatalogSearchResult,
  type EntityCategory,
  type GameCatalog,
} from './types.js';
import { CATALOG } from './data/catalog.js';
import { CATEGORY_SECTIONS, ENTITY_CATEGORIES } from './locales/index.js';
import { compareNames } from './name-order.js';
import { type EntityTermKind, getEntityTerms } from './search-terms.js';

/** `metadata`: a term of something the entity belongs to, such as a map's realm or a perk's owner. */
type SearchTermKind = 'slug' | EntityTermKind | 'metadata';

/** A term normalized once, because every keystroke of a search compares all of them. */
interface SearchTerm {
  kind: SearchTermKind;
  locale: string;
  norm: string;
  compact: string;
  words: string[];
}

type EntityFacts = Pick<
  CatalogSearchResult,
  | 'role'
  | 'rarity'
  | 'killerSlug'
  | 'itemType'
  | 'chapterSlug'
  | 'releaseDate'
  | 'order'
  | 'ownerSlug'
  | 'offeringCategory'
  | 'realmSlug'
>;

interface SearchableEntity {
  category: EntityCategory;
  slug: string;
  names: Record<string, string>;
  facts: EntityFacts;
  realmNames?: Record<string, string>;
  powerNames?: Record<string, string>;
  terms: SearchTerm[];
}

/**
 * Convert Hiragana characters (U+3041..U+3096) to Katakana (U+30A1..U+30F6)
 * so Japanese searches work regardless of kana script.
 */
export function foldKana(text: string): string {
  return text.replace(/[\u3041-\u3096]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) + 0x60),
  );
}

/**
 * Normalize text for multilingual fuzzy search:
 * - NFKC (normalizes full-width ASCII & half-width katakana)
 * - Hiragana -> Katakana
 * - Strip Latin diacritics
 * - Lowercase
 * - Collapse punctuation/symbols (including middle dot '・' and apostrophes) to spaces
 */
export function normalizeSearchText(text: string): string {
  const nfkc = foldKana(text.normalize('NFKC'));
  return nfkc
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[・･'’`"“”\-_:：!！?？.,()（）[\]「」『』/\\]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Compact version with all whitespace removed (e.g., "デッド・ハード" -> "デッドハード").
 */
export function compactSearchText(text: string): string {
  return normalizeSearchText(text).replace(/\s+/g, '');
}

/**
 * Standard Levenshtein edit distance between two strings.
 */
export function levenshteinDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;

  let prev = new Array<number>(b.length + 1);
  let curr = new Array<number>(b.length + 1);

  for (let j = 0; j <= b.length; j += 1) {
    prev[j] = j;
  }

  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= b.length; j += 1) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const del = (prev[j] ?? 0) + 1;
      const ins = (curr[j - 1] ?? 0) + 1;
      const sub = (prev[j - 1] ?? 0) + cost;
      curr[j] = Math.min(del, ins, sub);
    }
    [prev, curr] = [curr, prev];
  }

  return prev[b.length] ?? 0;
}

/** Whether `code` is the requested language, or the base language of the requested region. */
const isRequested = (code: string, locale: string): boolean =>
  code === locale || code === locale.split('-')[0];

function resolveNameForLocale(names: Record<string, string>, locale: string): string {
  if (names[locale]) return names[locale];
  const base = locale.split('-')[0];
  if (base && names[base]) return names[base];
  return names.en ?? Object.values(names)[0] ?? '';
}

/** The facts of an entity, each present only where its category has it. */
function factsOf(catalog: GameCatalog, category: EntityCategory, slug: string): EntityFacts {
  switch (category) {
    case 'chapter': {
      const { order, releaseDate } = catalog.chapters[slug]!;
      return { order, releaseDate };
    }
    case 'killer': {
      const { chapterSlug, releaseDate } = catalog.killers[slug]!;
      return { role: 'killer', chapterSlug, releaseDate };
    }
    case 'survivor': {
      const { chapterSlug, releaseDate } = catalog.survivors[slug]!;
      return { role: 'survivor', chapterSlug, releaseDate };
    }
    case 'perk': {
      const { role, ownerSlug, chapterSlug, releaseDate } = catalog.perks[slug]!;
      return { role, ...(ownerSlug && { ownerSlug }), chapterSlug, releaseDate };
    }
    case 'item': {
      const { rarity, itemType, chapterSlug, releaseDate } = catalog.items[slug]!;
      return { role: 'survivor', rarity, itemType, chapterSlug, releaseDate };
    }
    case 'item_addon': {
      const { rarity, itemType, chapterSlug, releaseDate } = catalog.itemAddons[slug]!;
      return { role: 'survivor', rarity, itemType, chapterSlug, releaseDate };
    }
    case 'power_addon': {
      const { rarity, killerSlug, chapterSlug, releaseDate } = catalog.powerAddons[slug]!;
      return { role: 'killer', rarity, killerSlug, chapterSlug, releaseDate };
    }
    case 'offering': {
      const { role, rarity, category: offeringCategory, chapterSlug, releaseDate } = catalog.offerings[slug]!;
      return { role, rarity, offeringCategory, chapterSlug, releaseDate };
    }
    case 'map': {
      const { realmSlug, chapterSlug, releaseDate } = catalog.maps[slug]!;
      return { realmSlug, chapterSlug, releaseDate };
    }
  }
}

function termsOf(catalog: GameCatalog, category: EntityCategory, entity: { slug: string; names: Record<string, string> }): SearchTerm[] {
  const terms: SearchTerm[] = [];
  const seen = new Set<string>();
  const add = (kind: SearchTermKind, locale: string, text: string): void => {
    const norm = normalizeSearchText(text);
    // An alias that only repeats the slug or a name adds nothing: those score higher.
    if (!norm || seen.has(`${locale}:${norm}`) || (kind !== 'name' && seen.has(`:${norm}`))) return;
    seen.add(`${locale}:${norm}`);
    if (kind === 'slug' || kind === 'name') seen.add(`:${norm}`);
    terms.push({ kind, locale, norm, compact: norm.replace(/\s+/g, ''), words: norm.split(' ') });
  };
  add('slug', '', entity.slug);
  for (const { kind, locale, text } of getEntityTerms(category, entity)) add(kind, locale, text);

  const addAll = (names: Record<string, string>): void => {
    for (const [locale, name] of Object.entries(names)) add('metadata', locale, name);
  };
  if (category === 'killer') {
    const { codeName, powerNames } = catalog.killers[entity.slug]!;
    if (codeName) add('metadata', '', codeName);
    addAll(powerNames);
  } else if (category === 'map') {
    const { realmSlug, realmNames } = catalog.maps[entity.slug]!;
    add('metadata', '', realmSlug);
    addAll(realmNames);
  } else if (category === 'perk') {
    const { ownerSlug, role } = catalog.perks[entity.slug]!;
    const owner = ownerSlug && catalog[role === 'killer' ? 'killers' : 'survivors'][ownerSlug];
    if (owner) {
      add('metadata', '', owner.slug);
      for (const { locale, text } of getEntityTerms(role, owner)) add('metadata', locale, text);
    }
  }
  return terms;
}

const indexes = new WeakMap<GameCatalog, SearchableEntity[]>();

function getSearchableEntities(catalog: GameCatalog): SearchableEntity[] {
  let list = indexes.get(catalog);
  if (!list) {
    list = ENTITY_CATEGORIES.flatMap((category) =>
      Object.values(catalog[CATEGORY_SECTIONS[category]]).map((entity): SearchableEntity => ({
        category,
        slug: entity.slug,
        names: entity.names,
        facts: factsOf(catalog, category, entity.slug),
        ...(category === 'map' && { realmNames: catalog.maps[entity.slug]!.realmNames }),
        ...(category === 'killer' && { powerNames: catalog.killers[entity.slug]!.powerNames }),
        terms: termsOf(catalog, category, entity),
      })),
    );
    indexes.set(catalog, list);
  }
  return list;
}

/** The lowest score of a match that is not a guess at a typo. */
const PROPER_MATCH = 580;

function scoreCandidate(
  queryNorm: string,
  queryCompact: string,
  queryTokens: string[],
  { norm: candNorm, compact: candCompact, words: candWords }: SearchTerm,
  allowTypos: boolean,
): number {
  if (candNorm === queryNorm) return 1000;
  if (candCompact === queryCompact) return 960;
  if (candNorm.startsWith(queryNorm)) return 860;
  if (candCompact.startsWith(queryCompact)) return 830;

  if (candWords.some((word) => word === queryNorm)) return 790;
  if (candWords.some((word) => word.startsWith(queryNorm))) return 740;

  if (candNorm.includes(queryNorm)) return 680;
  if (candCompact.includes(queryCompact)) return 640;

  if (queryTokens.length > 1) {
    const allMatched = queryTokens.every(
      (tok) => candNorm.includes(tok) || candCompact.includes(tok),
    );
    if (allMatched) return PROPER_MATCH;
  }

  // Fuzzy Levenshtein similarity for typos (minimum length 3 to avoid noisy short matches)
  if (allowTypos && queryCompact.length >= 3 && candCompact.length >= 3) {
    const dist = levenshteinDistance(queryCompact, candCompact);
    const maxLen = Math.max(queryCompact.length, candCompact.length);
    const similarity = 1 - dist / maxLen;
    if (similarity >= 0.58) {
      return Math.round(250 + similarity * 240);
    }

    // Also check best individual word similarity for multi-word names
    if (queryTokens.length === 1) {
      let bestWordSim = 0;
      for (const word of candWords) {
        if (word.length < 3) continue;
        const wDist = levenshteinDistance(queryCompact, word);
        const wSim = 1 - wDist / Math.max(queryCompact.length, word.length);
        if (wSim > bestWordSim) bestWordSim = wSim;
      }
      if (bestWordSim >= 0.68) {
        return Math.round(220 + bestWordSim * 220);
      }
    }
  }

  return 0;
}

/**
 * Ranks one kind of term against the others. An exact alias beats a name that merely starts with the
 * query. A match on metadata stays below every match on the entity itself, but above guessed typos.
 */
function weigh(score: number, { kind, locale: code }: SearchTerm, locale: string): number {
  if (score === 0) return 0;
  const requested = isRequested(code, locale);
  switch (kind) {
    case 'slug':
      return score;
    case 'alias':
      return (score >= 960 ? 940 : Math.round(score * 0.92)) + (requested ? 10 : 0);
    case 'metadata':
      return 495 + Math.round(((score - PROPER_MATCH) / (1000 - PROPER_MATCH)) * 20);
    default:
      return score + (requested ? 25 : code === 'en' ? 10 : 0);
  }
}

function toResult(
  { category, slug, names, facts, realmNames, powerNames }: SearchableEntity,
  locale: string,
  matchedLocale: string,
  score: number,
): CatalogSearchResult {
  return {
    category,
    slug,
    displayName: resolveNameForLocale(names, locale) || slug,
    englishName: names.en ?? slug,
    matchedLocale,
    score,
    ...facts,
    ...(realmNames && { realmName: resolveNameForLocale(realmNames, locale) }),
    ...(powerNames && { powerName: resolveNameForLocale(powerNames, locale) }),
  };
}

/** Filters that must equal a fact of the entity. Entities without that fact are left out. */
const FACT_FILTERS = [
  'killerSlug',
  'itemType',
  'ownerSlug',
  'offeringCategory',
  'chapterSlug',
  'realmSlug',
] as const satisfies readonly (keyof CatalogSearchOptions & keyof EntityFacts)[];

/**
 * Finds entities by name, slug, nickname, former name, abbreviation or reading in any language, and
 * less prominently by what they belong to (a map's realm, a killer's power, a perk's owner). A blank
 * query lists everything the filters let through by name, or chapters alone in order of release.
 */
export function searchCatalog(
  query: string,
  options: CatalogSearchOptions = {},
): CatalogSearchResult[] {
  const { locale = 'en', limit = 25, catalog = CATALOG, category, role } = options;
  const categories = category
    ? new Set(Array.isArray(category) ? category : [category])
    : null;

  const filtered = getSearchableEntities(catalog).filter(({ category, facts }) => {
    if (categories && !categories.has(category)) return false;
    if (role && facts.role !== role && facts.role !== 'shared') return false;
    return FACT_FILTERS.every((key) => !options[key] || facts[key] === options[key]);
  });

  const trimmed = query.trim();
  if (!trimmed) {
    const listed = filtered.map((entity) =>
      toResult(entity, locale, entity.names[locale] ? locale : 'en', 100),
    );
    const onlyChapters = listed.every((result) => result.category === 'chapter');
    return listed
      .sort((a, b) =>
        onlyChapters ? a.order! - b.order! : compareNames(a.displayName, b.displayName, locale),
      )
      .slice(0, limit);
  }

  const queryNorm = normalizeSearchText(trimmed);
  const queryCompact = compactSearchText(trimmed);
  const queryTokens = queryNorm ? queryNorm.split(' ').filter(Boolean) : [];

  const scored: CatalogSearchResult[] = [];

  for (const entity of filtered) {
    let bestScore = 0;
    let best: SearchTerm | undefined;
    for (const term of entity.terms) {
      const raw = scoreCandidate(queryNorm, queryCompact, queryTokens, term, term.kind !== 'metadata');
      const score = weigh(raw, term, locale);
      if (score > bestScore) {
        bestScore = score;
        best = term;
      }
    }
    if (!best) continue;
    const matched = best.kind === 'name' || best.kind === 'reading' ? best.locale : best.kind;
    scored.push(toResult(entity, locale, matched, bestScore));
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return compareNames(a.displayName, b.displayName, locale) || a.slug.localeCompare(b.slug);
  });

  return scored.slice(0, limit);
}

/**
 * Find the closest canonical entity slugs for a typo or display name ("did you mean" helper). Aliases
 * and readings in any language count like names; what an entity merely belongs to does not.
 */
export function findClosestEntitySlugs(
  input: string,
  category?: EntityCategory,
  limit = 5,
  catalog: GameCatalog = CATALOG,
): string[] {
  const query = compactSearchText(input);
  if (!query) return [];

  const similarity = (text: string) =>
    1 - levenshteinDistance(query, text) / Math.max(query.length, text.length, 1);
  const contains = (text: string) => text.includes(query) || query.includes(text);
  /** `base` for containing the query, and a little more the less else there is. */
  const containment = (text: string, base: number) => (contains(text) ? base + similarity(text) * 30 : 0);

  const scoreOf = ({ kind, compact }: SearchTerm): number => {
    switch (kind) {
      case 'metadata':
        return 0;
      case 'slug':
        return Math.max(similarity(compact) * 950, containment(compact, 800));
      case 'alias':
        return compact === query ? 1000 : similarity(compact) * 900;
      default:
        if (compact === query) return 990;
        return Math.max(similarity(compact) * 920, query.length >= 3 ? containment(compact, 760) : 0);
    }
  };

  const best = new Map<string, number>();
  for (const entity of getSearchableEntities(catalog)) {
    if (category && entity.category !== category) continue;
    const score = Math.max(...entity.terms.map(scoreOf));
    if (score >= 350) best.set(entity.slug, Math.max(score, best.get(entity.slug) ?? 0));
  }
  return [...best]
    .sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
    .slice(0, limit)
    .map(([slug]) => slug);
}
