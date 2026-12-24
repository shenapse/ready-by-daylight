import type { GameCatalog } from './types.js';
import recorded from '../data/perk-names.json' with { type: 'json' };

/**
 * Every English way to write a perk in a balancing file: its slug, its name, the names it had before
 * and its aliases from dbd-assets. `data/perk-names.json` is written by `pnpm catalog:sync`, which
 * only ever adds to it, so that a file written once keeps meaning the same perk.
 */
export const PERK_NAMES: Readonly<Record<string, readonly string[]>> = recorded;

/**
 * Ignores case, accents, spaces and punctuation. Empty for text with letters outside English, so that
 * other languages never match.
 */
export function perkNameKey(text: string): string {
  const plain = text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/&/g, 'and');
  const key = plain.replace(/[^\p{L}\p{N}]/gu, '');
  return /^[a-z0-9]*$/.test(key) ? key : '';
}

const indexes = new WeakMap<GameCatalog, Map<string, string | null>>();

/** Key -> perk slug, or `null` when two perks of the catalog answer to it. */
function indexOf(catalog: GameCatalog): Map<string, string | null> {
  let index = indexes.get(catalog);
  if (index) return index;
  index = new Map();
  for (const perk of Object.values(catalog.perks)) {
    const recordedNames = Object.hasOwn(PERK_NAMES, perk.slug) ? PERK_NAMES[perk.slug]! : [];
    for (const name of [perk.slug, perk.names.en ?? '', ...recordedNames]) {
      const key = perkNameKey(name);
      if (!key) continue;
      const other = index.get(key);
      index.set(key, other === undefined || other === perk.slug ? perk.slug : null);
    }
  }
  indexes.set(catalog, index);
  return index;
}

/** The slug of the perk `text` names, or `undefined` when it names none or more than one. */
export function resolvePerkName(catalog: GameCatalog, text: string): string | undefined {
  if (Object.hasOwn(catalog.perks, text)) return text;
  return indexOf(catalog).get(perkNameKey(text)) ?? undefined;
}
