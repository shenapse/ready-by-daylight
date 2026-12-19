import { type GameCatalog, getCatalog, type LocalizedText, type Rarity } from '@rbd/catalog';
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
  type ToStringOptions,
  YAMLMap,
  YAMLSeq,
} from 'yaml';
import { checkEntity, type EntityKind, entityLabel } from './entities.js';
import {
  ASSIGNMENT_PATH,
  GENERAL_PATH,
  killerPath,
  normalizeFileMap,
  POOL_PATH,
  SAFE_SLUG,
  tierPath,
} from './paths.js';
import type { BalancingFileMap, RuleCategory, RuleMode } from './types.js';
import { comboKey, didYouMean, suggestSlugs } from './util.js';

/*
 * Programmatic edits that leave hand-written YAML alone.
 *
 * Every function returns a new file map and never changes its input. Only the lines an edit touches
 * are rewritten: comments, blank lines, quoting and alignment elsewhere stay byte-for-byte the same.
 * Files are created when missing. An edit that changes nothing returns the files unchanged.
 *
 * Slugs being added are checked against the catalog. Slugs being removed are not, so that typos can
 * always be cleaned up.
 */

export type MutationErrorCode =
  | 'invalid_yaml'
  | 'invalid_slug'
  | 'unknown_slug'
  | 'undeclared_tier'
  | 'invalid_argument';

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
  | { kind: 'tier'; tierSlug: string }
  | { kind: 'killer'; killerSlug: string };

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
  disabledMaps?: string[];
}

export function mutatePoolCutoff(
  files: BalancingFileMap,
  patch: PoolPatch,
  catalog: GameCatalog = getCatalog(),
): BalancingFileMap {
  const lists: [keyof PoolPatch, string, EntityKind][] = [
    ['excludeChapters', 'exclude_chapters', 'chapter'],
    ['disabledKillers', 'disabled_killers', 'killer'],
    ['disabledPerks', 'disabled_perks', 'perk'],
    ['disabledItems', 'disabled_items', 'item'],
    ['disabledAddons', 'disabled_addons', 'addon'],
    ['disabledOfferings', 'disabled_offerings', 'offering'],
    ['disabledMaps', 'disabled_maps', 'map'],
  ];
  return editFile(files, POOL_PATH, '', (editor) => {
    if (patch.untilChapter) requireEntities(catalog, 'chapter', [patch.untilChapter]);
    editor.set(editor.root, 'until_chapter', patch.untilChapter);
    editor.set(editor.root, 'until_date', patch.untilDate);
    for (const [field, key, kind] of lists) {
      const slugs = patch[field] as string[] | undefined;
      if (slugs) editor.syncList(editor.root, key, slugs, (added) => requireEntities(catalog, kind, added));
    }
  });
}

/** Moves a killer to a declared tier, or removes it from every tier when the target is `null`. */
export function mutateKillerTierAssignment(
  files: BalancingFileMap,
  killerSlug: string,
  targetTierSlug: string | null,
  catalog: GameCatalog = getCatalog(),
): BalancingFileMap {
  if (targetTierSlug !== null) requireEntities(catalog, 'killer', [killerSlug]);
  return editFile(files, ASSIGNMENT_PATH, '', (editor) => {
    if (targetTierSlug !== null) {
      const { tiers } = editor.doc.toJS() as { tiers?: { slug?: string }[] };
      const declared = (Array.isArray(tiers) ? tiers : []).flatMap((tier) => tier?.slug ?? []);
      if (!declared.includes(targetTierSlug)) {
        throw new MutationError(
          'undeclared_tier',
          `Tier "${targetTierSlug}" is not declared in ${ASSIGNMENT_PATH}.`,
          suggestSlugs(targetTierSlug, declared.map((slug) => ({ slug }))),
        );
      }
    }

    const assignments = editor.map(editor.root, 'assignments', targetTierSlug !== null);
    if (!assignments) return;
    const target =
      targetTierSlug === null ? undefined : editor.seq(assignments, targetTierSlug, true)!;
    let entry: Node | undefined;
    for (const pair of assignments.items) {
      const tierSlug = String(isScalar(pair.key) ? pair.key.value : pair.key);
      const killers = editor.seq(assignments, tierSlug, false);
      if (!killers) continue;
      let keep = killers === target;
      for (let i = 0; i < killers.items.length; i++) {
        if (valueOf(killers.items[i]) !== killerSlug) continue;
        if (keep) {
          keep = false;
          entry = undefined;
          continue;
        }
        // Carry the node over so that its trailing comment moves with it.
        entry ??= editor.removeAt(killers, i--);
      }
    }
    if (target && !target.items.some((item) => valueOf(item) === killerSlug)) {
      editor.append(target, entry ?? killerSlug);
    }
  });
}

export interface EntityRuleMutation {
  scope: MutationScope;
  category: RuleCategory;
  action: 'ban' | 'allow' | 'unban' | 'unallow';
  slugs: string[];
  /** Also switches the rule block to this mode. */
  mode?: RuleMode;
}

/**
 * Edits one rule block so that the action takes effect in that layer: banning also removes a
 * conflicting `allow` entry and vice versa. In whitelist mode, dropping out of `allow` is the ban.
 * Power add-on rules need a tier or killer scope.
 */
export function mutateEntityRule(
  files: BalancingFileMap,
  { scope, category, action, slugs, mode }: EntityRuleMutation,
  catalog: GameCatalog = getCatalog(),
): BalancingFileMap {
  if (scope.kind === 'general' && category === 'killer_power_addons') {
    throw new MutationError(
      'invalid_argument',
      `Power add-on rules cannot be set in ${GENERAL_PATH}; use a tier or killer scope instead.`,
    );
  }
  if (action === 'ban' || action === 'allow') {
    requireEntities(catalog, category, slugs, scope.kind === 'killer' ? scope.killerSlug : undefined);
  }
  return editScope(files, scope, catalog, (editor) => {
    const path = rulePath(editor, scope, category);
    const adds = action === 'ban' || action === 'allow' || mode !== undefined;
    const block = editor.mapAt(path, adds);
    if (!block) return;
    if (mode) editor.set(block, 'mode', mode, { first: true });

    const isWhitelist = block.get('mode') === 'whitelist';
    switch (action) {
      case 'ban':
        editor.removeValues(block, 'allow', slugs);
        if (!isWhitelist) editor.addValues(block, 'ban', slugs);
        break;
      case 'allow':
        editor.removeValues(block, 'ban', slugs);
        editor.addValues(block, 'allow', slugs);
        break;
      case 'unban':
        editor.removeValues(block, 'ban', slugs);
        break;
      case 'unallow':
        editor.removeValues(block, 'allow', slugs);
        break;
    }
  });
}

export interface ComboRuleMutation {
  scope: MutationScope;
  role: 'survivor' | 'killer';
  /** Survivors only: ban the combination across the whole team instead of per player. */
  teamWide?: boolean;
  action: 'add' | 'remove';
  /** Order does not matter. */
  combo: [string, string, ...string[]];
}

export function mutateComboRule(
  files: BalancingFileMap,
  { scope, role, teamWide = false, action, combo }: ComboRuleMutation,
  catalog: GameCatalog = getCatalog(),
): BalancingFileMap {
  if (teamWide && role === 'killer') {
    throw new MutationError('invalid_argument', 'Team-wide combo bans only apply to Survivors.');
  }
  if (new Set(combo).size < 2) {
    throw new MutationError('invalid_argument', 'A combo ban needs at least two different perks.');
  }
  if (action === 'add') requireEntities(catalog, `${role}_perks`, combo);

  return editScope(files, scope, catalog, (editor) => {
    const key = teamWide ? 'team_combo_perks_ban' : 'combo_perks_ban';
    const inKillerFile = role === 'killer' && scope.kind === 'killer';
    const shorthand = inKillerFile && !editor.hasKillerBlock();
    const parent = shorthand ? editor.root : editor.mapAt([role], action === 'add');
    if (!parent) return;
    const combos = editor.seq(parent, shorthand ? `killer_${key}` : key, action === 'add');
    if (!combos) return;

    const wanted = comboKey(combo);
    const matches = (item: unknown): boolean =>
      isSeq(item) && comboKey(item.items.map((perk) => String(valueOf(perk)))) === wanted;
    if (action === 'remove') {
      for (let i = combos.items.length - 1; i >= 0; i--) {
        if (matches(combos.items[i])) editor.removeAt(combos, i);
      }
    } else if (!combos.items.some(matches)) {
      const node = editor.doc.createNode(combo) as YAMLSeq;
      node.flow = true;
      editor.append(combos, node);
    }
  });
}

/** `null` removes a limit from this file, falling back to the inherited one. */
export interface TeamConstraintsPatch {
  maxPerkRepetition?: number | null;
  perkRepetitionOverrides?: Record<string, number | null>;
  itemTypeCaps?: Record<string, number | null>;
  teamPerkTagCaps?: Record<string, number | null>;
  individualPerkTagCaps?: Record<string, number | null>;
}

export function mutateTeamConstraints(
  files: BalancingFileMap,
  { scope, patch }: { scope: MutationScope; patch: TeamConstraintsPatch },
  catalog: GameCatalog = getCatalog(),
): BalancingFileMap {
  const overrides = Object.entries(patch.perkRepetitionOverrides ?? {});
  requireEntities(
    catalog,
    'survivor_perks',
    overrides.filter(([, limit]) => limit !== null).map(([slug]) => slug),
  );
  const groups = {
    perk_repetition_overrides: patch.perkRepetitionOverrides,
    item_type_caps: patch.itemTypeCaps,
    team_perk_tag_caps: patch.teamPerkTagCaps,
    individual_perk_tag_caps: patch.individualPerkTagCaps,
  };
  const limits = [
    patch.maxPerkRepetition,
    ...Object.values(groups).flatMap((group) => Object.values(group ?? {})),
  ];
  const adds = limits.some((limit) => limit !== null && limit !== undefined);

  return editScope(files, scope, catalog, (editor) => {
    const constraints = editor.map(editor.root, 'team_constraints', adds);
    if (!constraints) return;
    editor.set(constraints, 'max_perk_repetition', patch.maxPerkRepetition, { first: true });
    for (const [key, values] of Object.entries(groups)) {
      const entries = Object.entries(values ?? {});
      const group = editor.map(constraints, key, entries.some(([, limit]) => limit !== null));
      if (!group) continue;
      for (const [name, limit] of entries) editor.set(group, name, limit);
    }
  });
}

/** `null` removes a setting. Omitted keys are left alone. */
export interface KillerSettingsPatch {
  disabled?: boolean | null;
  maps?: string[] | null;
  notes?: LocalizedText | null;
  antiFacecampPermitted?: boolean | null;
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
    if (patch.maps === null) editor.set(root, 'maps', null);
    else if (patch.maps) {
      editor.syncList(root, 'maps', patch.maps, (added) => requireEntities(catalog, 'map', added));
    }
    const rarities = patch.powerAddonBanRarities;
    if (rarities === undefined) return;
    const block = editor.mapAt(rulePath(editor, scope, 'killer_power_addons'), rarities !== null);
    if (!block) return;
    if (rarities === null) editor.set(block, 'ban_rarities', null);
    else editor.syncList(block, 'ban_rarities', rarities, undefined, { flow: true });
  });
}

// ---------------------------------------------------------------------------
// Addressing
// ---------------------------------------------------------------------------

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

function editScope(
  files: BalancingFileMap,
  scope: MutationScope,
  catalog: GameCatalog,
  edit: (editor: YamlEditor) => void,
): BalancingFileMap {
  if (scope.kind === 'general') return editFile(files, GENERAL_PATH, '', edit);
  const slug = scope.kind === 'tier' ? scope.tierSlug : scope.killerSlug;
  if (!SAFE_SLUG.test(slug)) {
    throw new MutationError('invalid_slug', `${JSON.stringify(slug)} is not a valid ${scope.kind} slug.`);
  }
  if (scope.kind === 'tier') return editFile(files, tierPath(slug), `tier: ${slug}\n`, edit);
  requireEntities(catalog, 'killer', [slug]);
  return editFile(files, killerPath(slug), `killer: ${slug}\n`, edit);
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
  const before = JSON.stringify(doc.toJS());
  edit(new YamlEditor(doc as Document, path));
  if (JSON.stringify(doc.toJS()) === before) return normalized;
  return { ...normalized, [path]: renderPreservingFormat(original, doc as Document) };
}

const valueOf = (node: unknown): unknown => (isScalar(node) ? node.value : node);

class YamlEditor {
  constructor(
    readonly doc: Document,
    private readonly path: string,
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

  addValues(parent: YAMLMap, key: string, values: readonly string[]): void {
    const seq = this.seq(parent, key, true)!;
    for (const value of values) {
      if (!seq.items.some((item) => valueOf(item) === value)) this.append(seq, value);
    }
  }

  removeValues(parent: YAMLMap, key: string, values: readonly string[]): void {
    const seq = this.seq(parent, key, false);
    if (!seq) return;
    for (let i = seq.items.length - 1; i >= 0; i--) {
      if (values.includes(String(valueOf(seq.items[i])))) this.removeAt(seq, i);
    }
  }

  /** Makes the list contain exactly `values`, keeping the entries (and comments) already there. */
  syncList(
    parent: YAMLMap,
    key: string,
    values: readonly string[],
    checkAdded?: (added: string[]) => void,
    { flow = false } = {},
  ): void {
    const current = (this.seq(parent, key, false)?.items ?? []).map((item) => String(valueOf(item)));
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
function renderPreservingFormat(original: string, doc: Document): string {
  const rendered = doc.toString(detectStyle(original));
  if (original.trim() === '') return rendered;
  const usesCrlf = original.includes('\r\n');
  const merged = mergeUnchangedLines(original.replaceAll('\r\n', '\n'), rendered);
  // Mixed indentation styles can make the merge change meaning; the plain rendering never does.
  const text = isEquivalent(merged, doc) ? merged : rendered;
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

/** Line-based diff (longest common subsequence) that ignores whitespace within lines. */
function mergeUnchangedLines(original: string, rendered: string): string {
  const before = original.split('\n');
  const after = rendered.split('\n');
  const keys = (lines: string[]) => lines.map((line) => line.replace(/\s+/g, ''));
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
