import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { perkNameKey } from '../perk-names.js';
import type { Role } from '../types.js';
import { toAssetSlug } from './dbd-assets.js';

export const PERK_NAMES_FILE = fileURLToPath(new URL('../../data/perk-names.json', import.meta.url));

export type PerkNames = Record<string, string[]>;

export const PERK_FORMER_NAMES_FILE = fileURLToPath(new URL('../../data/perk-former-names.json', import.meta.url));

/** Perk slug -> language -> the names the perk had before, oldest first. */
export type PerkFormerNames = Record<string, Record<string, string[]>>;

interface CatalogPerk {
  slug: string;
  role: Role;
  names: Record<string, string>;
}

interface AssetPerk {
  name: string;
  /** Every former name, oldest first. A perk that got a name back lists that name too. */
  renamed_from?: { slug: string; name: string }[];
}

/** A translation: the name, or the name with its former ones. */
type AssetTranslation = string | { name: string; aliases?: string[] };

interface AssetAlias {
  aliases?: string[];
  abbreviations?: string[];
}

/** The catalog perk a dbd-assets record is about, if the catalog has it. */
const findPerk = (perks: CatalogPerk[], role: Role, assetSlug: string): CatalogPerk | undefined =>
  perks.find(
    (perk) =>
      perk.role === role && (toAssetSlug(perk.names.en!) === assetSlug || perk.slug.replace(/_/g, '-') === assetSlug),
  );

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
    for (const [assetSlug, record] of Object.entries(records)) {
      const perk = findPerk(perks, role, assetSlug);
      if (!perk) continue; // Released after the catalog's date
      const own = names.get(perk.slug)!;
      const alias = aliases[assetSlug];
      for (const name of [
        assetSlug,
        record.name,
        ...(record.renamed_from ?? []).flatMap((former) => [former.slug, former.name]),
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

/** The former names of the catalog's perks, in every language dbd-assets has them. */
export async function buildPerkFormerNames(dir: string, perks: CatalogPerk[]): Promise<PerkFormerNames> {
  const read = async <T>(file: string): Promise<Record<string, T>> =>
    JSON.parse(await fs.readFile(path.join(dir, 'data', file), 'utf8'));
  const i18n = path.join(dir, 'data/i18n');
  const locales = (await fs.readdir(i18n)).sort();

  const result: PerkFormerNames = {};
  for (const role of ['killer', 'survivor'] as const) {
    const file = `perks-${role}.json`;
    const records = await read<AssetPerk>(`entities/${file}`);
    const translations = new Map<string, Record<string, AssetTranslation>>();
    for (const locale of locales) {
      if ((await fs.readdir(path.join(i18n, locale))).includes(file)) {
        translations.set(locale, await read<AssetTranslation>(`i18n/${locale}/${file}`));
      }
    }
    for (const [assetSlug, record] of Object.entries(records)) {
      const perk = record.renamed_from && findPerk(perks, role, assetSlug);
      if (!perk) continue;
      const former: Record<string, string[]> = {};
      const add = (locale: string, current: string, names: string[]) => {
        const others = [...new Set(names)].filter((name) => name !== current);
        if (others.length > 0) former[locale] = others;
      };
      add('en', record.name, record.renamed_from!.map(({ name }) => name));
      for (const [locale, entries] of translations) {
        const entry = entries[assetSlug];
        if (typeof entry === 'object') add(locale, entry.name, entry.aliases ?? []);
      }
      if (Object.keys(former).length > 0) result[perk.slug] = former;
    }
  }
  return Object.fromEntries(Object.entries(result).sort(([a], [b]) => (a < b ? -1 : 1)));
}
