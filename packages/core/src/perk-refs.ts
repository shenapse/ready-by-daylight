import { type GameCatalog, PERK_FORMER_NAMES, PERK_NAMES, perkNameKey, resolvePerkName } from '@rbd/catalog';
import { type Document, isAlias, isMap, isScalar, isSeq, Scalar, type YAMLMap, type YAMLSeq } from 'yaml';

/*
 * A balancing file may name a perk by any English name it has had ("Better than New", "DS",
 * "decisive strike"). Readers turn what is written into the catalog slug; files are not rewritten.
 */

/** The slug `text` names, or `text` itself when it names no perk, so that it is reported as written. */
export const canonicalPerk = (catalog: GameCatalog, text: string): string =>
  resolvePerkName(catalog, text) ?? text;

const prefixes = new WeakMap<GameCatalog, Set<string>>();

/** The words before the colon in perk names, such as "Hex" and "Scourge Hook". */
function prefixesOf(catalog: GameCatalog): Set<string> {
  let known = prefixes.get(catalog);
  if (!known) {
    known = new Set(
      Object.values(catalog.perks)
        .flatMap((perk) => [perk.names.en ?? '', ...(PERK_NAMES[perk.slug] ?? [])])
        .filter((name) => name.includes(': '))
        .map((name) => perkNameKey(name.slice(0, name.indexOf(': ')))),
    );
    prefixes.set(catalog, known);
  }
  return known;
}

/**
 * The perk name a node holds. `- Hex: Ruin` without quotes reads as a map in YAML, so a one-key map
 * that starts like a perk name counts as that name.
 */
export function writtenPerk(catalog: GameCatalog, node: unknown): string | undefined {
  if (isScalar(node)) return typeof node.value === 'string' ? node.value : undefined;
  if (!isMap(node) || node.items.length !== 1) return undefined;
  const { key, value } = node.items[0]!;
  if (!isScalar(key) || !isScalar(value) || typeof value.value !== 'string') return undefined;
  const prefix = String(key.value);
  return prefixesOf(catalog).has(perkNameKey(prefix)) ? `${prefix}: ${value.value}` : undefined;
}

/** `seq.items[index]` as a plain name, when it was written as an unquoted "Hex: ..." map. */
export function plainPerkEntry(catalog: GameCatalog, seq: YAMLSeq, index: number): void {
  const node = seq.items[index];
  if (!isMap(node)) return;
  const name = writtenPerk(catalog, node);
  if (name === undefined) return;
  const value = node.items[0]!.value as Scalar;
  const scalar = new Scalar(name);
  scalar.source = name;
  scalar.range = node.range;
  scalar.commentBefore = node.commentBefore;
  scalar.comment = value.comment ?? node.comment;
  scalar.spaceBefore = node.spaceBefore;
  seq.items[index] = scalar;
}

/** One place where a perk is written, by a name other than its slug. */
export interface WrittenPerk {
  offset: number;
  written: string;
  slug: string;
}

export interface CanonicalizedPerks {
  /** The per-perk limits given twice under different names. */
  repeated: WrittenPerk[];
  /** The perks written by a name that they no longer have. */
  former: WrittenPerk[];
}

/** Whether `written` is a name the perk had before. Aliases such as "DS" are no former names. */
function isFormerName(catalog: GameCatalog, slug: string, written: string): boolean {
  const former = Object.hasOwn(PERK_FORMER_NAMES, slug) ? (PERK_FORMER_NAMES[slug]!.en ?? []) : [];
  if (former.length === 0) return false;
  const key = perkNameKey(written);
  return key !== perkNameKey(catalog.perks[slug]?.names.en ?? slug) && former.some((name) => perkNameKey(name) === key);
}

/**
 * Replaces every perk reference of a parsed (not to be saved) document with its slug, so that the rest
 * of the reader deals in slugs only. What was written stays available as the `source` of each scalar.
 */
export function canonicalizePerkRefs(catalog: GameCatalog, doc: Document): CanonicalizedPerks {
  const repeated: WrittenPerk[] = [];
  const former: WrittenPerk[] = [];
  const noteFormer = (node: Scalar, written: string, slug: string): void => {
    if (isFormerName(catalog, slug, written)) former.push({ offset: node.range?.[0] ?? 0, written, slug });
  };
  const resolved = (node: unknown): unknown => (isAlias(node) ? node.resolve(doc) : node);
  const child = (map: unknown, key: string): unknown =>
    isMap(map) ? resolved(map.get(key, true)) : undefined;

  const scalar = (node: unknown): void => {
    if (!isScalar(node) || typeof node.value !== 'string') return;
    const written = node.value;
    node.value = canonicalPerk(catalog, written);
    noteFormer(node, written, node.value as string);
  };
  /** A list of names, or of maps with the name under `slug`. */
  const list = (node: unknown): void => {
    if (!isSeq(node)) return;
    node.items.forEach((_, index) => {
      plainPerkEntry(catalog, node, index);
      const item = resolved(node.items[index]);
      if (isMap(item)) scalar(child(item, 'slug'));
      else scalar(item);
    });
  };
  const combos = (node: unknown): void => {
    if (!isSeq(node)) return;
    for (const entry of node.items) {
      const combo = resolved(entry);
      if (isSeq(combo)) list(combo);
      else list(child(combo, 'perks'));
    }
  };
  const required = (node: unknown): void => {
    if (!isSeq(node)) return;
    node.items.forEach((_, index) => {
      plainPerkEntry(catalog, node, index);
      const item = resolved(node.items[index]);
      if (isMap(item)) {
        scalar(child(item, 'slug'));
        list(child(item, 'any_of'));
      } else {
        scalar(item);
      }
    });
  };
  const block = (node: unknown): void => {
    for (const key of ['blacklist', 'whitelist', 'except']) list(child(node, key));
    required(child(node, 'require'));
  };

  const root = doc.contents;
  list(child(root, 'disabled_perks'));
  list(child(root, 'include_perks'));
  for (const role of ['survivor', 'killer']) {
    const rules = child(root, role);
    block(child(rules, 'perks'));
    combos(child(rules, 'combo_perks_ban'));
    combos(child(rules, 'team_combo_perks_ban'));
  }
  block(child(root, 'killer_perks'));
  combos(child(root, 'killer_combo_perks_ban'));

  const overrides = child(child(root, 'team_constraints'), 'perk_repetition_overrides');
  if (isMap(overrides)) {
    const seen = new Set<string>();
    const map = overrides as YAMLMap<unknown, unknown>;
    map.items = map.items.filter(({ key }) => {
      if (!isScalar(key) || typeof key.value !== 'string') return true;
      const written = key.value;
      const slug = canonicalPerk(catalog, written);
      // The same text twice is already a syntax error.
      if (seen.has(slug)) {
        repeated.push({ offset: key.range?.[0] ?? 0, written, slug });
        return false;
      }
      seen.add(slug);
      noteFormer(key, written, slug);
      key.value = slug;
      return true;
    });
  }
  return { repeated, former };
}
