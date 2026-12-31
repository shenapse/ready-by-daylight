import React from 'react';
import type { BuildLoadout, BuildSlotRef, BuildViolation } from '@rbd/core';
import { AlertTriangle, Plus, X } from 'lucide-react';
import { useI18n } from '../i18n';
import {
  getSlotViolations,
  localizeViolation,
  matchesSlotRef,
} from '../lib/buildState';
import { getPlayerRef, getSlotContent, getSlotKey, listLoadoutSlots } from '../lib/loadout';
import { EntityIcon } from './EntityIcon';

export interface LoadoutTrayProps {
  build: BuildLoadout;
  /** The slot that the next pick fills. Its player's whole loadout is shown. */
  activeSlot: BuildSlotRef;
  violations: BuildViolation[];
  gameLocale: string;
  onActivate: (slotRef: BuildSlotRef) => void;
  onUnequip: (slotRef: BuildSlotRef) => void;
  /** One row of the slots like the active one, only to choose among them. */
  isCompact?: boolean;
}

/** A player's loadout as compact slots, shown above the picker list. */
export function LoadoutTray({
  build,
  activeSlot,
  violations,
  gameLocale,
  onActivate,
  onUnequip,
  isCompact = false,
}: LoadoutTrayProps): React.JSX.Element {
  const { t } = useI18n();
  const slots = listLoadoutSlots(getPlayerRef(activeSlot)).filter(
    (slot) => !isCompact || slot.slotType === activeSlot.slotType,
  );

  return (
    <div
      role="group"
      aria-label={t('crafter.picker.tray')}
      className="picker-tray"
      style={
        isCompact ? { gridTemplateColumns: `repeat(${slots.length}, minmax(0, 1fr))` } : undefined
      }
    >
      {slots.map((slotRef) => {
        const content = getSlotContent(build, slotRef, gameLocale);
        const slotViolations = getSlotViolations(violations, slotRef);
        const violationText = slotViolations.map((v) => localizeViolation(t, v)).join('\n');
        const isActive = matchesSlotRef(slotRef, activeSlot);
        const label = getSlotLabel(t, slotRef);
        return (
          <div
            key={`${slotRef.slotType}-${slotRef.slotIndex ?? 0}`}
            data-slot={getSlotKey(slotRef)}
            className="relative flex h-[2.875rem] min-w-0 sm:h-[3.25rem] short:h-[2.875rem]"
          >
            <button
              type="button"
              data-tray-slot=""
              aria-current={isActive ? 'true' : undefined}
              onClick={() => onActivate(slotRef)}
              title={violationText || content?.name || label}
              className={`flex min-w-0 flex-1 items-center gap-2 rounded-lg border p-1 text-left transition ${
                slotViolations.length > 0
                  ? 'border-rose-500/85 bg-rose-950/40'
                  : content
                    ? 'border-slate-700/80 bg-[#141a2b] hover:bg-[#192136]'
                    : 'border-dashed border-slate-700 bg-[#0c101b] hover:bg-[#121828]'
              } ${content && !isCompact ? 'sm:pr-7' : ''} ${isActive ? 'ring-2 ring-white' : ''}`}
            >
              <span className={`relative shrink-0 ${content ? '' : 'max-sm:hidden'}`}>
                {content ? (
                  <EntityIcon
                    category={content.category}
                    slug={content.slug}
                    rarity={content.rarity}
                    role={content.role}
                    itemType={content.itemType}
                    label={content.name}
                    alt=""
                    className="h-9 w-9"
                  />
                ) : (
                  <span className="flex h-9 w-6 items-center justify-center text-slate-400">
                    <Plus className="h-4 w-4" />
                  </span>
                )}
                {slotViolations.length > 0 && (
                  <span className="absolute -left-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full bg-rose-600 text-white">
                    <AlertTriangle className="h-2.5 w-2.5" />
                  </span>
                )}
              </span>
              {/* Phones (in either orientation) only have room for the icon of a filled slot. */}
              <span className={`min-w-0 flex-1 ${content ? 'max-sm:sr-only short:sr-only' : ''}`}>
                <span
                  className={`block text-xs font-semibold leading-tight text-slate-400 ${content ? '' : 'max-sm:text-center'}`}
                >
                  {label}
                </span>
                {content && (
                  <span className="line-clamp-2 text-xs font-semibold leading-tight text-slate-100">
                    {content.name}
                  </span>
                )}
                {violationText && <span className="sr-only">{violationText}</span>}
              </span>
            </button>
            {content && !isCompact && (
              <button
                type="button"
                onClick={(e) => {
                  // This button is about to disappear, so hand focus to its slot.
                  (e.currentTarget.previousElementSibling as HTMLElement | null)?.focus();
                  onUnequip(slotRef);
                }}
                aria-label={t('crafter.picker.unequip', { name: content.name })}
                title={t('crafter.picker.unequip', { name: content.name })}
                className="absolute inset-y-0 right-0 flex w-7 items-center justify-center rounded-r-lg text-slate-400 hover:bg-rose-950/80 hover:text-rose-200"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Such as "Perk 2" or "Item". */
export function getSlotLabel(
  t: (key: string, params?: Record<string, string | number>) => string,
  { slotType, slotIndex = 0 }: BuildSlotRef,
): string {
  return t(`crafter.slot.${slotType}`, { index: slotIndex + 1 });
}
