import { type GameCatalog, getCatalog, resolveEntityName } from '@rbd/catalog';
import type {
  AnyRuleset,
  BuildLoadout,
  BuildSlotRef,
  BuildValidationResult,
  BuildViolation,
  BuildViolationCode,
  ConstraintProvenance,
  EffectiveRules,
  EffectiveScope,
  KillerBuildSlot,
  RuleCategory,
  RuleProvenance,
  RuleStatus,
  SurvivorBuildSlot,
} from './types.js';
import { lookup } from './util.js';

export const MAX_SURVIVORS = 4;
export const MAX_PERKS = 4;
export const MAX_ADDONS = 2;

export interface ValidateBuildOptions {
  /** Locale for entity names in `i18nParams`. Messages are always English. */
  locale?: string;
}

/**
 * Checks a build against base game rules and, when a ruleset is given, against its balancing.
 *
 * Every offence is reported once, with `slotRef` pointing at the slot to highlight and
 * `relatedSlotRefs` listing all slots involved in rules that span several.
 */
export function validateBuild(
  build: BuildLoadout,
  ruleset?: AnyRuleset | null,
  catalog: GameCatalog = getCatalog(),
  { locale = 'en' }: ValidateBuildOptions = {},
): BuildValidationResult {
  const check = new BuildCheck(ruleset ?? undefined, catalog, locale);
  switch (build.mode) {
    case 'solo_killer':
      check.killer(build.killer);
      break;
    case 'solo_survivor':
      if (build.againstKillerSlug) check.opponent(build.againstKillerSlug);
      check.survivors([build.survivor], build.againstKillerSlug);
      break;
    case 'survivor_squad':
      if (build.againstKillerSlug) check.opponent(build.againstKillerSlug);
      check.survivors(build.survivors, build.againstKillerSlug);
      break;
    case 'full_squad':
      check.killer(build.killer);
      check.survivors(build.survivors, build.killer.killerSlug);
      break;
  }
  return {
    isValid: check.violations.length === 0,
    mode: build.mode,
    ...(ruleset && { rulesetRef: { slug: ruleset.slug, version: ruleset.version } }),
    violations: check.violations,
  };
}

type Nameable = 'killers' | 'perks' | 'items' | 'itemAddons' | 'powerAddons' | 'offerings';
interface EntityRef {
  from: Nameable;
  slug: string;
}

/** Placeholder values: text, numbers, or entities whose names get localized. */
type Params = Record<string, string | number | EntityRef | EntityRef[]>;

interface PlacedEntity {
  slug: string;
  slotRef: BuildSlotRef;
}

type SlotOwner = { role: 'killer' } | { role: 'survivor'; survivorIndex: number };

class BuildCheck {
  readonly violations: BuildViolation[] = [];

  constructor(
    private readonly ruleset: AnyRuleset | undefined,
    private readonly catalog: GameCatalog,
    private readonly locale: string,
  ) {}

  // --- Sides ---------------------------------------------------------------

  killer(slot: KillerBuildSlot): void {
    this.opponent(slot.killerSlug);
    const owner = { role: 'killer' } as const;
    const scope = this.#killerScope(slot.killerSlug);
    const perks = this.#perks(slot.perks, owner, 'killer_perks', scope);
    if (scope) this.#combos(scope.killerCombos, perks, 'combo_banned', 'the Killer');

    const addons = this.#slots(slot.addons, MAX_ADDONS, owner, 'addon');
    this.#duplicates(addons, 'duplicate_addon', 'powerAddons', owner);
    for (const { slug, slotRef } of addons) {
      const addon = lookup(this.catalog.powerAddons, slug);
      if (!addon) {
        this.#unknown('add-on', slug, slotRef);
      } else if (addon.killerSlug !== slot.killerSlug) {
        this.#add(
          'addon_wrong_killer',
          slotRef,
          [slug],
          { addon: ref('powerAddons', slug), killer: ref('killers', addon.killerSlug) },
          '{{addon}} can only be used by {{killer}}.',
        );
      } else {
        this.#rule('addon', 'killer_power_addons', ref('powerAddons', slug), slotRef, scope);
      }
    }
    this.#offering(slot.offering, owner, 'killer_offerings', scope);
  }

  /** Checks that the killer exists and may be played at all. */
  opponent(killerSlug: string): void {
    const slotRef: BuildSlotRef = { role: 'killer', slotType: 'character' };
    if (!lookup(this.catalog.killers, killerSlug)) {
      this.#unknown('killer', killerSlug, slotRef);
      return;
    }
    if (!this.ruleset) return;
    const compiled = lookup(this.ruleset.killers, killerSlug);
    const status = compiled?.status ?? 'out_of_pool';
    if (status === 'allowed') return;
    const params = { killer: ref('killers', killerSlug) };
    if (status === 'banned') {
      this.#add('killer_disabled', slotRef, [killerSlug], params, '{{killer}} is disabled in this ruleset.', { provenance: compiled?.provenance });
    } else {
      this.#add('killer_out_of_pool', slotRef, [killerSlug], params, '{{killer}} is not available in this ruleset.', { provenance: compiled?.provenance });
    }
  }

  survivors(slots: SurvivorBuildSlot[], killerSlug: string | null | undefined): void {
    if (slots.length > MAX_SURVIVORS) {
      this.#add(
        'too_many_survivors',
        { role: 'survivor', survivorIndex: MAX_SURVIVORS, slotType: 'character' },
        [],
        { count: slots.length, limit: MAX_SURVIVORS },
        'A team can have at most {{limit}} Survivors, but this one has {{count}}.',
      );
    }
    const scope = this.#killerScope(killerSlug) ?? this.ruleset?.baseline;
    const team = slots.map((slot, survivorIndex) => this.#survivor(slot, survivorIndex, scope));
    if (scope) this.#teamRules(scope, slots, team);
  }

  #survivor(
    slot: SurvivorBuildSlot,
    survivorIndex: number,
    scope: EffectiveScope | undefined,
  ): PlacedEntity[] {
    const owner = { role: 'survivor', survivorIndex } as const;
    if (slot.survivorSlug && !lookup(this.catalog.survivors, slot.survivorSlug)) {
      this.#unknown('Survivor', slot.survivorSlug, { ...owner, slotType: 'character' });
    }
    const perks = this.#perks(slot.perks, owner, 'survivor_perks', scope);
    if (scope) {
      this.#combos(scope.survivorCombos, perks, 'combo_banned', `Survivor ${survivorIndex + 1}`);
      this.#tagCaps(scope, perks, 'individual');
    }

    const item = slot.item ? lookup(this.catalog.items, slot.item) : undefined;
    if (slot.item) {
      const slotRef: BuildSlotRef = { ...owner, slotType: 'item' };
      if (!item) this.#unknown('item', slot.item, slotRef);
      else this.#rule('item', 'survivor_items', ref('items', slot.item), slotRef, scope);
    }

    const addons = this.#slots(slot.addons, MAX_ADDONS, owner, 'addon');
    this.#duplicates(addons, 'duplicate_addon', 'itemAddons', owner);
    for (const { slug, slotRef } of addons) {
      const addon = lookup(this.catalog.itemAddons, slug);
      if (!addon) {
        this.#unknown('add-on', slug, slotRef);
        continue;
      }
      const addonRef = ref('itemAddons', slug);
      if (!slot.item) {
        this.#add('addon_without_item', slotRef, [slug], { addon: addonRef }, '{{addon}} is equipped without an item.');
      } else if (item && item.itemType !== addon.itemType) {
        this.#add(
          'addon_wrong_item_type',
          slotRef,
          [slug, item.slug],
          { addon: addonRef, item: ref('items', item.slug) },
          '{{addon}} does not fit {{item}}.',
        );
      }
      this.#rule('addon', 'survivor_item_addons', addonRef, slotRef, scope);
    }
    this.#offering(slot.offering, owner, 'survivor_offerings', scope);
    return perks;
  }

  // --- Slots ---------------------------------------------------------------

  #slots(
    values: readonly (string | null)[],
    limit: number,
    owner: SlotOwner,
    slotType: 'perk' | 'addon',
  ): PlacedEntity[] {
    const placed = values.flatMap((slug, slotIndex) =>
      slug ? [{ slug, slotRef: { ...owner, slotType, slotIndex } }] : [],
    );
    if (placed.length > limit) {
      const perks = slotType === 'perk';
      this.#add(
        perks ? 'too_many_perks' : 'too_many_addons',
        placed[limit]!.slotRef,
        [],
        { count: placed.length, limit },
        `A player can equip at most {{limit}} ${perks ? 'perks' : 'add-ons'}, but {{count}} are equipped.`,
      );
    }
    return placed;
  }

  #perks(
    values: readonly (string | null)[],
    owner: SlotOwner,
    category: 'survivor_perks' | 'killer_perks',
    scope: EffectiveScope | undefined,
  ): PlacedEntity[] {
    const perks = this.#slots(values, MAX_PERKS, owner, 'perk');
    this.#duplicates(perks, 'duplicate_perk', 'perks', owner);
    for (const { slug, slotRef } of perks) {
      const perk = lookup(this.catalog.perks, slug);
      if (!perk) this.#unknown('perk', slug, slotRef);
      else if (perk.role !== owner.role) this.#wrongRole(ref('perks', slug), slotRef);
      else this.#rule('perk', category, ref('perks', slug), slotRef, scope);
    }
    return perks;
  }

  #offering(
    slug: string | null | undefined,
    owner: SlotOwner,
    category: 'survivor_offerings' | 'killer_offerings',
    scope: EffectiveScope | undefined,
  ): void {
    if (!slug) return;
    const slotRef: BuildSlotRef = { ...owner, slotType: 'offering' };
    const offering = lookup(this.catalog.offerings, slug);
    if (!offering) this.#unknown('offering', slug, slotRef);
    else if (offering.role !== 'shared' && offering.role !== owner.role) {
      this.#wrongRole(ref('offerings', slug), slotRef);
    } else this.#rule('offering', category, ref('offerings', slug), slotRef, scope);
  }

  #duplicates(
    placed: PlacedEntity[],
    code: 'duplicate_perk' | 'duplicate_addon',
    from: Nameable,
    owner: SlotOwner,
  ): void {
    for (const [slug, slots] of groupBySlug(placed)) {
      if (slots.length < 2) continue;
      const player =
        owner.role === 'killer' ? 'the Killer' : `Survivor ${owner.survivorIndex + 1}`;
      this.#add(
        code,
        slots[1]!,
        [slug],
        { [code === 'duplicate_perk' ? 'perk' : 'addon']: ref(from, slug) },
        `{{${code === 'duplicate_perk' ? 'perk' : 'addon'}}} is equipped more than once by ${player}.`,
        { related: slots },
      );
    }
  }

  // --- Ruleset rules ---------------------------------------------------------

  #killerScope(killerSlug: string | null | undefined): EffectiveScope | undefined {
    return killerSlug ? lookup(this.ruleset?.killers, killerSlug) : undefined;
  }

  #rule(
    type: 'perk' | 'item' | 'addon' | 'offering',
    category: RuleCategory,
    entity: EntityRef,
    slotRef: BuildSlotRef,
    scope: EffectiveScope | undefined,
  ): void {
    if (!this.ruleset) return;
    const rules = scope?.rules[category];
    // Without general rules (hidden by the organizer) only pool membership can still be checked;
    // it is the same for every killer.
    const status = rules
      ? // An entity the ruleset has never heard of was released after it was compiled.
        (statusIndex(rules).get(entity.slug) ?? 'out_of_pool')
      : this.#isOutOfPool(category, entity.slug)
        ? 'out_of_pool'
        : 'allowed';
    if (status === 'allowed') return;
    const provenance = rules?.provenance && lookup(rules.provenance, entity.slug);
    const params = { [type]: entity };
    if (status === 'banned') {
      this.#add(`${type}_banned`, slotRef, [entity.slug], params, `{{${type}}} is banned.`, { provenance });
    } else {
      this.#add(`${type}_out_of_pool`, slotRef, [entity.slug], params, `{{${type}}} is not available in this ruleset.`, { provenance });
    }
  }

  #isOutOfPool(category: RuleCategory, slug: string): boolean {
    const pool = this.ruleset!.pool.outOfPool;
    if (category.endsWith('perks')) return pool.perks.includes(slug);
    if (category.endsWith('addons')) return pool.addons.includes(slug);
    if (category.endsWith('offerings')) return pool.offerings.includes(slug);
    return pool.items.includes(slug);
  }

  #combos(
    combos: EffectiveScope['survivorCombos'],
    placed: PlacedEntity[],
    code: 'combo_banned' | 'team_combo_banned',
    who: string,
  ): void {
    const equipped = groupBySlug(placed);
    for (const { perks, provenance } of combos) {
      if (!perks.every((slug) => equipped.has(slug))) continue;
      const related = perks.flatMap((slug) => equipped.get(slug)!);
      this.#add(
        code,
        related[0]!,
        perks,
        { perks: perks.map((slug) => ref('perks', slug)) },
        `{{perks}} cannot be combined by ${who}.`,
        { related, provenance },
      );
    }
  }

  #teamRules(scope: EffectiveScope, slots: SurvivorBuildSlot[], team: PlacedEntity[][]): void {
    const { teamConstraints: limits } = scope;
    const allPerks = team.flat();
    this.#combos(scope.survivorTeamCombos, allPerks, 'team_combo_banned', 'the Survivor team');

    // A perk doubled up by one player is already reported as a duplicate, so count players.
    const onePerPlayer = team.flatMap((perks) =>
      [...groupBySlug(perks)].map(([slug, refs]) => ({ slug, slotRef: refs[0]! })),
    );
    for (const [slug, refs] of groupBySlug(onePerPlayer)) {
      const override = lookup(limits.perkRepetitionOverrides, slug);
      const limit = override ?? limits.maxPerkRepetition;
      if (refs.length <= limit) continue;
      this.#add(
        'perk_repetition_exceeded',
        refs[limit]!,
        [slug],
        { perk: ref('perks', slug), count: refs.length, limit },
        '{{perk}} is used by {{count}} Survivors; the limit is {{limit}}.',
        {
          related: refs,
          provenance: constraintSource(
            limits,
            override === undefined ? 'max_perk_repetition' : `perk_repetition_overrides.${slug}`,
          ),
        },
      );
    }

    const byType = new Map<string, { slug: string; slotRef: BuildSlotRef }[]>();
    slots.forEach((slot, survivorIndex) => {
      const item = slot.item ? lookup(this.catalog.items, slot.item) : undefined;
      if (!item) return;
      const entry = { slug: item.slug, slotRef: { role: 'survivor', survivorIndex, slotType: 'item' } as const };
      byType.set(item.itemType, [...(byType.get(item.itemType) ?? []), entry]);
    });
    for (const [itemType, items] of byType) {
      const limit = lookup(limits.itemTypeCaps as Record<string, number>, itemType);
      if (limit === undefined || items.length <= limit) continue;
      this.#add(
        'item_type_cap_exceeded',
        items[limit]!.slotRef,
        [...new Set(items.map((item) => item.slug))],
        { itemType, count: items.length, limit },
        'The team carries {{count}} items of type {{itemType}}; the limit is {{limit}}.',
        {
          related: items.map((item) => item.slotRef),
          provenance: constraintSource(limits, `item_type_caps.${itemType}`),
        },
      );
    }
    this.#tagCaps(scope, allPerks, 'team');
  }

  #tagCaps(scope: EffectiveScope, placed: PlacedEntity[], reach: 'team' | 'individual'): void {
    const { teamConstraints: limits } = scope;
    const caps = reach === 'team' ? limits.teamPerkTagCaps : limits.individualPerkTagCaps;
    for (const [tag, limit] of Object.entries(caps)) {
      const tagged = placed.filter(({ slug }) =>
        (lookup(this.catalog.perks, slug)?.tags as string[] | undefined)?.includes(tag),
      );
      if (limit === undefined || tagged.length <= limit) continue;
      this.#add(
        reach === 'team' ? 'team_perk_tag_cap_exceeded' : 'individual_perk_tag_cap_exceeded',
        tagged[limit]!.slotRef,
        [...new Set(tagged.map((perk) => perk.slug))],
        { tag, count: tagged.length, limit },
        reach === 'team'
          ? 'The team uses {{count}} {{tag}} perks; the limit is {{limit}}.'
          : 'One Survivor uses {{count}} {{tag}} perks; the limit is {{limit}}.',
        {
          related: tagged.map((perk) => perk.slotRef),
          provenance: constraintSource(limits, `${reach}_perk_tag_caps.${tag}`),
        },
      );
    }
  }

  // --- Reporting -------------------------------------------------------------

  #unknown(label: string, slug: string, slotRef: BuildSlotRef): void {
    this.#add('unknown_entity', slotRef, [slug], { slug }, `"{{slug}}" is not a known ${label}.`);
  }

  #wrongRole(entity: EntityRef, slotRef: BuildSlotRef): void {
    const role = slotRef.role === 'killer' ? 'Killer' : 'Survivor';
    this.#add('wrong_role', slotRef, [entity.slug], { entity, role: slotRef.role }, `{{entity}} cannot be used by a ${role}.`);
  }

  #add(
    code: BuildViolationCode,
    slotRef: BuildSlotRef,
    entitySlugs: string[],
    params: Params,
    template: string,
    extra: { related?: BuildSlotRef[]; provenance?: RuleProvenance } = {},
  ): void {
    const english = this.#render(params, 'en');
    this.violations.push({
      code,
      slotRef,
      ...(extra.related && { relatedSlotRefs: extra.related }),
      entitySlugs,
      i18nKey: `violation.${code}`,
      i18nParams: this.locale === 'en' ? english : this.#render(params, this.locale),
      message: template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(english[key] ?? '')),
      ...(extra.provenance && { provenance: extra.provenance }),
    });
  }

  #render(params: Params, locale: string): Record<string, string | number> {
    const name = ({ from, slug }: EntityRef): string => {
      const entity = lookup<{ slug: string; names: Record<string, string> }>(this.catalog[from], slug);
      return entity ? resolveEntityName(entity, locale) : slug;
    };
    return Object.fromEntries(
      Object.entries(params).map(([key, value]) => {
        if (Array.isArray(value)) return [key, value.map(name).join(' + ')];
        return [key, typeof value === 'object' ? name(value) : value];
      }),
    );
  }
}

const ref = (from: Nameable, slug: string): EntityRef => ({ from, slug });

function groupBySlug(placed: PlacedEntity[]): Map<string, BuildSlotRef[]> {
  const groups = new Map<string, BuildSlotRef[]>();
  for (const { slug, slotRef } of placed) {
    const group = groups.get(slug);
    if (group) group.push(slotRef);
    else groups.set(slug, [slotRef]);
  }
  return groups;
}

function constraintSource(
  limits: { provenance?: Record<string, ConstraintProvenance> },
  key: string,
): RuleProvenance | undefined {
  const source = lookup(limits.provenance, key);
  return source && { status: 'banned', ...source };
}

const statusIndexes = new WeakMap<EffectiveRules, Map<string, RuleStatus>>();

/** Slug -> status, built once per rules object so repeated validation stays cheap. */
function statusIndex(rules: EffectiveRules): Map<string, RuleStatus> {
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
