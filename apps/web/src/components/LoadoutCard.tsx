import React from 'react';
import { getCatalog, resolveEntityName, type EntityCategory, type ItemType, type Rarity, type SharedRole } from '@rbd/catalog';
import type { BuildSlotRef, BuildViolation, KillerBuildSlot, SurvivorBuildSlot } from '@rbd/core';
import { AlertTriangle, Plus, Skull, User } from 'lucide-react';
import { useI18n } from '../i18n';
import { getSlotViolations, rarityBorderClass } from '../lib/buildState';
import { EntityIcon } from './EntityIcon';

interface SlotButtonProps {
  label: string;
  emptyLabel: string;
  category: EntityCategory;
  slug: string | null | undefined;
  displayName?: string;
  rarity?: Rarity;
  role?: SharedRole;
  itemType?: ItemType;
  violations: BuildViolation[];
  disabled?: boolean;
  onClick: () => void;
}

export function SlotButton({
  label,
  emptyLabel,
  category,
  slug,
  displayName,
  rarity,
  role,
  itemType,
  violations,
  disabled = false,
  onClick,
}: SlotButtonProps): React.JSX.Element {
  const { t } = useI18n();
  const hasViolation = violations.length > 0;

  return (
    <button
      type="button"
      aria-haspopup="dialog"
      disabled={disabled}
      onClick={onClick}
      title={
        hasViolation
          ? violations.map((v) => t(v.i18nKey, v.i18nParams) || v.message).join('\n')
          : displayName ?? emptyLabel
      }
      className={`group relative flex items-center gap-2.5 rounded-xl border p-2 text-left transition ${
        disabled
          ? 'cursor-not-allowed border-slate-800/60 bg-[#0b0f18] opacity-50'
          : hasViolation
            ? 'border-rose-500/85 bg-rose-950/30 ring-2 ring-rose-500/50 hover:bg-rose-950/45'
            : slug
              ? `${rarityBorderClass(rarity)} bg-[#141a2b] hover:border-slate-500 hover:bg-[#192136]`
              : 'border-dashed border-slate-700/80 bg-[#0c101b] hover:border-slate-500 hover:bg-[#121828]'
      }`}
    >
      {slug ? (
        <EntityIcon
          category={category}
          slug={slug}
          rarity={rarity}
          role={role}
          itemType={itemType}
          label={displayName ?? slug}
          className="h-10 w-10 shrink-0"
        />
      ) : (
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-slate-800 bg-[#090d16] text-slate-600 group-hover:text-slate-400">
          <Plus className="h-4 w-4" />
        </div>
      )}

      <div className="min-w-0 flex-1">
        <div className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
          {label}
        </div>
        <div
          className={`truncate text-xs font-semibold ${
            hasViolation ? 'text-rose-200' : slug ? 'text-slate-100' : 'text-slate-500'
          }`}
        >
          {displayName ?? emptyLabel}
        </div>
      </div>

      {hasViolation && (
        <span className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-rose-600 text-white shadow-md shadow-rose-950/80">
          <AlertTriangle className="h-3 w-3" />
        </span>
      )}
    </button>
  );
}

export interface KillerLoadoutCardProps {
  killer: KillerBuildSlot;
  violations: BuildViolation[];
  gameLocale: string;
  showPlayerLabel?: boolean;
  onChangePlayerLabel?: (label: string) => void;
  onPickSlot: (slotRef: BuildSlotRef) => void;
}

export function KillerLoadoutCard({
  killer,
  violations,
  gameLocale,
  showPlayerLabel = false,
  onChangePlayerLabel,
  onPickSlot,
}: KillerLoadoutCardProps): React.JSX.Element {
  const { t } = useI18n();
  const catalog = getCatalog();

  const killerEntity = catalog.killers[killer.killerSlug];
  const killerName = killerEntity
    ? resolveEntityName(killerEntity, gameLocale)
    : killer.killerSlug;
  const killerCharViolations = getSlotViolations(violations, {
    role: 'killer',
    slotType: 'character',
  });

  const offeringEntity = killer.offering ? catalog.offerings[killer.offering] : undefined;

  return (
    <div className="rounded-2xl border border-rose-500/25 bg-[#111623] p-4 shadow-lg shadow-black/30">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-rose-500/35 bg-rose-500/15 text-rose-400">
            <Skull className="h-4 w-4" />
          </span>
          <h3 className="text-sm font-bold tracking-wide text-slate-100">
            {t('crafter.killer.heading')}
          </h3>
        </div>
        {showPlayerLabel && onChangePlayerLabel && (
          <input
            type="text"
            value={killer.playerLabel ?? ''}
            onChange={(e) => onChangePlayerLabel(e.target.value)}
            placeholder={t('crafter.survivor.playerLabelPlaceholder')}
            className="w-36 rounded-lg border border-slate-800 bg-[#0b0f19] px-2.5 py-1 text-xs text-slate-200 placeholder-slate-500 focus:border-rose-500/60 focus:outline-none"
          />
        )}
      </div>

      {/* Killer Character selector */}
      <div className="mb-3">
        <SlotButton
          label={t('crafter.killer.selectKiller')}
          emptyLabel={t('crafter.slot.empty')}
          category="killer"
          slug={killer.killerSlug}
          displayName={killerName}
          role="killer"
          violations={killerCharViolations}
          onClick={() => onPickSlot({ role: 'killer', slotType: 'character' })}
        />
      </div>

      {/* 4 Perks */}
      <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
        {[0, 1, 2, 3].map((idx) => {
          const slug = killer.perks[idx] ?? null;
          const entity = slug ? catalog.perks[slug] : undefined;
          const slotRef: BuildSlotRef = { role: 'killer', slotType: 'perk', slotIndex: idx };
          return (
            <SlotButton
              key={idx}
              label={t('crafter.slot.perk', { index: idx + 1 })}
              emptyLabel={t('crafter.slot.empty')}
              category="perk"
              slug={slug}
              displayName={entity ? resolveEntityName(entity, gameLocale) : slug ?? undefined}
              role="killer"
              violations={getSlotViolations(violations, slotRef)}
              onClick={() => onPickSlot(slotRef)}
            />
          );
        })}
      </div>

      {/* 2 Power Add-ons + Offering */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
        {[0, 1].map((idx) => {
          const slug = killer.addons[idx] ?? null;
          const entity = slug ? catalog.powerAddons[slug] : undefined;
          const slotRef: BuildSlotRef = { role: 'killer', slotType: 'addon', slotIndex: idx };
          return (
            <SlotButton
              key={idx}
              label={t('crafter.slot.addon', { index: idx + 1 })}
              emptyLabel={t('crafter.slot.empty')}
              category="power_addon"
              slug={slug}
              displayName={entity ? resolveEntityName(entity, gameLocale) : slug ?? undefined}
              rarity={entity?.rarity}
              role="killer"
              violations={getSlotViolations(violations, slotRef)}
              onClick={() => onPickSlot(slotRef)}
            />
          );
        })}
        <SlotButton
          label={t('crafter.slot.offering')}
          emptyLabel={t('crafter.slot.empty')}
          category="offering"
          slug={killer.offering ?? null}
          displayName={
            offeringEntity ? resolveEntityName(offeringEntity, gameLocale) : killer.offering ?? undefined
          }
          rarity={offeringEntity?.rarity}
          role={offeringEntity?.role ?? 'killer'}
          violations={getSlotViolations(violations, { role: 'killer', slotType: 'offering' })}
          onClick={() => onPickSlot({ role: 'killer', slotType: 'offering' })}
        />
      </div>
    </div>
  );
}

export interface SurvivorLoadoutCardProps {
  survivor: SurvivorBuildSlot;
  survivorIndex: number;
  violations: BuildViolation[];
  gameLocale: string;
  showPlayerLabel?: boolean;
  onChangePlayerLabel?: (label: string) => void;
  onPickSlot: (slotRef: BuildSlotRef) => void;
}

export function SurvivorLoadoutCard({
  survivor,
  survivorIndex,
  violations,
  gameLocale,
  showPlayerLabel = true,
  onChangePlayerLabel,
  onPickSlot,
}: SurvivorLoadoutCardProps): React.JSX.Element {
  const { t } = useI18n();
  const catalog = getCatalog();

  const survEntity = survivor.survivorSlug ? catalog.survivors[survivor.survivorSlug] : undefined;
  const itemEntity = survivor.item ? catalog.items[survivor.item] : undefined;
  const offeringEntity = survivor.offering ? catalog.offerings[survivor.offering] : undefined;

  return (
    <div className="rounded-2xl border border-sky-500/25 bg-[#111623] p-4 shadow-lg shadow-black/30">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-lg border border-sky-500/35 bg-sky-500/15 text-sky-400">
            <User className="h-4 w-4" />
          </span>
          <h3 className="text-sm font-bold tracking-wide text-slate-100">
            {t('crafter.survivor.heading', { index: survivorIndex + 1 })}
          </h3>
        </div>
        {showPlayerLabel && onChangePlayerLabel && (
          <input
            type="text"
            value={survivor.playerLabel ?? ''}
            onChange={(e) => onChangePlayerLabel(e.target.value)}
            placeholder={t('crafter.survivor.playerLabelPlaceholder')}
            className="w-36 rounded-lg border border-slate-800 bg-[#0b0f19] px-2.5 py-1 text-xs text-slate-200 placeholder-slate-500 focus:border-sky-500/60 focus:outline-none"
          />
        )}
      </div>

      {/* Optional Survivor Character */}
      <div className="mb-3">
        <SlotButton
          label={t('crafter.slot.character')}
          emptyLabel={t('crafter.slot.empty')}
          category="survivor"
          slug={survivor.survivorSlug ?? null}
          displayName={
            survEntity ? resolveEntityName(survEntity, gameLocale) : survivor.survivorSlug ?? undefined
          }
          role="survivor"
          violations={getSlotViolations(violations, {
            role: 'survivor',
            survivorIndex,
            slotType: 'character',
          })}
          onClick={() =>
            onPickSlot({ role: 'survivor', survivorIndex, slotType: 'character' })
          }
        />
      </div>

      {/* 4 Perks */}
      <div className="mb-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
        {[0, 1, 2, 3].map((idx) => {
          const slug = survivor.perks[idx] ?? null;
          const entity = slug ? catalog.perks[slug] : undefined;
          const slotRef: BuildSlotRef = {
            role: 'survivor',
            survivorIndex,
            slotType: 'perk',
            slotIndex: idx,
          };
          return (
            <SlotButton
              key={idx}
              label={t('crafter.slot.perk', { index: idx + 1 })}
              emptyLabel={t('crafter.slot.empty')}
              category="perk"
              slug={slug}
              displayName={entity ? resolveEntityName(entity, gameLocale) : slug ?? undefined}
              role="survivor"
              violations={getSlotViolations(violations, slotRef)}
              onClick={() => onPickSlot(slotRef)}
            />
          );
        })}
      </div>

      {/* Item + 2 Item Add-ons + Offering */}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <SlotButton
          label={t('crafter.slot.item')}
          emptyLabel={t('crafter.slot.empty')}
          category="item"
          slug={survivor.item ?? null}
          displayName={
            itemEntity ? resolveEntityName(itemEntity, gameLocale) : survivor.item ?? undefined
          }
          rarity={itemEntity?.rarity}
          role="survivor"
          itemType={itemEntity?.itemType}
          violations={getSlotViolations(violations, {
            role: 'survivor',
            survivorIndex,
            slotType: 'item',
          })}
          onClick={() => onPickSlot({ role: 'survivor', survivorIndex, slotType: 'item' })}
        />

        <SlotButton
          label={t('crafter.slot.offering')}
          emptyLabel={t('crafter.slot.empty')}
          category="offering"
          slug={survivor.offering ?? null}
          displayName={
            offeringEntity
              ? resolveEntityName(offeringEntity, gameLocale)
              : survivor.offering ?? undefined
          }
          rarity={offeringEntity?.rarity}
          role={offeringEntity?.role ?? 'survivor'}
          violations={getSlotViolations(violations, {
            role: 'survivor',
            survivorIndex,
            slotType: 'offering',
          })}
          onClick={() => onPickSlot({ role: 'survivor', survivorIndex, slotType: 'offering' })}
        />

        {[0, 1].map((idx) => {
          const slug = survivor.addons[idx] ?? null;
          const entity = slug ? catalog.itemAddons[slug] : undefined;
          const slotRef: BuildSlotRef = {
            role: 'survivor',
            survivorIndex,
            slotType: 'addon',
            slotIndex: idx,
          };
          const disabled = !itemEntity && !slug;
          return (
            <SlotButton
              key={idx}
              label={t('crafter.slot.addon', { index: idx + 1 })}
              emptyLabel={disabled ? t('crafter.slot.selectItemFirst') : t('crafter.slot.empty')}
              category="item_addon"
              slug={slug}
              displayName={entity ? resolveEntityName(entity, gameLocale) : slug ?? undefined}
              rarity={entity?.rarity}
              role="survivor"
              itemType={entity?.itemType ?? itemEntity?.itemType}
              violations={getSlotViolations(violations, slotRef)}
              disabled={disabled}
              onClick={() => onPickSlot(slotRef)}
            />
          );
        })}
      </div>
    </div>
  );
}
