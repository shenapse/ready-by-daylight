import React, { useCallback, useMemo, useState } from 'react';
import { getCatalog } from '@rbd/catalog';
import type { AnyRuleset, BuildLoadout, BuildSlotRef, BuildViolation } from '@rbd/core';
import { useI18n } from '../i18n';
import { killerGroupBadges } from '../lib/killerGroups';
import {
  getAddonAvailability,
  getEquippedSlugs,
  getPlayer,
  getPlayerRef,
  getRuleKillerSlug,
  getSlotContent,
  getSlotKind,
  getSlotSlug,
  getSurvivors,
  getTeammateSelections,
  hasOtherEmptySlot,
  KILLER_CHARACTER_SLOT,
  pickEntity,
  type PickResult,
  type PickStep,
  type PlayerRef,
  revertStep,
  setSlot,
  unequipSlot,
} from '../lib/loadout';
import type { BuildRequirements } from '../lib/requiredMarkers';
import { getSlotLabel, LoadoutTray } from './LoadoutTray';
import type { SlotPickerConfig, TeammateSelection } from './SlotPickerModal';

export interface UseSlotPickerOptions {
  build: BuildLoadout;
  onBuild: (build: BuildLoadout) => void;
  /** Undoes the last `onBuild`, for a build with a history. Otherwise taking a pick back is one more change. */
  onUndo?: () => void;
  violations: BuildViolation[];
  gameLocale: string;
  /** Survivors always face a particular killer: "any killer" is not offered. */
  opponentRequired?: boolean;
  /** Set to show the groups of each killer in the killer picker. */
  ruleset?: AnyRuleset | null;
  /** What the rules require of the build, for the list only: no slot is meant for a particular entity. */
  requirements?: BuildRequirements | null;
}

/** Fills the slots of a build with `SlotPickerModal`: which slot is open, and what it offers. */
export function useSlotPicker({
  build,
  onBuild,
  onUndo,
  violations,
  gameLocale,
  opponentRequired = false,
  ruleset = null,
  requirements = null,
}: UseSlotPickerOptions) {
  const { t } = useI18n();
  const catalog = getCatalog();
  const [activeSlot, setActiveSlot] = useState<BuildSlotRef | null>(null);
  /** The last pick from the list. */
  const [lastPick, setLastPick] = useState<PickStep | null>(null);

  const playerHeading = useCallback(
    (player: PlayerRef): string =>
      player.role === 'killer'
        ? t('crafter.killer.heading')
        : t('crafter.survivor.heading', { index: (player.survivorIndex ?? 0) + 1 }),
    [t],
  );

  const close = useCallback(() => setActiveSlot(null), []);

  const config: SlotPickerConfig | null = useMemo(() => {
    if (!activeSlot) return null;
    const getBadges = killerGroupBadges(ruleset, gameLocale);

    if (
      activeSlot.role === 'killer' &&
      (build.mode === 'solo_survivor' || build.mode === 'survivor_squad')
    ) {
      // Not a loadout slot: the killer only decides which rules apply to the Survivors.
      return {
        ...getSlotKind(KILLER_CHARACTER_SLOT),
        title: t('crafter.survivor.againstKiller'),
        role: 'killer',
        selectedSlug: build.againstKillerSlug ?? null,
        clearLabel: t('crafter.survivor.anyKiller'),
        allowClear: !opponentRequired,
        getBadges,
        onSelect: (slug) => onBuild({ ...build, againstKillerSlug: slug }),
      };
    }

    const player = getPlayer(build, activeSlot);
    if (!player) return null;

    const heading = playerHeading(activeSlot);
    const name = player.playerLabel?.trim();
    const selectedSlug = getSlotSlug(build, activeSlot);
    const slotLabel = getSlotLabel(t, activeSlot);
    const content = getSlotContent(build, activeSlot, gameLocale);

    const teammates = getTeammateSelections(build, activeSlot);
    const survivors = getSurvivors(build);
    const describeTeammates = (slug: string): TeammateSelection | undefined => {
      const indices = teammates.get(slug);
      if (!indices) return undefined;
      const players = indices
        .map((index) => {
          const teammateName = survivors[index]?.playerLabel?.trim();
          const teammate = t('crafter.survivor.heading', { index: index + 1 });
          return teammateName ? `${teammate} (${teammateName})` : teammate;
        })
        .join(', ');
      return {
        badge: indices.map((i) => t('crafter.survivor.short', { index: i + 1 })).join(', '),
        label: t('crafter.picker.teammates', { players }),
      };
    };

    const base: SlotPickerConfig = {
      ...getSlotKind(activeSlot),
      title: name ? t('crafter.survivor.named', { player: heading, name }) : heading,
      subtitle: content?.name,
      announcement: content ? `${slotLabel}: ${content.name}` : slotLabel,
      role: activeSlot.role,
      ruleKillerSlug: getRuleKillerSlug(build),
      selectedSlug,
      allowClear: false,
      ...(activeSlot.role === 'survivor' &&
        survivors.length > 1 && { getTeammates: describeTeammates }),
      onSelect: (slug) => onBuild(setSlot(build, activeSlot, slug)),
    };
    if (activeSlot.slotType === 'character') return { ...base, getBadges };

    const apply = (result: PickResult) => {
      onBuild(result.build);
      setActiveSlot(result.activeSlot);
    };
    const beforePick = lastPick && revertStep(lastPick, { build, activeSlot });
    const itemSlot: BuildSlotRef = { ...getPlayerRef(activeSlot), slotType: 'item' };
    const itemSlug = getSlotSlug(build, itemSlot);
    const addons = getAddonAvailability(build, activeSlot);
    const { ruleCategory } = base;
    return {
      ...base,
      required: ruleCategory && ruleCategory !== 'killers' ? requirements?.[ruleCategory] : undefined,
      killerSlug: getRuleKillerSlug(build),
      itemType: itemSlug ? catalog.items[itemSlug]?.itemType : undefined,
      equippedSlugs: getEquippedSlugs(build, activeSlot),
      fillsLastSlot: !hasOtherEmptySlot(build, activeSlot),
      tray: (isCompact) => (
        <LoadoutTray
          isCompact={isCompact}
          build={build}
          activeSlot={activeSlot}
          violations={violations}
          gameLocale={gameLocale}
          onActivate={setActiveSlot}
          onUnequip={(slot) => apply(unequipSlot(build, activeSlot, slot))}
        />
      ),
      ...(activeSlot.slotType === 'addon' &&
        addons !== 'available' && {
          blocked: {
            message: t(
              addons === 'no_item' ? 'crafter.picker.itemFirst' : 'crafter.picker.itemWithoutAddons',
            ),
            actionLabel: t('crafter.picker.chooseItem'),
            onAction: () => setActiveSlot(itemSlot),
          },
        }),
      onSelect: (slug) => {
        if (!slug) return;
        const after = pickEntity(build, activeSlot, slug);
        apply(after);
        setLastPick({ before: { build, activeSlot }, after });
      },
      ...(beforePick && {
        onRevertPick: () => {
          if (onUndo) onUndo();
          else onBuild(beforePick.build);
          setActiveSlot(beforePick.activeSlot);
          setLastPick(null);
        },
      }),
    };
  }, [activeSlot, lastPick, build, onBuild, onUndo, catalog.items, gameLocale, playerHeading, t, violations, opponentRequired, ruleset, requirements]);

  return { config, activeSlot, setActiveSlot, close };
}
