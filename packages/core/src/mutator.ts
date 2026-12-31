import { type GameCatalog, getCatalog, type ItemType, type LocalizedText, type Rarity, SUPPORTED_GAME_LOCALES } from '@rbd/catalog';
import {
  type Document,
  isAlias,
  isMap,
  isNode,
  isScalar,
  isSeq,
  type Node,
  type Pair,
  parseDocument,
  type Scalar,
  stringify,
  type ToStringOptions,
  YAMLMap,
  YAMLSeq,
} from 'yaml';
import { changelogFrontmatterSchema, isRealDate, TEXT_LIMITS } from './schema.js';
import { splitFrontmatter } from './frontmatter.js';
import { lockCatalog } from './catalog-lock.js';
import type { RuledCategory } from './compare-targets.js';
import { admittingRarity, checkEntity, type EntityKind, entityLabel, suggestEntitySlugs } from './entities.js';
import {
  ASSIGNMENT_PATH,
  changelogPath,
  classifyPath,
  GENERAL_PATH,
  killerPath,
  MANIFEST_PATH,
  normalizeFileMap,
  parseChangelogPath,
  POOL_PATH,
  SAFE_SLUG,
  groupPath,
} from './paths.js';
import { type AuthoredMapList, killerMapList, poolMapList } from './map-list.js';
import { canonicalPerk, plainPerkEntry, writtenPerk } from './perk-refs.js';
import { COMBO_KINDS, type ComboKind, SHARED_COMBO_PATHS } from './scope.js';
import { commentOf } from './source.js';
import { type BalancingFileMap, type ExceptionTarget, type MapList, RARITY_CATEGORIES, type RarityAllowance, type RarityCategory, RULE_CATEGORIES, type RuleCategory, type RuleListKind } from './types.js';
import { comboKey, didYouMean, suggestSlugs } from './util.js';

/*
 * Programmatic edits that leave hand-written YAML alone.
 *
 * Every function returns a new file map and never changes its input. Only the lines an edit touches
 * are rewritten: comments, blank lines, quoting and alignment elsewhere stay byte-for-byte the same.
 * Files are created when missing. An edit that changes nothing returns the files unchanged.
 *
 * Slugs being added are checked against the catalog. Slugs being removed are checked only when the list
 * does not hold them, so that typos can always be cleaned up but never pass for an edit. A perk may be given by any of its names: it matches an entry written in any
 * other way, and new entries are written as slugs.
 */

export type MutationErrorCode =
  | 'invalid_yaml'
  | 'invalid_slug'
  | 'unknown_slug'
  | 'undeclared_group'
  | 'invalid_argument';

/** Perks in one survivor's or the killer's build. */
const MAX_BUILD_PERKS = 4;

export class MutationError extends Error {
  override readonly name = 'MutationError';

  constructor(
    readonly code: MutationErrorCode,
    message: string,
    readonly suggestions: string[] = [],
  ) {
    super(message + didYouMean(suggestions));
  }
}

export type MutationScope =
  | { kind: 'general' }
  | { kind: 'group'; groupSlug: string }
  | { kind: 'killer'; killerSlug: string };

/** A complete list of maps, written as in the YAML: exactly one of the two. */
export interface MapListPatch {
  /** The only maps let through. Empty rules out every map. */
  whitelist?: readonly string[];
  /** The maps ruled out. Empty restricts nothing. */
  blacklist?: readonly string[];
}

/**
 * The list of maps the caller means to replace. When the file holds another one by now, the edit is
 * refused, so that entries somebody else added meanwhile are not dropped unseen.
 */
export interface ReplacedMapList {
  list: RuleListKind | null;
  slugs: readonly string[];
}

/** Lists replace the current list; `null` clears a cutoff. Omitted keys are left alone. */
export interface PoolPatch {
  untilChapter?: string | null;
  untilDate?: string | null;
  excludeChapters?: string[];
  disabledKillers?: string[];
  disabledPerks?: string[];
  disabledItems?: string[];
  disabledAddons?: string[];
  disabledOfferings?: string[];
  /**
   * Written to `maps.blacklist` when the file uses that. Next to a `maps.whitelist` only an empty list is
   * accepted, unless `maps: null` removes the whitelist.
   */
  disabledMaps?: string[];
  /** The list of maps, of either kind. `null` removes it, also when it is written as `disabled_maps`. */
  maps?: MapListPatch | null;
  /** Guards `maps`. */
  replacesMaps?: ReplacedMapList;
  /** Pool exceptions: content adopted despite the cutoffs. */
  includeKillers?: string[];
  includePerks?: string[];
  includeItems?: string[];
  includeAddons?: string[];
  includeOfferings?: string[];
  includeMaps?: string[];
  /** Catalog version the selection is made against; `null` follows the locked catalog. */
  selectedFromCatalog?: string | null;
}

/** The lists of `pool.yaml`, as {@link PoolPatch} names them. */
export type PoolList = Exclude<keyof PoolPatch, 'untilChapter' | 'untilDate' | 'selectedFromCatalog' | 'maps' | 'replacesMaps'>;

const POOL_LISTS: readonly [PoolList, string, EntityKind][] = [
  ['excludeChapters', 'exclude_chapters', 'chapter'],
  ['disabledKillers', 'disabled_killers', 'killer'],
  ['disabledPerks', 'disabled_perks', 'perk'],
  ['disabledItems', 'disabled_items', 'item'],
  ['disabledAddons', 'disabled_addons', 'addon'],
  ['disabledOfferings', 'disabled_offerings', 'offering'],
  ['disabledMaps', 'disabled_maps', 'map'],
  ['includeKillers', 'include_killers', 'killer'],
  ['includePerks', 'include_perks', 'perk'],
  ['includeItems', 'include_items', 'item'],
  ['includeAddons', 'include_addons', 'addon'],
  ['includeOfferings', 'include_offerings', 'offering'],
  ['includeMaps', 'include_maps', 'map'],
];

export function mutatePoolCutoff(
  files: BalancingFileMap,
  patch: PoolPatch,
  catalog: GameCatalog = getCatalog(),
): BalancingFileMap {
  if (typeof patch.untilDate === 'string' && !isRealDate(patch.untilDate)) {
    throw new MutationError('invalid_argument', `"${patch.untilDate}" is not a calendar date in YYYY-MM-DD form.`);
  }
  if (patch.maps && patch.disabledMaps?.length) {
    throw new MutationError('invalid_argument', '"maps" and "disabledMaps" both decide which maps are in the pool; pass only one.');
  }
  return editFile(files, POOL_PATH, '', (editor) => {
    if (patch.untilChapter) requireEntities(catalog, 'chapter', [patch.untilChapter]);
    editor.set(editor.root, 'selected_from_catalog', patch.selectedFromCatalog, { first: true });
    editor.set(editor.root, 'until_chapter', patch.untilChapter);
    editor.set(editor.root, 'until_date', patch.untilDate);
    if (patch.maps !== undefined && !holdsMapList(editor, poolMaps(editor), patch.maps && toMapList(patch.maps), patch.replacesMaps)) {
      if (patch.maps) writeMapList(editor, catalog, poolMaps(editor), toMapList(patch.maps));
      else {
        editor.set(editor.root, 'maps', null);
        if (poolMaps(editor)) editor.set(editor.root, 'disabled_maps', null);
      }
    }
    for (const [field, key, kind] of POOL_LISTS) {
      let slugs = patch[field];
      const maps = field === 'disabledMaps' && slugs ? poolMaps(editor) : undefined;
      if (maps?.path[0] === 'maps' && slugs) {
        if (maps.list === 'blacklist') writeMapList(editor, catalog, maps, { list: 'blacklist', slugs });
        else if (slugs.length > 0) {
          throw new MutationError('invalid_argument', `${POOL_PATH} names the only maps of the pool in maps.whitelist. Pass "maps" to change that list, or "maps": null as well to replace it.`);
        }
        continue;
      }
      editor.perks = kind === 'perk' ? catalog : undefined;
      if (kind === 'perk') slugs = slugs?.map((slug) => canonicalPerk(catalog, slug));
      if (slugs) editor.syncList(editor.root, key, slugs, (added) => requireEntities(catalog, kind, added));
    }
  });
}

export interface PoolEntriesPatch {
  add?: Partial<Record<PoolList, readonly string[]>>;
  remove?: Partial<Record<PoolList, readonly string[]>>;
}

/**
 * Adds and removes single entries of the pool's lists. The rest of each list stays as it is.
 *
 * `disabledMaps` follows the kind of list the file uses for maps: next to a `maps.whitelist`, adding a
 * map takes it off that list and removing one puts it there.
 */
export function mutatePoolEntries(
  files: BalancingFileMap,
  { add = {}, remove = {} }: PoolEntriesPatch,
  catalog: GameCatalog = getCatalog(),
): BalancingFileMap {
  return editFile(files, POOL_PATH, '', (editor) => {
    for (const [field, key, kind] of POOL_LISTS) {
      editor.perks = kind === 'perk' ? catalog : undefined;
      const read = (slugs: readonly string[] = []) =>
        kind === 'perk' ? slugs.map((slug) => canonicalPerk(catalog, slug)) : [...slugs];
      const [added, removed] = [read(add[field]), read(remove[field])];
      const maps = field === 'disabledMaps' ? poolMaps(editor) : undefined;
      if (maps?.path[0] === 'maps') {
        editMapEntries(editor, catalog, maps, removed, 'allow');
        editMapEntries(editor, catalog, maps, added, 'ban');
        continue;
      }
      requireEntities(catalog, kind, added);
      if (removed.length > 0) removeListed(editor, editor.root, key, removed, (missing) => requireEntities(catalog, kind, missing));
      if (added.length > 0) editor.addValues(editor.root, key, added);
    }
  });
}

export interface ManifestPatch {
  slug?: string;
  name?: LocalizedText;
  /** `null` removes it. */
  description?: LocalizedText | null;
  /** `null` goes back to the default, which hides the source files. */
  allowDataDownload?: boolean | null;
}

/** Changes the identity in `manifest.yaml`, for example of a copied sample. Omitted fields stay. */
export function mutateManifest(
  files: BalancingFileMap,
  { slug, name, description, allowDataDownload }: ManifestPatch,
): BalancingFileMap {
  if (slug !== undefined && !SAFE_SLUG.test(slug)) {
    throw new MutationError('invalid_slug', `${JSON.stringify(slug)} is not a valid ruleset slug; use lowercase words joined by "-".`);
  }
  return editFile(files, MANIFEST_PATH, '', (editor) => {
    editor.set(editor.root, 'slug', slug);
    editor.setText(editor.root, 'name', name);
    editor.setText(editor.root, 'description', description);
    if (allowDataDownload === undefined) return;
    const visibility = editor.map(editor.root, 'visibility', allowDataDownload !== null);
    if (visibility) editor.set(visibility, 'allow_data_download', allowDataDownload);
  });
}

export interface GroupMutation {
  groupSlug: string;
  /** `create` refuses a declared slug and `update` an undeclared one, so a typo never adds a group. */
  action: 'create' | 'update';
  /** `null` removes a field; omitted fields stay as they are. */
  name?: LocalizedText | null;
  /** Hex color such as `#38bdf8`. */
  color?: string | null;
  /** Written to the group's own file. */
  notes?: LocalizedText | null;
  /**
   * The complete list of groups that cannot be combined with this one; empty allows every combination.
   * With `add` and `remove`, only the groups named there change.
   */
  exclusiveWith?: readonly string[] | { add?: readonly string[]; remove?: readonly string[] };
  /** Killers to add, as {@link mutateKillerGroups} does. */
  addKillers?: readonly string[];
}

/** Declares a group in `groups/assignment.yaml`, or changes how a declared one is described. */
export function mutateGroup(
  files: BalancingFileMap,
  { groupSlug, action, name, color, notes, exclusiveWith, addKillers = [] }: GroupMutation,
  catalog: GameCatalog = getCatalog(),
): BalancingFileMap {
  if (!SAFE_SLUG.test(groupSlug) || groupPath(groupSlug) === ASSIGNMENT_PATH) {
    throw new MutationError('invalid_slug', `${JSON.stringify(groupSlug)} is not a valid group slug; use lowercase words joined by "-".`);
  }
  const exclusivePatch = exclusiveWith && ('length' in exclusiveWith ? { add: exclusiveWith } : exclusiveWith);
  if (exclusivePatch?.add?.includes(groupSlug)) {
    throw new MutationError('invalid_argument', `Group "${groupSlug}" cannot be exclusive with itself.`);
  }
  let result = editFile(files, ASSIGNMENT_PATH, '', (editor) => {
    const { groups: declared, exclusive } = declaredGroups(editor.doc.toJS());
    if (action === 'update') requireDeclaredGroup(groupSlug, declared);
    else if (declared.includes(groupSlug)) {
      throw new MutationError('invalid_argument', `Group "${groupSlug}" already exists; update it instead.`);
    }
    for (const slug of exclusivePatch?.add ?? []) requireDeclaredGroup(slug, declared);

    const groups = editor.seq(editor.root, 'groups', true)!;
    if (action === 'create') editor.append(groups, { slug: groupSlug });
    const entry = groups.items.find((item) => isMap(item) && item.get('slug') === groupSlug) as YAMLMap;
    editor.setText(entry, 'name', name);
    editor.set(entry, 'color', color);
    if (!exclusiveWith) return;
    if ('length' in exclusiveWith) return editor.setExclusive(groupSlug, exclusiveWith);
    const { add = [], remove = [] } = exclusiveWith;
    const others = new Set([...exclusiveGroupsOf(exclusive, groupSlug), ...add]);
    for (const slug of remove) others.delete(slug);
    editor.setExclusive(groupSlug, [...others]);
  });
  for (const killer of addKillers) result = mutateKillerGroups(result, killer, { add: [groupSlug] }, catalog);
  if (notes === undefined || (notes === null && !Object.hasOwn(result, groupPath(groupSlug)))) return result;
  return editScope(result, { kind: 'group', groupSlug }, catalog, (editor) => editor.setText(editor.root, 'notes', notes));
}

/**
 * Removes a group: its declaration, members, exclusive sets and rules, and every exception that other
 * files record for it. Without its exceptions, what those had permitted is prohibited again.
 */
export function deleteGroup(files: BalancingFileMap, groupSlug: string): BalancingFileMap {
  const result = editFile(files, ASSIGNMENT_PATH, '', (editor) => {
    requireDeclaredGroup(groupSlug, declaredGroups(editor.doc.toJS()).groups);
    const groups = editor.seq(editor.root, 'groups', false)!;
    editor.removeAt(groups, groups.items.findIndex((item) => isMap(item) && item.get('slug') === groupSlug));
    editor.setExclusive(groupSlug, []);
    const assignments = editor.map(editor.root, 'assignments', false);
    if (assignments) editor.set(assignments, groupSlug, null);
  });
  delete result[groupPath(groupSlug)];
  return Object.keys(result)
    .filter((path) => path === GENERAL_PATH || classifyPath(path).kind === 'group')
    .reduce((current, path) => editFile(current, path, '', (editor) => editor.withdrawGroup(groupSlug)), result);
}

/** Sets the notes in `general.yaml`, which apply to every match. `null` removes them. */
export const mutateGeneralNotes = (
  files: BalancingFileMap,
  notes: LocalizedText | null,
  catalog: GameCatalog = getCatalog(),
): BalancingFileMap => editScope(files, { kind: 'general' }, catalog, (editor) => editor.setText(editor.root, 'notes', notes));

export interface KillerGroupsPatch {
  /** Groups to join. Joining a group leaves the groups that are exclusive with it. */
  add?: readonly string[];
  /** Groups to leave. */
  remove?: readonly string[];
}

/** What `groups/assignment.yaml` declares, read leniently: it may be missing or half-written. */
function declaredGroups(assignment: unknown): { groups: string[]; exclusive: string[][] } {
  const { groups, exclusive } = (assignment ?? {}) as { groups?: { slug?: string }[]; exclusive?: string[][] };
  return {
    groups: (Array.isArray(groups) ? groups : []).flatMap((group) => group?.slug ?? []),
    exclusive: (Array.isArray(exclusive) ? exclusive : []).filter((set) => Array.isArray(set)),
  };
}

/** The groups that the files declare. Refuses an assignment file that cannot be read, which would seem to declare none. */
function groupsDeclaredIn(files: BalancingFileMap): string[] {
  const doc = parseDocument(normalizeFileMap(files)[ASSIGNMENT_PATH] ?? '');
  if (doc.errors.length > 0) {
    throw new MutationError('invalid_yaml', `Fix ${ASSIGNMENT_PATH} first: ${doc.errors[0]!.message}`);
  }
  return declaredGroups(doc.toJS()).groups;
}

const suggestGroups = (slug: string, declared: readonly string[]): string[] =>
  suggestSlugs(slug, declared.map((candidate) => ({ slug: candidate })));

/** The groups that share an exclusive set with this one. */
const exclusiveGroupsOf = (exclusive: readonly string[][], slug: string): Set<string> =>
  new Set(exclusive.filter((set) => set.includes(slug)).flat().filter((other) => other !== slug));

function requireDeclaredGroup(slug: string, declared: readonly string[]): void {
  if (declared.includes(slug)) return;
  throw new MutationError(
    'undeclared_group',
    `Group "${slug}" is not declared in ${ASSIGNMENT_PATH}.`,
    suggestGroups(slug, declared),
  );
}

/**
 * Adds a killer to groups and removes it from others. Other memberships stay as they are, except
 * that joining a group leaves every group exclusive with it: adding `a-tier` moves a killer out of
 * `s-tier` when the two are exclusive.
 */
export function mutateKillerGroups(
  files: BalancingFileMap,
  killerSlug: string,
  { add = [], remove = [] }: KillerGroupsPatch,
  catalog: GameCatalog = getCatalog(),
): BalancingFileMap {
  if (add.length + remove.length === 0) {
    throw new MutationError('invalid_argument', 'Name at least one group to add or remove.');
  }
  if (add.length > 0) requireEntities(catalog, 'killer', [killerSlug]);
  const contradictory = add.find((slug) => remove.includes(slug));
  if (contradictory !== undefined) {
    throw new MutationError('invalid_argument', `Group "${contradictory}" is both added and removed; keep only one.`);
  }
  return editFile(files, ASSIGNMENT_PATH, '', (editor) => {
    const { groups: declared, exclusive } = declaredGroups(editor.doc.toJS());
    for (const slug of add) requireDeclaredGroup(slug, declared);
    const leave = new Set(remove);
    for (const slug of add) {
      for (const other of exclusiveGroupsOf(exclusive, slug)) {
        if (add.includes(other)) {
          throw new MutationError('invalid_argument', `Groups "${slug}" and "${other}" are exclusive; a killer can join only one of them.`);
        }
        leave.add(other);
      }
    }

    const assignments = editor.map(editor.root, 'assignments', add.length > 0);
    const assigned = (assignments?.items ?? []).map((pair) => String(isScalar(pair.key) ? pair.key.value : pair.key));
    for (const slug of remove) if (!assigned.includes(slug)) requireDeclaredGroup(slug, declared);
    if (!assignments) return;

    /** Entries taken out, kept so that a trailing comment moves along with the killer. */
    const taken: Node[] = [];
    for (const slug of assigned) {
      if (!leave.has(slug)) continue;
      const killers = editor.seq(assignments, slug, false);
      if (!killers) continue;
      for (let i = killers.items.length - 1; i >= 0; i--) {
        if (valueOf(killers.items[i]) !== killerSlug) continue;
        const entry = editor.removeAt(killers, i);
        if (entry) taken.push(entry);
      }
    }
    for (const slug of new Set(add)) {
      const killers = editor.seq(assignments, slug, true)!;
      if (killers.items.some((item) => valueOf(item) === killerSlug)) continue;
      editor.append(killers, taken.shift() ?? killerSlug);
    }
  });
}

function writtenCatalogVersion(files: BalancingFileMap): string | undefined {
  try {
    const manifest = parseDocument(files[MANIFEST_PATH] ?? '').toJS() as { catalog_version?: unknown } | null;
    return typeof manifest?.catalog_version === 'string' ? manifest.catalog_version : undefined;
  } catch {
    // Such as an alias without its anchor, which is reported when the file is compiled.
    return undefined;
  }
}

/** The catalog as the files are locked to it, or all of it when they name no version that it knows. */
export function catalogOfFiles(files: BalancingFileMap, catalog: GameCatalog = getCatalog()): GameCatalog {
  const version = writtenCatalogVersion(normalizeFileMap(files));
  return (version !== undefined && lockCatalog(catalog, version)) || catalog;
}

/**
 * Locks the workspace to another catalog version. The pool keeps its selection: content that the new
 * catalog adds stays out of the pool until it is included.
 */
export function mutateCatalogVersion(
  files: BalancingFileMap,
  version: string,
  catalog: GameCatalog = getCatalog(),
): BalancingFileMap {
  const known = catalog.versions && catalog.versions.length > 0 ? catalog.versions : [catalog.version];
  if (!known.includes(version)) {
    throw new MutationError(
      'invalid_argument',
      `Catalog version "${version}" is not available (known: ${known.join(', ')}).`,
    );
  }
  const normalized = normalizeFileMap(files);
  const previous = writtenCatalogVersion(normalized);
  const pool = parseDocument(normalized[POOL_PATH] ?? '').toJS() as { selected_from_catalog?: unknown } | null;
  let next = normalized;
  if (previous && previous !== version && pool?.selected_from_catalog === undefined) {
    next = editFile(next, POOL_PATH, '', (editor) =>
      editor.set(editor.root, 'selected_from_catalog', previous, { first: true }),
    );
  }
  return editFile(next, MANIFEST_PATH, '', (editor) => editor.set(editor.root, 'catalog_version', version));
}

export interface ChangelogMutation {
  /** `upsert` creates the entry or changes the fields given; `delete` removes its file. */
  action: 'upsert' | 'delete';
  /** Such as `v1.2.0`. */
  version: string;
  /** A supported game locale. Without it, the file without a language suffix, which counts as English. */
  locale?: string;
  /** YYYY-MM-DD. `null` removes it; omitted fields stay as they are. */
  date?: string | null;
  title?: LocalizedText | null;
  /** The whole text in Markdown. Required for a new entry. */
  body?: string;
}

/** The versions that can be published: part of file names, URLs and storage keys. */
const CHANGELOG_VERSION = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

/** The version a changelog file is about: what its frontmatter says, or else its name. */
function changelogVersion(path: string, text: string): string {
  const fallback = parseChangelogPath(path).version;
  const parts = splitFrontmatter(text);
  if (!parts) return fallback;
  try {
    const written = (parseDocument(parts.yaml).toJS() as { version?: unknown } | null)?.version;
    return changelogFrontmatterSchema.shape.version.safeParse(written).data ?? fallback;
  } catch {
    return fallback;
  }
}

/** The file with one language of a version, wherever it is. */
function findChangelog(files: BalancingFileMap, version: string, locale: string | undefined): string | undefined {
  const written = Object.keys(files)
    .filter((path) => classifyPath(path).kind === 'changelog' && changelogVersion(path, files[path]!) === version)
    .map((path) => ({ path, locale: parseChangelogPath(path).locale }));
  const exact = written.filter((file) => file.locale === locale).map(({ path }) => path);
  if (exact.length > 0) return exact.find((path) => path === changelogPath(version, locale)) ?? exact[0];
  // A file without a suffix and one for English hold the same language; having both is an error.
  if (locale === undefined) return written.find((file) => file.locale === 'en')?.path;
  const unsuffixed = locale === 'en' ? written.find((file) => file.locale === undefined) : undefined;
  if (unsuffixed) {
    throw new MutationError('invalid_argument', `${unsuffixed.path} already holds this version without naming a language, which counts as English. Leave out the locale to edit that file.`);
  }
  return undefined;
}

/**
 * Creates, changes or deletes one language of a changelog entry, `changelog/<version>[.<locale>].md`.
 * An entry is found by the version in its frontmatter, also when its file is named otherwise. What
 * the edit does not name stays as it is, including other frontmatter keys and comments.
 */
export function mutateChangelog(
  files: BalancingFileMap,
  { action, version, locale, date, title, body }: ChangelogMutation,
): BalancingFileMap {
  if (locale !== undefined && !(SUPPORTED_GAME_LOCALES as readonly string[]).includes(locale)) {
    throw new MutationError('invalid_argument', `${JSON.stringify(locale)} is not a changelog language; use one of ${SUPPORTED_GAME_LOCALES.join(', ')}.`);
  }
  const normalized = normalizeFileMap(files);
  const existing = findChangelog(normalized, version, locale);
  if (action === 'delete') {
    if (existing === undefined) {
      throw new MutationError('invalid_argument', `The changelog has no ${locale ? `"${locale}" text` : 'entry in English or without a language'} for version ${JSON.stringify(version)}.`);
    }
    const { [existing]: _, ...rest } = normalized;
    return rest;
  }

  const checked = changelogFrontmatterSchema.safeParse({ version, date: date ?? undefined, title: title ?? undefined });
  if (!checked.success) {
    const { path, message } = checked.error.issues[0]!;
    throw new MutationError('invalid_argument', `${path.join('.')}: ${message}`);
  }
  if (body !== undefined && body.trim() === '') {
    throw new MutationError('invalid_argument', 'The text of a changelog entry cannot be empty; delete the entry instead.');
  }
  if (body !== undefined && body.length > TEXT_LIMITS.changelogBody) {
    throw new MutationError('invalid_argument', `The text of a changelog entry can have at most ${TEXT_LIMITS.changelogBody} characters.`);
  }

  const path = existing ?? changelogPath(version, locale);
  if (existing === undefined) {
    const named = parseChangelogPath(path);
    if (!CHANGELOG_VERSION.test(version) || named.version !== version || named.locale !== locale) {
      throw new MutationError('invalid_argument', `${JSON.stringify(version)} cannot be a version; use up to 64 letters, digits, ".", "_", "+" or "-", such as "v1.2.0", and pass the language as locale.`);
    }
    if (Object.hasOwn(normalized, path)) {
      throw new MutationError('invalid_argument', `${path} exists, but its frontmatter names another version. Correct that first.`);
    }
    if (body === undefined) {
      throw new MutationError('invalid_argument', `The changelog has no such entry for version ${JSON.stringify(version)} yet; pass its text as body to create it.`);
    }
  }

  const original = existing === undefined ? '' : normalized[existing]!;
  const eol = original.includes('\r\n') ? '\r\n' : '\n';
  const withEol = (text: string) => text.replaceAll('\r\n', '\n').replaceAll('\n', eol);
  const parts = splitFrontmatter(original);
  const currentBody = parts?.body ?? original;
  const newBody = body === undefined ? currentBody.trim() : withEol(body.trim());
  const keepsBody = newBody === currentBody.trim();

  // A file without frontmatter gets one only when it needs it.
  if (existing !== undefined && !parts && date == null && title == null && !newBody.startsWith('---')) {
    return keepsBody ? normalized : { ...normalized, [path]: `${newBody}${eol}` };
  }
  const { [path]: yaml = '' } = editFile({ [path]: parts?.yaml ?? '' }, path, '', (editor) => {
    if (!parts) editor.set(editor.root, 'version', version);
    editor.set(editor.root, 'date', date);
    editor.setText(editor.root, 'title', title);
  });
  if (parts && keepsBody && yaml === parts.yaml) return normalized;
  const open = parts?.open ?? `---${eol}`;
  const text = parts && keepsBody
    ? `${open}${withEol(yaml)}${parts.close}${parts.body}`
    : `${open}${withEol(yaml)}---${eol}${eol}${newBody}${eol}`;
  return { ...normalized, [path]: text };
}

export interface EntityRuleMutation {
  scope: MutationScope;
  category: RuleCategory;
  /**
   * `ban`: this scope prohibits the entries (added to a blacklist, or dropped from a whitelist).
   * `unban`: this scope no longer prohibits them. Bans of other scopes stay in force.
   */
  action: 'ban' | 'unban';
  slugs: string[];
}

/**
 * Edits one scope's list for a category. A new block starts as a blacklist. Removing a blacklist
 * entry also removes the exceptions recorded on it. Power add-on rules need a group or killer scope.
 */
export function mutateEntityRule(
  files: BalancingFileMap,
  { scope, category, action, slugs: given }: EntityRuleMutation,
  catalog: GameCatalog = getCatalog(),
): BalancingFileMap {
  requireRuleScope(scope, category);
  const slugs = given.map(canonicalFor(catalog, category));
  const isWhitelist = (block: YAMLMap) => block.get('whitelist') != null;
  const check = (unlisted: readonly string[]) =>
    requireEntities(catalog, category, unlisted, scope.kind === 'killer' ? scope.killerSlug : undefined);
  return editScope(files, scope, catalog, (editor) => {
    editor.perks = isPerkCategory(category) ? catalog : undefined;
    const block = editor.mapAt(rulePath(editor, scope, category), action === 'ban');
    if (!block) return check(slugs);
    const key = isWhitelist(block) ? 'whitelist' : 'blacklist';
    const rarities = key === 'whitelist' ? allowancesIn(editor, block) : [];
    const byRarity = (slug: string) => admittingRarity(catalog, category, slug, rarities) >= 0;
    if ((action === 'ban') === (key === 'blacklist')) {
      check(slugs);
      editor.addValues(block, key, slugs.filter((slug) => !byRarity(slug)));
      return;
    }
    const kept = key === 'whitelist' ? slugs.find(byRarity) : undefined;
    if (kept !== undefined) {
      const { rarity, itemType } = rarities[admittingRarity(catalog, category, kept, rarities)]!;
      throw new MutationError(
        'invalid_argument',
        `The ${RULE_PATHS[category].join('.')} whitelist of this scope allows "${kept}" by its rarity (${rarity}${itemType ? ` for ${itemType}` : ''}). Replace the list without that rarity to ban it.`,
      );
    }
    removeListed(editor, block, key, slugs, check);
  });
}

const allowanceKey = ({ rarity, itemType }: RarityAllowance): string => (itemType === undefined ? rarity : `${rarity}|${itemType}`);

/** The rarities a block's whitelist lets through, as written. */
const allowancesIn = (editor: YamlEditor, block: YAMLMap): RarityAllowance[] =>
  editor.seqIn(block, 'whitelist').flatMap((item) => {
    if (!isMap(item) || item.get('rarity') == null) return [];
    const itemType = item.get('item_type');
    return [{ rarity: item.get('rarity') as Rarity, ...(itemType != null && { itemType: itemType as ItemType }) }];
  });

function requireAllowances(category: RuleCategory, list: RuleListKind | null, rarities: readonly RarityAllowance[]): void {
  if (rarities.length === 0) return;
  if (list !== 'whitelist' || !(RARITY_CATEGORIES as readonly RuleCategory[]).includes(category)) {
    throw new MutationError('invalid_argument', 'Only a whitelist of add-ons can let rarities through. Ban rarities with ban_rarities.');
  }
  if (category !== 'survivor_item_addons' && rarities.some(({ itemType }) => itemType !== undefined)) {
    throw new MutationError('invalid_argument', 'An item type applies to item add-ons only.');
  }
}

export interface RarityBanMutation {
  scope: MutationScope;
  category: RarityCategory;
  action: 'ban' | 'unban';
  rarities: readonly Rarity[];
}

/**
 * Bans every add-on of some rarities in one scope, or lifts those bans together with the exceptions
 * recorded on them. Other rarities stay as they are.
 */
export function mutateRarityBan(
  files: BalancingFileMap,
  { scope, category, action, rarities }: RarityBanMutation,
  catalog: GameCatalog = getCatalog(),
): BalancingFileMap {
  requireRuleScope(scope, category);
  return editScope(files, scope, catalog, (editor) => {
    const block = editor.mapAt(rulePath(editor, scope, category), action === 'ban');
    if (!block) return;
    const current = editor.seqIn(block, 'ban_rarities').map((item) => entryKey(item));
    const next = action === 'ban' ? [...new Set([...current, ...rarities])] : current.filter((rarity) => !(rarities as readonly string[]).includes(rarity));
    if (next.length !== current.length) editor.syncList(block, 'ban_rarities', next, undefined, { flow: true });
  });
}

export interface RuleListMutation {
  scope: MutationScope;
  category: RuleCategory;
  /** The list this scope uses; `null` removes it (rarity bans stay). */
  list: RuleListKind | null;
  /** The complete list. Ignored when `list` is `null`. */
  slugs?: string[];
  /**
   * For a whitelist of add-ons: every rarity it lets through. Without it, a list that stays a whitelist
   * keeps the ones it has.
   */
  rarities?: readonly RarityAllowance[];
  /**
   * The list the caller means to replace. When the file holds another one by now, the edit is refused,
   * so that entries somebody else added meanwhile are not dropped unseen.
   */
  replaces?: { list: RuleListKind | null; slugs: readonly string[]; rarities?: readonly RarityAllowance[] };
}

/**
 * Replaces a scope's list, switching between blacklist and whitelist if needed. Exceptions carry over
 * to the new list wherever the entity they permit is still prohibited by it.
 */
export function mutateRuleList(
  files: BalancingFileMap,
  { scope, category, list, slugs: given = [], rarities: givenRarities, replaces }: RuleListMutation,
  catalog: GameCatalog = getCatalog(),
): BalancingFileMap {
  requireRuleScope(scope, category);
  requireAllowances(category, list, givenRarities ?? []);
  const canonical = canonicalFor(catalog, category);
  const slugs = given.map(canonical);
  return editScope(files, scope, catalog, (editor) => {
    editor.perks = isPerkCategory(category) ? catalog : undefined;
    const block = editor.mapAt(rulePath(editor, scope, category), list !== null);
    if (!block) return;
    const current = block.get('whitelist') != null ? 'whitelist' : block.get('blacklist') != null ? 'blacklist' : undefined;
    const present = current === 'whitelist' ? allowancesIn(editor, block) : [];
    const rarities = list === 'whitelist' ? (givenRarities ?? present) : [];
    if (replaces) {
      const written = current ? editor.seqIn(block, current).map((item) => entryKey(item, editor.perks)) : [];
      const holds = (kind: RuleListKind | null, entries: readonly string[], allowances: readonly RarityAllowance[]) =>
        (current ?? null) === kind && (kind === null || comboKey(written) === comboKey([...entries, ...allowances.map(allowanceKey)]));
      if (holds(list, slugs, rarities)) return;
      if (!holds(replaces.list, replaces.slugs.map(canonical), replaces.rarities ?? [])) {
        throw new MutationError(
          'invalid_argument',
          `The list in ${RULE_PATHS[category].join('.')} of this scope is not the one this edit was made for; review the current list and change it again.`,
        );
      }
    }
    // Exceptions as (entity, target) pairs, so that they can move between list kinds.
    const carried: { slug: string; target: ExceptionTarget }[] = [];
    for (const item of editor.seq(block, 'blacklist', false)?.items ?? []) {
      if (!isMap(item)) continue;
      const slug = canonical(String(item.get('slug')));
      for (const exception of editor.seqIn(item, 'except')) carried.push({ slug, target: targetOf(exception) });
    }
    for (const exception of editor.seq(block, 'except', false)?.items ?? []) {
      if (isMap(exception)) carried.push({ slug: canonical(String(exception.get('slug'))), target: targetOf(exception) });
    }
    if (list === null) {
      editor.set(block, 'blacklist', null);
      editor.set(block, 'whitelist', null);
      editor.set(block, 'except', null);
      return;
    }
    const owner = scope.kind === 'killer' ? scope.killerSlug : undefined;
    if (current !== list) {
      requireEntities(catalog, category, slugs, owner);
      editor.set(block, current ?? 'blacklist', null);
      editor.set(block, 'except', null);
    }
    const wanted = new Set(rarities.map(allowanceKey));
    const keptRarities = present.map(allowanceKey).filter((key) => current === list && wanted.has(key));
    editor.syncList(block, list, [...slugs, ...keptRarities], (added) => requireEntities(catalog, category, added, owner));
    for (const allowance of rarities) {
      if (keptRarities.includes(allowanceKey(allowance))) continue;
      editor.addAllowance(block, allowance);
    }
    if (current === list) return;
    const listed = new Set(slugs);
    for (const { slug, target } of carried) {
      if (list === 'blacklist' && listed.has(slug)) {
        editor.addException(editor.entry(block, 'blacklist', slug, 'slug')!, { ...target });
      } else if (list === 'whitelist' && !listed.has(slug) && admittingRarity(catalog, category, slug, rarities) < 0) {
        editor.addValues(block, 'except', [{ slug, ...target }]);
      }
    }
  });
}

/** The restriction an exception is recorded on. */
export type RestrictionRef =
  /** A blacklist entry. */
  | { kind: 'blacklist'; slug: string }
  /** A whitelist; `slug` is the unlisted entity the exception permits. */
  | { kind: 'whitelist'; slug: string }
  /** A rarity ban; `slug` exempts one entity, alone or together with a target. */
  | { kind: 'rarity'; rarity: Rarity; slug?: string };

export interface RequirementMutation {
  scope: MutationScope;
  category: RuleCategory;
  /**
   * `set`: adds the requirement or updates its `count`.
   * `remove`: withdraws the requirement from this scope.
   * `add_exception` / `remove_exception`: records or withdraws an exception on it for `target`.
   */
  action: 'set' | 'remove' | 'add_exception' | 'remove_exception';
  /** One required entity (`slug`), or two or more candidate entities (`any_of`). Order does not matter. */
  slugs: readonly string[];
  /** Minimum required survivors (1-4) or killer slots (1-4); defaults to 1 for `set`. */
  count?: number;
  target?: ExceptionTarget;
}

/**
 * Adds, updates or removes an equipment requirement in one scope, or records/withdraws an exception
 * on it for one killer or group. Power add-on requirements need a group or killer scope.
 */
export function mutateRequirement(
  files: BalancingFileMap,
  { scope, category, action, slugs: given, count: givenCount, target }: RequirementMutation,
  catalog: GameCatalog = getCatalog(),
): BalancingFileMap {
  requireRuleScope(scope, category);
  const canonical = canonicalFor(catalog, category);
  const unique = [...new Set(given.map(canonical))];
  if (unique.length === 0) {
    throw new MutationError('invalid_argument', 'Name at least one required entity.');
  }
  const owner = scope.kind === 'killer' ? scope.killerSlug : undefined;
  const count = givenCount ?? 1;
  if (action === 'set') {
    if (!Number.isInteger(count) || count < 1 || count > 4) {
      throw new MutationError('invalid_argument', 'Required count must be an integer between 1 and 4.');
    }
    if (category.startsWith('killer_')) {
      const slotLimit = category === 'killer_offerings' ? 1 : category === 'killer_power_addons' ? 2 : 4;
      const maxAllowed = Math.min(slotLimit, unique.length);
      if (count > maxAllowed) {
        throw new MutationError(
          'invalid_argument',
          unique.length === 1
            ? `A Killer cannot equip "${unique[0]}" more than once; count must be 1.`
            : `Required count (${count}) exceeds the Killer limit (${maxAllowed}) for these candidates.`,
        );
      }
    }
    requireEntities(catalog, category, unique, owner);
  }
  if (action === 'add_exception') requireTarget(files, scope, target, false, catalog);

  return editScope(files, scope, catalog, (editor) => {
    editor.perks = isPerkCategory(category) ? catalog : undefined;
    const creates = action === 'set';
    const block = editor.mapAt(rulePath(editor, scope, category), creates);
    const seq = block && editor.seq(block, 'require', creates);
    const wanted = comboKey(unique);
    const matches = (item: unknown): boolean => entryKey(item, editor.perks) === wanted;

    if (action === 'remove') {
      const index = seq?.items.findIndex(matches) ?? -1;
      if (index < 0) {
        requireEntities(catalog, category, unique, owner);
        return;
      }
      for (let i = seq!.items.length - 1; i >= 0; i--) {
        if (matches(seq!.items[i])) editor.removeAt(seq!, i);
      }
      if (seq!.items.length === 0) editor.set(block!, 'require', null);
      return;
    }

    if (action === 'set') {
      const index = seq!.items.findIndex(matches);
      if (index < 0) {
        if (unique.length === 1 && count === 1) {
          editor.append(seq!, unique[0]!);
        } else if (unique.length === 1) {
          editor.append(seq!, { slug: unique[0]!, count });
        } else {
          const map = new YAMLMap(editor.doc.schema);
          const anyOf = editor.doc.createNode(unique) as YAMLSeq;
          anyOf.flow = true;
          map.add(editor.doc.createPair('any_of', anyOf));
          if (count > 1) map.add(editor.doc.createPair('count', editor.doc.createNode(count)));
          editor.append(seq!, map);
        }
        return;
      }
      if (editor.perks) plainPerkEntry(editor.perks, seq!, index);
      let entry = seq!.items[index];
      if (!isMap(entry)) {
        if (count === 1) return;
        const map = new YAMLMap(editor.doc.schema);
        map.add(editor.doc.createPair('slug', entry));
        map.add(editor.doc.createPair('count', editor.doc.createNode(count)));
        seq!.items[index] = map;
        return;
      }
      editor.set(entry, 'count', count === 1 ? null : count);
      if (unique.length === 1 && count === 1 && !entry.has('except')) {
        editor.shortenEntry(seq!, entry, ['slug']);
      }
      return;
    }

    const index = seq?.items.findIndex(matches) ?? -1;
    if (index < 0) {
      if (action === 'remove_exception') return;
      throw new MutationError(
        'invalid_argument',
        `There is no requirement for ${unique.join(' / ')} in ${RULE_PATHS[category].join('.')} of this scope.`,
      );
    }
    if (editor.perks) plainPerkEntry(editor.perks, seq!, index);
    const current = seq!.items[index];
    let entry: YAMLMap;
    if (isMap(current)) {
      entry = current;
    } else {
      entry = new YAMLMap(editor.doc.schema);
      entry.add(editor.doc.createPair('slug', current));
      seq!.items[index] = entry;
    }
    if (action === 'add_exception') {
      editor.addException(entry, { ...target });
    } else {
      editor.removeException(seq!, entry, { ...target }, 'slug');
    }
  });
}

export interface ExceptionMutation {
  scope: MutationScope;
  category: RuleCategory;
  restriction: RestrictionRef;
  /** One killer or one group. Required except for rarity exceptions that name an entity. */
  target?: ExceptionTarget;
  action: 'add' | 'remove';
}

/**
 * Records an exception on the restriction it changes, or withdraws it. A General restriction can
 * name a killer or a group, a Group restriction a killer of that group or another group it overlaps
 * with; killer files have no exceptions.
 */
export function mutateRuleException(
  files: BalancingFileMap,
  { scope, category, restriction, target, action }: ExceptionMutation,
  catalog: GameCatalog = getCatalog(),
): BalancingFileMap {
  requireRuleScope(scope, category);
  const owner = scope.kind === 'killer' ? scope.killerSlug : undefined;
  const slug = restriction.slug === undefined ? undefined : canonicalFor(catalog, category)(restriction.slug);
  if (action === 'add') {
    requireTarget(files, scope, target, restriction.kind === 'rarity' && slug !== undefined, catalog);
    if (slug !== undefined) requireEntities(catalog, category, [slug], owner);
  }
  return editScope(files, scope, catalog, (editor) => {
    editor.perks = isPerkCategory(category) ? catalog : undefined;
    const block = editor.mapAt(rulePath(editor, scope, category), false);
    const missing = (what: string) =>
      new MutationError('invalid_argument', `${what} in this scope; add the restriction before recording an exception.`);
    if (restriction.kind === 'whitelist') {
      if (!block || block.get('whitelist') == null) {
        if (action === 'remove') return;
        throw missing(`There is no ${RULE_PATHS[category].join('.')} whitelist`);
      }
      const exception = { slug, ...target };
      if (action === 'add') editor.addValues(block, 'except', [exception]);
      else editor.removeValues(block, 'except', [exception]);
      return;
    }
    const [key, value, keyName] =
      restriction.kind === 'blacklist'
        ? (['blacklist', slug!, 'slug'] as const)
        : (['ban_rarities', restriction.rarity, 'rarity'] as const);
    const entry = block && editor.entry(block, key, value, keyName);
    if (!entry) {
      if (action === 'remove') return;
      throw missing(`"${value}" is not listed in ${RULE_PATHS[category].join('.')}.${key}`);
    }
    const exception: Record<string, string | undefined> =
      restriction.kind === 'rarity' ? { slug, ...target } : { ...target };
    if (action === 'add') editor.addException(entry, exception);
    else editor.removeException(editor.seq(block!, key, false)!, entry, exception, keyName);
  });
}

function requireRuleScope(scope: MutationScope, category: RuleCategory): void {
  if (scope.kind === 'general' && category === 'killer_power_addons') {
    throw new MutationError(
      'invalid_argument',
      `Power add-on rules cannot be set in ${GENERAL_PATH}; use a group or killer scope instead.`,
    );
  }
}

function requireTarget(
  files: BalancingFileMap,
  scope: MutationScope,
  target: ExceptionTarget | undefined,
  optional: boolean,
  catalog: GameCatalog,
): void {
  const named = target && [target.killer, target.group].filter((value) => value !== undefined);
  if (!target || named!.length === 0) {
    if (optional) return;
    throw new MutationError('invalid_argument', 'Name the killer or group the exception is for.');
  }
  if (named!.length > 1) throw new MutationError('invalid_argument', 'Name either a killer or a group, not both.');
  if (scope.kind === 'killer') {
    throw new MutationError(
      'invalid_argument',
      'A killer file applies to one killer only; change its rule instead of recording an exception.',
    );
  }
  if (target.group !== undefined) {
    if (scope.kind === 'group' && scope.groupSlug === target.group) {
      throw new MutationError('invalid_argument', `The rule applies only to group "${target.group}"; remove it instead of exempting the whole group.`);
    }
    requireDeclaredGroup(target.group, groupsDeclaredIn(files));
    return;
  }
  requireEntities(catalog, 'killer', [target.killer!]);
}

const targetOf = (exception: unknown): ExceptionTarget => {
  if (!isMap(exception)) return {};
  const killer = exception.get('killer');
  const group = exception.get('group');
  return {
    ...(killer != null && { killer: String(killer) }),
    ...(group != null && { group: String(group) }),
  };
};

export interface ComboRuleMutation {
  scope: MutationScope;
  role: 'survivor' | 'killer';
  /** Survivors only: ban the combination across the whole team instead of per player. */
  teamWide?: boolean;
  /**
   * `add` / `remove` the combination ban; `add_exception` / `remove_exception` record or withdraw an
   * exception on it for `target`.
   */
  action: 'add' | 'remove' | 'add_exception' | 'remove_exception';
  /** Order does not matter. */
  combo: readonly [string, string, ...string[]];
  target?: ExceptionTarget;
}

export function mutateComboRule(
  files: BalancingFileMap,
  { scope, role, teamWide = false, action, combo: given, target }: ComboRuleMutation,
  catalog: GameCatalog = getCatalog(),
): BalancingFileMap {
  const combo = given.map((perk) => canonicalPerk(catalog, perk));
  if (teamWide && role === 'killer') {
    throw new MutationError('invalid_argument', 'Team-wide combo bans only apply to Survivors.');
  }
  if (new Set(combo).size < 2) {
    throw new MutationError('invalid_argument', 'A combo ban needs at least two different perks.');
  }
  if (action === 'add' && !teamWide && new Set(combo).size > MAX_BUILD_PERKS) {
    throw new MutationError(
      'invalid_argument',
      `A build holds at most ${MAX_BUILD_PERKS} perks, so a combination of ${new Set(combo).size} could never occur. Use a team-wide ban for survivors.`,
    );
  }
  if (action === 'add') requireEntities(catalog, `${role}_perks`, combo);
  if (action === 'add_exception') requireTarget(files, scope, target, false, catalog);
  const creates = action === 'add';

  return editScope(files, scope, catalog, (editor) => {
    editor.perks = catalog;
    const key = teamWide ? 'team_combo_perks_ban' : 'combo_perks_ban';
    const inKillerFile = role === 'killer' && scope.kind === 'killer';
    const shorthand = inKillerFile && !editor.hasKillerBlock();
    const parent = shorthand ? editor.root : editor.mapAt([role], creates);
    if (!parent) return;
    const combos = editor.seq(parent, shorthand ? `killer_${key}` : key, creates);
    if (!combos) return;

    const wanted = comboKey(combo);
    const matches = (item: unknown): boolean => entryKey(item, catalog) === wanted;
    if (action === 'remove') {
      for (let i = combos.items.length - 1; i >= 0; i--) {
        if (matches(combos.items[i])) editor.removeAt(combos, i);
      }
    } else if (action === 'add') {
      if (combos.items.some(matches)) return;
      const node = editor.doc.createNode([...new Set(combo)]) as YAMLSeq;
      node.flow = true;
      editor.append(combos, node);
    } else {
      const index = combos.items.findIndex(matches);
      if (index < 0) {
        if (action === 'remove_exception') return;
        throw new MutationError('invalid_argument', `There is no ban on ${combo.join(' + ')} in this scope.`);
      }
      let entry = combos.items[index];
      if (isSeq(entry)) {
        const map = new YAMLMap(editor.doc.schema);
        map.add(editor.doc.createPair('perks', entry));
        combos.items[index] = map;
        entry = map;
      }
      if (!isMap(entry)) return;
      if (action === 'add_exception') editor.addException(entry, { ...target });
      else editor.removeException(combos, entry, { ...target }, 'perks');
    }
  });
}

export interface PerkRepetitionExceptionMutation {
  slug: string;
  action: 'add' | 'remove';
  target: ExceptionTarget;
  /** Copies allowed for this target (0..4; omitted on `add` defaults to 4 = unrestricted). */
  limit?: number;
}

/** `null` removes a limit from this file, falling back to the inherited one. */
export interface TeamConstraintsPatch {
  maxSurvivors?: number | null;
  maxPerksPerSurvivor?: number | null;
  maxTotalPerks?: number | null;
  maxPerkRepetition?: number | null;
  perkRepetitionOverrides?: Record<string, number | null>;
  perkRepetitionExceptions?: readonly PerkRepetitionExceptionMutation[];
  itemTypeCaps?: Record<string, number | null>;
}

function checkIntRange(value: number | null | undefined, min: number, max: number, name: string): void {
  if (value === undefined || value === null) return;
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new MutationError('invalid_argument', `${name} must be an integer between ${min} and ${max}.`);
  }
}

export function mutateTeamConstraints(
  files: BalancingFileMap,
  { scope, patch }: { scope: MutationScope; patch: TeamConstraintsPatch },
  catalog: GameCatalog = getCatalog(),
): BalancingFileMap {
  checkIntRange(patch.maxSurvivors, 1, 4, 'maxSurvivors');
  checkIntRange(patch.maxPerksPerSurvivor, 0, 4, 'maxPerksPerSurvivor');
  checkIntRange(patch.maxTotalPerks, 0, 16, 'maxTotalPerks');
  checkIntRange(patch.maxPerkRepetition, 1, 4, 'maxPerkRepetition');
  const overrides = Object.entries(patch.perkRepetitionOverrides ?? {}).map(
    ([slug, limit]) => [canonicalPerk(catalog, slug), limit] as const,
  );
  if (new Set(overrides.map(([slug]) => slug)).size < overrides.length) {
    throw new MutationError('invalid_argument', 'Two of the per-perk limits name the same perk; keep only one.');
  }
  for (const [, limit] of overrides) checkIntRange(limit, 0, 4, 'perkRepetitionOverrides limit');
  for (const [, limit] of Object.entries(patch.itemTypeCaps ?? {})) checkIntRange(limit, 0, 4, 'itemTypeCaps limit');
  requireEntities(
    catalog,
    'survivor_perks',
    overrides.filter(([, limit]) => limit !== null).map(([slug]) => slug),
  );
  const exceptions = (patch.perkRepetitionExceptions ?? []).map((item) => ({
    ...item,
    slug: canonicalPerk(catalog, item.slug),
  }));
  for (const item of exceptions) {
    if (item.action === 'add') {
      requireEntities(catalog, 'survivor_perks', [item.slug]);
      requireTarget(files, scope, item.target, false, catalog);
      checkIntRange(item.limit, 0, 4, 'perkRepetitionExceptions limit');
    }
  }
  const groups = {
    perk_repetition_overrides: patch.perkRepetitionOverrides && Object.fromEntries(overrides),
    item_type_caps: patch.itemTypeCaps,
  };
  const limits = [
    patch.maxSurvivors,
    patch.maxPerksPerSurvivor,
    patch.maxTotalPerks,
    patch.maxPerkRepetition,
    ...Object.values(groups).flatMap((group) => Object.values(group ?? {})),
  ];
  const adds =
    limits.some((limit) => limit !== null && limit !== undefined) ||
    exceptions.some((item) => item.action === 'add');

  return editScope(files, scope, catalog, (editor) => {
    const constraints = editor.map(editor.root, 'team_constraints', adds);
    if (!constraints) return;
    editor.set(constraints, 'max_survivors', patch.maxSurvivors);
    editor.set(constraints, 'max_perks_per_survivor', patch.maxPerksPerSurvivor);
    editor.set(constraints, 'max_total_perks', patch.maxTotalPerks);
    editor.set(constraints, 'max_perk_repetition', patch.maxPerkRepetition, { first: patch.maxSurvivors === undefined && patch.maxPerksPerSurvivor === undefined && patch.maxTotalPerks === undefined });

    // Apply base perkRepetitionOverrides & itemTypeCaps
    for (const [key, values] of Object.entries(groups)) {
      const entries = Object.entries(values ?? {});
      const createsGroup =
        entries.some(([, limit]) => limit !== null) ||
        (key === 'perk_repetition_overrides' && exceptions.some((e) => e.action === 'add'));
      const group = editor.map(constraints, key, createsGroup);
      if (!group) continue;
      for (const [name, limit] of entries) {
        const written =
          key === 'perk_repetition_overrides'
            ? group.items.map((pair) => String(valueOf(pair.key))).find((other) => canonicalPerk(catalog, other) === name)
            : undefined;
        const prop = written ?? name;
        const existing = group.get(prop, true);
        if (key === 'perk_repetition_overrides' && isMap(existing)) {
          editor.set(existing, 'limit', limit, { first: true });
          if (!existing.has('except')) {
            editor.set(group, prop, limit);
          }
        } else {
          editor.set(group, prop, limit);
        }
      }
    }

    // Apply targeted perkRepetitionExceptions
    if (exceptions.length > 0) {
      const group = editor.map(
        constraints,
        'perk_repetition_overrides',
        exceptions.some((e) => e.action === 'add'),
      );
      if (group) {
        for (const item of exceptions) {
          const written =
            group.items
              .map((pair) => String(valueOf(pair.key)))
              .find((other) => canonicalPerk(catalog, other) === item.slug) ?? item.slug;
          const existing = group.get(written, true);
          const wantedTarget = exceptionKey({ ...item.target });
          if (item.action === 'add') {
            let holder: YAMLMap;
            if (isMap(existing)) {
              holder = existing;
            } else {
              holder = new YAMLMap(editor.doc.schema);
              if (isScalar(existing) && typeof existing.value === 'number') {
                holder.add(editor.doc.createPair('limit', existing));
              }
              editor.putNode(group, written, holder);
            }
            const exceptSeq = editor.seq(holder, 'except', true)!;
            const foundIdx = exceptSeq.items.findIndex(
              (node) => isMap(node) && exceptionKey(targetOf(node) as Record<string, unknown>) === wantedTarget,
            );
            if (foundIdx >= 0) {
              const found = exceptSeq.items[foundIdx] as YAMLMap;
              editor.set(found, 'limit', item.limit ?? null);
            } else {
              editor.append(exceptSeq, {
                ...item.target,
                ...(item.limit !== undefined && { limit: item.limit }),
              });
            }
          } else if (isMap(existing)) {
            const exceptSeq = editor.seq(existing, 'except', false);
            if (exceptSeq) {
              for (let i = exceptSeq.items.length - 1; i >= 0; i--) {
                const node = exceptSeq.items[i];
                if (isMap(node) && exceptionKey(targetOf(node) as Record<string, unknown>) === wantedTarget) {
                  editor.removeAt(exceptSeq, i);
                }
              }
              if (exceptSeq.items.length === 0) editor.set(existing, 'except', null);
            }
            if (!existing.has('except')) {
              const baseLimit = existing.get('limit', true);
              if (isScalar(baseLimit) && typeof baseLimit.value === 'number') {
                editor.putNode(group, written, baseLimit);
              } else {
                editor.set(group, written, null);
              }
            }
          }
        }
        if (group.items.length === 0) editor.set(constraints, 'perk_repetition_overrides', null);
      }
    }
  });
}

export interface KillerConstraintsPatch {
  maxPerks?: number | null;
  maxPowerAddons?: number | null;
}

/**
 * Sets Killer slot limits (`max_perks` 0..4, `max_power_addons` 0..2) in `general.yaml`, a group file,
 * or a killer file. `null` removes the limit from that file.
 */
export function mutateKillerConstraints(
  files: BalancingFileMap,
  { scope, patch }: { scope: MutationScope; patch: KillerConstraintsPatch },
  catalog: GameCatalog = getCatalog(),
): BalancingFileMap {
  checkIntRange(patch.maxPerks, 0, 4, 'maxPerks');
  checkIntRange(patch.maxPowerAddons, 0, 2, 'maxPowerAddons');
  const adds = patch.maxPerks != null || patch.maxPowerAddons != null;
  return editScope(files, scope, catalog, (editor) => {
    if (scope.kind === 'killer') {
      const useBlockForPerks = editor.hasKillerBlock() && !editor.root.has('killer_max_perks');
      const useBlockForAddons = editor.hasKillerBlock() && !editor.root.has('max_power_addons');
      if (useBlockForPerks || useBlockForAddons) {
        const killerMap = editor.map(editor.root, 'killer', false)!;
        if (useBlockForPerks) editor.set(killerMap, 'max_perks', patch.maxPerks);
        else editor.set(editor.root, 'killer_max_perks', patch.maxPerks);
        if (useBlockForAddons) editor.set(killerMap, 'max_power_addons', patch.maxPowerAddons);
        else editor.set(editor.root, 'max_power_addons', patch.maxPowerAddons);
      } else {
        editor.set(editor.root, 'killer_max_perks', patch.maxPerks);
        editor.set(editor.root, 'max_power_addons', patch.maxPowerAddons);
      }
      return;
    }
    const killerMap = editor.map(editor.root, 'killer', adds);
    if (!killerMap) return;
    editor.set(killerMap, 'max_perks', patch.maxPerks, { first: true });
    editor.set(killerMap, 'max_power_addons', patch.maxPowerAddons);
    if (killerMap.items.length === 0) editor.set(editor.root, 'killer', null);
  });
}

/** `null` removes a setting. Omitted keys are left alone. */
export interface KillerSettingsPatch {
  disabled?: boolean | null;
  /** The complete list. A plain list names the only maps allowed, and an empty one allows every map. */
  maps?: string[] | MapListPatch | null;
  /** Guards `maps`. */
  replacesMaps?: ReplacedMapList;
  /**
   * Single maps to allow or withdraw, whichever kind of list the file uses: a withdrawn map is added to a
   * blacklist. Without a list yet, the first allowed one starts a whitelist. The last entry of a plain list
   * cannot be withdrawn, because an empty one allows every map; `maps: null` says that explicitly.
   */
  addMaps?: string[];
  removeMaps?: string[];
  notes?: LocalizedText | null;
  antiFacecampPermitted?: boolean | null;
  /** The complete list. {@link mutateRarityBan} changes single ones. */
  powerAddonBanRarities?: Rarity[] | null;
}

export function mutateKillerSettings(
  files: BalancingFileMap,
  killerSlug: string,
  patch: KillerSettingsPatch,
  catalog: GameCatalog = getCatalog(),
): BalancingFileMap {
  const scope: MutationScope = { kind: 'killer', killerSlug };
  return editScope(files, scope, catalog, (editor) => {
    const { root } = editor;
    editor.set(root, 'disabled', patch.disabled);
    editor.set(root, 'anti_facecamp_permitted', patch.antiFacecampPermitted);
    editor.setText(root, 'notes', patch.notes);
    const { maps } = patch;
    if (maps !== undefined) {
      // An empty plain list allows every map, unlike an empty whitelist.
      const next = isPlainList(maps) ? (maps.length > 0 ? { list: 'whitelist' as const, slugs: maps } : null) : maps && toMapList(maps);
      const current = killerMaps(editor);
      if (!holdsMapList(editor, current, next, patch.replacesMaps)) {
        if (next && (!isPlainList(maps) || isMap(root.get('maps', true)))) writeMapList(editor, catalog, current, next);
        else if (isPlainList(maps) && !isMap(root.get('maps', true))) {
          editor.syncList(root, 'maps', maps, (added) => requireEntities(catalog, 'map', added));
        } else editor.set(root, 'maps', null);
      }
    }
    if (patch.addMaps?.length) {
      const current = killerMaps(editor);
      if (current) editMapEntries(editor, catalog, current, patch.addMaps, 'allow');
      else if (isMap(root.get('maps', true))) writeMapList(editor, catalog, undefined, { list: 'whitelist', slugs: patch.addMaps });
      else {
        requireEntities(catalog, 'map', patch.addMaps);
        editor.addValues(root, 'maps', patch.addMaps);
      }
    }
    const listed = patch.removeMaps?.length ? killerMaps(editor) : undefined;
    if (listed) {
      editMapEntries(editor, catalog, listed, patch.removeMaps!, 'ban');
      if (listed.path.length === 1 && !killerMaps(editor)) {
        throw new MutationError(
          'invalid_argument',
          `The last allowed map of "${killerSlug}" cannot be removed, because an empty list allows every map. Allow another map first, or allow every map.`,
        );
      }
    }
    const { powerAddonBanRarities: rarities } = patch;
    if (rarities === undefined) return;
    const block = editor.mapAt(rulePath(editor, scope, 'killer_power_addons'), rarities !== null);
    if (rarities) editor.syncList(block!, 'ban_rarities', rarities, undefined, { flow: true });
    else if (block) editor.set(block, 'ban_rarities', null);
  });
}

// ---------------------------------------------------------------------------
// Reasons
// ---------------------------------------------------------------------------

/** A limit by its YAML path inside `team_constraints`, as `teamConstraints.provenance` of a compiled scope names it. */
export type TeamConstraintKey =
  | 'max_survivors'
  | 'max_perks_per_survivor'
  | 'max_total_perks'
  | 'max_perk_repetition'
  | `perk_repetition_overrides.${string}`
  | `item_type_caps.${ItemType}`;

export type KillerConstraintKey = 'killer.max_perks' | 'killer.max_power_addons';

const PERK_LIMIT = 'perk_repetition_overrides.';

/** Something in the files that can carry a reason: the YAML comment beside it. */
export type ReasonedEntry =
  /** An entry of a blacklist or whitelist. Only killer files and the pool have such a list of maps. */
  | { kind: 'entry'; category: RuledCategory; slug: string }
  /** An equipment requirement entry (`require`). */
  | { kind: 'require'; category: RuleCategory; slugs: readonly string[] }
  /** An entry of any other list of `pool.yaml`. */
  | { kind: 'pool'; list: Exclude<PoolList, 'disabledMaps'>; slug: string }
  | { kind: 'rarity'; category: RuleCategory; rarity: Rarity }
  | { kind: 'combo'; combo: ComboKind; perks: readonly string[] }
  /** The ban of the killer of a killer file as a whole. */
  | { kind: 'killer' }
  /** A limit of `team_constraints`. */
  | { kind: 'team_constraint'; key: TeamConstraintKey }
  /** A killer slot limit (`killer.max_perks` or `killer.max_power_addons`). */
  | { kind: 'killer_constraint'; key: KillerConstraintKey }
  /**
   * An exception recorded on a restriction. `category` is required except for a combination ban or
   * perk repetition exception, whose kind already names it. Exceptions are found by exactly what they name.
   */
  | { kind: 'exception'; category?: RuleCategory; restriction: ExceptionRestriction; target?: ExceptionTarget };

/** Any restriction that can carry exceptions. */
export type ExceptionRestriction =
  | RestrictionRef
  | { kind: 'require'; slugs: readonly string[] }
  | { kind: 'perk_repetition'; slug: string }
  | { kind: 'combo'; combo: ComboKind; perks: readonly string[] };

/** The file that holds the entry. */
export type ReasonScope = MutationScope | { kind: 'pool' };

/** Identifies an entry among those of all files. */
export function reasonKey(scope: ReasonScope, entry: ReasonedEntry): string {
  const file = scope.kind === 'group' ? `group:${scope.groupSlug}` : scope.kind === 'killer' ? `killer:${scope.killerSlug}` : scope.kind;
  switch (entry.kind) {
    case 'entry':
      return `${file}|${entry.category}|${entry.slug}`;
    case 'require':
      return `${file}|${entry.category}|require:${comboKey(entry.slugs)}`;
    case 'pool':
      return `${file}|${entry.list}|${entry.slug}`;
    case 'rarity':
      return `${file}|${entry.category}|rarity:${entry.rarity}`;
    case 'combo':
      return `${file}|${entry.combo}|${comboKey(entry.perks)}`;
    case 'killer':
      return `${file}|killer`;
    case 'team_constraint':
      return `${file}|team_constraints|${entry.key}`;
    case 'killer_constraint':
      return `${file}|${entry.key}`;
    case 'exception': {
      const { restriction, target } = entry;
      if (restriction.kind === 'combo') {
        return `${file}|${restriction.combo}|${comboKey(restriction.perks)}|except:${exceptionKey({ ...target })}`;
      }
      if (restriction.kind === 'perk_repetition') {
        return `${file}|team_constraints|perk_repetition_overrides.${restriction.slug}|except:${exceptionKey({ ...target })}`;
      }
      if (restriction.kind === 'require') {
        return `${file}|${entry.category}|require:${comboKey(restriction.slugs)}|except:${exceptionKey({ ...target })}`;
      }
      const { kind, slug } = restriction;
      // A blacklist entry names the entity itself; the other exceptions do.
      const on = kind === 'blacklist' ? `blacklist:${slug}` : kind === 'rarity' ? `rarity:${restriction.rarity}` : kind;
      return `${file}|${entry.category}|${on}|except:${exceptionKey({ ...(kind !== 'blacklist' && { slug }), ...target })}`;
    }
  }
}

/** The node of an entry, and for one written as a map the value that names it. */
interface EntryNode {
  entry: ReasonedEntry;
  node: Node;
  named?: Node;
}

/** The comment that the compiler takes for the reason. */
const reasonOf = ({ node, named }: EntryNode): string | undefined => commentOf(node) ?? commentOf(named);

/** Every entry of a file that can carry a reason, the first of repeated ones only. */
function entriesIn(editor: YamlEditor, scope: ReasonScope, catalog: GameCatalog): Map<string, EntryNode> {
  const found = new Map<string, EntryNode>();
  const add = (entry: EntryNode) => {
    const key = reasonKey(scope, entry.entry);
    if (!found.has(key)) found.set(key, entry);
  };
  /** Blocks that cannot be edited here have no reasons either. */
  const lenient = <T>(find: () => T): T | undefined => {
    try {
      return find();
    } catch (error) {
      if (error instanceof MutationError) return undefined;
      throw error;
    }
  };
  /** `perks`: the list may name perks in other ways than by slug. */
  const collect = (seq: YAMLSeq | undefined, keyName: string, entryOf: (item: Node) => ReasonedEntry, perks?: GameCatalog) => {
    for (const item of seq?.items ?? []) {
      if (!isNode(item) || isAlias(item)) continue;
      if (keyName === 'slug' && isMap(item) && item.has('rarity')) continue;
      // `- Hex: Ruin` is a map as well.
      const prefixed = perks && isMap(item) && writtenPerk(perks, item) !== undefined;
      const named = !isMap(item) ? undefined : prefixed ? item.items[0]!.value : item.get(keyName, true);
      add({ entry: entryOf(item), node: item, ...(isNode(named) && { named }) });
    }
  };
  const collectSlugs = (parent: YAMLMap, key: string, entryOf: (slug: string) => ReasonedEntry, perks?: GameCatalog) =>
    collect(lenient(() => editor.seq(parent, key, false)), 'slug', (item) => entryOf(entryKey(item, perks)), perks);
  /** `parent` holds an `except` list: an entry written as a map, or a block with a whitelist. */
  const collectExceptions = (parent: unknown, entryOf: (exception: { slug?: string; target: ExceptionTarget }) => ReasonedEntry, perks?: GameCatalog) => {
    if (!isMap(parent)) return;
    for (const item of lenient(() => editor.seq(parent, 'except', false))?.items ?? []) {
      if (!isMap(item)) continue;
      // The compiler reads the comment beside the target, or beside the entity of an exception without one.
      const named = ['killer', 'group', 'slug'].map((key) => item.get(key, true)).find((value) => isNode(value));
      const slug = item.get('slug') == null ? undefined : entryKey(item, perks);
      add({ entry: entryOf({ slug, target: targetOf(item) }), node: item, ...(isNode(named) && { named }) });
    }
  };
  const collectMaps = (maps: AuthoredMapList | undefined) => {
    const parent = maps && (maps.path.length === 1 ? editor.root : lenient(() => editor.map(editor.root, 'maps', false)));
    if (parent) collectSlugs(parent, String(maps.path.at(-1)), (slug) => ({ kind: 'entry', category: 'maps', slug }));
  };

  if (scope.kind === 'pool') {
    for (const [list, key, kind] of POOL_LISTS) {
      if (list !== 'disabledMaps') collectSlugs(editor.root, key, (slug) => ({ kind: 'pool', list, slug }), kind === 'perk' ? catalog : undefined);
    }
    collectMaps(lenient(() => poolMaps(editor)));
    return found;
  }
  for (const category of RULE_CATEGORIES) {
    const perks = isPerkCategory(category) ? catalog : undefined;
    const block = lenient(() => editor.mapAt(rulePath(editor, scope, category), false));
    if (!block) continue;
    // Rarities on a whitelist name no entry.
    for (const list of ['blacklist', 'whitelist']) collectSlugs(block, list, (slug) => ({ kind: 'entry', category, slug }), perks);
    collect(lenient(() => editor.seq(block, 'ban_rarities', false)), 'rarity', (item) => ({ kind: 'rarity', category, rarity: entryKey(item) as Rarity }));
    for (const item of lenient(() => editor.seq(block, 'blacklist', false))?.items ?? []) {
      collectExceptions(item, ({ target }) => ({ kind: 'exception', category, restriction: { kind: 'blacklist', slug: entryKey(item, perks) }, target }));
    }
    collectExceptions(block, ({ slug = '', target }) => ({ kind: 'exception', category, restriction: { kind: 'whitelist', slug }, target }), perks);
    for (const item of lenient(() => editor.seq(block, 'ban_rarities', false))?.items ?? []) {
      collectExceptions(item, ({ slug, target }) => ({ kind: 'exception', category, restriction: { kind: 'rarity', rarity: entryKey(item) as Rarity, slug }, target }));
    }
    const reqSeq = lenient(() => editor.seq(block, 'require', false));
    for (const item of reqSeq?.items ?? []) {
      if (!isNode(item) || isAlias(item)) continue;
      const slugs = requireSlugs(item, perks);
      const prefixed = perks && isMap(item) && writtenPerk(perks, item) !== undefined;
      const named = !isMap(item)
        ? undefined
        : prefixed
          ? item.items[0]!.value
          : (item.get('any_of', true) ?? item.get('slug', true));
      add({ entry: { kind: 'require', category, slugs }, node: item, ...(isNode(named) && { named }) });
      collectExceptions(item, ({ target }) => ({
        kind: 'exception',
        category,
        restriction: { kind: 'require', slugs },
        target,
      }));
    }
  }
  for (const combo of COMBO_KINDS) {
    const [side, key] = SHARED_COMBO_PATHS[combo] as [string, string];
    const shorthand = combo === 'killerCombos' && scope.kind === 'killer' && !editor.hasKillerBlock();
    const parent = shorthand ? editor.root : lenient(() => editor.mapAt([side], false));
    const seq = parent && lenient(() => editor.seq(parent, shorthand ? `killer_${key}` : key, false));
    collect(seq, 'perks', (item) => ({ kind: 'combo', combo, perks: comboPerks(item, catalog) }));
    for (const item of seq?.items ?? []) {
      if (!isMap(item)) continue;
      collectExceptions(item, ({ target }) => ({ kind: 'exception', restriction: { kind: 'combo', combo, perks: comboPerks(item, catalog) }, target }));
    }
  }
  const constraints = lenient(() => editor.map(editor.root, 'team_constraints', false));
  const collectLimits = (parent: YAMLMap | undefined, keyOf: (name: string) => string) => {
    for (const { key, value } of parent?.items ?? []) {
      if (!isScalar(value) || typeof value.value !== 'number') continue;
      add({ entry: { kind: 'team_constraint', key: keyOf(String(valueOf(key))) as TeamConstraintKey }, node: value });
    }
  };
  // Top-level numbers in team_constraints (`max_survivors`, `max_perks_per_survivor`, `max_total_perks`, `max_perk_repetition`).
  collectLimits(constraints, (name) => name);
  if (constraints) {
    const overridesMap = lenient(() => editor.map(constraints, 'perk_repetition_overrides', false));
    for (const { key, value } of overridesMap?.items ?? []) {
      const perkSlug = canonicalPerk(catalog, String(valueOf(key)));
      if (isScalar(value) && typeof value.value === 'number') {
        add({ entry: { kind: 'team_constraint', key: `${PERK_LIMIT}${perkSlug}` }, node: value });
      } else if (isMap(value)) {
        const limitNode = value.get('limit', true);
        if (isScalar(limitNode) && typeof limitNode.value === 'number') {
          add({ entry: { kind: 'team_constraint', key: `${PERK_LIMIT}${perkSlug}` }, node: limitNode });
        }
        collectExceptions(value, ({ target }) => ({
          kind: 'exception',
          restriction: { kind: 'perk_repetition', slug: perkSlug },
          target,
        }));
      }
    }
    collectLimits(lenient(() => editor.map(constraints, 'item_type_caps', false)), (type) => `item_type_caps.${type}`);
  }
  const killerMap = lenient(() => editor.map(editor.root, 'killer', false));
  const collectKillerLimit = (node: unknown, key: KillerConstraintKey) => {
    if (isScalar(node) && typeof node.value === 'number') {
      add({ entry: { kind: 'killer_constraint', key }, node });
    }
  };
  if (scope.kind === 'killer') {
    collectKillerLimit(editor.root.get('killer_max_perks', true) ?? killerMap?.get('max_perks', true), 'killer.max_perks');
    collectKillerLimit(editor.root.get('max_power_addons', true) ?? killerMap?.get('max_power_addons', true), 'killer.max_power_addons');
  } else if (killerMap) {
    collectKillerLimit(killerMap.get('max_perks', true), 'killer.max_perks');
    collectKillerLimit(killerMap.get('max_power_addons', true), 'killer.max_power_addons');
  }
  if (scope.kind === 'killer') {
    collectMaps(lenient(() => killerMaps(editor)));
    const disabled = editor.root.get('disabled', true);
    if (isScalar(disabled) && disabled.value === true) add({ entry: { kind: 'killer' }, node: disabled });
  }
  return found;
}

function requireSlugs(item: Node, perks?: GameCatalog): string[] {
  if (isMap(item)) {
    const anyOf = item.get('any_of', true);
    if (isSeq(anyOf)) return anyOf.items.map((node) => entryKey(node, perks));
  }
  return [entryKey(item, perks)];
}

function comboPerks(item: Node, catalog: GameCatalog): string[] {
  const perks = isMap(item) ? item.get('perks', true) : item;
  return isSeq(perks) ? perks.items.map((perk) => entryKey(perk, catalog)) : [];
}

function scopeOfPath(path: string): ReasonScope | undefined {
  const file = classifyPath(path);
  if (file.kind === 'general' || file.kind === 'pool') return { kind: file.kind };
  if (file.kind === 'group') return { kind: 'group', groupSlug: file.slug };
  return file.kind === 'killer' ? { kind: 'killer', killerSlug: file.slug } : undefined;
}

/** The reasons that the files give for their entries, by {@link reasonKey}. Files that cannot be read have none. */
export function entryReasons(files: BalancingFileMap, catalog: GameCatalog = getCatalog()): Map<string, string> {
  const reasons = new Map<string, string>();
  for (const [path, text] of Object.entries(normalizeFileMap(files))) {
    const scope = scopeOfPath(path);
    if (!scope || !text.includes('#')) continue;
    const doc = parseDocument(text);
    if (doc.errors.length > 0 || !isMap(doc.contents)) continue;
    for (const [key, entry] of entriesIn(new YamlEditor(doc as Document, path), scope, catalog)) {
      const reason = reasonOf(entry);
      if (reason !== undefined) reasons.set(key, reason);
    }
  }
  return reasons;
}

export interface ReasonMutation {
  scope: ReasonScope;
  entry: ReasonedEntry;
  /** One line of text; `null` removes the reason. */
  reason: string | null;
}

/** Writes the reason of an entry as the YAML comment beside it, or removes that comment. */
export function mutateReason(
  files: BalancingFileMap,
  { scope, entry, reason }: ReasonMutation,
  catalog: GameCatalog = getCatalog(),
): BalancingFileMap {
  // A comment ends with its line.
  const text = reason?.replace(/[\s\p{Cc}]+/gu, ' ').trim() || undefined;
  if (text && text.length > TEXT_LIMITS.reason) {
    throw new MutationError('invalid_argument', `A reason can have at most ${TEXT_LIMITS.reason} characters.`);
  }
  if (entry.kind === 'exception') requireExceptionEntry(entry);
  const key = reasonKey(scope, canonicalEntry(catalog, entry));
  const find = (editor: YamlEditor) => entriesIn(editor, scope, catalog).get(key);
  const read = (editor: YamlEditor) => {
    const found = find(editor);
    return found && reasonOf(found);
  };
  const edit = (editor: YamlEditor) => {
    const found = find(editor);
    if (!found) {
      if (!text) return;
      throw new MutationError('invalid_argument', `This entry is not written in ${editor.path}; add it before giving its reason.`);
    }
    if (reasonOf(found) !== text) writeReason(editor.root, found, text);
  };
  return scope.kind === 'pool' ? editFile(files, POOL_PATH, '', edit, read) : editScope(files, scope, catalog, edit, read);
}

function requireExceptionEntry({ category, restriction, target }: Extract<ReasonedEntry, { kind: 'exception' }>): void {
  if (restriction.kind !== 'combo' && restriction.kind !== 'perk_repetition' && !category) {
    throw new MutationError('invalid_argument', 'Name the category of the rule that the exception is recorded on.');
  }
  const named = [target?.killer, target?.group].filter((value) => value !== undefined).length;
  if (named > 1) throw new MutationError('invalid_argument', 'Name either a killer or a group, not both.');
  if (named === 0 && !(restriction.kind === 'rarity' && restriction.slug !== undefined)) {
    throw new MutationError('invalid_argument', 'Name the killer or group the exception is for.');
  }
}

/** The entry with its perks named by slug. */
function canonicalEntry(catalog: GameCatalog, entry: ReasonedEntry): ReasonedEntry {
  switch (entry.kind) {
    case 'combo':
      return { ...entry, perks: entry.perks.map((perk) => canonicalPerk(catalog, perk)) };
    case 'require':
      return { ...entry, slugs: entry.slugs.map(canonicalFor(catalog, entry.category)) };
    case 'entry':
      return entry.category === 'maps' ? entry : { ...entry, slug: canonicalFor(catalog, entry.category)(entry.slug) };
    case 'team_constraint':
      return entry.key.startsWith(PERK_LIMIT)
        ? { ...entry, key: `${PERK_LIMIT}${canonicalPerk(catalog, entry.key.slice(PERK_LIMIT.length))}` as TeamConstraintKey }
        : entry;
    case 'pool':
      return entry.list === 'disabledPerks' || entry.list === 'includePerks' ? { ...entry, slug: canonicalPerk(catalog, entry.slug) } : entry;
    case 'exception': {
      const { restriction, category } = entry;
      if (restriction.kind === 'combo') {
        return { ...entry, restriction: { ...restriction, perks: restriction.perks.map((perk) => canonicalPerk(catalog, perk)) } };
      }
      if (restriction.kind === 'perk_repetition') {
        return { ...entry, restriction: { ...restriction, slug: canonicalPerk(catalog, restriction.slug) } };
      }
      if (restriction.kind === 'require') {
        return !category
          ? entry
          : { ...entry, restriction: { ...restriction, slugs: restriction.slugs.map(canonicalFor(catalog, category)) } };
      }
      if (restriction.kind === 'rarity' || !category) return entry;
      return { ...entry, restriction: { ...restriction, slug: canonicalFor(catalog, category)(restriction.slug) } };
    }
    default:
      return entry;
  }
}

function writeReason(root: YAMLMap, { node, named }: EntryNode, text: string | undefined): void {
  // Beside `- slug: ...`, the comment belongs to the value; below it, it would end the whole entry.
  const holder = named && isMap(node) && !node.flow ? named : node;
  node.comment = undefined;
  if (named) named.comment = undefined;
  if (!text) return;
  holder.comment = ` ${text}`;
  if (isSeq(holder)) holder.flow = true;
  openAround(root, node);
}

/** A comment ends its line, so whatever holds `target` can no longer be written on one line. */
function openAround(parent: unknown, target: Node): boolean {
  if (parent === target) return true;
  const children: unknown[] = isMap(parent) ? parent.items.map(({ value }) => value) : isSeq(parent) ? parent.items : [];
  if (!children.some((child) => openAround(child, target))) return false;
  const holder = parent as YAMLMap | YAMLSeq;
  if (!holder.flow) return true;
  holder.flow = false;
  if (!holder.comment) return true;
  // Below the opened lines, the comment would belong to something else.
  const named = isMap(holder) ? ['slug', 'rarity', 'perks', 'any_of', 'limit'].map((key) => holder.get(key, true)).find((value) => isScalar(value) || isSeq(value)) : undefined;
  if (isNode(named)) named.comment = joinComments(named.comment, holder.comment);
  else holder.commentBefore = joinComments(holder.commentBefore, holder.comment);
  holder.comment = undefined;
  return true;
}

// ---------------------------------------------------------------------------
// Lists of maps
// ---------------------------------------------------------------------------

const isPlainList = (maps: KillerSettingsPatch['maps']): maps is string[] => Array.isArray(maps);

function toMapList({ whitelist, blacklist }: MapListPatch): MapList {
  if ((whitelist === undefined) === (blacklist === undefined)) {
    throw new MutationError('invalid_argument', 'Give the maps either a whitelist or a blacklist.');
  }
  return whitelist ? { list: 'whitelist', slugs: [...whitelist] } : { list: 'blacklist', slugs: [...blacklist!] };
}

/** `key:` with nothing after it means "not set"; anything else that is not a list is reported on editing. */
const slugsIn = (value: unknown): string[] | undefined => (Array.isArray(value) ? value.map(String) : undefined);

function mapsBlock(value: unknown): { whitelist?: string[]; blacklist?: string[] } {
  const { whitelist, blacklist } = (value ?? {}) as Record<string, unknown>;
  return { whitelist: slugsIn(whitelist), blacklist: slugsIn(blacklist) };
}

/** The list of maps a file holds at this point of the edit. */
function poolMaps(editor: YamlEditor): AuthoredMapList | undefined {
  const { maps, disabled_maps } = editor.doc.toJS() as Record<string, unknown>;
  return poolMapList({ maps: mapsBlock(maps), disabled_maps: slugsIn(disabled_maps) });
}
function killerMaps(editor: YamlEditor): AuthoredMapList | undefined {
  const { maps } = editor.doc.toJS() as Record<string, unknown>;
  return killerMapList(slugsIn(maps) ?? mapsBlock(maps));
}

/** Whether the file already says `next`. Throws when it holds neither that nor the list to replace. */
function holdsMapList(editor: YamlEditor, current: MapList | undefined, next: MapList | null, replaces: ReplacedMapList | undefined): boolean {
  if (!replaces) return false;
  const holds = ({ list, slugs }: ReplacedMapList) =>
    (current?.list ?? null) === list && (list === null || comboKey(current!.slugs) === comboKey(slugs));
  if (holds(next ?? { list: null, slugs: [] })) return true;
  if (holds(replaces)) return false;
  throw new MutationError(
    'invalid_argument',
    `The list of maps in ${editor.path} is not the one this edit was made for; review the current list and change it again.`,
  );
}

/**
 * Makes the list of maps exactly `next`. The same kind of list is changed where it is written, also as
 * `disabled_maps` or as the plain list of a killer file. Another kind replaces it inside `maps`.
 */
function writeMapList(editor: YamlEditor, catalog: GameCatalog, current: AuthoredMapList | undefined, { list, slugs }: MapList): void {
  const { root } = editor;
  const check = (added: string[]) => requireEntities(catalog, 'map', added);
  const [key] = current?.path ?? [];
  // An empty plain list would allow every map instead of none.
  if (current?.list === list && current.path.length === 1 && (list === 'blacklist' || slugs.length > 0)) {
    editor.syncList(root, String(key), slugs, check);
    return;
  }
  if (key === 'disabled_maps') editor.nestList('disabled_maps', 'maps', 'blacklist');
  else if (isSeq(root.get('maps', true))) editor.nestList('maps', 'maps', 'whitelist');
  const block = editor.map(root, 'maps', true)!;
  const other = list === 'whitelist' ? 'blacklist' : 'whitelist';
  if (block.get(other) != null) editor.replaceList(block, other, list);
  editor.syncList(block, list, slugs, check);
}

/** Lets single maps through or rules them out, in whichever kind of list the file uses. */
function editMapEntries(
  editor: YamlEditor,
  catalog: GameCatalog,
  { list, path }: AuthoredMapList,
  slugs: readonly string[],
  action: 'allow' | 'ban',
): void {
  if (slugs.length === 0) return;
  const parent = path.length === 1 ? editor.root : editor.map(editor.root, 'maps', false)!;
  const key = String(path.at(-1));
  if ((action === 'ban') === (list === 'blacklist')) {
    requireEntities(catalog, 'map', slugs);
    editor.addValues(parent, key, slugs);
  } else removeListed(editor, parent, key, slugs, (missing) => requireEntities(catalog, 'map', missing));
}

// ---------------------------------------------------------------------------
// Addressing
// ---------------------------------------------------------------------------

const isPerkCategory = (category: RuleCategory): boolean =>
  category === 'survivor_perks' || category === 'killer_perks';

/** How to read an entry given for a category: perks by any of their names, the rest by slug. */
const canonicalFor = (catalog: GameCatalog, category: RuleCategory) => (slug: string): string =>
  isPerkCategory(category) ? canonicalPerk(catalog, slug) : slug;

function requireEntities(
  catalog: GameCatalog,
  kind: EntityKind,
  slugs: readonly string[],
  killerSlug?: string,
): void {
  for (const slug of slugs) {
    const check = checkEntity(catalog, kind, slug, { killerSlug });
    if (check.ok) continue;
    if (check.problem === 'wrong_killer') {
      throw new MutationError('unknown_slug', `Power add-on "${slug}" does not belong to ${killerSlug}.`);
    }
    throw new MutationError(
      'unknown_slug',
      `"${slug}" is not a known ${entityLabel(kind)}.`,
      check.problem === 'unknown' ? check.suggestions : [],
    );
  }
}

/** Removes entries from a list. Those it does not hold go through `check`, so that a typo is not taken for an edit. */
function removeListed(
  editor: YamlEditor,
  parent: YAMLMap,
  key: string,
  slugs: readonly string[],
  check: (missing: string[]) => void,
): void {
  const listed = new Set((editor.seq(parent, key, false)?.items ?? []).map((item) => entryKey(item, editor.perks)));
  check(slugs.filter((slug) => !listed.has(slug)));
  editor.removeValues(parent, key, slugs);
}

function editScope(
  files: BalancingFileMap,
  scope: MutationScope,
  catalog: GameCatalog,
  edit: (editor: YamlEditor) => void,
  comment?: (editor: YamlEditor) => string | undefined,
): BalancingFileMap {
  if (scope.kind === 'general') return editFile(files, GENERAL_PATH, '', edit, comment);
  if (scope.kind === 'group') {
    const { groupSlug } = scope;
    const declared = groupsDeclaredIn(files);
    if (!SAFE_SLUG.test(groupSlug)) {
      throw new MutationError('invalid_slug', `${JSON.stringify(groupSlug)} is not a valid group slug.`, suggestGroups(groupSlug, declared));
    }
    // The file of an undeclared group is an error, so a typo would break the whole workspace.
    requireDeclaredGroup(groupSlug, declared);
    return editFile(files, groupPath(groupSlug), stringify({ group: groupSlug }), edit, comment);
  }
  const slug = scope.killerSlug;
  if (!SAFE_SLUG.test(slug)) {
    throw new MutationError('invalid_slug', `${JSON.stringify(slug)} is not a valid killer slug.`, suggestEntitySlugs(catalog, 'killer', slug));
  }
  requireEntities(catalog, 'killer', [slug]);
  return editFile(files, killerPath(slug), `killer: ${slug}\n`, edit, comment);
}

const RULE_PATHS: Record<RuleCategory, [string, string]> = {
  survivor_perks: ['survivor', 'perks'],
  survivor_items: ['survivor', 'items'],
  survivor_item_addons: ['survivor', 'item_addons'],
  survivor_offerings: ['survivor', 'offerings'],
  killer_perks: ['killer', 'perks'],
  killer_power_addons: ['killer', 'power_addons'],
  killer_offerings: ['killer', 'offerings'],
};

const KILLER_FILE_SHORTHANDS: Partial<Record<RuleCategory, string>> = {
  killer_perks: 'killer_perks',
  killer_power_addons: 'power_addons',
  killer_offerings: 'killer_offerings',
};

function rulePath(editor: YamlEditor, scope: MutationScope, category: RuleCategory): string[] {
  const path = RULE_PATHS[category];
  const shorthand = KILLER_FILE_SHORTHANDS[category];
  if (scope.kind !== 'killer' || !shorthand) return path;
  // `killer:` is usually the slug itself; only a `killer:` block can hold nested rules.
  const useBlock = editor.hasKillerBlock() && !editor.root.has(shorthand);
  return useBlock ? path : [shorthand];
}

// ---------------------------------------------------------------------------
// YAML editing
// ---------------------------------------------------------------------------

function editFile(
  files: BalancingFileMap,
  path: string,
  initialText: string,
  edit: (editor: YamlEditor) => void,
  /** Reads the comment that the edit is about. Other edits only change data. */
  comment: (editor: YamlEditor) => string | undefined = () => undefined,
): BalancingFileMap {
  const normalized = normalizeFileMap(files);
  const original = normalized[path] ?? initialText;
  const doc = parseDocument(original);
  if (doc.errors.length > 0) {
    throw new MutationError('invalid_yaml', `Fix ${path} first: ${doc.errors[0]!.message}`);
  }
  if (doc.contents === null || (isScalar(doc.contents) && doc.contents.value === null)) {
    (doc as Document).contents = new YAMLMap(doc.schema);
  }
  if (!isMap(doc.contents)) {
    throw new MutationError('invalid_yaml', `Expected ${path} to contain a YAML mapping.`);
  }
  const editor = new YamlEditor(doc as Document, path);
  const state = () => JSON.stringify([doc.toJS(), comment(editor)]);
  const before = state();
  edit(editor);
  if (state() === before) return normalized;
  const written = comment(editor);
  const keepsComment = (text: string) => comment(new YamlEditor(parseDocument(text) as unknown as Document, path)) === written;
  const text = renderPreservingFormat(original, doc as Document, keepsComment);
  if (!keepsComment(text)) {
    throw new MutationError('invalid_yaml', `The comment cannot be written into ${path} the way the file is laid out; edit it by hand.`);
  }
  return { ...normalized, [path]: text };
}

const valueOf = (node: unknown): unknown => (isScalar(node) ? node.value : node);

type ListValue = string | Record<string, string | undefined>;

/**
 * Identity of a list entry: its slug or rarity, or the perks of a combination. With `perks`, the
 * entry names perks, however they are written.
 */
function entryKey(node: unknown, perks?: GameCatalog): string {
  const name = perks && writtenPerk(perks, node);
  if (name !== undefined) return canonicalPerk(perks!, name);
  if (isScalar(node)) return String(node.value);
  if (isSeq(node)) return comboKey(node.items.map((perk) => (perks ? entryKey(perk, perks) : String(valueOf(perk)))));
  if (isMap(node)) {
    const combo = node.get('perks', true);
    if (isSeq(combo)) return entryKey(combo, perks);
    const anyOf = node.get('any_of', true);
    if (isSeq(anyOf)) return entryKey(anyOf, perks);
    const slug = node.get('slug');
    if (slug != null) return perks ? canonicalPerk(perks, String(slug)) : String(slug);
    const itemType = node.get('item_type');
    return `${String(node.get('rarity') ?? '')}${itemType == null ? '' : `|${String(itemType)}`}`;
  }
  return String(node);
}

/** Identity of an exception: the entity and target it names. */
const exceptionKey = (value: Record<string, unknown>): string =>
  ['slug', 'killer', 'group'].map((key) => (value[key] == null ? '' : String(value[key]))).join('|');

function valueKey(value: unknown, perks?: GameCatalog): string {
  if (typeof value === 'string') return value;
  if (isMap(value)) {
    const exception = value.toJSON() as Record<string, unknown>;
    if (perks && exception.slug != null) exception.slug = canonicalPerk(perks, String(exception.slug));
    return exceptionKey(exception);
  }
  if (isScalar(value)) return String(value.value);
  return exceptionKey(value as Record<string, unknown>);
}

const isException = (value: ListValue): value is Record<string, string | undefined> =>
  typeof value === 'object';

class YamlEditor {
  /** Set while the edited lists hold perks, which then match by any of their names. */
  perks: GameCatalog | undefined;

  constructor(
    readonly doc: Document,
    readonly path: string,
  ) {}

  get root(): YAMLMap {
    return this.doc.contents as YAMLMap;
  }

  /** Whether a killer file uses `killer: { slug, perks, ... }` rather than `killer: <slug>`. */
  hasKillerBlock(): boolean {
    return isMap(this.root.get('killer', true));
  }

  mapAt(path: readonly string[], create: boolean): YAMLMap | undefined {
    let node: YAMLMap | undefined = this.root;
    for (const key of path) node = node && this.map(node, key, create);
    return node;
  }

  map(parent: YAMLMap, key: string, create: boolean): YAMLMap | undefined {
    const node = this.#child(parent, key, create, () => new YAMLMap(this.doc.schema));
    if (node && !isMap(node)) throw this.#unexpected(key, 'a mapping');
    return node;
  }

  seq(parent: YAMLMap, key: string, create: boolean): YAMLSeq | undefined {
    const node = this.#child(parent, key, create, () => new YAMLSeq(this.doc.schema));
    if (node && !isSeq(node)) throw this.#unexpected(key, 'a list');
    return node;
  }

  /** Turns the top-level list `key` into `target: { [inner]: ... }` in the same place, comments included. */
  nestList(key: string, target: string, inner: string): void {
    const seq = this.seq(this.root, key, false);
    if (!seq) return;
    if (target !== key) this.#deleteKey(this.root, target);
    const block = new YAMLMap(this.doc.schema);
    block.add(this.doc.createPair(inner, seq));
    this.#put(this.root, key, block, false);
    this.#renameKey(this.root, key, target);
  }

  /**
   * Empties the list `from` and calls it `to`. Entries go with their own comments, which were about the
   * other kind of list; comment blocks above them stay.
   */
  replaceList(parent: YAMLMap, from: string, to: string): void {
    const seq = this.seq(parent, from, false);
    if (!seq) return;
    while (seq.items.length > 0) this.removeAt(seq, 0);
    if (parent.get(to) != null) {
      this.#deleteKey(parent, from);
      return;
    }
    if (parent.has(to)) this.#deleteKey(parent, to);
    this.#renameKey(parent, from, to);
  }

  #renameKey(parent: YAMLMap, from: string, to: string): void {
    const pair = parent.items.find((item) => valueOf(item.key) === from);
    if (!pair) return;
    if (isScalar(pair.key)) pair.key.value = to;
    else pair.key = this.doc.createNode(to);
  }

  /** `undefined` leaves the key alone; `null` deletes it. */
  set(
    parent: YAMLMap,
    key: string,
    value: string | number | boolean | null | undefined,
    { first = false } = {},
  ): void {
    if (value === undefined) return;
    if (value === null) {
      this.#deleteKey(parent, key);
      return;
    }
    const existing = parent.get(key, true);
    if (isScalar(existing)) {
      // Keeps the comment and, where it still applies, the quoting style.
      if (existing.value !== value) existing.value = value;
    } else {
      this.#put(parent, key, this.doc.createNode(value), first);
    }
  }

  setText(parent: YAMLMap, key: string, text: LocalizedText | null | undefined): void {
    if (typeof text !== 'object' || text === null) {
      this.set(parent, key, text);
      return;
    }
    const existing = parent.get(key, true);
    if (!isMap(existing)) {
      this.#put(parent, key, this.doc.createNode(text), false);
      return;
    }
    for (const pair of [...existing.items]) {
      const locale = String(valueOf(pair.key));
      if (!Object.hasOwn(text, locale)) this.#deleteKey(existing, locale);
    }
    for (const [locale, value] of Object.entries(text)) this.set(existing, locale, value);
  }

  addValues(parent: YAMLMap, key: string, values: readonly ListValue[]): void {
    const seq = this.seq(parent, key, true)!;
    for (const value of values) {
      const wanted = isException(value) ? exceptionKey(value) : value;
      const keyOfItem = isException(value) ? valueKey : entryKey;
      if (seq.items.some((item) => keyOfItem(item, this.perks) === wanted)) continue;
      this.append(seq, isException(value) ? this.#plain(value) : value);
    }
  }

  /** Adds a rarity to a whitelist, which holds it already or not. */
  addAllowance(block: YAMLMap, { rarity, itemType }: RarityAllowance): void {
    const seq = this.seq(block, 'whitelist', true)!;
    const wanted = allowanceKey({ rarity, itemType });
    if (seq.items.some((item) => isMap(item) && entryKey(item) === wanted)) return;
    const entry = this.doc.createNode({ rarity, ...(itemType !== undefined && { item_type: itemType }) }) as YAMLMap;
    entry.flow = true;
    this.append(seq, entry);
  }

  removeValues(parent: YAMLMap, key: string, values: readonly ListValue[]): void {
    const seq = this.seq(parent, key, false);
    if (!seq) return;
    const wanted = new Set(values.map((value) => (isException(value) ? exceptionKey(value) : value)));
    const exceptions = values.some(isException);
    for (let i = seq.items.length - 1; i >= 0; i--) {
      const item = seq.items[i];
      if (wanted.has(exceptions ? valueKey(item, this.perks) : entryKey(item, this.perks))) this.removeAt(seq, i);
    }
    if (seq.items.length === 0 && exceptions) this.#deleteKey(parent, key);
  }

  /** Items of a list inside `map`, or none. */
  seqIn(map: YAMLMap, key: string): unknown[] {
    const seq = map.get(key, true);
    return isSeq(seq) ? seq.items : [];
  }

  /**
   * The entry of `parent[key]` whose `entryKey` is `value`, written as a map so that exceptions can be
   * added to it: `- unbreakable` becomes `- slug: unbreakable`, keeping its comment.
   */
  entry(parent: YAMLMap, key: string, value: string, keyName: 'slug' | 'rarity'): YAMLMap | undefined {
    const seq = this.seq(parent, key, false);
    const index = seq?.items.findIndex((item) => entryKey(item, this.perks) === value) ?? -1;
    if (!seq || index < 0) return undefined;
    if (this.perks) plainPerkEntry(this.perks, seq, index);
    const item = seq.items[index];
    if (isMap(item)) return item;
    const map = new YAMLMap(this.doc.schema);
    map.add(this.doc.createPair(keyName, item));
    seq.items[index] = map;
    return map;
  }

  addException(entry: YAMLMap, exception: Record<string, string | undefined>): void {
    this.addValues(entry, 'except', [exception]);
  }

  putNode(parent: YAMLMap, key: string, value: Node, first = false): void {
    this.#put(parent, key, value, first);
  }

  shortenEntry(seq: YAMLSeq, entry: YAMLMap, keyNames: readonly string[]): void {
    this.#shorten(seq, entry, keyNames);
  }

  /** Withdraws an exception. An entry left without exceptions goes back to its short form. */
  removeException(
    seq: YAMLSeq,
    entry: YAMLMap,
    exception: Record<string, string | undefined>,
    keyName: 'slug' | 'rarity' | 'perks',
  ): void {
    this.removeValues(entry, 'except', [exception]);
    this.#shorten(seq, entry, [keyName]);
  }

  #shorten(seq: YAMLSeq, entry: YAMLMap, keyNames: readonly string[]): void {
    const [only] = entry.items;
    if (entry.items.length !== 1 || !keyNames.includes(String(valueOf(only!.key))) || !isNode(only!.value)) return;
    const index = seq.items.indexOf(entry);
    if (index < 0) return;
    // `- { slug: ... } # reason` has the comment on the map.
    only!.value.comment = joinComments(only!.value.comment, entry.comment);
    only!.value.commentBefore ??= entry.commentBefore;
    seq.items[index] = only!.value;
  }

  /** Withdraws every exception for a group, on whichever rule the file records it. */
  withdrawGroup(group: string): void {
    const visit = (node: unknown): void => {
      if (isSeq(node)) {
        for (const item of [...node.items]) {
          const had = isMap(item) && item.has('except');
          visit(item);
          if (had && !item.has('except')) this.#shorten(node, item, ['slug', 'rarity', 'perks']);
        }
      } else if (isMap(node)) {
        const except = node.get('except', true);
        if (isSeq(except) && except.items.some((item) => isMap(item) && item.get('group') === group)) {
          for (let i = except.items.length - 1; i >= 0; i--) {
            const item = except.items[i];
            if (isMap(item) && item.get('group') === group) this.removeAt(except, i);
          }
          if (except.items.length === 0) this.#deleteKey(node, 'except');
        }
        for (const { value } of [...node.items]) visit(value);
      }
    };
    visit(this.root);

    // Clean up perk_repetition_overrides maps whose `except` list was emptied.
    const constraints = this.map(this.root, 'team_constraints', false);
    const overrides = constraints && this.map(constraints, 'perk_repetition_overrides', false);
    if (overrides) {
      for (const pair of [...overrides.items]) {
        const key = String(valueOf(pair.key));
        const val = pair.value;
        if (!isMap(val) || val.has('except')) continue;
        const limitNode = val.get('limit', true);
        if (isScalar(limitNode) && typeof limitNode.value === 'number') {
          this.#put(overrides, key, limitNode, false);
        } else {
          this.#deleteKey(overrides, key);
        }
      }
      if (overrides.items.length === 0) this.#deleteKey(constraints!, 'perk_repetition_overrides');
    }
  }

  /**
   * Makes a group exclusive with exactly `others`. It joins the sets whose members are all wanted, so
   * that a new tier extends the tier set; the rest become pairs, which never relate `others` to
   * each other.
   */
  setExclusive(group: string, others: readonly string[]): void {
    const wanted = new Set(others);
    const sets = this.seq(this.root, 'exclusive', wanted.size > 0);
    if (!sets) return;
    const membersOf = (set: YAMLSeq) => set.items.map((item) => String(valueOf(item)));
    const lists = () => sets.items.filter((item) => isSeq(item));

    const current = new Set(lists().map(membersOf).filter((members) => members.includes(group)).flat());
    current.delete(group);
    if (current.size === wanted.size && [...current].every((slug) => wanted.has(slug))) return;

    for (const set of lists()) {
      const members = membersOf(set);
      if (!members.includes(group) || members.every((slug) => slug === group || wanted.has(slug))) continue;
      this.removeAt(set, members.indexOf(group));
      if (set.items.length < 2) this.removeAt(sets, sets.items.indexOf(set));
    }
    const missing = new Set(wanted);
    for (const set of lists()) {
      const members = membersOf(set);
      if (!members.every((slug) => slug === group || wanted.has(slug))) continue;
      if (!members.includes(group)) this.append(set, group);
      for (const slug of members) missing.delete(slug);
    }
    for (const slug of missing) {
      const pair = this.doc.createNode([slug, group]) as YAMLSeq;
      pair.flow = true;
      this.append(sets, pair);
    }
    if (sets.items.length === 0) this.#deleteKey(this.root, 'exclusive');
  }

  #plain(value: Record<string, string | undefined>): Node {
    const defined = Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined));
    return this.doc.createNode(defined) as Node;
  }

  /** Makes the list contain exactly `values`, keeping the entries (and comments) already there. */
  syncList(
    parent: YAMLMap,
    key: string,
    values: readonly string[],
    checkAdded?: (added: string[]) => void,
    { flow = false } = {},
  ): void {
    const current = (this.seq(parent, key, false)?.items ?? []).map((item) => entryKey(item, this.perks));
    checkAdded?.(values.filter((value) => !current.includes(value)));
    const isNew = !this.seq(parent, key, false);
    const seq = this.seq(parent, key, true)!;
    if (isNew) seq.flow = flow;
    this.removeValues(parent, key, current.filter((value) => !values.includes(value)));
    const keepFlow = seq.flow && (flow || seq.items.length > 0);
    this.addValues(parent, key, values);
    if (keepFlow) seq.flow = true;
  }

  append(seq: YAMLSeq, value: unknown): void {
    // `ban: []` grows into a normal one-per-line list.
    if (seq.items.length === 0) seq.flow = false;
    seq.items.push(isNode(value) ? value : this.doc.createNode(value));
  }

  /** Removes an entry. A comment block above it usually heads a group, so it is kept. */
  removeAt(seq: YAMLSeq, index: number): Node | undefined {
    const [removed] = seq.items.splice(index, 1);
    if (!isNode(removed)) return undefined;
    if (removed.commentBefore) {
      const next = seq.items[index];
      if (isNode(next)) {
        next.commentBefore = joinComments(removed.commentBefore, next.commentBefore);
      } else {
        seq.comment = joinComments(removed.commentBefore, seq.comment);
      }
      removed.commentBefore = undefined;
    }
    return removed;
  }

  #child(
    parent: YAMLMap,
    key: string,
    create: boolean,
    make: () => YAMLMap | YAMLSeq,
  ): Node | undefined {
    const existing = parent.get(key, true) as Node | undefined;
    if (isAlias(existing) || (existing && 'anchor' in existing && existing.anchor)) {
      throw new MutationError(
        'invalid_yaml',
        `"${key}" in ${this.path} uses a YAML anchor or alias, which is shared with other rules; edit it by hand.`,
      );
    }
    const isBlank = isScalar(existing) && existing.value === null;
    if (existing && !isBlank) return existing;
    if (!create) return undefined;
    const node = make();
    if (isBlank) {
      node.commentBefore = joinComments(existing.commentBefore, existing.comment);
    }
    this.#put(parent, key, node, false);
    return node;
  }

  #put(parent: YAMLMap, key: string, value: Node, first: boolean): void {
    const pair = parent.items.find((item) => valueOf(item.key) === key);
    if (pair) {
      pair.value = value;
      return;
    }
    const added = this.doc.createPair(key, value) as Pair<Scalar, Node>;
    if (first && parent.items.length > 0) {
      parent.items.unshift(added);
      return;
    }
    // Separate new top-level sections the way the file's own sections are separated.
    if (parent === this.root && !isScalar(value) && parent.items.length > 0) {
      added.key.spaceBefore = true;
    }
    parent.flow = parent.items.length > 0 && parent.flow;
    parent.items.push(added);
  }

  #deleteKey(parent: YAMLMap, key: string): void {
    const index = parent.items.findIndex((item) => valueOf(item.key) === key);
    if (index < 0) return;
    const [removed] = parent.items.splice(index, 1);
    const comment = isNode(removed?.key) ? removed.key.commentBefore : undefined;
    if (!comment) return;
    const next = parent.items[index]?.key;
    if (isNode(next)) next.commentBefore = joinComments(comment, next.commentBefore);
    else parent.comment = joinComments(comment, parent.comment);
  }

  #unexpected(key: string, expected: string): MutationError {
    return new MutationError('invalid_yaml', `Expected "${key}" in ${this.path} to be ${expected}.`);
  }
}

const joinComments = (
  a: string | null | undefined,
  b: string | null | undefined,
): string | undefined => [a, b].filter(Boolean).join('\n') || undefined;

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------

/**
 * Serializes an edited document while keeping the original text of every line that did not change.
 *
 * The YAML serializer keeps comments but normalizes spacing (comment alignment, padding in `[a, b]`,
 * repeated blank lines). Lines that differ only in whitespace are therefore taken from the original.
 */
function renderPreservingFormat(original: string, doc: Document, accepts: (text: string) => boolean): string {
  const rendered = doc.toString(detectStyle(original));
  if (original.trim() === '') return rendered;
  const usesCrlf = original.includes('\r\n');
  const merged = mergeUnchangedLines(original.replaceAll('\r\n', '\n'), rendered);
  // Mixed indentation styles can make the merge change meaning; the plain rendering never does.
  const text = isEquivalent(merged, doc) && accepts(merged) ? merged : rendered;
  return usesCrlf ? text.replaceAll('\n', '\r\n') : text;
}

function detectStyle(text: string): ToStringOptions {
  const indents = [...text.matchAll(/^( +)[^\s#-]/gm)].map((match) => match[1]!.length);
  const hasFlushSequence = /^( *)[^\s#-][^\n]*:[ \t]*(?:#[^\n]*)?\r?\n\1- /m.test(text);
  return {
    lineWidth: 0,
    indent: Math.min(Math.max(Math.min(2, ...indents), 2), 8),
    indentSeq: !hasFlushSequence,
    flowCollectionPadding: /[[{] \S/.test(text) && !/\[\S/.test(text),
  };
}

function isEquivalent(text: string, doc: Document): boolean {
  const reparsed = parseDocument(text);
  return (
    reparsed.errors.length === 0 && JSON.stringify(reparsed.toJS()) === JSON.stringify(doc.toJS())
  );
}

/** The serializer moves the comment in `perks: # Why` below its key. Puts it back where the original has it so. */
function rejoinKeyComments(lines: string[], original: ReadonlySet<string>): string[] {
  const result: string[] = [];
  for (const line of lines) {
    const key = result.at(-1);
    const joined = key?.endsWith(':') && line.trimStart().startsWith('#') ? `${key} ${line.trimStart()}` : undefined;
    if (joined !== undefined && original.has(joined.replace(/\s+/g, ''))) result[result.length - 1] = joined;
    else result.push(line);
  }
  return result;
}

/** Splits a line into its indentation, its data and the comment beside it. */
const lineParts = (line: string) => /^(\s*)(.*?)(\s+#.*)?$/.exec(line)!.slice(1).map((part) => part ?? '') as [string, string, string];

/** Where only the comment beside some data changed, the data keeps the spacing it has in the original. */
function keepSpacing(lines: string[], original: readonly string[]): string[] {
  const written = new Map<string, string>();
  for (const line of original) {
    const [, data] = lineParts(line);
    const key = data.replace(/\s+/g, '');
    if (!written.has(key)) written.set(key, data);
  }
  return lines.map((line) => {
    const [indent, data, comment] = lineParts(line);
    return indent + (written.get(data.replace(/\s+/g, '')) ?? data) + comment;
  });
}

/** Line-based diff (longest common subsequence) that ignores whitespace within lines. */
function mergeUnchangedLines(original: string, rendered: string): string {
  const keys = (lines: string[]) => lines.map((line) => line.replace(/\s+/g, ''));
  const before = original.split('\n');
  const after = keepSpacing(rejoinKeyComments(rendered.split('\n'), new Set(keys(before))), before);
  const [a, b] = [keys(before), keys(after)];

  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (
    end < a.length - start &&
    end < b.length - start &&
    a[a.length - 1 - end] === b[b.length - 1 - end]
  ) {
    end++;
  }

  const rows = a.length - start - end;
  const columns = b.length - start - end;
  const lengths = Array.from({ length: rows + 1 }, () => new Uint32Array(columns + 1));
  for (let i = rows - 1; i >= 0; i--) {
    for (let j = columns - 1; j >= 0; j--) {
      lengths[i]![j] =
        a[start + i] === b[start + j]
          ? lengths[i + 1]![j + 1]! + 1
          : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!);
    }
  }

  const result = before.slice(0, start);
  let [i, j] = [0, 0];
  while (i < rows || j < columns) {
    if (i < rows && j < columns && a[start + i] === b[start + j]) {
      result.push(before[start + i]!);
      i++;
      j++;
    } else if (j >= columns || (i < rows && lengths[i + 1]![j]! >= lengths[i]![j + 1]!)) {
      // Deleted by the edit, unless it is a blank line the serializer merely collapsed.
      if (a[start + i] === '') result.push(before[start + i]!);
      i++;
    } else {
      result.push(after[start + j]!);
      j++;
    }
  }
  return [...result, ...before.slice(before.length - end)].join('\n');
}
