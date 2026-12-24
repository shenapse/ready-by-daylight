import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { perkNameKey } from '../perk-names.js';
import type { Role } from '../types.js';
import { toAssetSlug } from './dbd-assets.js';

export const PERK_NAMES_FILE = fileURLToPath(new URL('../../data/perk-names.json', import.meta.url));

export type PerkNames = Record<string, string[]>;

interface CatalogPerk {
  slug: string;
  role: Role;
  names: Record<string, string>;
}

interface AssetPerk {
  name: string;
  renamed_from?: { slug?: string; name?: string };
}

interface AssetAlias {
  aliases?: string[];
  abbreviations?: string[];
}

/**
 * Adds what dbd-assets calls each perk to the recorded names. Nothing recorded is ever dropped: the
 * names of a perk whose slug changed move to the new slug. Throws when a name would mean two perks,
 * or when recorded names belong to no perk, so that a person decides.
 */
export async function buildPerkNames(dir: string, perks: CatalogPerk[], previous: PerkNames): Promise<PerkNames> {
  const read = async <T>(file: string): Promise<Record<string, T>> =>
    JSON.parse(await fs.readFile(path.join(dir, 'data', file), 'utf8'));

  const names = new Map(perks.map((perk) => [perk.slug, new Set([perk.slug, perk.names.en!])]));
  for (const role of ['killer', 'survivor'] as const) {
    const records = await read<AssetPerk>(`entities/perks-${role}.json`);
    const aliases = await read<AssetAlias>(`aliases/perks-${role}.json`);
    const ofRole = perks.filter((perk) => perk.role === role);
    for (const [assetSlug, record] of Object.entries(records)) {
      const perk = ofRole.find(
        ({ slug, names }) => toAssetSlug(names.en!) === assetSlug || slug.replace(/_/g, '-') === assetSlug,
      );
      if (!perk) continue; // Released after the catalog's date
      const own = names.get(perk.slug)!;
      const alias = aliases[assetSlug];
      for (const name of [
        assetSlug,
        record.name,
        record.renamed_from?.slug,
        record.renamed_from?.name,
        ...(alias?.aliases ?? []),
        ...(alias?.abbreviations ?? []),
      ]) {
        if (name) own.add(name);
      }
    }
  }

  for (const [slug, recorded] of Object.entries(previous)) {
    let own = names.get(slug);
    if (!own) {
      const key = perkNameKey(slug);
      const successors = [...names.values()].filter((set) => [...set].some((name) => perkNameKey(name) === key));
      if (successors.length !== 1) {
        throw new Error(`Perk "${slug}" has recorded names but is not in the catalog. Move them to its new slug in ${PERK_NAMES_FILE}.`);
      }
      own = successors[0]!;
    }
    for (const name of recorded) own.add(name);
  }

  const owners = new Map<string, string>();
  for (const [slug, own] of names) {
    for (const name of own) {
      const key = perkNameKey(name);
      if (!key) continue;
      const other = owners.get(key);
      if (other !== undefined && other !== slug) {
        throw new Error(`"${name}" would mean both ${other} and ${slug}. Decide which perk keeps it.`);
      }
      owners.set(key, slug);
    }
  }

  return Object.fromEntries(
    [...names].sort(([a], [b]) => (a < b ? -1 : 1)).map(([slug, own]) => [slug, [...own].sort()]),
  );
}
