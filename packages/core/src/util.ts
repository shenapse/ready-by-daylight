/** Own-property lookup, so slugs such as `constructor` never resolve to prototype members. */
export function lookup<T>(record: Record<string, T> | undefined, key: string): T | undefined {
  return record && Object.hasOwn(record, key) ? record[key] : undefined;
}

export function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function sortedRecord<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => compareStrings(a, b)));
}

/** Order-insensitive identity for a perk combination. */
export function comboKey(perks: readonly string[]): string {
  return [...new Set(perks)].sort(compareStrings).join('+');
}

export function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      current.push(
        Math.min(
          previous[j]! + 1,
          current[j - 1]! + 1,
          previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1),
        ),
      );
    }
    previous = current;
  }
  return previous[b.length]!;
}

/** Lowercases, drops apostrophes and diacritics, and joins words with `_`. Keeps non-Latin letters. */
export function slugify(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/(?<=\p{Script=Latin})\p{M}+/gu, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '_')
    .replace(/^_+|_+$/g, '');
}

export interface SuggestionCandidate {
  slug: string;
  aliases?: readonly string[];
}

/**
 * Ranks candidates by how likely they are to be what the author meant by `input`.
 * Display names in any language are matched through `aliases`.
 */
export function suggestSlugs(
  input: string,
  candidates: Iterable<SuggestionCandidate>,
  limit = 3,
): string[] {
  // Killer slugs all start with `the_`; counting it would make unrelated killers look similar.
  const normalize = (label: string): string => slugify(label).replace(/^the_(?=.)/, '');
  const needle = normalize(input);
  if (!needle) return [];
  const maxDistance = Math.max(2, Math.floor(needle.length / 3));
  const ranked: { slug: string; score: number }[] = [];

  for (const { slug, aliases = [] } of candidates) {
    let best = Infinity;
    for (const label of [slug, ...aliases]) {
      const hay = normalize(label);
      if (!hay) continue;
      if (hay === needle) {
        best = 0;
        break;
      }
      if (Math.abs(hay.length - needle.length) <= maxDistance) {
        const distance = levenshtein(needle, hay);
        if (distance <= maxDistance) best = Math.min(best, distance);
      }
      // `nurse` -> `the_nurse`, `pain_resonance` -> `scourge_hook_pain_resonance`
      if (needle.length >= 4 && `_${hay}_`.includes(`_${needle}_`)) best = Math.min(best, 1.5);
    }
    if (best < Infinity) ranked.push({ slug, score: best });
  }

  return ranked
    .sort((a, b) => a.score - b.score || compareStrings(a.slug, b.slug))
    .slice(0, limit)
    .map((entry) => entry.slug);
}

export function didYouMean(suggestions: readonly string[]): string {
  if (suggestions.length === 0) return '';
  const quoted = suggestions.map((s) => `"${s}"`);
  const list =
    quoted.length === 1
      ? quoted[0]
      : `${quoted.slice(0, -1).join(', ')} or ${quoted[quoted.length - 1]}`;
  return ` Did you mean ${list}?`;
}
