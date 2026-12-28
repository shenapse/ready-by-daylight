import React from 'react';
import type { BuildLoadout, BuildSlotRef, BuildViolation } from '@rbd/core';
import { isRequirementShortage } from '@rbd/sheet';
import { AlertTriangle, Eraser, Plus, Skull, User } from 'lucide-react';
import { useI18n } from '../i18n';
import { getSlotViolations, localizeViolation, rarityBorderClass } from '../lib/buildState';
import type { EntityView } from '../lib/entityView';
import {
  getAddonAvailability,
  getPlayer,
  getSlotContent,
  getSlotKey,
  isPlayerEmpty,
  type PlayerRef,
  type SlotContent,
} from '../lib/loadout';
import { EntityIcon } from './EntityIcon';
import { IconButton } from './IconButton';
import type { SlotSwap, SlotSwapState } from './useSlotSwap';

type SlotKind = BuildSlotRef['slotType'];

type Point = readonly [number, number];

const BEVEL_SQUARE: readonly Point[] = [
  [18, 4], [82, 4], [96, 18], [96, 82], [82, 96], [18, 96], [4, 82], [4, 18],
];

/** The outlines of the Build Sheet's slots, in a 100 × 100 box. */
const SLOT_OUTLINES: Record<SlotKind, readonly Point[] | string> = {
  // The perk icons are squares turned 45°.
  perk: [[50, 4], [96, 50], [50, 96], [4, 50]],
  item: BEVEL_SQUARE,
  addon: BEVEL_SQUARE,
  offering: [[50, 3], [90.7, 26.5], [90.7, 73.5], [50, 97], [9.3, 73.5], [9.3, 26.5]],
  // The Killer's shield has curved sides.
  character: 'M50 4 L90 16.6 L90 56.4 Q84 84 50 96 Q16 84 10 56.4 L10 16.6 Z',
};

/** One dash and one gap, as on the Build Sheet, in the units of the 100 × 100 box. */
const DASH_PERIOD = 6;

/**
 * Dashes each side on its own, a whole number of times with half a dash at each end, so that
 * every corner gets one dash bent around it instead of wherever the pattern happens to fall.
 */
function DashedEdges({ points }: { points: readonly Point[] }): React.JSX.Element {
  return (
    <>
      {points.map(([x1, y1], i) => {
        const [x2, y2] = points[(i + 1) % points.length]!;
        const periods = Math.max(1, Math.round(Math.hypot(x2 - x1, y2 - y1) / DASH_PERIOD));
        return (
          <line
            key={i}
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            pathLength={periods * 2}
            strokeDasharray="1 1"
            strokeDashoffset={0.5}
          />
        );
      })}
    </>
  );
}

/** An empty slot, in the shape of what it holds, drawn as the Build Sheet draws it. */
function EmptySlotShape({
  kind,
  hasViolation,
}: {
  kind: SlotKind;
  hasViolation: boolean;
}): React.JSX.Element {
  const outline = SLOT_OUTLINES[kind];
  const area =
    typeof outline === 'string' ? (
      <path d={outline} />
    ) : (
      <polygon points={outline.map((point) => point.join(',')).join(' ')} />
    );
  return (
    <span aria-hidden="true" className="loadout-slot-icon relative flex items-center justify-center">
      <svg
        viewBox="0 0 100 100"
        className="absolute inset-0 h-full w-full overflow-visible"
        strokeWidth={2.2}
      >
        {hasViolation ? (
          <g className="fill-rose-950/40 stroke-rose-500" strokeWidth={3}>
            {area}
          </g>
        ) : (
          <>
            <g className="fill-[#0b1120] stroke-none transition-colors group-hover:fill-[#121828]">
              {area}
            </g>
            <g className="fill-none stroke-[#3b4a5f] transition-colors group-hover:stroke-slate-500">
              {typeof outline === 'string' ? (
                <path d={outline} strokeDasharray="3 3" />
              ) : (
                <DashedEdges points={outline} />
              )}
            </g>
          </>
        )}
      </svg>
      <Plus
        strokeWidth={1.75}
        className="relative h-[30%] w-[30%] text-slate-500/60 transition-colors group-hover:text-slate-200"
      />
    </span>
  );
}

/** An empty slot that is only read: a plain dashed outline, because long lists have hundreds of them. */
export function SlotOutline({ kind, hasViolation, label }: { kind: SlotKind; hasViolation: boolean; label?: string }): React.JSX.Element {
  const outline = SLOT_OUTLINES[kind];
  return (
    <svg
      viewBox="0 0 100 100"
      {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
      className={`h-full w-full overflow-visible ${hasViolation ? 'fill-rose-950/40 stroke-rose-500' : 'fill-[#0b1120] stroke-[#3b4a5f]'}`}
      strokeWidth={4}
      strokeDasharray={hasViolation ? undefined : '4 4'}
    >
      {typeof outline === 'string' ? <path d={outline} /> : <polygon points={outline.join(' ')} />}
    </svg>
  );
}

const SWAP_CLASSES: Record<SlotSwapState, string> = {
  source: 'outline-2 outline-offset-2 outline-sky-400',
  target: 'outline-2 outline-dashed outline-offset-2 outline-sky-500/60',
  over: 'outline-2 outline-offset-2 outline-sky-300 brightness-150',
  blocked: 'opacity-35',
};

interface SlotButtonProps {
  /** Gives an empty slot its shape. */
  kind: SlotKind;
  label: string;
  emptyLabel: string;
  content: SlotContent | null;
  violations: BuildViolation[];
  disabled?: boolean;
  /** Secondary slots (Survivor item, add-ons, offering) render smaller than perks. */
  secondary?: boolean;
  /** Defaults to "detailed". */
  view?: EntityView;
  /** Set when the content can be swapped with that of another slot: see `useSlotSwap`. */
  swap?: { key: string; active: boolean; state?: SlotSwapState };
  /** Shows the content without offering to change it: it is chosen somewhere else. */
  readOnly?: boolean;
  onClick: () => void;
}

export function SlotButton({
  kind,
  label,
  emptyLabel,
  content,
  violations,
  disabled = false,
  secondary = false,
  view = 'detailed',
  swap,
  readOnly = false,
  onClick,
}: SlotButtonProps): React.JSX.Element {
  const { t } = useI18n();
  const hasViolation = violations.length > 0;
  const swapClass = swap?.state ? ` ${SWAP_CLASSES[swap.state]}` : '';
  // In swap mode, a click chooses the slot instead of opening the picker.
  const purpose: Pick<React.ComponentProps<'button'>, 'aria-haspopup' | 'aria-pressed'> = swap?.active
    ? { 'aria-pressed': swap.state === 'source' }
    : { 'aria-haspopup': 'dialog' };

  const violationText = violations.map((v) => localizeViolation(t, v)).join('\n');
  const box = disabled
    ? 'cursor-not-allowed border-slate-800/60 bg-[#0b0f18] opacity-50'
    : hasViolation
      ? 'border-rose-500/85 bg-rose-950/30 ring-2 ring-rose-500/50 hover:bg-rose-950/45'
      : content
        ? `${rarityBorderClass(content.rarity)} bg-[#141a2b] hover:border-slate-500 hover:bg-[#192136]`
        : 'border-dashed border-slate-700/80 bg-[#0c101b] hover:border-slate-500 hover:bg-[#121828]';
  // An empty icon draws its own outline instead of the box.
  const compactBox = content
    ? box
    : `border-transparent bg-transparent${disabled ? ' cursor-not-allowed opacity-50' : ''}`;
  const icon = content && (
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
  );

  if (view === 'icons') {
    return (
      <IconButton
        {...purpose}
        data-slot={swap?.key}
        aria-disabled={disabled || (swap?.active && swap.state === 'blocked') || undefined}
        onClick={disabled ? undefined : onClick}
        tooltip={
          <>
            <span className="block text-xs text-slate-400">{label}</span>
            <span className="block">{content?.name ?? emptyLabel}</span>
            {hasViolation && (
              <span className="mt-1 block text-xs font-medium text-rose-300">{violationText}</span>
            )}
          </>
        }
        className={`loadout-slot-compact group rounded-xl border transition ${
          secondary ? 'loadout-slot-secondary ' : ''
        }${compactBox}${swapClass}`}
      >
        {icon ?? (
          // The shape tells what goes in the slot, and the tooltip names it.
          <EmptySlotShape kind={kind} hasViolation={hasViolation} />
        )}
        {hasViolation && (
          <span
            aria-hidden="true"
            className="absolute -right-1.5 -top-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-rose-600 text-white"
          >
            <AlertTriangle className="h-3 w-3" />
          </span>
        )}
      </IconButton>
    );
  }

  if (readOnly) {
    return (
      <div
        title={violationText || undefined}
        className={`loadout-slot relative flex min-w-0 items-center rounded-xl border text-left ${
          hasViolation
            ? 'border-rose-500/85 bg-rose-950/30 ring-2 ring-rose-500/50'
            : 'border-slate-800 bg-[#0c101b]'
        }`}
      >
        {icon ?? <EmptySlotShape kind={kind} hasViolation={hasViolation} />}
        <div className="min-w-0 flex-1">
          <div className="loadout-slot-label font-semibold uppercase tracking-wider text-slate-400">
            {label}
          </div>
          <div
            className={`loadout-slot-name font-semibold ${hasViolation ? 'text-rose-200' : 'text-slate-100'}`}
          >
            {content?.name ?? emptyLabel}
          </div>
        </div>
      </div>
    );
  }

  return (
    <button
      type="button"
      {...purpose}
      data-slot={swap?.key}
      aria-disabled={(swap?.active && swap.state === 'blocked') || undefined}
      disabled={disabled}
      onClick={onClick}
      title={violationText || (content?.name ?? emptyLabel)}
      className={`loadout-slot group relative flex min-w-0 items-center rounded-xl border text-left transition ${
        secondary ? 'loadout-slot-secondary ' : ''
      }${box}${swapClass}`}
    >
      {icon ?? (
        <EmptySlotShape kind={kind} hasViolation={hasViolation} />
      )}

      <div className="min-w-0 flex-1">
        <div className="loadout-slot-label font-semibold uppercase tracking-wider text-slate-400">
          {label}
        </div>
        <div
          className={`loadout-slot-name font-semibold ${
            hasViolation ? 'text-rose-200' : content ? 'text-slate-100' : 'text-slate-400'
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
  /** The Killer always keeps the name. */
  view: EntityView;
  onChangePlayerLabel: (label: string) => void;
  onClear: () => void;
  onPickSlot: (slotRef: BuildSlotRef) => void;
  swap?: SlotSwap;
  /** The Killer is chosen outside the card, which then only shows it. */
  killerReadOnly?: boolean;
}

/** One player's loadout, and the Killer choice. Renders nothing when the build has no such player. */
export function LoadoutCard({
  build,
  player,
  violations,
  gameLocale,
  view,
  onChangePlayerLabel,
  onClear,
  onPickSlot,
  swap,
  killerReadOnly = false,
}: LoadoutCardProps): React.JSX.Element | null {
  const { t } = useI18n();
  // The card's violation reason is reachable by touch and keyboard, not hover alone: the badge is a
  // button that discloses the reasons below the heading (title stays for pointer hover).
  const [showCardReasons, setShowCardReasons] = React.useState(false);
  const cardReasonsId = React.useId();
  const slot = getPlayer(build, player);
  if (!slot) return null;

  const isKiller = player.role === 'killer';
  const heading = isKiller
    ? t('crafter.killer.heading')
    : t('crafter.survivor.heading', { index: (player.survivorIndex ?? 0) + 1 });
  const addons = getAddonAvailability(build, player);
  // A requirement shortage names an entity the whole build is missing. When there is no open slot
  // to point at, the validator targets the `character` slot — but that is not the Killer portrait's
  // fault, so it is shown on the card, not as a red border on the character slot. Survivors have no
  // character slot button in the card, so every character violation shows on the card for them.
  const characterViolations = getSlotViolations(violations, { ...player, slotType: 'character' });
  const cardViolations = isKiller
    ? characterViolations.filter(isRequirementShortage)
    : characterViolations;
  const hasCardViolation = cardViolations.length > 0;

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
    const isSecondary = !isKiller && slotType !== 'perk';
    // Keep requirement shortages off the character slot: they are shown on the card instead.
    const slotViolations = getSlotViolations(violations, slotRef);
    const shownViolations =
      slotType === 'character'
        ? slotViolations.filter((v) => !isRequirementShortage(v))
        : slotViolations;
    return (
      <SlotButton
        key={`${slotType}-${slotIndex ?? 0}`}
        kind={slotType}
        label={label}
        emptyLabel={needsItem ? t('crafter.slot.selectItemFirst') : t('crafter.slot.empty')}
        content={content}
        violations={shownViolations}
        disabled={needsItem && !content}
        secondary={isSecondary}
        view={slotType === 'character' ? 'detailed' : view}
        readOnly={slotType === 'character' && killerReadOnly}
        swap={
          swap && slotType !== 'character'
            ? { key: getSlotKey(slotRef), active: swap.active, state: swap.getState(slotRef) }
            : undefined
        }
        onClick={() => onPickSlot(slotRef)}
      />
    );
  };
  const addonSlots = [0, 1].map((i) =>
    renderSlot('addon', t('crafter.slot.addon', { index: i + 1 }), i),
  );
  const offeringSlot = renderSlot('offering', t('crafter.slot.offering'));
  const perkSlots = [0, 1, 2, 3].map((i) =>
    renderSlot('perk', t('crafter.slot.perk', { index: i + 1 }), i),
  );
  const itemSlot = !isKiller && renderSlot('item', t('crafter.slot.item'));

  return (
    <section
      aria-label={heading}
      className={`@container rounded-2xl border p-3 shadow-lg shadow-black/30 sm:p-4 ${
        hasCardViolation
          ? 'border-rose-500/85 bg-rose-950/20 ring-2 ring-rose-500/40'
          : 'border-slate-800 bg-[#111623]'
      }`}
    >
      <div className="mb-2.5 flex items-center gap-2 sm:mb-3">
        <span
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg border ${
            hasCardViolation
              ? 'border-rose-500/70 bg-rose-950/60 text-rose-200'
              : 'border-slate-700 bg-slate-800/70 text-slate-200'
          }`}
        >
          {isKiller ? <Skull className="h-4 w-4" /> : <User className="h-4 w-4" />}
        </span>
        <h3 className="mr-auto flex shrink-0 items-center gap-1.5 text-sm font-bold tracking-wide text-slate-100">
          {heading}
          {hasCardViolation && (
            <button
              type="button"
              onClick={() => setShowCardReasons((open) => !open)}
              aria-expanded={showCardReasons}
              aria-controls={cardReasonsId}
              title={cardViolations.map((v) => localizeViolation(t, v)).join('\n')}
              className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-rose-600 text-white transition hover:bg-rose-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-rose-300 focus-visible:ring-offset-1 focus-visible:ring-offset-rose-950"
            >
              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
              <span className="sr-only">{t('crafter.slot.violation')}</span>
            </button>
          )}
        </h3>
        <input
          type="text"
          value={slot.playerLabel ?? ''}
          onChange={(e) => onChangePlayerLabel(e.target.value)}
          aria-label={`${heading}: ${t('crafter.survivor.playerLabelPlaceholder')}`}
          placeholder={t('crafter.survivor.playerLabelPlaceholder')}
          className="w-40 min-w-0 rounded-lg border border-slate-800 bg-[#0b0f19] px-2.5 py-1 text-xs text-slate-200 placeholder-slate-400 focus:border-slate-500 focus:outline-none"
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

      {hasCardViolation && showCardReasons && (
        <div
          id={cardReasonsId}
          role="status"
          className="mb-2.5 rounded-lg border border-rose-500/50 bg-rose-950/40 px-3 py-2 text-xs font-medium text-rose-100 sm:mb-3"
        >
          <ul className="space-y-1">
            {cardViolations.map((violation, i) => (
              <li key={i}>{localizeViolation(t, violation)}</li>
            ))}
          </ul>
        </div>
      )}

      <div className="space-y-2.5 sm:space-y-3">
        {isKiller && (
          <div className={view === 'icons' ? 'loadout-killer-slot max-[50rem]:max-w-none' : 'loadout-killer-slot'}>
            {renderSlot('character', t(killerReadOnly ? 'crafter.killer.heading' : 'crafter.killer.selectKiller'))}
          </div>
        )}
        {view === 'icons' ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 min-[50rem]:flex-nowrap">
            <div className="icon-row min-[50rem]:flex-nowrap">{perkSlots}</div>
            <div
              aria-hidden="true"
              className="hidden w-px shrink-0 bg-slate-700/80 min-[50rem]:block"
              style={{ height: 'calc(3.5rem * var(--loadout-scale, 1))' }}
            />
            <div className="icon-row min-[50rem]:flex-nowrap">
              {itemSlot}
              {addonSlots}
              {offeringSlot}
            </div>
          </div>
        ) : (
          <>
            <div className="loadout-slots">{perkSlots}</div>
            {isKiller ? (
              <div
                className="loadout-slots"
                style={{ '--slot-columns': 3, '--slot-min': '10.5rem' } as React.CSSProperties}
              >
                {addonSlots}
                {offeringSlot}
              </div>
            ) : (
              <div
                className="loadout-slots"
                style={{ '--slot-min': '9.5rem' } as React.CSSProperties}
              >
                {itemSlot}
                {offeringSlot}
                {addonSlots}
              </div>
            )}
          </>
        )}
      </div>
    </section>
  );
}
