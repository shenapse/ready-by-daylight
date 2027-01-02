import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import {
  getCatalog,
  searchCatalog,
  type EntityCategory,
  type ItemType,
  type Role,
} from '@rbd/catalog';
import { type AnyRuleset, isTemporaryChange, type RuleCategory } from '@rbd/core';
import { Ban, Check, EyeOff, RotateCcw, Search, Trash2, Users, X } from 'lucide-react';
import { useI18n } from '../i18n';
import { getEntityRuleStatus, rarityBadgeClass } from '../lib/buildState';
import { loadDisplayScale, saveDisplayScale } from '../lib/displayScale';
import { groupByItemType, ITEM_TYPE_ICON_SLUGS, sortPickerItems } from '../lib/entityOrder';
import { useEntityView } from '../lib/entityView';
import { isImeKey, isPlainEnter, isTouchDevice, useCoveredArea } from '../lib/onScreenKeyboard';
import { endsRevert, isArrowKey, isRevertKey, moveInGrid } from '../lib/pickerKeyboard';
import { loadShortcutRail, saveShortcutRail, shortcutKeys } from '../lib/pickerShortcuts';
import { type CategoryRequirements, requiredLegend, splitRequired } from '../lib/requiredMarkers';
import { useDialog } from '../lib/useDialog';
import { ColorBadge, type ColorBadgeProps } from './ColorBadge';
import { DisplaySizeSlider } from './DisplaySizeSlider';
import { EntityIcon } from './EntityIcon';
import { EntityViewSwitch } from './EntityViewSwitch';
import { FormerNames } from './FormerNames';
import { IconButton } from './IconButton';
import { Keys, ShortcutPopover, ShortcutRail, ShortcutSheet, ShortcutWatermark } from './PickerShortcuts';
import { RequiredCapsule, RequiredConflict, RequiredPill, RequiredTab, TIER_STYLE } from './RequiredTab';

/** Moving a finger further than this over the list is scrolling, not a tap. */
const SCROLL_TOLERANCE_PX = 10;
/** The list has come to rest once it has not moved for this long. */
const SCROLL_REST_MS = 150;

const SEARCH_FIELD = 'input[type="search"]';

function focusSearch(panel: HTMLElement | null): void {
  panel?.querySelector<HTMLElement>(SEARCH_FIELD)?.focus();
}

/** Teammates who have an entity. */
export interface TeammateSelection {
  /** Such as "S2, S4". */
  badge: string;
  /** The same in full, such as "Equipped by Survivor 2 (Meg), Survivor 4". */
  label: string;
}

export interface SlotPickerConfig {
  title: string;
  /** The name of what the active slot holds. */
  subtitle?: string;
  /** Tells screen readers which slot is active and what it holds, such as "Perk 2: Bond". */
  announcement?: string;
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

  /** With a tray: takes back the last pick. Only set while nothing else has changed since. */
  onRevertPick?: () => void;

  /** The player's slots. The picker then stays open after a choice until the user is done. */
  tray?: (isCompact: boolean) => React.ReactNode;
  /** With a tray: once the active slot is filled, no slot of its kind is empty. */
  fillsLastSlot?: boolean;
  /** Every entity of this category that the player has. Defaults to `selectedSlug`. */
  equippedSlugs?: ReadonlySet<string>;
  /** What the rules require of this kind of slot, listed at the top. */
  required?: CategoryRequirements;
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
  /** The page empties the active slot on Delete, which the picker then mentions: see `useEditKeys`. */
  canClearSlot?: boolean;
  /** The same for Undo and Redo. */
  hasHistory?: boolean;
}

export function SlotPickerModal({
  config,
  onClose,
  canClearSlot = false,
  hasHistory = false,
  ...listProps
}: SlotPickerModalProps): React.JSX.Element | null {
  const { t } = useI18n();
  const [scale, setScale] = useState(() => loadDisplayScale('picker'));
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  /** While the on-screen keyboard is in use, only what searching takes is shown above the list. */
  const [isCompact, setIsCompact] = useState(false);

  const trayRef = useRef<HTMLDivElement | null>(null);
  /** The last input was a key: then the keys stand out. */
  const [isUsingKeys, setIsUsingKeys] = useState(false);
  const [isTrayFocused, setIsTrayFocused] = useState(false);

  const [canRevert, setCanRevert] = useState(false);
  const [isRailOpen, setIsRailOpen] = useState(loadShortcutRail);

  const isOpen = config !== null;
  if (!isOpen && (isUsingKeys || isTrayFocused)) {
    setIsUsingKeys(false);
    setIsTrayFocused(false);
  }

  const covered = useCoveredArea(overlayRef, isOpen);
  useDialog(panelRef, isOpen, onClose, SEARCH_FIELD);

  const category = config?.category;
  // Another category replaces the list, and with it the button that led there, such as "choose an item".
  useEffect(() => {
    if (category && document.activeElement === document.body && !isTouchDevice()) focusSearch(panelRef.current);
  }, [category]);

  if (!config) return null;

  const staysOpen = config.tray !== undefined;
  const hasKeyboard = !isCompact && typeof window !== 'undefined' && !isTouchDevice();
  const capabilities = { hasTray: staysOpen, canClearSlot, hasHistory };
  const shortcutSheet = <ShortcutSheet capabilities={capabilities} canRevert={canRevert} isTrayFocused={isTrayFocused} />;
  const choose = (slug: string | null) => {
    config.onSelect(slug);
    if (!staysOpen) onClose();
  };

  /** Left and right go through the slots, whatever they take. Enter goes on to the search for the slot. */
  const onTrayKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const slot = (e.target as HTMLElement).closest<HTMLElement>('[data-tray-slot]');
    if (!slot || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || isTouchDevice()) return;
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const slots = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-tray-slot]')];
      const step = e.key === 'ArrowRight' ? 1 : -1;
      const next = slots[(slots.indexOf(slot) + step + slots.length) % slots.length];
      next?.focus();
      next?.click();
    } else if (isPlainEnter(e)) {
      e.preventDefault();
      if (e.repeat) return;
      // A slot of another kind brings a new search field.
      flushSync(() => slot.click());
      focusSearch(panelRef.current);
    }
  };

  const closeButton = staysOpen ? (
    <button
      type="button"
      onClick={onClose}
      className="inline-flex shrink-0 items-center gap-1.5 rounded-lg bg-sky-700 px-3.5 py-1.5 text-sm font-semibold text-white transition hover:bg-sky-600"
    >
      <Check className="h-4 w-4" />
      {t('crafter.picker.done')}
    </button>
  ) : (
    <button
      type="button"
      onClick={onClose}
      aria-label={t('common.close')}
      className="shrink-0 rounded-lg border border-slate-800 bg-slate-900/80 p-1.5 text-slate-400 transition hover:border-slate-700 hover:text-slate-100"
    >
      <X className="h-4 w-4" />
    </button>
  );

  return (
    <div
      ref={overlayRef}
      className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs"
      onClick={onClose}
    >
      {/* What the on-screen keyboard leaves of the window. */}
      <div
        className="absolute inset-x-0 flex items-center justify-center md:p-6 short:p-0"
        style={{ top: covered.top, bottom: covered.bottom }}
      >
        <div
          ref={panelRef}
          role="dialog"
          aria-modal="true"
          aria-label={config.title}
          data-slot-picker=""
          tabIndex={-1}
          style={{ '--picker-scale': scale / 100 } as React.CSSProperties}
          // A fixed height, so that searching and resizing the options don't move the window.
          className={`picker-panel relative h-full max-h-full w-full outline-none short:h-full ${
            staysOpen ? 'md:h-[88dvh]' : 'md:h-[85dvh]'
          }`}
          onClick={(e) => e.stopPropagation()}
          onKeyDownCapture={() => {
            if (!isTouchDevice()) setIsUsingKeys(true);
          }}
          onPointerDownCapture={() => setIsUsingKeys(false)}
        >
          <div className="flex h-full flex-col overflow-hidden border-slate-700/80 bg-[#0f1420] pt-[env(safe-area-inset-top)] shadow-2xl shadow-black/80 md:rounded-2xl md:border short:rounded-none">
            <p aria-live="polite" className="sr-only">
              {config.announcement}
            </p>
            {!isCompact && (
              <>
                <div className="flex shrink-0 items-center justify-between gap-3 px-3 py-2 sm:px-5 sm:py-3">
                  {/* As tall as with a subtitle, so that the slots below stay in place. */}
                  <div className="flex min-h-9 min-w-0 flex-col justify-center sm:min-h-10">
                    <h2 className="wrap-anywhere text-sm font-bold tracking-tight text-slate-100 sm:text-base">
                      {config.title}
                    </h2>
                    {config.subtitle && (
                      <p aria-hidden="true" className="text-xs text-slate-300">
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
                    {closeButton}
                  </div>
                </div>

                {config.tray && (
                  <div
                    ref={trayRef}
                    onKeyDown={onTrayKeyDown}
                    onFocus={() => setIsTrayFocused(true)}
                    onBlur={() => setIsTrayFocused(false)}
                    className="shrink-0 px-3 pb-2.5 pt-0.5 sm:px-5"
                  >
                    {config.tray(false)}
                  </div>
                )}
                {config.extra && <div className="shrink-0 px-3 pb-2.5 pt-0.5 sm:px-5">{config.extra}</div>}
              </>
            )}

            {/* The key starts another category with an empty search, scrolled to the top. */}
            <PickerList
              key={config.category}
              {...listProps}
              config={config}
              onChoose={choose}
              isCompact={isCompact}
              onChangeCompact={setIsCompact}
              isKeyboardOpen={covered.isKeyboardOpen}
              closeButton={closeButton}
              isUsingKeys={isUsingKeys}
              isTrayFocused={isTrayFocused}
              onChangeCanRevert={setCanRevert}
              shortcutSheet={hasKeyboard ? shortcutSheet : null}
              shortcutWatermark={hasKeyboard ? <ShortcutSheet variant="watermark" capabilities={capabilities} /> : null}
              isRailOpen={isRailOpen}
              onFocusTray={() => {
                const slot = trayRef.current?.querySelector<HTMLElement>('[data-tray-slot][aria-current]');
                slot?.focus();
                return !!slot;
              }}
              scale={scale}
              onChangeScale={(next) => {
                setScale(next);
                saveDisplayScale('picker', next);
              }}
            />
          </div>
          {hasKeyboard && (
            <ShortcutRail
              isOpen={isRailOpen}
              onToggle={() => {
                setIsRailOpen(!isRailOpen);
                saveShortcutRail(!isRailOpen);
              }}
            >
              {shortcutSheet}
            </ShortcutRail>
          )}
        </div>
      </div>
    </div>
  );
}

interface PickerListProps extends Omit<SlotPickerModalProps, 'config' | 'onClose' | 'canClearSlot' | 'hasHistory'> {
  config: SlotPickerConfig;
  onChoose: (slug: string) => void;
  isCompact: boolean;
  onChangeCompact: (isCompact: boolean) => void;
  isKeyboardOpen: boolean;
  /** Shown beside the search while compact. */
  closeButton: React.ReactNode;
  isUsingKeys: boolean;
  isTrayFocused: boolean;
  onChangeCanRevert: (canRevert: boolean) => void;
  /** Every key that works here, or null without a keyboard to speak of. */
  shortcutSheet: React.ReactNode;
  /** The same for the room below the results of a search. */
  shortcutWatermark: React.ReactNode;
  /** Whether the sheet stands beside the window, if there is room. */
  isRailOpen: boolean;
  /** Moves the focus to the active slot. False without slots to go to. */
  onFocusTray: () => boolean;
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
  isCompact,
  onChangeCompact,
  isKeyboardOpen,
  closeButton,
  isUsingKeys,
  isTrayFocused,
  onChangeCanRevert,
  shortcutSheet,
  shortcutWatermark,
  isRailOpen,
  onFocusTray,
  scale,
  onChangeScale,
}: PickerListProps): React.JSX.Element {
  const { t } = useI18n();
  const catalog = getCatalog();
  const [query, setQuery] = useState('');
  const [view, setView] = useEntityView('crafter');
  const searchRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const search = useTouchSearch({ searchRef, listRef, isCompact, onChangeCompact, isKeyboardOpen });

  /** The search that a pick has cleared, to pick more from the same results. */
  const [clearedSearch, setClearedSearch] = useState<{ query: string; scrollTop: number } | null>(null);
  /** Where to scroll to once the list shows the results of the changed query. */
  const nextScrollTop = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (nextScrollTop.current === null) return;
    listRef.current?.scrollTo({ top: nextScrollTop.current });
    nextScrollTop.current = null;
  }, [query]);

  /** The option that the arrow keys have moved to. The focus stays in the search, so typing and IMEs go on. */
  const [cursor, setCursor] = useState<string | null>(null);
  /** What has just been equipped by key, and the search it was found with. Backspace goes back to before it. */
  const [keyPick, setKeyPick] = useState<{ name: string; query: string } | null>(null);
  const revertible = config.onRevertPick ? keyPick : null;
  const canRevert = revertible !== null;
  useEffect(() => {
    onChangeCanRevert(canRevert);
    return () => onChangeCanRevert(false);
  }, [canRevert, onChangeCanRevert]);
  /** The restored search is selected, so the Backspace that restored it would delete it when held down. */
  const isHoldingRevert = useRef(false);
  const selectsSearch = useRef(false);
  useLayoutEffect(() => {
    if (selectsSearch.current) searchRef.current?.select();
    selectsSearch.current = false;
  }, [query]);

  // Whatever the user does next, wherever it is, a later Backspace is not meant for the pick any more.
  const hasKeyPick = keyPick !== null;
  useEffect(() => {
    if (!hasKeyPick) return;
    const end = () => setKeyPick(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (isImeKey(e) || endsRevert(e.key)) end();
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('compositionstart', end, true);
    document.addEventListener('pointerdown', end, true);
    document.addEventListener('wheel', end, { capture: true, passive: true });
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('compositionstart', end, true);
      document.removeEventListener('pointerdown', end, true);
      document.removeEventListener('wheel', end, true);
    };
  }, [hasKeyPick]);

  const changeQuery = (next: string) => {
    setKeyPick(null);
    setQuery(next);
    setCursor(null);
    // The first result is the one that Enter picks.
    if (!isTouchDevice() && next !== query) nextScrollTop.current = 0;
  };

  // Escape empties the search first, wherever the focus is. With an empty one it closes the dialog.
  useEffect(() => {
    if (!query) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || isImeKey(e) || isTouchDevice()) return;
      e.preventDefault();
      nextScrollTop.current = 0;
      setQuery('');
      setCursor(null);
      searchRef.current?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [query]);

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
    required,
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
        ...rulingOf(ruleCategory ? getEntityRuleStatus(ruleset, ruleCategory, item.slug, ruleKillerSlug) : { status: 'allowed' }),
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

  // What is required stays at the top, also once it is equipped. A search ranks by how well things match.
  const { pinned, rest } = splitRequired(shownItems, query.trim() ? undefined : required?.groups);

  const groupedByItemType =
    category === 'item' || (category === 'item_addon' && !itemType) ? groupByItemType(rest, (item) => item.itemType) : null;

  // As listed, which the groups may order differently from the results.
  const orderedItems = [...pinned.flatMap((requirement) => requirement.items), ...(groupedByItemType?.flatMap((group) => group.items) ?? rest)];
  const highlighted = blocked
    ? undefined
    : (orderedItems.find((item) => item.slug === cursor) ??
      (query.trim() && !isTouchDevice() ? orderedItems[0] : undefined));

  const chooseByKey = (slug: string) => {
    if (config.tray) {
      changeQuery('');
      searchRef.current?.focus();
      const item = orderedItems.find((option) => option.slug === slug);
      if (item && !ownSlugs.has(slug)) setKeyPick({ name: item.displayName, query });
    }
    onChoose(slug);
  };

  const revertPick = ({ query: previous }: { query: string }) => {
    isHoldingRevert.current = true;
    selectsSearch.current = previous !== '';
    changeQuery(previous);
    config.onRevertPick?.();
  };

  const onListKeys = (e: React.KeyboardEvent<HTMLElement>) => {
    if (isImeKey(e.nativeEvent) || isTouchDevice()) return;
    const input = e.target === searchRef.current ? searchRef.current : null;
    const focused = (e.target as HTMLElement).closest<HTMLElement>('[data-picker-option]')?.dataset.pickerOption;
    if (!input && !focused) return;

    if (!e.repeat) isHoldingRevert.current = false;
    if (input && e.key === 'Backspace') {
      if (revertible && isRevertKey(e.nativeEvent, input.value)) {
        e.preventDefault();
        revertPick(revertible);
      } else if (isHoldingRevert.current) {
        e.preventDefault();
      }
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      // Holding the key down must not go on picking.
      if (e.repeat) return;
      const slug = focused ?? highlighted?.slug;
      if (blocked) blocked.onAction();
      else if (slug) chooseByKey(slug);
      return;
    }
    if (input && e.key === 'Tab' && e.shiftKey) {
      if (onFocusTray()) e.preventDefault();
      return;
    }
    if (input && (e.key === 'Home' || e.key === 'End')) setCursor(null);
    if (blocked || !isArrowKey(e.key) || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;

    if (input && cursor === null) {
      // Until the arrows have gone to the options, they edit the search.
      const isAtEnd = input.selectionStart === input.value.length;
      if (e.key !== 'ArrowDown' && !(e.key === 'ArrowRight' && isAtEnd)) return;
    }
    const options = [...(listRef.current?.querySelectorAll<HTMLElement>('[data-picker-option]') ?? [])];
    if (options.length === 0) return;
    e.preventDefault();
    const from = options.findIndex((option) => option.dataset.pickerOption === (focused ?? highlighted?.slug));
    const next =
      from < 0
        ? 0
        : moveInGrid(
            options.map((option) => option.getBoundingClientRect()),
            from,
            e.key,
          );
    // Up and left from the first options lead back to the search.
    const isLeaving = next === null && (e.key === 'ArrowUp' || e.key === 'ArrowLeft');
    const target = isLeaving ? null : (options[next ?? from] ?? null);
    setCursor(target?.dataset.pickerOption ?? null);
    if (!input) searchRef.current?.focus();
    if (isLeaving || next === 0) listRef.current?.scrollTo({ top: 0 });
    else target?.scrollIntoView({ block: 'nearest' });
  };

  const choose = (slug: string) => {
    // Unequipping corrects a pick, so the results stay for another one.
    if (config.tray && isTouchDevice() && !ownSlugs.has(slug)) {
      if (query.trim()) {
        setClearedSearch({ query, scrollTop: listRef.current?.scrollTop ?? 0 });
        nextScrollTop.current = 0;
        setQuery('');
      }
      if (config.fillsLastSlot) searchRef.current?.blur();
    }
    onChoose(slug);
  };

  const renderOption = (item: (typeof shownItems)[number], inCapsule = false) => {
    const isOwn = ownSlugs.has(item.slug);
    const isRestricted = item.status !== 'allowed';
    const teammates = getTeammates?.(item.slug);
    const marker = required?.markers.get(item.slug);
    const tierBorder = marker && !inCapsule && !iconsOnly ? TIER_STYLE[marker.tier].border : undefined;
    const badges = config.getBadges?.(item.slug) ?? [];
    const box = `rounded-xl border outline-offset-4 transition-colors ${
      isRestricted
        ? 'border-rose-900/70 bg-rose-950/25 hover:border-rose-500/60'
        : `${tierBorder ?? 'border-slate-700/80'} ${isOwn ? 'bg-sky-950/50' : 'bg-[#111623]'} hover:bg-[#1a2236]`
    } ${isRestricted && !isOwn && !teammates ? 'opacity-75 hover:opacity-100' : ''} ${
      isOwn ? 'picker-equipped' : ''
    } ${teammates ? 'picker-teammate' : ''} ${item.slug === highlighted?.slug ? 'picker-cursor' : ''}`;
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
          {marker && (!inCapsule || iconsOnly) && <RequiredPill marker={marker} />}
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
          {item.temporary && (
            <span className="rounded border border-amber-500/40 bg-amber-950/60 px-1.5 font-bold text-amber-200">
              {t('hotfix.temporary')}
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
        {marker?.conflict && <RequiredConflict className="mt-1" />}
      </>
    );
    if (iconsOnly) {
      return (
        <IconButton
          key={item.slug}
          data-picker-option={item.slug}
          aria-pressed={isOwn}
          onClick={() => choose(item.slug)}
          tooltip={details}
          className={`picker-option-compact ${box}`}
        >
          {icon}
          {marker && !inCapsule && <RequiredTab marker={marker} />}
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
        data-picker-option={item.slug}
        aria-pressed={isOwn}
        onClick={() => choose(item.slug)}
        className={`picker-option group flex min-w-0 items-center text-left ${box}`}
      >
        {icon}
        <div className="min-w-0 flex-1">{details}</div>
      </button>
    );
  };

  const optionsClass = iconsOnly ? 'icon-row gap-2.5' : 'picker-grid';
  const renderOptions = (options: typeof shownItems) => (
    <div className={optionsClass}>{options.map((item) => renderOption(item))}</div>
  );
  const renderPinned = () => (
    <div data-pinned="" className={iconsOnly ? 'flex flex-wrap items-end gap-2.5' : 'picker-grid'}>
      {pinned.map(({ group, items: own, listedAbove }) =>
        group.slugs.length === 1 ? (
          renderOption(own[0]!)
        ) : (
          <RequiredCapsule
            key={group.id}
            marker={group.marker}
            candidates={own.length + listedAbove.length}
            shown={own.length}
            scale="picker"
            iconsOnly={iconsOnly}
            header={
              listedAbove.length > 0 && (
                <span className="text-slate-300">
                  + {listedAbove.map(({ displayName }) => displayName).join(t('common.listSeparator'))}
                </span>
              )
            }
          >
            {own.map((item) => renderOption(item, true))}
          </RequiredCapsule>
        ),
      )}
    </div>
  );

  /** What Enter and Backspace do right now. */
  const enterHint = blocked
    ? blocked.actionLabel
    : highlighted &&
      t(config.tray && ownSlugs.has(highlighted.slug) ? 'crafter.picker.unequip' : 'crafter.picker.keys.pick', {
        name: highlighted.displayName,
      });
  const revertHint = revertible && t('crafter.picker.keys.revert', { name: revertible.name });

  return (
    <>
      {/* Search, filter and size */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-y border-slate-800/80 bg-[#0b0f19] px-3 py-2 sm:px-5 sm:py-2.5">
        <div className={`relative flex-1 ${isCompact ? 'min-w-0' : 'min-w-full sm:min-w-48'}`}>
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            ref={searchRef}
            type="search"
            enterKeyHint="search"
            autoComplete="off"
            value={query}
            onChange={(e) => {
              changeQuery(e.target.value);
              setClearedSearch(null);
            }}
            {...search.inputProps}
            onKeyDown={(e) => {
              search.inputProps.onKeyDown(e);
              onListKeys(e);
            }}
            onPointerDown={() => setCursor(null)}
            onBlur={() => {
              search.inputProps.onBlur();
              setKeyPick(null);
            }}
            aria-label={t('crafter.picker.searchPlaceholder')}
            placeholder={t('crafter.picker.searchPlaceholder')}
            className="w-full rounded-xl border border-slate-700/80 bg-[#111623] py-1.5 pl-9 pr-8 pointer-coarse:pr-11 text-base text-slate-100 placeholder-slate-400 focus:border-sky-500 focus:outline-none focus:ring-2 focus:ring-sky-500/20 sm:py-2 sm:text-sm [&::-webkit-search-cancel-button]:hidden"
          />
          {query && (
            <button
              type="button"
              onMouseDown={search.keepFocus}
              onClick={() => {
                changeQuery('');
                searchRef.current?.focus();
              }}
              aria-label={t('crafter.picker.clearSearch')}
              className="absolute inset-y-0 right-0 flex w-8 items-center justify-center text-slate-400 hover:text-slate-200 pointer-coarse:w-11"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>

        {isCompact && (
          // Losing the focus first would bring the bars back and move the button away from the tap.
          <div className="flex shrink-0" onMouseDown={search.keepFocus}>
            {closeButton}
          </div>
        )}
        {!isCompact && ruleset && ruleCategory && (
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
        {!isCompact && hasViews && <EntityViewSwitch view={view} onChange={setView} />}
        {!isCompact && (
          <div className="min-w-0 flex-1 max-sm:[&_label]:sr-only sm:max-w-60">
            <DisplaySizeSlider scale={scale} onChange={onChangeScale} />
          </div>
        )}
        {isCompact && config.tray && (
          <div className="w-full" onMouseDown={search.keepFocus}>
            {config.tray(true)}
          </div>
        )}
      </div>

      {/* Scrollable grid */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={listRef}
          onMouseDown={search.keepFocus}
          {...search.listProps}
          onKeyDown={onListKeys}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-2.5 sm:px-5"
        >
          <div ref={contentRef}>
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
                  {clearedSearch && (
                    <button
                      type="button"
                      onClick={() => {
                        nextScrollTop.current = clearedSearch.scrollTop;
                        setQuery(clearedSearch.query);
                        setClearedSearch(null);
                      }}
                      className="inline-flex min-h-9 min-w-0 items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 text-left font-medium text-slate-200"
                    >
                      <RotateCcw className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className="wrap-anywhere">
                        {t('crafter.picker.searchAgain', { query: clearedSearch.query.trim() })}
                      </span>
                    </button>
                  )}
                  {!isCompact && config.tray && (
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-3.5 w-3.5 rounded border-[3px] border-sky-400" />
                      {t('crafter.picker.legendEquipped')}
                    </span>
                  )}
                  {!isCompact && getTeammates && (
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-3.5 w-3.5 rounded border-2 border-dashed border-fuchsia-400" />
                      {t('crafter.picker.legendTeammate')}
                    </span>
                  )}
                  {!isCompact &&
                    required &&
                    requiredLegend(t, required.groups).map(({ tier, label }) => (
                      <span key={tier} data-legend={tier} className="inline-flex items-center gap-1.5">
                        <span className={`h-3.5 w-3.5 rounded ${TIER_STYLE[tier].fill}`} />
                        {label}
                      </span>
                    ))}
                </div>
                {shownItems.length === 0 ? (
                  <div
                    className={`flex flex-col items-center gap-3 text-center text-sm text-slate-400 ${isCompact ? 'py-4' : 'py-12'}`}
                  >
                    <p>
                      {items.length > 0
                        ? t('crafter.picker.allHidden', { count: items.length })
                        : t('crafter.picker.noResults')}
                    </p>
                    {items.length > 0 && (
                      <button
                        type="button"
                        onClick={() => onToggleHideBanned(false)}
                        className="rounded-xl border border-slate-600 bg-slate-800 px-4 py-2 font-semibold text-slate-100 transition hover:border-slate-400"
                      >
                        {t('crafter.picker.showHidden')}
                      </button>
                    )}
                  </div>
                ) : groupedByItemType ? (
                  <div className="space-y-4">
                    {pinned.length > 0 && (
                      <section>
                        <h3 className="mb-1.5 text-xs font-bold uppercase tracking-wider text-slate-300">
                          {t('explorer.constraints.requiredBadge')} ({orderedItems.length - rest.length})
                        </h3>
                        {renderPinned()}
                      </section>
                    )}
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
                          {renderOptions(group.items)}
                        </section>
                      );
                    })}
                  </div>
                ) : (
                  <div className="space-y-2.5">
                    {pinned.length > 0 && renderPinned()}
                    {rest.length > 0 && renderOptions(rest)}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
        {shortcutWatermark && query.trim() !== '' && (
          <ShortcutWatermark
            listRef={listRef}
            contentRef={contentRef}
            className={`hidden md:flex short:hidden ${isRailOpen ? 'min-[82.5rem]:hidden' : ''}`}
          >
            {shortcutWatermark}
          </ShortcutWatermark>
        )}
      </div>

      {shortcutSheet && (
        <>
          {/* Only the keys with a name in them change, and only for those who use them. */}
          <p aria-live="polite" className="sr-only">
            {isUsingKeys && !isTrayFocused && [enterHint && `Enter: ${enterHint}`, revertHint && `${shortcutKeys('revert')}: ${revertHint}`].filter(Boolean).join('. ')}
          </p>
          <div
            data-shortcut-footer=""
            className={`relative hidden shrink-0 items-center gap-3 border-t border-slate-800/80 bg-[#0b0f19] px-3 py-1.5 text-xs text-slate-300 sm:px-5 md:flex short:hidden ${
              isRailOpen ? 'min-[82.5rem]:hidden' : ''
            }`}
          >
            {/* Always one line, so that a hint that comes or goes never moves the list. */}
            <div className={`flex min-w-0 flex-1 items-center gap-x-4 overflow-hidden transition-opacity ${isUsingKeys ? 'opacity-100' : 'opacity-70'}`}>
              {isTrayFocused ? (
                <>
                  <KeyHint keys={shortcutKeys('slots')}>{t('crafter.picker.keys.slots')}</KeyHint>
                  <KeyHint keys={shortcutKeys('searchSlot')}>{t('crafter.picker.keys.search')}</KeyHint>
                </>
              ) : (
                <>
                  {enterHint && <KeyHint keys="Enter">{enterHint}</KeyHint>}
                  {revertHint && <KeyHint keys={shortcutKeys('revert')}>{revertHint}</KeyHint>}
                  {!blocked && <KeyHint keys={shortcutKeys('move')}>{t('crafter.picker.keys.move')}</KeyHint>}
                  {config.tray && <KeyHint keys={shortcutKeys('tray')}>{t('crafter.picker.keys.tray')}</KeyHint>}
                </>
              )}
              <KeyHint keys="Esc">{query ? t('crafter.picker.clearSearch') : t('common.close')}</KeyHint>
            </div>
            <ShortcutPopover>{shortcutSheet}</ShortcutPopover>
          </div>
        </>
      )}
    </>
  );
}

function KeyHint({ keys, children }: { keys: string; children: string }): React.JSX.Element {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5">
      <Keys>{keys}</Keys>
      <span className="max-w-52 truncate">{children}</span>
    </span>
  );
}

/** Whether an option may be used, and whether that is so only because of a hotfix. */
const rulingOf = ({ status, provenance }: ReturnType<typeof getEntityRuleStatus>) => ({ status, temporary: isTemporaryChange(status, provenance) });

interface TouchSearchOptions {
  searchRef: React.RefObject<HTMLInputElement | null>;
  listRef: React.RefObject<HTMLDivElement | null>;
  isCompact: boolean;
  onChangeCompact: (isCompact: boolean) => void;
  isKeyboardOpen: boolean;
}

/**
 * Searching with an on-screen keyboard: the picker is compact while the field has the focus. Enter and scrolling
 * the list put the keyboard away, picking does not.
 */
function useTouchSearch({ searchRef, listRef, isCompact, onChangeCompact, isKeyboardOpen }: TouchSearchOptions) {
  const drag = useRef({ startY: 0, isDown: false, hasLeftSearch: false, timer: 0 });
  /** Where the list was in the window before the bars above it come back. */
  const listTop = useRef<number | null>(null);

  // The focused field may go away with the list, which no blur event tells.
  useEffect(
    () => () => {
      window.clearTimeout(drag.current.timer);
      onChangeCompact(false);
    },
    [onChangeCompact],
  );

  // The bars push the list down. Scrolling it as far keeps in place what the user has scrolled to.
  useLayoutEffect(() => {
    const list = listRef.current;
    if (isCompact || !list || listTop.current === null) return;
    list.scrollTop += list.getBoundingClientRect().top - listTop.current;
    listTop.current = null;
  }, [isCompact, listRef]);

  // Android's Back button puts the keyboard away but leaves the focus in the field.
  const wasKeyboardOpen = useRef(false);
  useEffect(() => {
    if (wasKeyboardOpen.current && !isKeyboardOpen) searchRef.current?.blur();
    wasKeyboardOpen.current = isKeyboardOpen;
  }, [isKeyboardOpen, searchRef]);

  /** After scrolling away from the search, the bars wait for the list to rest: moving it now would stop it. */
  const settle = () => {
    if (!drag.current.hasLeftSearch) return;
    window.clearTimeout(drag.current.timer);
    drag.current.timer = window.setTimeout(() => {
      const list = listRef.current;
      if (drag.current.isDown || !list) return;
      drag.current.hasLeftSearch = false;
      listTop.current = list.scrollTop > 0 ? list.getBoundingClientRect().top : null;
      onChangeCompact(false);
    }, SCROLL_REST_MS);
  };
  const release = () => {
    drag.current.isDown = false;
    settle();
  };

  return {
    inputProps: {
      onFocus: () => {
        if (!isTouchDevice()) return;
        window.clearTimeout(drag.current.timer);
        drag.current.hasLeftSearch = false;
        onChangeCompact(true);
      },
      onBlur: () => {
        if (!drag.current.hasLeftSearch) onChangeCompact(false);
      },
      onKeyDown: (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (isPlainEnter(e) && isTouchDevice()) e.currentTarget.blur();
      },
    },
    listProps: {
      onTouchStart: (e: React.TouchEvent) => {
        drag.current.startY = e.touches[0]?.clientY ?? 0;
        drag.current.isDown = true;
      },
      onTouchMove: (e: React.TouchEvent) => {
        const search = searchRef.current;
        const moved = Math.abs((e.touches[0]?.clientY ?? 0) - drag.current.startY);
        if (!search || document.activeElement !== search || moved <= SCROLL_TOLERANCE_PX) return;
        drag.current.hasLeftSearch = true;
        search.blur();
      },
      onTouchEnd: release,
      onTouchCancel: release,
      onScroll: settle,
    },
    /** On mouse down: a tap must not take the focus from the search, which would close the keyboard. */
    keepFocus: (e: React.MouseEvent) => {
      if (isTouchDevice() && document.activeElement === searchRef.current) e.preventDefault();
    },
  };
}
