import React, { memo, useMemo, useState } from 'react';
import type { BuildLoadout, BuildSlotRef, BuildViolation } from '@rbd/core';
import { isRequirementShortage } from '@rbd/sheet';
import { AlertTriangle, Info } from 'lucide-react';
import { useI18n } from '../i18n';
import { getSlotViolations, localizeViolation } from '../lib/buildState';
import type { EntityView } from '../lib/entityView';
import { headingName, killerName, sectionKind } from '../lib/gallery';
import {
  getPlayer,
  getRuleKillerSlug,
  getSlotContent,
  getSlotKey,
  listLoadoutSlots,
  type PlayerRef,
  type SlotContent,
} from '../lib/loadout';
import { listPlayers } from '../lib/watch';
import { EntityIcon } from './EntityIcon';
import { IconButton } from './IconButton';
import { SlotOutline } from './LoadoutCard';
import { getSlotLabel } from './LoadoutTray';
import { playerName } from './watch/WatchBuildDiff';

const KILLER: BuildSlotRef = { role: 'killer', slotType: 'character' };

/** Where the badge touches the outline of what it marks. */
const BADGE_PLACES: Record<BuildSlotRef['slotType'], string> = {
  character: 'right-[6%] top-[6%]',
  perk: 'right-[24%] top-[24%]',
  item: 'right-[8%] top-[8%]',
  addon: 'right-[8%] top-[8%]',
  offering: 'right-[14%] top-[19%]',
};

/** Marks a violation by its shape too, so that it does not depend on seeing the red outline. */
function ViolationBadge({ kind, label }: { kind: BuildSlotRef['slotType']; label?: string }): React.JSX.Element {
  return (
    <span
      className={`build-badge absolute flex -translate-y-1/2 translate-x-1/2 items-center justify-center rounded-full bg-rose-600 text-white ${BADGE_PLACES[kind]}`}
    >
      <AlertTriangle className="h-3/5 w-3/5" aria-hidden="true" />
      {label && <span className="sr-only">{label}</span>}
    </span>
  );
}

function ViolationReasons({ violations }: { violations: readonly BuildViolation[] }): React.JSX.Element {
  const { t } = useI18n();
  return (
    <>
      <span className="block text-xs text-slate-400">{t('crafter.slot.violation')}</span>
      <span className="block">{violations.map((violation) => localizeViolation(t, violation)).join('\n')}</span>
    </>
  );
}

/**
 * Too few Survivors to meet a requirement that all of them meet already. The validator then points
 * at the first one, who is not at fault. A Survivor without room for what is missing is pointed at
 * in the same way, but then fewer meet it than there are.
 */
function isTeamTooSmall(build: BuildLoadout, { code, i18nParams }: BuildViolation): boolean {
  if (code !== 'survivor_required_missing' && code !== 'survivor_required_any_missing') return false;
  return i18nParams.count === listPlayers(build).filter(({ role }) => role === 'survivor').length;
}

interface SlotEntry {
  key: string;
  slot: BuildSlotRef;
  /** The same for a Killer's and a Survivor's slot of one kind, although Killers have no item. */
  column: number;
  content: SlotContent | null;
  violations: BuildViolation[];
}

interface PlayerEntry {
  key: string;
  player: PlayerRef;
  /** These concern the whole loadout, such as a required perk that is missing, and no slot of it. */
  violations: BuildViolation[];
  slots: SlotEntry[];
}

function listEntries(build: BuildLoadout, violations: readonly BuildViolation[], view: EntityView, gameLocale: string): PlayerEntry[] {
  return listPlayers(build).map((player) => ({
    key: getSlotKey({ ...player, slotType: 'character' }),
    player,
    violations: getSlotViolations(violations, { ...player, slotType: 'character' }).filter((violation) =>
      player.role === 'survivor' ? !isTeamTooSmall(build, violation) : isRequirementShortage(violation),
    ),
    slots: listLoadoutSlots(player)
      .map((slot, index) => ({
        key: getSlotKey(slot),
        slot,
        column: player.role === 'killer' && slot.slotType !== 'perk' ? index + 1 : index,
        content: getSlotContent(build, slot, gameLocale),
        violations: getSlotViolations(violations, slot),
      }))
      // Names take room, so the detailed view leaves out the empty slots that have nothing to tell.
      .filter((entry) => view === 'icons' || entry.content || entry.violations.length > 0),
  }));
}

/** Something in a build that the arrow keys reach. */
export interface Stop {
  key: string;
  /** The player, or -1 for what stands above them. */
  row: number;
  column: number;
}

/** Where an arrow key, Home or End leads. Undefined for other keys, and where there is nothing further. */
export function nextStop(stops: readonly Stop[], from: string, key: string): Stop | undefined {
  const index = stops.findIndex((stop) => stop.key === from);
  const current = stops[index];
  if (!current) return undefined;
  switch (key) {
    case 'ArrowLeft':
      return stops[index - 1];
    case 'ArrowRight':
      return stops[index + 1];
    case 'Home':
      return stops[0];
    case 'End':
      return stops.at(-1);
    case 'ArrowUp':
    case 'ArrowDown': {
      const row = key === 'ArrowUp' ? stops.findLast((stop) => stop.row < current.row)?.row : stops.find((stop) => stop.row > current.row)?.row;
      const distance = ({ column }: Stop) => Math.abs(column - current.column);
      return stops.filter((stop) => stop.row === row).sort((a, b) => distance(a) - distance(b))[0];
    }
    default:
      return undefined;
  }
}

/** For the keyboard, one of a build's buttons stands for all of them. */
type StopProps = (key: string) => { 'data-stop': string; tabIndex: number };

function Slot({ entry, view, stop }: { entry: SlotEntry; view: EntityView; stop: StopProps }): React.JSX.Element {
  const { t } = useI18n();
  const { key, slot, column, content, violations } = entry;
  const broken = violations.length > 0;
  const label = getSlotLabel(t, slot);
  const name = content?.name ?? t('crafter.slot.empty');
  const kind = slot.slotType;
  // The game's icons have a frame of their own, so the slot adds none.
  // The add-ons of a power are peers of their own size, those of an item follow it.
  const box = `build-slot build-slot-${kind}${kind === 'addon' && slot.role === 'killer' ? ' build-slot-power' : ''} relative block shrink-0 rounded-md`;
  const image = content && (
    <EntityIcon
      category={content.category}
      slug={content.slug}
      role={content.role}
      rarity={content.rarity}
      itemType={content.itemType}
      label={content.name}
      alt=""
      className="h-full w-full"
    />
  );
  const picture = (
    <>
      {image}
      {(broken || !content) && <SlotOutline kind={kind} hasViolation={broken} isOverlay={content !== null} />}
    </>
  );

  const lead = kind === 'item' ? ' build-item-lead' : '';

  if (view === 'detailed') {
    return (
      <li className="flex min-w-0 items-center gap-2 text-xs" style={{ '--slot-column': (column % 4) + 1 } as React.CSSProperties}>
        <span className={box}>
          {picture}
          {broken && <ViolationBadge kind={kind} label={t('crafter.slot.violation')} />}
        </span>
        <span className={`wrap-anywhere min-w-0 ${broken ? 'text-rose-300' : content ? 'text-slate-200' : 'text-slate-400'}`}>
          <span className="sr-only">{label}: </span>
          {name}
        </span>
      </li>
    );
  }
  // An empty slot has nothing to tell beyond its shape, so the keyboard skips it.
  if (!content && !broken) {
    return (
      <li className={`${box}${lead}`}>
        <SlotOutline kind={kind} hasViolation={false} label={`${label}: ${name}`} />
      </li>
    );
  }
  const reasons = violations.map((violation) => localizeViolation(t, violation)).join('\n');
  return (
    <li className={lead || undefined}>
      <IconButton
        {...stop(key)}
        className={box}
        label={`${label}: ${name}${broken ? `\n${reasons}` : ''}`}
        tooltip={
          <>
            <span className="block">{name}</span>
            {broken && <span className="mt-1 block text-xs font-medium text-rose-300">{reasons}</span>}
          </>
        }
      >
        {picture}
        {broken && <ViolationBadge kind={kind} />}
      </IconButton>
    </li>
  );
}

function PlayerRow({
  entry: { key, player, violations, slots },
  label,
  isTeam,
  view,
  stop,
  field,
  onEditName,
}: {
  entry: PlayerEntry;
  /** What the build calls them. Without it, nothing takes its place on the screen. */
  label: string | undefined;
  isTeam: boolean;
  view: EntityView;
  stop: StopProps;
  /** Stands in place of the name while it is edited. */
  field?: React.ReactNode;
  onEditName?: (player: PlayerRef) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const kind = ({ slot }: SlotEntry) => slot.slotType;
  const perks = slots.filter((entry) => kind(entry) === 'perk');
  const equipment = slots.filter((entry) => kind(entry) !== 'perk');
  const offering = equipment.filter((entry) => kind(entry) === 'offering');
  // With icons alone, a line parts the offering from the item or power and its add-ons, which belong together.
  const groups = view === 'detailed' ? [perks, equipment] : [perks, equipment.filter((entry) => !offering.includes(entry)), offering];
  const isVisible = Boolean(field || label || violations.length > 0);
  const canEdit = onEditName !== undefined && player.role === 'survivor';
  // Tells a team's rows apart for screen readers.
  const number = <span className="sr-only">{playerName(t, player)}</span>;
  const render = (entry: SlotEntry) => <Slot key={entry.key} entry={entry} view={view} stop={stop} />;

  return (
    <li className={`build-player${player.role === 'killer' ? ' build-player-killer' : ''}`}>
      {!isVisible && isTeam && number}
      {isVisible && (
        <div className="build-player-name flex min-w-0 items-center gap-1.5 text-xs font-semibold text-slate-300">
          {field ??
            (label ? (
              <span
                className={`wrap-anywhere min-w-0 ${canEdit ? 'cursor-text hover:text-sky-200' : ''}`}
                // A shortcut for the button that edits all names, which the keyboard reaches.
                onClick={canEdit ? () => onEditName!(player) : undefined}
              >
                {label}
              </span>
            ) : (
              number
            ))}
          {violations.length > 0 && (
            <IconButton
              {...stop(key)}
              className="flex h-6 w-6 items-center justify-center rounded-full bg-rose-600 text-white"
              tooltip={<ViolationReasons violations={violations} />}
            >
              <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
            </IconButton>
          )}
        </div>
      )}
      <div className="build-row">
        <div className={view === 'detailed' ? 'build-slots-detailed' : `build-slots${player.role === 'killer' ? ' build-slots-killer' : ''}`}>
          {slots.length === 0 && <p className="text-xs text-slate-400">{t('gallery.sheet.empty')}</p>}
          {groups.map((group) => group.length > 0 && <ul key={group[0]!.key}>{group.map(render)}</ul>)}
        </div>
      </div>
    </li>
  );
}

/**
 * What a build consists of, for reading only: whose rules apply, then one row of slots per player.
 * It sizes itself by the width of its card, which stands in a `SheetGrid`. Watch and Gallery share
 * it. Memoized, because the cards around it change more often than the build.
 */
export const BuildOverview = memo(function BuildOverview({
  title,
  build,
  violations,
  view,
  gameLocale,
  underKiller = false,
  nameField,
  onEditName,
}: {
  /** Names the group of buttons for screen readers. */
  title: string;
  build: BuildLoadout;
  violations: readonly BuildViolation[];
  view: EntityView;
  gameLocale: string;
  /** A heading above names the Killer or the common rules. The Killer is then repeated only to mark a violation. */
  underKiller?: boolean;
  /** While the names are edited: the input for a Survivor's. */
  nameField?: (survivorIndex: number) => React.ReactNode;
  /** Where names can be edited: somebody selected one. */
  onEditName?: (player: PlayerRef) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const [lastStop, setLastStop] = useState<string | null>(null);
  const entries = useMemo(() => listEntries(build, violations, view, gameLocale), [build, violations, view, gameLocale]);
  const isTeam = entries.length > 1 || build.mode === 'survivor_squad';
  const killerSlug = getRuleKillerSlug(build);
  const kind = sectionKind(build);
  const isPlayed = getPlayer(build, KILLER) !== null;
  // A shortage is not the fault of the Killer: it is marked on their loadout, if the build has it.
  const onKiller = getSlotViolations(violations, KILLER).filter((violation) => !isPlayed || !isRequirementShortage(violation));
  const broken = onKiller.length > 0;

  const stops: Stop[] = [
    ...(broken && killerSlug ? [{ key: 'face', row: -1, column: 0 }] : []),
    ...(!killerSlug && !underKiller ? [{ key: 'rules', row: -1, column: 0 }] : []),
    ...entries.flatMap((entry, row) => [
      ...(entry.violations.length > 0 ? [{ key: entry.key, row, column: -1 }] : []),
      ...(view === 'icons' ? entry.slots.filter(({ content, violations: own }) => content || own.length > 0) : []).map(({ key, column }) => ({
        key,
        row,
        column,
      })),
    ]),
  ];
  // What was in focus last may be gone, for example after an update of the build.
  const active = stops.some(({ key }) => key === lastStop) ? lastStop : stops[0]?.key;
  const stop: StopProps = (key) => ({ 'data-stop': key, tabIndex: key === active ? 0 : -1 });
  const stopOf = (target: EventTarget) => (target as Element).closest<HTMLElement>('[data-stop]')?.dataset.stop;

  const face = killerSlug && (
    <EntityIcon category="killer" slug={killerSlug} role="killer" alt="" className="h-full w-full rounded-lg" />
  );
  return (
    <div className="build-overview">
      <div
        className="build-overview-body"
        {...(stops.length > 0 && { role: 'toolbar', 'aria-label': title })}
        onFocus={(e) => setLastStop(stopOf(e.target) ?? null)}
        onKeyDown={(e) => {
          const from = stopOf(e.target);
          if (!from || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
          const next = nextStop(stops, from, e.key);
          // Without another stop the key still scrolls the page.
          if (!next || next.key === from) return;
          e.preventDefault();
          e.currentTarget.querySelector<HTMLElement>(`[data-stop="${next.key}"]`)?.focus();
        }}
      >
        {underKiller && !broken ? null : killerSlug ? (
          <div className="build-killer flex min-w-0 items-center gap-2.5">
            {broken ? (
              <IconButton
                {...stop('face')}
                className="build-face rounded-lg bg-[#141a2b] ring-2 ring-rose-500/60"
                tooltip={<ViolationReasons violations={onKiller} />}
              >
                {face}
                <ViolationBadge kind="character" />
              </IconButton>
            ) : (
              <span className="build-face relative shrink-0 rounded-lg bg-[#141a2b]">{face}</span>
            )}
            <span className={`wrap-anywhere min-w-0 text-sm font-bold ${broken ? 'text-rose-300' : 'text-slate-100'}`}>
              {headingName(t, { kind, killer: killerSlug }, gameLocale)}
              {/* "Full match" does not say whose. */}
              {kind === 'full_squad' && <span className="block text-xs">{killerName(killerSlug, gameLocale)}</span>}
            </span>
          </div>
        ) : (
          <div className="build-killer flex min-w-0 items-center gap-1 text-xs font-semibold text-amber-300">
            {t('gallery.commonRules')}
            <IconButton
              {...stop('rules')}
              className="flex h-6 w-6 items-center justify-center rounded-full"
              tooltip={t('gallery.commonRulesNote')}
            >
              <Info className="h-3.5 w-3.5" aria-hidden="true" />
            </IconButton>
          </div>
        )}
        <ul className="build-players">
          {entries.map((entry) => (
            <PlayerRow
              key={entry.key}
              entry={entry}
              label={getPlayer(build, entry.player)?.playerLabel?.trim()}
              isTeam={isTeam}
              view={view}
              stop={stop}
              field={entry.player.role === 'survivor' ? nameField?.(entry.player.survivorIndex ?? 0) : undefined}
              onEditName={onEditName}
            />
          ))}
        </ul>
      </div>
    </div>
  );
});
