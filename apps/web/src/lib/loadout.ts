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

export function getPlayerRef(slotRef: BuildSlotRef): PlayerRef {
  return slotRef.role === 'killer'
    ? { role: 'killer' }
    : { role: 'survivor', survivorIndex: slotRef.survivorIndex ?? 0 };
}

export function getKiller(build: BuildLoadout): KillerBuildSlot | null {
  return build.mode === 'solo_killer' || build.mode === 'full_squad' ? build.killer : null;
}

export function getSurvivors(build: BuildLoadout): SurvivorBuildSlot[] {
  if (build.mode === 'solo_killer') return [];
  return build.mode === 'solo_survivor' ? [build.survivor] : build.survivors;
}

/** The killer whose rules apply, if one is chosen. */
export function getRuleKillerSlug(build: BuildLoadout): string | null {
  return build.mode === 'solo_killer' || build.mode === 'full_squad'
    ? build.killer.killerSlug
    : (build.againstKillerSlug ?? null);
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
    return build.mode === 'solo_killer' || build.mode === 'full_squad'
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
  playerLabel: string,
): BuildLoadout {
  return updatePlayer(build, player, {
    killer: (slot) => ({ ...slot, playerLabel }),
    survivor: (slot) => ({ ...slot, playerLabel }),
  });
}

// --- Slots -----------------------------------------------------------------

/** A player's loadout slots in display order. The character is not part of the loadout. */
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
      return ('killerSlug' in player ? player.killerSlug : player.survivorSlug) ?? null;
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
      if (slotRef.slotType === 'character') return { ...slot, survivorSlug: slug };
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
  const slots = slotRef.slotType === 'character' ? [slotRef] : listSiblingSlots(slotRef);
  return new Set(slots.flatMap((slot) => getSlotSlug(build, slot) ?? []));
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

// --- Clearing a player -----------------------------------------------------

/** The Killer choice doesn't count, because clearing keeps it. */
export function isPlayerEmpty(build: BuildLoadout, player: PlayerRef): boolean {
  const slots = listLoadoutSlots(player);
  if (player.role === 'survivor') slots.push({ ...player, slotType: 'character' });
  return slots.every((slot) => !getSlotSlug(build, slot));
}

/** Empties a player's loadout and Survivor character, but keeps the name and the Killer choice. */
export function clearPlayer(build: BuildLoadout, player: PlayerRef): BuildLoadout {
  const empty = { perks: [null, null, null, null], addons: [null, null], offering: null };
  return updatePlayer(build, player, {
    killer: (slot) => ({ ...slot, ...empty }),
    survivor: (slot) => ({ ...slot, ...empty, survivorSlug: null, item: null }),
  });
}

// --- Catalog ---------------------------------------------------------------

export interface SlotKind {
  category: EntityCategory;
  /** Survivor characters have no rules. */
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
    case 'survivor':
      return { ...base, name: named(catalog.survivors[slug]) };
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
