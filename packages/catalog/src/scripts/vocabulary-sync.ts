import fs from 'node:fs/promises';
import path from 'node:path';
import { aliasKey, CATEGORY_SECTIONS, type CatalogSectionKey } from '../locales/index.js';
import { SUPPORTED_GAME_LOCALES, type EntityCategory, type Role } from '../types.js';
import { toAssetSlug } from './dbd-assets.js';

/**
 * Merges the names and aliases of dbd-assets into `data/locales` and `data/aliases`. dbd-assets decides
 * how an entity is called wherever it has a translation. Everything else in those files is maintained
 * here and kept: names it does not have, and every alias. `data/readings` is never written.
 */

/** dbd-assets chapter slugs the hand-written catalog spells differently. */
export const CHAPTER_ALIASES: Readonly<Record<string, string>> = {
  'the-last-breath-chapter': 'chapter_1',
  'the-halloween-chapter': 'chapter_2',
};

export interface VocabularyEntity {
  slug: string;
  names: Record<string, string>;
  role?: Role | 'shared';
  itemType?: string;
  killerSlug?: string;
  legacyBbdName?: string;
}

export type VocabularyEntities = Record<CatalogSectionKey, readonly VocabularyEntity[]>;

/** Section -> catalog slug -> name. */
export type LocaleNames = Record<string, Record<string, string>>;
/** Category -> catalog slug -> aliases. */
export type AliasTable = Record<string, Record<string, string[]>>;

type Json = Record<string, unknown>;

interface VocabularySource {
  category: EntityCategory;
  /** Base name of the files under `data/i18n/<locale>` and `data/aliases`. */
  file: string;
  /** Base name under `data/entities`, where it differs. */
  entityFile?: string;
  /** Only the perks of this role. */
  role?: Role;
}

const SOURCES: readonly VocabularySource[] = [
  { category: 'chapter', file: 'chapters' },
  { category: 'killer', file: 'killers' },
  { category: 'survivor', file: 'survivors' },
  { category: 'perk', file: 'perks-killer', role: 'killer' },
  { category: 'perk', file: 'perks-survivor', role: 'survivor' },
  // `items` there holds the item types, and `item-variants` what the catalog calls items.
  { category: 'item', file: 'item-variants', entityFile: 'items' },
  { category: 'item_addon', file: 'addons-item' },
  { category: 'power_addon', file: 'addons-power' },
  { category: 'offering', file: 'offerings' },
  { category: 'map', file: 'maps' },
];

/** Alias files, by base name. Aliases of items may be in either file, keyed `<type>/<variant>`. */
const ALIAS_SOURCES = new Map(SOURCES.map((source) => [source.file, source]));
ALIAS_SOURCES.set('items', ALIAS_SOURCES.get('item-variants')!);

const kebab = (slug: string): string => slug.replace(/_/g, '-');
const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === 'string' && value.trim().length > 0;
const own = <T>(record: Readonly<Record<string, T>> | undefined, key: string): T | undefined =>
  record && Object.hasOwn(record, key) ? record[key] : undefined;

const missingIsEmpty = (error: NodeJS.ErrnoException): undefined => {
  if (error.code !== 'ENOENT') throw error;
  return undefined;
};

async function readJson(file: string): Promise<Json> {
  const text = await fs.readFile(file, 'utf8').catch(missingIsEmpty);
  if (text === undefined) return {};
  const data: unknown = JSON.parse(text);
  if (!isObject(data)) throw new Error(`Expected an object in ${file}`);
  return data;
}

const listDir = async (dir: string) =>
  ((await fs.readdir(dir, { withFileTypes: true }).catch(missingIsEmpty)) ?? []).sort((a, b) =>
    a.name < b.name ? -1 : 1,
  );

/** One alias dbd-assets has for an entity of the catalog. */
interface AssetAlias {
  category: EntityCategory;
  slug: string;
  locale: string;
  alias: string;
}

export interface Vocabulary {
  /** Locale -> names by section and catalog slug. */
  names: Record<string, LocaleNames>;
  aliases: AssetAlias[];
  notices: string[];
}

/** Which dbd-assets record each catalog entity is, by English name, else by slug. */
async function matchRecords(
  dir: string,
  source: VocabularySource,
  entities: VocabularyEntities,
): Promise<Map<string, string>> {
  let keys = Object.entries(await readJson(path.join(dir, 'data/entities', `${source.entityFile ?? source.file}.json`)));
  if (source.category === 'item') {
    keys = keys.flatMap(([type, record]) => {
      const variants = isObject(record) && isObject(record.variants) ? record.variants : {};
      return Object.entries(variants).map(([variant, value]): [string, unknown] => [`${type}/${variant}`, value]);
    });
  }
  const known = new Set(keys.map(([key]) => key));
  const chapterKeys = new Map(Object.entries(CHAPTER_ALIASES).map(([key, slug]) => [slug, key]));

  const matches = new Map<string, string>();
  for (const entity of entities[CATEGORY_SECTIONS[source.category]]) {
    if (source.role && entity.role !== source.role) continue;
    const parent = source.category === 'power_addon' ? entity.killerSlug : entity.itemType;
    const prefix = parent ? `${kebab(parent)}/` : '';
    const candidates = [`${prefix}${toAssetSlug(entity.names.en ?? '')}`, `${prefix}${kebab(entity.slug)}`];
    const chapterKey = source.category === 'chapter' ? chapterKeys.get(entity.slug) : undefined;
    if (chapterKey) candidates.unshift(chapterKey);
    const key = candidates.find((candidate) => known.has(candidate));
    if (key) matches.set(entity.slug, key);
  }
  return matches;
}

/**
 * Reads the names and aliases dbd-assets has for the entities of the catalog. Aliases are read from
 * `data/aliases/<file>.json` (English), `data/aliases/<locale>/<file>.json`, and the `aliases` of a
 * translation. Those of a perk are its former names, which `perk-former-names.json` already records.
 */
export async function readVocabulary(dir: string, entities: VocabularyEntities): Promise<Vocabulary> {
  const result: Vocabulary = { names: {}, aliases: [], notices: [] };
  const supported = new Set<string>(SUPPORTED_GAME_LOCALES);

  const matches = new Map<VocabularySource, Map<string, string>>();
  for (const source of SOURCES) matches.set(source, await matchRecords(dir, source, entities));

  for (const entry of await listDir(path.join(dir, 'data/i18n'))) {
    if (!entry.isDirectory()) continue;
    const locale = entry.name;
    if (!supported.has(locale)) {
      result.notices.push(`Skipped the translations of "${locale}", which the catalog does not support`);
      continue;
    }
    const names: LocaleNames = (result.names[locale] = {});
    for (const source of SOURCES) {
      const translations = await readJson(path.join(dir, 'data/i18n', locale, `${source.file}.json`));
      const section = (names[CATEGORY_SECTIONS[source.category]] ??= {});
      for (const [slug, key] of matches.get(source)!) {
        const translation = own(translations, key);
        const name = isObject(translation) ? translation.name : translation;
        if (isText(name)) section[slug] = name;
        if (source.category !== 'perk' && isObject(translation) && Array.isArray(translation.aliases)) {
          for (const alias of translation.aliases.filter(isText)) {
            result.aliases.push({ category: source.category, slug, locale, alias });
          }
        }
      }
    }
  }

  const readAliasFile = async (file: string, locale: string): Promise<void> => {
    const source = ALIAS_SOURCES.get(path.basename(file, '.json'));
    if (!source || !file.endsWith('.json')) {
      result.notices.push(`Skipped data/aliases/${file}: not a known kind of alias file`);
      return;
    }
    // Where two entries of the catalog are the same record, the first one gets its aliases.
    const slugs = new Map([...matches.get(source)!].reverse().map(([slug, key]) => [key, slug]));
    for (const [key, entry] of Object.entries(await readJson(path.join(dir, 'data/aliases', file)))) {
      const lists = isObject(entry) ? [entry.aliases ?? [], entry.abbreviations ?? []] : [entry];
      if (!lists.every(Array.isArray)) {
        result.notices.push(`Skipped "${key}" in data/aliases/${file}: expected lists of aliases`);
        continue;
      }
      const aliases = lists.flat().filter(isText);
      const slug = slugs.get(key);
      if (slug === undefined) {
        result.notices.push(`Skipped aliases of ${source.category} "${key}", which the catalog does not have: ${aliases.join(', ')}`);
        continue;
      }
      for (const alias of aliases) result.aliases.push({ category: source.category, slug, locale, alias });
    }
  };
  for (const entry of await listDir(path.join(dir, 'data/aliases'))) {
    if (!entry.isDirectory()) {
      await readAliasFile(entry.name, 'en');
    } else if (!supported.has(entry.name)) {
      result.notices.push(`Skipped the aliases of "${entry.name}", which the catalog does not support`);
    } else {
      for (const file of await listDir(path.join(dir, 'data/aliases', entry.name))) {
        await readAliasFile(`${entry.name}/${file.name}`, entry.name);
      }
    }
  }
  return result;
}

export interface LocaleMerge {
  names: LocaleNames;
  added: number;
  changed: number;
}

/**
 * Puts the names of dbd-assets into one locale file, in catalog order. `generated` lists the entities
 * of `dbd-assets.generated.json` by section: those carry their translations themselves, so they are
 * only updated here if the file already names them, never added.
 */
export function mergeLocaleNames(
  current: LocaleNames,
  incoming: LocaleNames,
  entities: VocabularyEntities,
  generated: Partial<Record<CatalogSectionKey, ReadonlySet<string>>> = {},
): LocaleMerge {
  const result: LocaleMerge = { names: { ...current }, added: 0, changed: 0 };
  for (const section of Object.values(CATEGORY_SECTIONS)) {
    const before = current[section] ?? {};
    const after: Record<string, string> = {};
    for (const { slug } of entities[section]) {
      const old = own(before, slug);
      const name = own(incoming[section], slug);
      if (name !== undefined && (old !== undefined || !generated[section]?.has(slug))) {
        after[slug] = name;
        if (old === undefined) result.added += 1;
        else if (old !== name) result.changed += 1;
      } else if (old !== undefined) {
        after[slug] = old;
      }
    }
    // Entries of no known entity are left for `pnpm i18n:check` to report.
    for (const [slug, name] of Object.entries(before)) if (!Object.hasOwn(after, slug)) after[slug] = name;
    result.names[section] = after;
  }
  return result;
}

/** Like the check of the alias files, and also without Latin accents, as names are looked up. */
const termKey = (text: string): string =>
  aliasKey(text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC'));

export interface AliasMerge {
  aliases: Record<string, AliasTable>;
  added: number;
  notices: string[];
}

/**
 * Adds the aliases of dbd-assets to the alias files. Nothing in the files is changed or dropped, so an
 * alias keeps its meaning. An alias is left out if it repeats the entity's name or slug, and, with a
 * notice, if it already means another entity or dbd-assets gives it to several.
 *
 * `otherNames`: further names of an entity that no other entity of its category may have as an alias.
 */
export function mergeAliases(
  current: Record<string, AliasTable>,
  incoming: readonly AssetAlias[],
  entities: VocabularyEntities,
  names: Record<string, LocaleNames>,
  otherNames: (category: EntityCategory, slug: string, locale: string) => readonly string[] = () => [],
): AliasMerge {
  const result: AliasMerge = { aliases: structuredClone(current), added: 0, notices: [] };
  const groups = new Map<string, AssetAlias[]>();
  for (const alias of incoming) {
    const group = `${alias.locale}/${alias.category}`;
    groups.set(group, [...(groups.get(group) ?? []), alias]);
  }

  for (const group of groups.values()) {
    const { locale, category } = group[0]!;
    const section = CATEGORY_SECTIONS[category];
    const ownNames = new Map<string, Set<string>>();
    /** Key -> the entities that answer to it already. */
    const owners = new Map<string, Set<string>>();
    const claim = (text: string, slug: string) => {
      const key = termKey(text);
      if (key) owners.set(key, (owners.get(key) ?? new Set()).add(slug));
    };
    for (const entity of entities[section]) {
      const { slug } = entity;
      const localName = own(names[locale]?.[section], slug) ?? entity.names[locale];
      const shown = [slug, entity.names.en, localName].filter(isText);
      ownNames.set(slug, new Set(shown.map(termKey)));
      for (const text of [...shown, entity.legacyBbdName, ...otherNames(category, slug, locale)]) {
        if (isText(text)) claim(text, slug);
      }
    }
    const table = ((result.aliases[locale] ??= {})[category] ??= {});
    for (const [slug, aliases] of Object.entries(table)) for (const alias of aliases) claim(alias, slug);

    const wanted = new Map<string, Set<string>>();
    for (const { alias, slug } of group) {
      const key = termKey(alias);
      wanted.set(key, (wanted.get(key) ?? new Set()).add(slug));
    }

    for (const { alias, slug } of group) {
      const key = termKey(alias);
      if (!key || ownNames.get(slug)?.has(key)) continue;
      const existing = own(table, slug) ?? [];
      if (existing.some((other) => termKey(other) === key)) continue;
      const taken = [...(owners.get(key) ?? [])].filter((other) => other !== slug);
      const rivals = [...wanted.get(key)!].filter((other) => other !== slug);
      if (taken.length > 0) {
        result.notices.push(`Skipped ${locale} alias "${alias}" of ${category} ${slug}: it already means ${taken.join(', ')}`);
      } else if (rivals.length > 0) {
        result.notices.push(`Skipped ${locale} alias "${alias}" of ${category} ${slug}: dbd-assets also gives it to ${rivals.join(', ')}`);
      } else {
        table[slug] = [...existing, alias];
        result.added += 1;
      }
    }
    if (Object.keys(table).length === 0) delete result.aliases[locale]![category];
  }
  return result;
}

/** One line per entity, as the alias files are written by hand. */
export function formatAliases(table: AliasTable): string {
  const block = (entries: string[], indent: string): string =>
    entries.length === 0 ? '{}' : `{\n${entries.map((entry) => `${indent}  ${entry}`).join(',\n')}\n${indent}}`;
  const categories = Object.entries(table).map(([category, bySlug]) => {
    const lines = Object.entries(bySlug).map(
      ([slug, aliases]) => `${JSON.stringify(slug)}: [${aliases.map((alias) => JSON.stringify(alias)).join(', ')}]`,
    );
    return `${JSON.stringify(category)}: ${block(lines, '  ')}`;
  });
  return `${block(categories, '')}\n`;
}

/**
 * Readings are kept by hand, so this says what to edit after names changed: readings of names no entity
 * has any more (which `pnpm i18n:check` refuses), and names with kanji or hanzi that lack a reading, in
 * the sections the file covers. `names` holds the names on display by section.
 */
export function readingNotices(
  locale: string,
  readings: Readonly<Record<string, string>>,
  names: Readonly<Record<string, readonly string[]>>,
): string[] {
  const has = (name: string) => Object.hasOwn(readings, name);
  const used = new Set(Object.values(names).flat());
  const unused = Object.keys(readings).filter((name) => !used.has(name));
  const missing = Object.values(names)
    .filter((section) => section.some(has))
    .flatMap((section) => section.filter((name) => /\p{Script=Han}/u.test(name) && !has(name)));
  const file = `data/readings/${locale}.json`;
  return [
    ...unused.map((name) => `Remove "${name}" from ${file} by hand: nothing has that name any more`),
    ...[...new Set(missing)].map((name) => `Add a reading of "${name}" to ${file} by hand`),
  ];
}
