import { foldKana } from '@rbd/catalog';
import type { EffectiveRules, ExceptionTarget, RuleStatus } from './types.js';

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

const statusIndexes = new WeakMap<EffectiveRules, Map<string, RuleStatus>>();

/** Slug -> ruling. Kept per object: comparisons ask for the same rules again and again. */
export function statusIndex(rules: EffectiveRules | undefined): ReadonlyMap<string, RuleStatus> {
  if (!rules) return new Map();
  let index = statusIndexes.get(rules);
  if (!index) {
    index = new Map<string, RuleStatus>();
    for (const slug of rules.allowed) index.set(slug, 'allowed');
    for (const slug of rules.banned) index.set(slug, 'banned');
    for (const slug of rules.outOfPool) index.set(slug, 'out_of_pool');
    statusIndexes.set(rules, index);
  }
  return index;
}

/** The matchup a restriction is judged for: a killer with all of its groups, or neither. */
export interface Matchup {
  killer?: string;
  groups: readonly string[];
}

/**
 * Whether an exception applies to a matchup. A group exception covers every member of the group,
 * whatever other groups the killer belongs to. An exception without a target covers everyone.
 */
export function coversMatchup({ killer, group }: ExceptionTarget, matchup: Matchup): boolean {
  if (killer !== undefined) return killer === matchup.killer;
  return group === undefined || matchup.groups.includes(group);
}

/** Killer -> its groups, in the order the groups are given. The only place membership is resolved. */
export function groupMemberships(
  groups: readonly { slug: string; killerSlugs: readonly string[] }[],
): Map<string, string[]> {
  const memberships = new Map<string, string[]>();
  for (const { slug, killerSlugs } of groups) {
    for (const killer of new Set(killerSlugs)) {
      const own = memberships.get(killer);
      if (own) own.push(slug);
      else memberships.set(killer, [slug]);
    }
  }
  return memberships;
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

const MAX_SUGGESTION_INPUT_LENGTH = 128;

// Killer slugs all start with `the_`; counting it would make unrelated killers look similar.
// Kana are folded so that readings match in either script.
const normalizeSuggestion = (label: string): string => foldKana(slugify(label)).replace(/^the_(?=.)/, '');

/** The shortest input that counts as a word of a name. A word of other scripts may have two letters. */
const minWordLength = (needle: string): number => (/^[a-z0-9_]*$/.test(needle) ? 4 : 2);

/** How far off a name of this length may be. Abbreviations such as "BL" are all alike, so they must match. */
const toleranceFor = (length: number): number => (length <= 2 ? 0 : Math.floor(length / 2));

export interface SuggestionCandidate {
  slug: string;
  aliases?: readonly string[];
}

export interface PreparedCandidate {
  slug: string;
  labels: string[];
}

/** Pre-normalizes candidate slugs and aliases so repeated lookups skip `slugify`. */
export function prepareSuggestionCandidates(
  candidates: Iterable<SuggestionCandidate>,
): PreparedCandidate[] {
  const prepared: PreparedCandidate[] = [];
  for (const { slug, aliases = [] } of candidates) {
    const labels: string[] = [];
    const seen = new Set<string>();
    for (const raw of [slug, ...aliases]) {
      if (raw.length > MAX_SUGGESTION_INPUT_LENGTH * 2) continue;
      const hay = normalizeSuggestion(raw);
      if (!hay || hay.length > MAX_SUGGESTION_INPUT_LENGTH || seen.has(hay)) continue;
      seen.add(hay);
      labels.push(hay);
    }
    if (labels.length > 0) prepared.push({ slug, labels });
  }
  return prepared;
}

/** Ranks pre-normalized candidates against `input`. */
export function suggestFromPrepared(
  input: string,
  candidates: readonly PreparedCandidate[],
  limit = 3,
): string[] {
  if (input.length > MAX_SUGGESTION_INPUT_LENGTH * 2) return [];
  const needle = normalizeSuggestion(input);
  if (!needle || needle.length > MAX_SUGGESTION_INPUT_LENGTH) return [];
  const maxDistance = Math.max(2, Math.floor(needle.length / 3));
  const ranked: { slug: string; score: number }[] = [];

  for (const { slug, labels } of candidates) {
    let best = Infinity;
    for (const hay of labels) {
      if (hay === needle) {
        best = 0;
        break;
      }
      const tolerance = Math.min(maxDistance, toleranceFor(hay.length));
      if (Math.abs(hay.length - needle.length) <= tolerance) {
        const distance = levenshtein(needle, hay);
        if (distance <= tolerance) best = Math.min(best, distance);
      }
      // Whole words are better evidence than a name one typo away.
      // `nurse` -> `the_nurse`, `pain_resonance` -> `scourge_hook_pain_resonance`
      if (needle.length >= minWordLength(needle) && `_${hay}_`.includes(`_${needle}_`)) best = Math.min(best, 0.5);
    }
    if (best < Infinity) ranked.push({ slug, score: best });
  }

  // Two edits turn a word this short into most nicknames, so they only count without a closer match.
  // `the_nuse` -> `the_nurse`, not also `Susie`
  const isClose = needle.length <= 4 && ranked.some(({ score }) => score <= 1);

  return ranked
    .filter(({ score }) => !isClose || score <= 1)
    .sort((a, b) => a.score - b.score || compareStrings(a.slug, b.slug))
    .slice(0, limit)
    .map((entry) => entry.slug);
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
  if (input.length > MAX_SUGGESTION_INPUT_LENGTH * 2) return [];
  const needle = normalizeSuggestion(input);
  if (!needle || needle.length > MAX_SUGGESTION_INPUT_LENGTH) return [];
  return suggestFromPrepared(input, prepareSuggestionCandidates(candidates), limit);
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
