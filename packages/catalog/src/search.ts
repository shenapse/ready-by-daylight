import type {
  CatalogSearchOptions,
  CatalogSearchResult,
  EntityCategory,
  ItemType,
  Rarity,
  SharedRole,
} from './types.js';
import { CATALOG } from './data/catalog.js';
import { ENTITY_ALIASES, normalizeLookupKey } from './legacy-bbd.js';
import { compareNames } from './name-order.js';
import { PERK_FORMER_NAMES } from './perk-names.js';

interface SearchableEntity {
  category: EntityCategory;
  slug: string;
  names: Record<string, string>;
  role?: SharedRole;
  rarity?: Rarity;
  killerSlug?: string;
  itemType?: ItemType;
}

/**
 * Convert Hiragana characters (U+3041..U+3096) to Katakana (U+30A1..U+30F6)
 * so Japanese searches work regardless of kana script.
 */
function hiraganaToKatakana(text: string): string {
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
  const nfkc = hiraganaToKatakana(text.normalize('NFKC'));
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

function resolveNameForLocale(names: Record<string, string>, locale: string): string {
  if (names[locale]) return names[locale];
  const base = locale.split('-')[0];
  if (base && names[base]) return names[base];
  return names.en ?? Object.values(names)[0] ?? '';
}

let cachedEntities: SearchableEntity[] | null = null;
let cachedAliasesByTarget: Map<string, string[]> | null = null;

function getSearchableEntities(): SearchableEntity[] {
  if (cachedEntities) return cachedEntities;

  const list: SearchableEntity[] = [];

  for (const ch of Object.values(CATALOG.chapters)) {
    list.push({ category: 'chapter', slug: ch.slug, names: ch.names });
  }
  for (const k of Object.values(CATALOG.killers)) {
    list.push({ category: 'killer', slug: k.slug, names: k.names, role: 'killer' });
  }
  for (const s of Object.values(CATALOG.survivors)) {
    list.push({ category: 'survivor', slug: s.slug, names: s.names, role: 'survivor' });
  }
  for (const p of Object.values(CATALOG.perks)) {
    list.push({ category: 'perk', slug: p.slug, names: p.names, role: p.role });
  }
  for (const i of Object.values(CATALOG.items)) {
    list.push({
      category: 'item',
      slug: i.slug,
      names: i.names,
      role: 'survivor',
      rarity: i.rarity,
      itemType: i.itemType,
    });
  }
  for (const a of Object.values(CATALOG.itemAddons)) {
    list.push({
      category: 'item_addon',
      slug: a.slug,
      names: a.names,
      role: 'survivor',
      rarity: a.rarity,
      itemType: a.itemType,
    });
  }
  for (const pa of Object.values(CATALOG.powerAddons)) {
    list.push({
      category: 'power_addon',
      slug: pa.slug,
      names: pa.names,
      role: 'killer',
      rarity: pa.rarity,
      killerSlug: pa.killerSlug,
    });
  }
  for (const o of Object.values(CATALOG.offerings)) {
    list.push({
      category: 'offering',
      slug: o.slug,
      names: o.names,
      role: o.role,
      rarity: o.rarity,
    });
  }
  for (const m of Object.values(CATALOG.maps)) {
    list.push({ category: 'map', slug: m.slug, names: m.names });
  }

  cachedEntities = list;
  return list;
}

function getAliasesForTarget(category: EntityCategory, slug: string): string[] {
  if (!cachedAliasesByTarget) {
    cachedAliasesByTarget = new Map<string, string[]>();
    for (const [cat, map] of Object.entries(ENTITY_ALIASES) as [
      EntityCategory,
      Record<string, string>,
    ][]) {
      for (const [alias, target] of Object.entries(map)) {
        const key = `${cat}:${target}`;
        const arr = cachedAliasesByTarget.get(key) ?? [];
        arr.push(alias);
        cachedAliasesByTarget.set(key, arr);
      }
    }
  }
  return cachedAliasesByTarget.get(`${category}:${slug}`) ?? [];
}

function scoreCandidate(
  queryNorm: string,
  queryCompact: string,
  queryTokens: string[],
  candidateText: string,
): number {
  const candNorm = normalizeSearchText(candidateText);
  if (!candNorm) return 0;
  const candCompact = candNorm.replace(/\s+/g, '');

  if (candNorm === queryNorm) return 1000;
  if (candCompact === queryCompact) return 960;
  if (candNorm.startsWith(queryNorm)) return 860;
  if (candCompact.startsWith(queryCompact)) return 830;

  const candWords = candNorm.split(' ');
  if (candWords.some((word) => word === queryNorm)) return 790;
  if (candWords.some((word) => word.startsWith(queryNorm))) return 740;

  if (candNorm.includes(queryNorm)) return 680;
  if (candCompact.includes(queryCompact)) return 640;

  if (queryTokens.length > 1) {
    const allMatched = queryTokens.every(
      (tok) => candNorm.includes(tok) || candCompact.includes(tok),
    );
    if (allMatched) return 580;
  }

  // Fuzzy Levenshtein similarity for typos (minimum length 3 to avoid noisy short matches)
  if (queryCompact.length >= 3 && candCompact.length >= 3) {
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

export function searchCatalog(
  query: string,
  options?: CatalogSearchOptions,
): CatalogSearchResult[] {
  const locale = options?.locale ?? 'en';
  const limit = options?.limit ?? 25;
  const categories = options?.category
    ? new Set(Array.isArray(options.category) ? options.category : [options.category])
    : null;

  const filtered = getSearchableEntities().filter((entity) => {
    if (categories && !categories.has(entity.category)) return false;
    if (options?.role) {
      if (!entity.role) return false;
      if (entity.role !== options.role && entity.role !== 'shared') return false;
    }
    if (options?.killerSlug && entity.killerSlug !== options.killerSlug) return false;
    if (options?.itemType && entity.itemType !== options.itemType) return false;
    return true;
  });

  const trimmed = query.trim();
  if (!trimmed) {
    return filtered
      .map((entity) => {
        const displayName = resolveNameForLocale(entity.names, locale) || entity.slug;
        const englishName = entity.names.en ?? entity.slug;
        return {
          category: entity.category,
          slug: entity.slug,
          displayName,
          englishName,
          matchedLocale: entity.names[locale] ? locale : 'en',
          score: 100,
          role: entity.role,
          rarity: entity.rarity,
          killerSlug: entity.killerSlug,
          itemType: entity.itemType,
        } satisfies CatalogSearchResult;
      })
      .sort((a, b) => compareNames(a.displayName, b.displayName, locale))
      .slice(0, limit);
  }

  const queryNorm = normalizeSearchText(trimmed);
  const queryCompact = compactSearchText(trimmed);
  const queryTokens = queryNorm ? queryNorm.split(' ').filter(Boolean) : [];
  const queryLookup = normalizeLookupKey(trimmed);

  const scored: CatalogSearchResult[] = [];

  for (const entity of filtered) {
    let bestScore = 0;
    let bestLocale = 'en';

    // 1. Slug match
    const slugScore = scoreCandidate(queryNorm, queryCompact, queryTokens, entity.slug);
    if (slugScore > bestScore) {
      bestScore = slugScore;
      bestLocale = 'slug';
    }

    // 2. Alias match (e.g., "the_wesker", "jolt", "ruin")
    for (const alias of getAliasesForTarget(entity.category, entity.slug)) {
      if (alias === queryLookup) {
        if (940 > bestScore) {
          bestScore = 940;
          bestLocale = 'alias';
        }
      } else {
        const aScore = Math.round(
          scoreCandidate(queryNorm, queryCompact, queryTokens, alias) * 0.92,
        );
        if (aScore > bestScore) {
          bestScore = aScore;
          bestLocale = 'alias';
        }
      }
    }

    // 3. Former names of perks, in any language
    if (entity.category === 'perk' && Object.hasOwn(PERK_FORMER_NAMES, entity.slug)) {
      for (const name of Object.values(PERK_FORMER_NAMES[entity.slug]!).flat()) {
        const fScore = Math.round(scoreCandidate(queryNorm, queryCompact, queryTokens, name) * 0.92);
        if (fScore > bestScore) {
          bestScore = fScore;
          bestLocale = 'alias';
        }
      }
    }

    // 4. All localized names (boost requested locale and English slightly)
    for (const [loc, name] of Object.entries(entity.names)) {
      let s = scoreCandidate(queryNorm, queryCompact, queryTokens, name);
      if (s > 0) {
        if (loc === locale) s += 25;
        else if (loc === 'en') s += 10;
        if (s > bestScore) {
          bestScore = s;
          bestLocale = loc;
        }
      }
    }

    if (bestScore > 0) {
      scored.push({
        category: entity.category,
        slug: entity.slug,
        displayName: resolveNameForLocale(entity.names, locale) || entity.slug,
        englishName: entity.names.en ?? entity.slug,
        matchedLocale: bestLocale,
        score: bestScore,
        role: entity.role,
        rarity: entity.rarity,
        killerSlug: entity.killerSlug,
        itemType: entity.itemType,
      });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return compareNames(a.displayName, b.displayName, locale) || a.slug.localeCompare(b.slug);
  });

  return scored.slice(0, limit);
}

/**
 * Find the closest canonical entity slugs for a typo or display name ("did you mean" helper).
 */
export function findClosestEntitySlugs(
  input: string,
  category?: EntityCategory,
  limit = 5,
): string[] {
  const trimmed = input.trim();
  if (!trimmed) return [];

  const queryNorm = normalizeSearchText(trimmed);
  const queryCompact = compactSearchText(trimmed);
  const queryLookup = normalizeLookupKey(trimmed);

  const candidates = getSearchableEntities().filter(
    (entity) => !category || entity.category === category,
  );

  const scored: Array<{ slug: string; score: number }> = [];

  for (const entity of candidates) {
    let best = 0;

    // Exact alias check
    for (const alias of getAliasesForTarget(entity.category, entity.slug)) {
      if (alias === queryLookup) {
        best = Math.max(best, 1000);
      } else {
        const d = levenshteinDistance(queryCompact, alias.replace(/_/g, ''));
        const sim = 1 - d / Math.max(queryCompact.length, alias.replace(/_/g, '').length, 1);
        best = Math.max(best, sim * 900);
      }
    }

    // Slug distance
    const slugCompact = entity.slug.replace(/_/g, '');
    const slugDist = levenshteinDistance(queryCompact, slugCompact);
    const slugSim = 1 - slugDist / Math.max(queryCompact.length, slugCompact.length, 1);
    best = Math.max(best, slugSim * 950);

    if (slugCompact.includes(queryCompact) || queryCompact.includes(slugCompact)) {
      best = Math.max(best, 800);
    }

    // Name distance across EN and localized names
    for (const name of Object.values(entity.names)) {
      const nameCompact = compactSearchText(name);
      if (!nameCompact) continue;
      if (nameCompact === queryCompact) {
        best = Math.max(best, 990);
      } else {
        const d = levenshteinDistance(queryCompact, nameCompact);
        const sim = 1 - d / Math.max(queryCompact.length, nameCompact.length, 1);
        best = Math.max(best, sim * 920);
        if (
          queryNorm.length >= 3 &&
          (nameCompact.includes(queryCompact) || queryCompact.includes(nameCompact))
        ) {
          best = Math.max(best, 760);
        }
      }
    }

    if (best >= 350) {
      scored.push({ slug: entity.slug, score: best });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.slug.localeCompare(b.slug));

  const unique: string[] = [];
  for (const item of scored) {
    if (!unique.includes(item.slug)) {
      unique.push(item.slug);
      if (unique.length >= limit) break;
    }
  }
  return unique;
}
