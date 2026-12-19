import React from 'react';
import type { BuildLoadout, BuildSlotRef, BuildViolation } from '@rbd/core';
import { AlertTriangle, Eraser, Plus, Skull, User } from 'lucide-react';
import { useI18n } from '../i18n';
import { getSlotViolations, localizeViolation, rarityBorderClass } from '../lib/buildState';
import {
  getAddonAvailability,
  getPlayer,
  getSlotContent,
  isPlayerEmpty,
  type PlayerRef,
  type SlotContent,
} from '../lib/loadout';
import { EntityIcon } from './EntityIcon';

interface SlotButtonProps {
  label: string;
  emptyLabel: string;
  content: SlotContent | null;
  violations: BuildViolation[];
  disabled?: boolean;
  onClick: () => void;
}

export function SlotButton({
  label,
  emptyLabel,
  content,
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
          ? violations.map((v) => localizeViolation(t, v)).join('\n')
          : (content?.name ?? emptyLabel)
      }
      className={`loadout-slot group relative flex min-w-0 items-center rounded-xl border text-left transition ${
        disabled
          ? 'cursor-not-allowed border-slate-800/60 bg-[#0b0f18] opacity-50'
          : hasViolation
            ? 'border-rose-500/85 bg-rose-950/30 ring-2 ring-rose-500/50 hover:bg-rose-950/45'
            : content
              ? `${rarityBorderClass(content.rarity)} bg-[#141a2b] hover:border-slate-500 hover:bg-[#192136]`
              : 'border-dashed border-slate-700/80 bg-[#0c101b] hover:border-slate-500 hover:bg-[#121828]'
      }`}
    >
      {content ? (
        <EntityIcon
          category={content.category}
          slug={content.slug}
          rarity={content.rarity}
          role={content.role}
          itemType={content.itemType}
          label={content.name}
          alt=""
          className="loadout-slot-icon"
        />
      ) : (
        <div className="loadout-slot-icon flex items-center justify-center rounded-lg border border-slate-800 bg-[#090d16] text-slate-600 group-hover:text-slate-400">
          <Plus className="h-2/5 w-2/5" />
        </div>
      )}

      <div className="min-w-0 flex-1">
        <div className="loadout-slot-label font-semibold uppercase tracking-wider text-slate-400">
          {label}
        </div>
        <div
          className={`loadout-slot-name font-semibold ${
            hasViolation ? 'text-rose-200' : content ? 'text-slate-100' : 'text-slate-500'
          }`}
        >
          {content?.name ?? emptyLabel}
        </div>
      </div>

      {hasViolation && (
        <span className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-rose-600 text-white shadow-md shadow-rose-950/80">
          <AlertTriangle className="h-3 w-3" aria-hidden="true" />
          <span className="sr-only">{t('crafter.slot.violation')}</span>
        </span>
      )}
    </button>
  );
}

export interface LoadoutCardProps {
  build: BuildLoadout;
  player: PlayerRef;
  violations: BuildViolation[];
  gameLocale: string;
  onChangePlayerLabel: (label: string) => void;
  onClear: () => void;
  onPickSlot: (slotRef: BuildSlotRef) => void;
}

/** One player's character and loadout. Renders nothing when the build has no such player. */
export function LoadoutCard({
  build,
  player,
  violations,
  gameLocale,
  onChangePlayerLabel,
  onClear,
  onPickSlot,
}: LoadoutCardProps): React.JSX.Element | null {
  const { t } = useI18n();
  const slot = getPlayer(build, player);
  if (!slot) return null;

  const isKiller = player.role === 'killer';
  const heading = isKiller
    ? t('crafter.killer.heading')
    : t('crafter.survivor.heading', { index: (player.survivorIndex ?? 0) + 1 });
  const addons = getAddonAvailability(build, player);

  const renderSlot = (
    slotType: BuildSlotRef['slotType'],
    label: string,
    slotIndex?: number,
  ): React.JSX.Element => {
    const slotRef: BuildSlotRef = {
      ...player,
      slotType,
      ...(slotIndex !== undefined && { slotIndex }),
    };
    const content = getSlotContent(build, slotRef, gameLocale);
    const needsItem = slotType === 'addon' && addons === 'no_item';
    return (
      <SlotButton
        key={`${slotType}-${slotIndex ?? 0}`}
        label={label}
        emptyLabel={needsItem ? t('crafter.slot.selectItemFirst') : t('crafter.slot.empty')}
        content={content}
        violations={getSlotViolations(violations, slotRef)}
        disabled={needsItem && !content}
        onClick={() => onPickSlot(slotRef)}
      />
    );
  };
  const addonSlots = [0, 1].map((i) =>
    renderSlot('addon', t('crafter.slot.addon', { index: i + 1 }), i),
  );
  const offeringSlot = renderSlot('offering', t('crafter.slot.offering'));

  return (
    <section
      aria-label={heading}
      className={`@container rounded-2xl border bg-[#111623] p-4 shadow-lg shadow-black/30 ${
        isKiller ? 'border-rose-500/25' : 'border-sky-500/25'
      }`}
    >
      <div className="mb-3 flex items-center gap-2">
        <span
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${
            isKiller
              ? 'border-rose-500/35 bg-rose-500/15 text-rose-400'
              : 'border-sky-500/35 bg-sky-500/15 text-sky-400'
          }`}
        >
          {isKiller ? <Skull className="h-4 w-4" /> : <User className="h-4 w-4" />}
        </span>
        <h3 className="mr-auto shrink-0 text-sm font-bold tracking-wide text-slate-100">
          {heading}
        </h3>
        <input
          type="text"
          value={slot.playerLabel ?? ''}
          onChange={(e) => onChangePlayerLabel(e.target.value)}
          aria-label={`${heading}: ${t('crafter.survivor.playerLabelPlaceholder')}`}
          placeholder={t('crafter.survivor.playerLabelPlaceholder')}
          className="w-40 min-w-0 rounded-lg border border-slate-800 bg-[#0b0f19] px-2.5 py-1 text-xs text-slate-200 placeholder-slate-500 focus:border-slate-500 focus:outline-none"
        />
        <button
          type="button"
          disabled={isPlayerEmpty(build, player)}
          onClick={onClear}
          aria-label={t('crafter.actions.clearPlayerLabel', { player: heading })}
          title={t('crafter.actions.clearPlayerLabel', { player: heading })}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2 py-1 text-xs font-medium text-slate-200 transition enabled:hover:border-rose-500/50 enabled:hover:text-rose-200 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Eraser className="h-4 w-4" />
          <span className="hidden @xs:inline">{t('crafter.actions.clearPlayer')}</span>
        </button>
      </div>

      <div className="space-y-3">
        <div className="grid">
          {renderSlot(
            'character',
            isKiller ? t('crafter.killer.selectKiller') : t('crafter.slot.character'),
          )}
        </div>
        <div className="loadout-slots">
          {[0, 1, 2, 3].map((i) => renderSlot('perk', t('crafter.slot.perk', { index: i + 1 }), i))}
        </div>
        {isKiller ? (
          <div className="loadout-slots" style={{ '--slot-columns': 3, '--slot-min': '8.5rem' } as React.CSSProperties}>
            {addonSlots}
            {offeringSlot}
          </div>
        ) : (
          <div className="loadout-slots">
            {renderSlot('item', t('crafter.slot.item'))}
            {offeringSlot}
            {addonSlots}
          </div>
        )}
      </div>
    </section>
  );
}
