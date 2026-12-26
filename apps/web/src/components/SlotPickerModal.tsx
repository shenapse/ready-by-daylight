import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  getCatalog,
  searchCatalog,
  type EntityCategory,
  type ItemType,
  type Role,
} from '@rbd/catalog';
import type { AnyRuleset, RuleCategory } from '@rbd/core';
import { Ban, Check, EyeOff, Search, Trash2, Users, X } from 'lucide-react';
import { useI18n } from '../i18n';
import { getEntityRuleStatus, rarityBadgeClass, rarityBorderClass } from '../lib/buildState';
import { loadDisplayScale, saveDisplayScale } from '../lib/displayScale';
import { groupByItemType, ITEM_TYPE_ICON_SLUGS, sortPickerItems } from '../lib/entityOrder';
import { useEntityView } from '../lib/entityView';
import { useDialog } from '../lib/useDialog';
import { ColorBadge, type ColorBadgeProps } from './ColorBadge';
import { DisplaySizeSlider } from './DisplaySizeSlider';
import { EntityIcon } from './EntityIcon';
import { EntityViewSwitch } from './EntityViewSwitch';
import { FormerNames } from './FormerNames';
import { IconButton } from './IconButton';

/** Teammates who have an entity. */
export interface TeammateSelection {
  /** Such as "S2, S4". */
  badge: string;
  /** The same in full, such as "Equipped by Survivor 2 (Meg), Survivor 4". */
  label: string;
}

export interface SlotPickerConfig {
  title: string;
  subtitle?: string;
  category: EntityCategory;
  role?: Role;
  killerSlug?: string | null;
  itemType?: ItemType;
  ruleCategory?: RuleCategory | 'killers';
  ruleKillerSlug?: string | null;
  /** The active slot's entity. */
  selectedSlug: string | null;
  allowClear?: boolean;
  /** Replaces the default "unequip" wording of the clear button. */
  clearLabel?: string;
  /** Offers only these entities instead of the whole catalog category. */
  allowedSlugs?: ReadonlySet<string>;
  /** Other choices than an entity, shown above the list. */
  extra?: React.ReactNode;
  /** Extra badges shown on an option, such as a killer's groups. */
  getBadges?: (slug: string) => (ColorBadgeProps & { key: string })[];
  /** Single choice: the picked entity or null when cleared. With a tray: the clicked entity. */
  onSelect: (slug: string | null) => void;

  /** The player's slots. The picker then stays open after a choice until the user is done. */
  tray?: React.ReactNode;
  /** Every entity of this category that the player has. Defaults to `selectedSlug`. */
  equippedSlugs?: ReadonlySet<string>;
  /** Set for team builds only. */
  getTeammates?: (slug: string) => TeammateSelection | undefined;
  /** Shown instead of the list when nothing can be chosen yet. */
  blocked?: { message: string; actionLabel: string; onAction: () => void };
}

export interface SlotPickerModalProps {
  config: SlotPickerConfig | null;
  ruleset: AnyRuleset | null;
  gameLocale: string;
  hideBanned: boolean;
  onToggleHideBanned: (next: boolean) => void;
  onClose: () => void;
}

export function SlotPickerModal({
  config,
  onClose,
  ...listProps
}: SlotPickerModalProps): React.JSX.Element | null {
  const { t } = useI18n();
  const [scale, setScale] = useState(() => loadDisplayScale('picker'));
  const panelRef = useRef<HTMLDivElement | null>(null);

  const isOpen = config !== null;

  useDialog(panelRef, isOpen, onClose, 'input[type="search"]');

  if (!config) return null;

  const staysOpen = config.tray !== undefined;
  const choose = (slug: string | null) => {
    config.onSelect(slug);
    if (!staysOpen) onClose();
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-xs md:items-center md:p-6"
      onClick={onClose}
    >
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={config.title}
        tabIndex={-1}
        style={{ '--picker-scale': scale / 100 } as React.CSSProperties}
        // A fixed height, so that searching and resizing the options don't move the window.
        className={`picker-panel flex w-full flex-col overflow-hidden rounded-t-2xl border border-slate-700/80 bg-[#0f1420] shadow-2xl shadow-black/80 outline-none md:rounded-2xl ${
          staysOpen ? 'h-[94dvh] md:h-[88dvh]' : 'h-[85dvh]'
        }`}
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex shrink-0 items-center justify-between gap-3 px-3 py-2 sm:px-5 sm:py-3">
          <div className="min-w-0">
            <h2 className="wrap-anywhere text-sm font-bold tracking-tight text-slate-100 sm:text-base">
              {config.title}
            </h2>
            {config.subtitle && (
              <p aria-live="polite" className="text-xs text-slate-300">
                {config.subtitle}
              </p>
            )}
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {!staysOpen && config.allowClear !== false && config.selectedSlug && (
              <button
                type="button"
                onClick={() => choose(null)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:border-rose-500/50 hover:text-rose-200"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {config.clearLabel ?? t('crafter.picker.clearSlot')}
              </button>
            )}
            {staysOpen ? (
              <button
                type="button"
                onClick={onClose}
                className="inline-flex items-center gap-1.5 rounded-lg bg-sky-700 px-3.5 py-1.5 text-sm font-semibold text-white transition hover:bg-sky-600"
              >
                <Check className="h-4 w-4" />
                {t('crafter.picker.done')}
              </button>
            ) : (
              <button
                type="button"
                onClick={onClose}
                aria-label={t('common.close')}
                className="rounded-lg border border-slate-800 bg-slate-900/80 p-1.5 text-slate-400 transition hover:border-slate-700 hover:text-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {config.tray && <div className="shrink-0 px-3 pb-2.5 pt-0.5 sm:px-5">{config.tray}</div>}
        {config.extra && <div className="shrink-0 px-3 pb-2.5 pt-0.5 sm:px-5">{config.extra}</div>}

        {/* The key starts another category with an empty search, scrolled to the top. */}
        <PickerList
          key={config.category}
          {...listProps}
          config={config}
          onChoose={choose}
          scale={scale}
          onChangeScale={(next) => {
            setScale(next);
            saveDisplayScale('picker', next);
          }}
        />
      </div>
    </div>
  );
}

interface PickerListProps extends Omit<SlotPickerModalProps, 'config' | 'onClose'> {
  config: SlotPickerConfig;
  onChoose: (slug: string) => void;
  scale: number;
  onChangeScale: (scale: number) => void;
}

function PickerList({
  config,
  ruleset,
  gameLocale,
  hideBanned,
  onToggleHideBanned,
  onChoose,
  scale,
  onChangeScale,
}: PickerListProps): React.JSX.Element {
  const { t } = useI18n();
  const catalog = getCatalog();
  const [query, setQuery] = useState('');
  const [view, setView] = useEntityView('crafter');
  const searchRef = useRef<HTMLInputElement | null>(null);

  const { selectedSlug, equippedSlugs } = config;
  const ownSlugs = useMemo(
    () => equippedSlugs ?? new Set(selectedSlug ? [selectedSlug] : []),
    [equippedSlugs, selectedSlug],
  );

  // Entities that "hide banned" keeps: those equipped now or earlier while this list was open.
  // Unequipping one must not make it vanish from under the cursor.
  const [keptSlugs, setKeptSlugs] = useState(ownSlugs);
  if ([...ownSlugs].some((slug) => !keptSlugs.has(slug))) {
    setKeptSlugs(new Set([...keptSlugs, ...ownSlugs]));
  }

  const {
    category,
    role,
    killerSlug,
    itemType,
    ruleCategory,
    ruleKillerSlug,
    allowedSlugs,
    blocked,
    getTeammates,
  } = config;

  // Killers always keep their names.
  const hasViews = category !== 'killer';
  const iconsOnly = hasViews && view === 'icons';

  // The order must not depend on what is selected, so that picking never moves the list.
  const items = useMemo(() => {
    const results = searchCatalog(query, {
      category,
      role,
      killerSlug: category === 'power_addon' ? (killerSlug ?? undefined) : undefined,
      itemType: category === 'item_addon' ? itemType : undefined,
      locale: gameLocale,
      limit: 400,
    });
    const enriched = results
      .filter((item) => !allowedSlugs || allowedSlugs.has(item.slug))
      .map((item) => ({
        ...item,
        status: ruleCategory
          ? getEntityRuleStatus(ruleset, ruleCategory, item.slug, ruleKillerSlug).status
          : ('allowed' as const),
      }));

    return sortPickerItems(enriched, query.trim() !== '', gameLocale);
  }, [
    query,
    category,
    role,
    killerSlug,
    itemType,
    ruleCategory,
    ruleKillerSlug,
    allowedSlugs,
    gameLocale,
    ruleset,
  ]);

  const shownItems = hideBanned
    ? items.filter((item) => item.status === 'allowed' || keptSlugs.has(item.slug))
    : items;

  const groupedByItemType = useMemo(
    () =>
      category === 'item' || (category === 'item_addon' && !itemType)
        ? groupByItemType(shownItems, (item) => item.itemType)
        : null,
    [category, itemType, shownItems],
  );

  const renderOption = (item: (typeof shownItems)[number]) => {
    const isOwn = ownSlugs.has(item.slug);
    const isRestricted = item.status !== 'allowed';
    const teammates = getTeammates?.(item.slug);
    const badges = config.getBadges?.(item.slug) ?? [];
    const box = `rounded-xl border outline-offset-4 transition-colors ${
      isRestricted
        ? 'border-rose-900/70 bg-rose-950/25 hover:border-rose-500/60'
        : `${rarityBorderClass(item.rarity)} ${isOwn ? 'bg-sky-950/50' : 'bg-[#111623]'} hover:bg-[#1a2236]`
    } ${isRestricted && !isOwn && !teammates ? 'opacity-75 hover:opacity-100' : ''} ${
      isOwn ? 'picker-equipped' : ''
    } ${teammates ? 'picker-teammate' : ''}`;
    const icon = (
      <EntityIcon
        category={item.category}
        slug={item.slug}
        rarity={item.rarity}
        role={item.role}
        itemType={item.itemType}
        label={item.displayName}
        alt=""
        className="picker-icon"
      />
    );
    const details = (
      <>
        <div className="picker-name font-semibold text-slate-100 group-hover:text-white">
          {item.displayName}
        </div>
        {gameLocale !== 'en' && item.englishName !== item.displayName && (
          <div className="picker-name-en text-slate-400">{item.englishName}</div>
        )}
        {item.category === 'perk' && (
          <FormerNames slug={item.slug} gameLocale={gameLocale} className="picker-name-en text-slate-400" />
        )}

        <div className="picker-badge mt-1 flex flex-wrap items-center gap-1">
          {isOwn && (
            <span className="inline-flex items-center gap-0.5 rounded bg-sky-400 px-1.5 font-bold text-slate-950">
              <Check className="h-[1em] w-[1em]" strokeWidth={3} />
              {config.tray
                ? t('crafter.picker.badgeEquipped')
                : t('crafter.picker.badgeSelected')}
            </span>
          )}
          {teammates && (
            <span
              title={teammates.label}
              className="inline-flex items-center gap-0.5 rounded bg-fuchsia-400 px-1.5 font-bold text-slate-950"
            >
              <Users className="h-[1em] w-[1em]" strokeWidth={3} />
              <span aria-hidden="true">{teammates.badge}</span>
              <span className="sr-only">{teammates.label}</span>
            </span>
          )}
          {item.status === 'banned' && (
            <span className="inline-flex items-center gap-0.5 rounded border border-rose-500/40 bg-rose-950/70 px-1.5 font-bold uppercase tracking-wider text-rose-300">
              <Ban className="h-[1em] w-[1em]" />
              {t('crafter.picker.badgeBanned')}
            </span>
          )}
          {item.status === 'out_of_pool' && (
            <span className="rounded border border-slate-600/60 bg-slate-800/80 px-1.5 font-bold uppercase tracking-wider text-slate-300">
              {t('crafter.picker.badgeOutOfPool')}
            </span>
          )}
          {badges.map(({ key, ...badge }) => (
            <ColorBadge key={key} {...badge} />
          ))}
          {item.rarity && (
            <span
              className={`rounded border px-1.5 font-medium ${rarityBadgeClass(item.rarity)}`}
            >
              {t(`crafter.rarity.${item.rarity}`)}
            </span>
          )}
        </div>
      </>
    );
    if (iconsOnly) {
      return (
        <IconButton
          key={item.slug}
          aria-pressed={isOwn}
          onClick={() => onChoose(item.slug)}
          tooltip={details}
          className={`picker-option-compact ${box}`}
        >
          {icon}
          {isRestricted && (
            <span
              aria-hidden="true"
              className={`absolute -right-1 -top-1 flex h-4 w-4 items-center justify-center rounded-full text-white ${
                item.status === 'banned' ? 'bg-rose-600' : 'bg-slate-600'
              }`}
            >
              <Ban className="h-3 w-3" />
            </span>
          )}
        </IconButton>
      );
    }
    return (
      <button
        key={item.slug}
        type="button"
        aria-pressed={isOwn}
        onClick={() => onChoose(item.slug)}
        className={`picker-option group flex min-w-0 items-center text-left ${box}`}
      >
        {icon}
        <div className="min-w-0 flex-1">{details}</div>
      </button>
    );
  };

  return (
    <>
      {/* Search, filter and size */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-y border-slate-800/80 bg-[#0b0f19] px-3 py-2 sm:px-5 sm:py-2.5">
        <div className="relative min-w-full flex-1 sm:min-w-48">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            ref={searchRef}
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            aria-label={t('crafter.picker.searchPlaceholder')}
            placeholder={t('crafter.picker.searchPlaceholder')}
            className="w-full rounded-xl border border-slate-700/80 bg-[#111623] py-1.5 pl-9 pr-8 text-base text-slate-100 placeholder-slate-400 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20 sm:py-2 sm:text-sm [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                searchRef.current?.focus();
              }}
              aria-label={t('crafter.picker.clearSearch')}
              className="absolute inset-y-0 right-0 flex w-8 items-center justify-center text-slate-400 hover:text-slate-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {ruleset && ruleCategory && (
          <label className="inline-flex cursor-pointer select-none items-center gap-1.5 text-xs font-medium text-slate-300">
            <input
              type="checkbox"
              checked={hideBanned}
              onChange={(e) => onToggleHideBanned(e.target.checked)}
              className="h-3.5 w-3.5"
            />
            <EyeOff className="h-3.5 w-3.5 text-slate-400 max-sm:hidden" />
            <span>{t('crafter.actions.hideBanned')}</span>
          </label>
        )}
        {hasViews && <EntityViewSwitch view={view} onChange={setView} />}
        <div className="min-w-0 flex-1 max-sm:[&_label]:sr-only sm:max-w-60">
          <DisplaySizeSlider scale={scale} onChange={onChangeScale} />
        </div>
      </div>

      {/* Scrollable grid */}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-2.5 sm:px-5">
        {blocked ? (
          <div className="flex flex-col items-center gap-4 py-12 text-center text-sm text-slate-300">
            <p className="max-w-md">{blocked.message}</p>
            <button
              type="button"
              onClick={blocked.onAction}
              className="rounded-xl border border-slate-600 bg-slate-800 px-4 py-2 font-semibold text-slate-100 transition hover:border-slate-400"
            >
              {blocked.actionLabel}
            </button>
          </div>
        ) : (
          <>
            <div className="mb-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-400">
              <span aria-live="polite">
                {t('crafter.picker.optionCount', { count: shownItems.length })}
              </span>
              {config.tray && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-3.5 w-3.5 rounded border-[3px] border-sky-400" />
                  {t('crafter.picker.legendEquipped')}
                </span>
              )}
              {getTeammates && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="h-3.5 w-3.5 rounded border-2 border-dashed border-fuchsia-400" />
                  {t('crafter.picker.legendTeammate')}
                </span>
              )}
            </div>
            {shownItems.length === 0 ? (
              <p className="py-12 text-center text-sm text-slate-400">
                {t('crafter.picker.noResults')}
              </p>
            ) : groupedByItemType ? (
              <div className="space-y-4">
                {groupedByItemType.map((group) => {
                  const iconSlug = ITEM_TYPE_ICON_SLUGS[group.itemType];
                  const iconItem = catalog.items[iconSlug];
                  const label = t(`explorer.itemType.${group.itemType}`);
                  return (
                    <section key={group.itemType}>
                      <h3 className="mb-1.5 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-300">
                        <EntityIcon
                          category="item"
                          slug={iconSlug}
                          rarity={iconItem?.rarity}
                          itemType={group.itemType}
                          label={label}
                          alt=""
                          className="h-7 w-7 shrink-0"
                        />
                        <span>
                          {label} ({group.items.length})
                        </span>
                      </h3>
                      <div className={iconsOnly ? 'icon-row gap-2.5' : 'picker-grid'}>
                        {group.items.map(renderOption)}
                      </div>
                    </section>
                  );
                })}
              </div>
            ) : (
              <div className={iconsOnly ? 'icon-row gap-2.5' : 'picker-grid'}>
                {shownItems.map(renderOption)}
              </div>
            )}
          </>
        )}
      </div>
    </>
  );
}
