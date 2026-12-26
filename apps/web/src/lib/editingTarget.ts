import { getCatalog, resolveEntityName } from '@rbd/catalog';
import { type AnyRuleset, RULE_CATEGORIES, type RuleCategory, type RuleStatus } from '@rbd/core';
import { defaultKillerSlug } from './buildState';
import type { DraftOperation } from './draftOperations';
import type { ProjectDraft } from './projectDraft';
import { findLookupEntry, isOffering } from './lookup';
import type { PreviewSearch } from './projectPreview';
import { DEFAULT_RULE_CATEGORY, resolveRuleEntity } from './ruleCategories';

// What the author is working on, so that the player view can open on it.

/** Whether the General rules themselves ban an entity, whatever a single killer's rules say. */
export const isGeneralBan = (ruleset: AnyRuleset, category: RuleCategory, slug: string): boolean =>
  ruleset.baseline?.rules[category].banned.includes(slug) ?? false;

const isRuleCategory = (category: string): category is RuleCategory => (RULE_CATEGORIES as readonly string[]).includes(category);

type DraftStep = ProjectDraft['steps'][number];

/** An entry the author has just banned or unbanned, and the killer whose own rules it was. */
export interface EditedEntry {
  category: RuleCategory;
  slug: string;
  killerSlug?: string;
}

export function editedEntry(operations: readonly DraftOperation[] = []): EditedEntry | null {
  for (const operation of [...operations].reverse()) {
    if (operation.op !== 'entityRule') continue;
    const { category, slugs, scope } = operation.args;
    if (slugs[0] !== undefined) return { category, slug: slugs[0], ...(scope.kind === 'killer' && { killerSlug: scope.killerSlug }) };
  }
  return null;
}

/** The category that an operation on one entity is about: whose rules it changed, for an offering. */
function categoryEdited(operation: DraftOperation, slug: string): RuleCategory | undefined {
  switch (operation.op) {
    case 'entityRule':
      return operation.args.slugs.includes(slug) ? operation.args.category : undefined;
    case 'ruleException':
      return operation.args.restriction.slug === slug ? operation.args.category : undefined;
    case 'reason': {
      const { entry } = operation.args;
      return entry.kind === 'entry' && entry.slug === slug && isRuleCategory(entry.category) ? entry.category : undefined;
    }
    default:
      return undefined;
  }
}

/**
 * The side whose rules on an offering were edited last. Edits that settle nothing for one side, such as
 * those of the pool, are passed over.
 */
export function editedSide(steps: readonly Pick<DraftStep, 'operations'>[] = [], slug: string): RuleCategory | undefined {
  for (const { operations = [] } of [...steps].reverse()) {
    for (const operation of [...operations].reverse()) {
      const category = categoryEdited(operation, slug);
      if (category && isOffering(category)) return category;
    }
  }
  return undefined;
}

/** The newest edit of the draft, and whether the author is still where it was made. */
export interface RecentEdit {
  step: DraftStep | undefined;
  place: string;
  current: boolean;
}

/**
 * Follows the draft from one render to the next. An edit is current only if it was added while the page
 * was open, and only until the author goes elsewhere: Undo, starting over, other files and a draft
 * restored or rebuilt do not bring an earlier one back. `steps` is absent while nothing is being edited.
 */
export function followEdits(last: RecentEdit | null, steps: ProjectDraft['steps'] | undefined, place: string, player: boolean): RecentEdit | null {
  if (!steps) return null;
  const step = steps.at(-1);
  if (!last) return { step, place, current: false };
  if (step !== last.step) return { step, place, current: step !== undefined && (last.step === undefined || steps.includes(last.step)) };
  // Looking around in the player view is not leaving the place.
  return !player && last.current && place !== last.place ? { ...last, current: false } : last;
}

export interface PlayerTarget {
  category: RuleCategory;
  slug: string;
  name: string;
  /** The killer whose page it opens on; `null` for the General tab. */
  killerSlug: string | null;
  /** The only killer that has it, for a power add-on. */
  owner?: string;
  /** Both categories of an offering that both sides can use, the killer's first: each has a ruling of its own. */
  sides?: readonly RuleCategory[];
}

const generalRules = (projection: AnyRuleset) =>
  projection.visibility.showGeneralRules && projection.general ? projection.baseline?.rules : undefined;

/**
 * What the author is working on: the entity open in the Equipment tab, else the one just edited.
 * `side` is the one just edited of an offering that is open there; its address names either.
 */
export function playerTarget(
  search: PreviewSearch,
  projection: AnyRuleset,
  gameLocale: string,
  edited: EditedEntry | null = null,
  side?: RuleCategory,
): PlayerTarget | null {
  let wanted = edited;
  if (search.tab === 'equipment' && search.entity !== undefined) {
    const open = search.category ?? DEFAULT_RULE_CATEGORY;
    const category = RULE_CATEGORIES.find((option) => option === open);
    wanted = category ? { category: isOffering(category) && side ? side : category, slug: search.entity } : null;
  }
  const entity = wanted && resolveRuleEntity(wanted.category, wanted.slug);
  if (!wanted || !entity) return null;
  const { category, slug } = wanted;
  // The General rules have no tab for power add-ons: they concern a single killer.
  const owner = category === 'killer_power_addons' ? getCatalog().powerAddons[slug]?.killerSlug : undefined;
  const killerSlug =
    owner ??
    wanted.killerSlug ??
    (generalRules(projection)
      ? null
      : search.killer && Object.hasOwn(projection.killers, search.killer)
        ? search.killer
        : defaultKillerSlug(projection));
  if (killerSlug !== null && !Object.hasOwn(projection.killers, killerSlug)) return null;
  const sides = isOffering(category) ? findLookupEntry(category, slug)?.categories.filter(isOffering) : undefined;
  return {
    category,
    slug,
    name: resolveEntityName(entity, gameLocale),
    killerSlug,
    ...(owner !== undefined && { owner }),
    ...(sides && sides.length > 1 && { sides }),
  };
}

/** The ruling that one tab of the published page shows; `null` outside the pool. */
export function targetStatus(projection: AnyRuleset, { category, slug }: PlayerTarget, killerSlug: string | null): 'allowed' | 'banned' | null {
  const rules = (killerSlug === null ? generalRules(projection) : projection.killers[killerSlug]?.rules)?.[category];
  if (!rules) return null;
  return rules.banned.includes(slug) ? 'banned' : rules.allowed.includes(slug) ? 'allowed' : null;
}

/** Which playable killers ban it and which allow it, from the published rules alone. */
export function rulingByKiller(projection: AnyRuleset, target: PlayerTarget): { banned: string[]; allowed: string[] } {
  const playable = Object.values(projection.killers)
    .filter((killer) => killer.status === 'allowed')
    .map((killer) => killer.killerSlug);
  return {
    banned: playable.filter((killer) => targetStatus(projection, target, killer) === 'banned'),
    allowed: playable.filter((killer) => targetStatus(projection, target, killer) === 'allowed'),
  };
}
