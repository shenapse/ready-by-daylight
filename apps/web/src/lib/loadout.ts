import {
  getCatalog,
  resolveEntityName,
  type EntityCategory,
  type ItemType,
  type Rarity,
  type SharedRole,
} from '@rbd/catalog';
import type {
  BuildLoadout,
  BuildSlotRef,
  KillerBuildSlot,
  RuleCategory,
  SurvivorBuildSlot,
} from '@rbd/core';
import { matchesSlotRef } from './buildState';

/** Whose loadout it is. Solo Survivors have index 0. */
export type PlayerRef = Pick<BuildSlotRef, 'role' | 'survivorIndex'>;
export type SlotType = BuildSlotRef['slotType'];

/** The Killer choice of a build: for Survivors, the opponent. */
export const KILLER_CHARACTER_SLOT: BuildSlotRef = { role: 'killer', slotType: 'character' };

export function getPlayerRef(slotRef: BuildSlotRef): PlayerRef {
  return slotRef.role === 'killer'
    ? { role: 'killer' }
    : { role: 'survivor', survivorIndex: slotRef.survivorIndex ?? 0 };
}

export function getKiller(build: BuildLoadout): KillerBuildSlot | null {
  return build.mode === 'solo_killer' ? build.killer : null;
}

export function getSurvivors(build: BuildLoadout): SurvivorBuildSlot[] {
  if (build.mode === 'solo_killer') return [];
  return build.mode === 'solo_survivor' ? [build.survivor] : build.survivors;
}

/** The killer whose rules apply, if one is chosen. */
export function getRuleKillerSlug(build: BuildLoadout): string | null {
  return build.mode === 'solo_killer'
    ? build.killer.killerSlug
    : (build.againstKillerSlug ?? null);
}

/** The same build under the rules of another killer. Power add-ons of the previous killer are dropped. */
export function setRuleKillerSlug(build: BuildLoadout, killerSlug: string): BuildLoadout {
  if (getRuleKillerSlug(build) === killerSlug) return build;
  if (build.mode !== 'solo_killer') {
    return { ...build, againstKillerSlug: killerSlug };
  }
  const { powerAddons } = getCatalog();
  const addons = build.killer.addons.map((addon) =>
    addon && powerAddons[addon]?.killerSlug === killerSlug ? addon : null,
  );
  return { ...build, killer: { ...build.killer, killerSlug, addons } };
}

/** Null when the build's mode has no such player. */
export function getPlayer(
  build: BuildLoadout,
  player: PlayerRef,
): KillerBuildSlot | SurvivorBuildSlot | null {
  return player.role === 'killer'
    ? getKiller(build)
    : (getSurvivors(build)[player.survivorIndex ?? 0] ?? null);
}

function updatePlayer(
  build: BuildLoadout,
  player: PlayerRef,
  update: {
    killer: (slot: KillerBuildSlot) => KillerBuildSlot;
    survivor: (slot: SurvivorBuildSlot) => SurvivorBuildSlot;
  },
): BuildLoadout {
  if (player.role === 'killer') {
    return build.mode === 'solo_killer'
      ? { ...build, killer: update.killer(build.killer) }
      : build;
  }
  if (build.mode === 'solo_killer') return build;
  const index = player.survivorIndex ?? 0;
  if (build.mode === 'solo_survivor') {
    return index === 0 ? { ...build, survivor: update.survivor(build.survivor) } : build;
  }
  return {
    ...build,
    survivors: build.survivors.map((slot, i) => (i === index ? update.survivor(slot) : slot)),
  };
}

export function setPlayerLabel(
  build: BuildLoadout,
  player: PlayerRef,
  playerLabel: string | undefined,
): BuildLoadout {
  return updatePlayer(build, player, {
    killer: (slot) => ({ ...slot, playerLabel }),
    survivor: (slot) => ({ ...slot, playerLabel }),
  });
}

// --- Slots -----------------------------------------------------------------

/** A player's loadout slots in display order. The Killer choice is not part of the loadout. */
export function listLoadoutSlots(player: PlayerRef): BuildSlotRef[] {
  const indexed = (slotType: SlotType, count: number): BuildSlotRef[] =>
    Array.from({ length: count }, (_, slotIndex) => ({ ...player, slotType, slotIndex }));
  return [
    ...indexed('perk', 4),
    ...(player.role === 'survivor' ? [{ ...player, slotType: 'item' as const }] : []),
    ...indexed('addon', 2),
    { ...player, slotType: 'offering' },
  ];
}

export function getSlotSlug(build: BuildLoadout, slotRef: BuildSlotRef): string | null {
  const player = getPlayer(build, slotRef);
  if (!player) return null;
  switch (slotRef.slotType) {
    case 'character':
      return 'killerSlug' in player ? player.killerSlug : null;
    case 'perk':
      return player.perks[slotRef.slotIndex ?? 0] ?? null;
    case 'addon':
      return player.addons[slotRef.slotIndex ?? 0] ?? null;
    case 'item':
      return ('item' in player ? player.item : null) ?? null;
    case 'offering':
      return player.offering ?? null;
  }
}

/** Fills or empties (null) one slot. Add-ons that no longer fit the item or killer are dropped. */
export function setSlot(
  build: BuildLoadout,
  slotRef: BuildSlotRef,
  slug: string | null,
): BuildLoadout {
  const catalog = getCatalog();
  const index = slotRef.slotIndex ?? 0;
  const replace = (values: (string | null)[]) => values.map((v, i) => (i === index ? slug : v));

  const setShared = <T extends KillerBuildSlot | SurvivorBuildSlot>(slot: T): T => {
    switch (slotRef.slotType) {
      case 'perk':
        return { ...slot, perks: replace(slot.perks) };
      case 'addon':
        return { ...slot, addons: replace(slot.addons) };
      case 'offering':
        return { ...slot, offering: slug };
      default:
        return slot;
    }
  };

  return updatePlayer(build, slotRef, {
    killer: (slot) => {
      if (slotRef.slotType !== 'character') return setShared(slot);
      if (!slug) return slot;
      return {
        ...slot,
        killerSlug: slug,
        addons: slot.addons.map((a) =>
          a && catalog.powerAddons[a]?.killerSlug === slug ? a : null,
        ),
      };
    },
    survivor: (slot) => {
      if (slotRef.slotType !== 'item') return setShared(slot);
      const itemType = slug ? catalog.items[slug]?.itemType : undefined;
      return {
        ...slot,
        item: slug,
        addons: slot.addons.map((a) =>
          a && itemType && catalog.itemAddons[a]?.itemType === itemType ? a : null,
        ),
      };
    },
  });
}

/** This player's slots that take the same kind of entity, such as all four perk slots. */
function listSiblingSlots(slotRef: BuildSlotRef): BuildSlotRef[] {
  return listLoadoutSlots(getPlayerRef(slotRef)).filter((s) => s.slotType === slotRef.slotType);
}

/** What the player has equipped in slots of this kind. */
export function getEquippedSlugs(build: BuildLoadout, slotRef: BuildSlotRef): Set<string> {
  return new Set(listSiblingSlots(slotRef).flatMap((slot) => getSlotSlug(build, slot) ?? []));
}

/** Whether a slot of this kind other than this one is still to be filled. */
export function hasOtherEmptySlot(build: BuildLoadout, slotRef: BuildSlotRef): boolean {
  return listSiblingSlots(slotRef).some(
    (slot) => !matchesSlotRef(slot, slotRef) && !getSlotSlug(build, slot),
  );
}

export interface PickResult {
  build: BuildLoadout;
  /** The slot that the next pick fills. */
  activeSlot: BuildSlotRef;
}

/**
 * Applies a click on an entity in the picker: unequips it if this player has it, otherwise puts it
 * in the active slot and moves on to the next empty slot of that kind, if there is one.
 */
export function pickEntity(
  build: BuildLoadout,
  activeSlot: BuildSlotRef,
  slug: string,
): PickResult {
  const siblings = listSiblingSlots(activeSlot);
  const holding = siblings.filter((slot) => getSlotSlug(build, slot) === slug);
  if (holding.length > 0) {
    // Imported builds can hold duplicates, so more than one slot may have to go.
    return holding.reduce<PickResult>(
      (result, slot) => unequipSlot(result.build, result.activeSlot, slot),
      { build, activeSlot },
    );
  }

  const next = setSlot(build, activeSlot, slug);
  const from = siblings.findIndex((slot) => matchesSlotRef(slot, activeSlot));
  const inOrder = [...siblings.slice(from + 1), ...siblings.slice(0, from + 1)];
  return {
    build: next,
    activeSlot: inOrder.find((slot) => !getSlotSlug(next, slot)) ?? activeSlot,
  };
}

/** A change to a build and to the slot that the next pick fills, as whole states to go back to. */
export interface PickStep {
  before: PickResult;
  after: PickResult;
}

/**
 * What to go back to, or null once anything else has changed the build or activated a slot. Compares by
 * identity: going back must not undo a later change along with the step.
 */
export function revertStep(step: PickStep, current: PickResult): PickResult | null {
  return step.after.build === current.build && step.after.activeSlot === current.activeSlot
    ? step.before
    : null;
}

/** Empties a slot. The next pick goes there, unless the active slot is empty or of another kind. */
export function unequipSlot(
  build: BuildLoadout,
  activeSlot: BuildSlotRef,
  slot: BuildSlotRef,
): PickResult {
  const next = setSlot(build, slot, null);
  const takeOver = slot.slotType === activeSlot.slotType && getSlotSlug(next, activeSlot) !== null;
  return { build: next, activeSlot: takeOver ? slot : activeSlot };
}

/**
 * Empties the one slot that was asked for, with the add-ons that go with it. Null when there is nothing to
 * empty: a Killer build always has its Killer, while Survivors can do without a particular opponent.
 */
export function emptySlot(build: BuildLoadout, slot: BuildSlotRef): BuildLoadout | null {
  if (slot.slotType !== 'character') return getSlotSlug(build, slot) ? setSlot(build, slot, null) : null;
  return build.mode !== 'solo_killer' && build.againstKillerSlug ? { ...build, againstKillerSlug: null } : null;
}

/** For each entity of this kind, the indices of the other Survivors on the team who have it. */
export function getTeammateSelections(
  build: BuildLoadout,
  slotRef: BuildSlotRef,
): Map<string, number[]> {
  const selections = new Map<string, number[]>();
  if (slotRef.role === 'killer') return selections;
  getSurvivors(build).forEach((_, survivorIndex) => {
    if (survivorIndex === (slotRef.survivorIndex ?? 0)) return;
    for (const slug of getEquippedSlugs(build, { ...slotRef, survivorIndex })) {
      selections.set(slug, [...(selections.get(slug) ?? []), survivorIndex]);
    }
  });
  return selections;
}

// --- Swapping two slots ----------------------------------------------------

/** Identifies a slot in the page, for `parseSlotKey`. */
export function getSlotKey({ role, survivorIndex = 0, slotType, slotIndex = 0 }: BuildSlotRef): string {
  return [role, survivorIndex, slotType, slotIndex].join(':');
}

/** Null when the build has no such loadout slot. */
export function parseSlotKey(build: BuildLoadout, key: string): BuildSlotRef | null {
  const players: PlayerRef[] = [
    { role: 'killer' },
    ...getSurvivors(build).map((_, survivorIndex) => ({ role: 'survivor' as const, survivorIndex })),
  ];
  const slots = players.filter((player) => getPlayer(build, player)).flatMap(listLoadoutSlots);
  return slots.find((slot) => getSlotKey(slot) === key) ?? null;
}

/**
 * Whether what is in `from` can trade places with `to`, which may be empty. Never creates a build
 * that the picker would not: no perk or add-on twice on a player, and no add-on without its item.
 */
export function canSwapSlots(build: BuildLoadout, from: BuildSlotRef, to: BuildSlotRef): boolean {
  if (from.role !== to.role || from.slotType !== to.slotType || from.slotType === 'character') return false;
  if (getSlotKey(from) === getSlotKey(to)) return false;
  if (!getSlotSlug(build, from) || !getPlayer(build, to)) return false;
  if ((from.survivorIndex ?? 0) === (to.survivorIndex ?? 0)) return true;

  const accepts = (target: BuildSlotRef, slug: string | null): boolean => {
    if (!slug || target.slotType === 'item' || target.slotType === 'offering') return true;
    const others = listSiblingSlots(target).filter((slot) => getSlotKey(slot) !== getSlotKey(target));
    if (others.some((slot) => getSlotSlug(build, slot) === slug)) return false;
    if (target.slotType !== 'addon') return true;
    const { items, itemAddons } = getCatalog();
    const item = getSlotSlug(build, { ...getPlayerRef(target), slotType: 'item' });
    return item !== null && items[item]?.itemType === itemAddons[slug]?.itemType;
  };
  return accepts(to, getSlotSlug(build, from)) && accepts(from, getSlotSlug(build, to));
}

/** Trades the contents of two slots. Items take their add-ons along. */
export function swapSlots(build: BuildLoadout, from: BuildSlotRef, to: BuildSlotRef): BuildLoadout {
  if (!canSwapSlots(build, from, to)) return build;
  if (from.slotType !== 'item') {
    const moved = getSlotSlug(build, from);
    return setSlot(setSlot(build, from, getSlotSlug(build, to)), to, moved);
  }
  const survivors = getSurvivors(build);
  const give = (target: BuildSlotRef, source: SurvivorBuildSlot) => (current: BuildLoadout) =>
    updatePlayer(current, target, {
      killer: (slot) => slot,
      survivor: (slot) => ({ ...slot, item: source.item, addons: source.addons }),
    });
  const first = survivors[from.survivorIndex ?? 0]!;
  const second = survivors[to.survivorIndex ?? 0]!;
  return give(to, first)(give(from, second)(build));
}

// --- Clearing a player -----------------------------------------------------

/** The Killer choice doesn't count, because clearing keeps it. */
export function isPlayerEmpty(build: BuildLoadout, player: PlayerRef): boolean {
  return listLoadoutSlots(player).every((slot) => !getSlotSlug(build, slot));
}

/** Empties a player's loadout, but keeps the name and the Killer choice. */
export function clearPlayer(build: BuildLoadout, player: PlayerRef): BuildLoadout {
  const empty = { perks: [null, null, null, null], addons: [null, null], offering: null };
  return updatePlayer(build, player, {
    killer: (slot) => ({ ...slot, ...empty }),
    survivor: (slot) => ({ ...slot, ...empty, item: null }),
  });
}

// --- Catalog ---------------------------------------------------------------

export interface SlotKind {
  category: EntityCategory;
  ruleCategory?: RuleCategory | 'killers';
}

const SLOT_KINDS: Record<BuildSlotRef['role'], Record<SlotType, SlotKind>> = {
  killer: {
    character: { category: 'killer', ruleCategory: 'killers' },
    perk: { category: 'perk', ruleCategory: 'killer_perks' },
    item: { category: 'item' },
    addon: { category: 'power_addon', ruleCategory: 'killer_power_addons' },
    offering: { category: 'offering', ruleCategory: 'killer_offerings' },
  },
  survivor: {
    // Survivor builds don't include a character.
    character: { category: 'survivor' },
    perk: { category: 'perk', ruleCategory: 'survivor_perks' },
    item: { category: 'item', ruleCategory: 'survivor_items' },
    addon: { category: 'item_addon', ruleCategory: 'survivor_item_addons' },
    offering: { category: 'offering', ruleCategory: 'survivor_offerings' },
  },
};

export function getSlotKind(slotRef: BuildSlotRef): SlotKind {
  return SLOT_KINDS[slotRef.role][slotRef.slotType];
}

export interface SlotContent {
  category: EntityCategory;
  slug: string;
  name: string;
  role: SharedRole;
  rarity?: Rarity;
  itemType?: ItemType;
}

/** What is in a slot, ready for display. Null when it is empty. */
export function getSlotContent(
  build: BuildLoadout,
  slotRef: BuildSlotRef,
  locale: string,
): SlotContent | null {
  const slug = getSlotSlug(build, slotRef);
  if (!slug) return null;
  const { category } = getSlotKind(slotRef);
  const catalog = getCatalog();
  const base = { category, slug, role: slotRef.role };
  const named = (entity: Parameters<typeof resolveEntityName>[0] | undefined) =>
    entity ? resolveEntityName(entity, locale) : slug;
  switch (category) {
    case 'killer':
      return { ...base, name: named(catalog.killers[slug]) };
    case 'perk':
      return { ...base, name: named(catalog.perks[slug]) };
    case 'item': {
      const item = catalog.items[slug];
      return { ...base, name: named(item), rarity: item?.rarity, itemType: item?.itemType };
    }
    case 'item_addon': {
      const addon = catalog.itemAddons[slug];
      return { ...base, name: named(addon), rarity: addon?.rarity, itemType: addon?.itemType };
    }
    case 'power_addon': {
      const addon = catalog.powerAddons[slug];
      return { ...base, name: named(addon), rarity: addon?.rarity };
    }
    case 'offering': {
      const offering = catalog.offerings[slug];
      return {
        ...base,
        name: named(offering),
        rarity: offering?.rarity,
        role: offering?.role ?? slotRef.role,
      };
    }
    default:
      return { ...base, name: slug };
  }
}

export type AddonAvailability = 'available' | 'no_item' | 'item_without_addons';

/** Item add-ons depend on the equipped item, and some items take none. */
export function getAddonAvailability(build: BuildLoadout, player: PlayerRef): AddonAvailability {
  if (player.role === 'killer') return 'available';
  const catalog = getCatalog();
  const slug = getSlotSlug(build, { ...player, slotType: 'item' });
  const itemType = slug ? catalog.items[slug]?.itemType : undefined;
  if (!itemType) return 'no_item';
  return Object.values(catalog.itemAddons).some((addon) => addon.itemType === itemType)
    ? 'available'
    : 'item_without_addons';
}
