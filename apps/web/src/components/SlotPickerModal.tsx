import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  getCatalog,
  searchCatalog,
  type EntityCategory,
  type ItemType,
  type Role,
} from '@rbd/catalog';
import type { AnyRuleset, RuleCategory } from '@rbd/core';
import { Search, X, Ban, EyeOff, Trash2, Check } from 'lucide-react';
import { useI18n } from '../i18n';
import { getEntityRuleStatus, rarityBadgeClass, rarityBorderClass } from '../lib/buildState';
import { ColorBadge, type ColorBadgeProps } from './ColorBadge';
import { EntityIcon } from './EntityIcon';

export interface SlotPickerConfig {
  title: string;
  category: EntityCategory;
  role?: Role;
  killerSlug?: string | null;
  itemType?: ItemType;
  ruleCategory?: RuleCategory | 'killers';
  ruleKillerSlug?: string | null;
  selectedSlug: string | null;
  allowClear?: boolean;
  /** Replaces the default "unequip" wording of the clear button. */
  clearLabel?: string;
  /** Offers only these entities instead of the whole catalog category. */
  allowedSlugs?: ReadonlySet<string>;
  /** Extra badge shown on an option, such as a killer's tier. */
  getBadge?: (slug: string) => ColorBadgeProps | undefined;
  onSelect: (slug: string | null) => void;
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
  ruleset,
  gameLocale,
  hideBanned,
  onToggleHideBanned,
  onClose,
}: SlotPickerModalProps): React.JSX.Element | null {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);
  const catalog = getCatalog();

  const isOpen = config !== null;

  // Give focus back to the button that opened the picker.
  useEffect(() => {
    if (!isOpen) return;
    const opener = document.activeElement;
    return () => {
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, [isOpen]);

  // Depends on `isOpen` rather than `config`, so that a live ruleset update keeps the query.
  useEffect(() => {
    if (!isOpen) return;
    setQuery('');
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 30);
    return () => window.clearTimeout(timer);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const items = useMemo(() => {
    if (!config) return [];
    const results = searchCatalog(query, {
      category: config.category,
      role: config.role,
      killerSlug: config.category === 'power_addon' ? (config.killerSlug ?? undefined) : undefined,
      itemType: config.category === 'item_addon' ? config.itemType : undefined,
      locale: gameLocale,
      limit: 400,
    });

    const { allowedSlugs } = config;
    const offered = allowedSlugs ? results.filter((item) => allowedSlugs.has(item.slug)) : results;

    const enriched = offered.map((item) => {
      const ruleInfo = config.ruleCategory
        ? getEntityRuleStatus(ruleset, config.ruleCategory, item.slug, config.ruleKillerSlug)
        : { status: 'allowed' as const };
      const perk = item.category === 'perk' ? catalog.perks[item.slug] : undefined;
      return {
        ...item,
        status: ruleInfo.status,
        provenance: ruleInfo.provenance,
        tags: perk?.tags ?? [],
      };
    });

    if (hideBanned) {
      return enriched.filter((e) => e.status === 'allowed' || e.slug === config.selectedSlug);
    }

    // Keep allowed items slightly prioritized when query is empty
    if (!query.trim()) {
      return [...enriched].sort((a, b) => {
        const rank = (s: string) => (s === 'allowed' ? 0 : s === 'banned' ? 1 : 2);
        const diff = rank(a.status) - rank(b.status);
        if (diff !== 0) return diff;
        return a.displayName.localeCompare(b.displayName);
      });
    }

    return enriched;
  }, [config, query, gameLocale, ruleset, hideBanned, catalog.perks]);

  if (!config) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-xs md:items-center md:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={config.title}
      onClick={onClose}
    >
      <div
        className="fixed inset-x-0 bottom-0 flex max-h-[85dvh] flex-col rounded-t-2xl border border-slate-700/80 bg-[#0f1420] shadow-2xl shadow-black/80 md:static md:max-h-[82vh] md:w-full md:max-w-3xl md:rounded-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Mobile grab handle */}
        <div className="flex justify-center pt-2.5 md:hidden">
          <div className="h-1 w-12 rounded-full bg-slate-700" />
        </div>

        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-slate-800 px-4 py-3.5 sm:px-5">
          <div>
            <h2 className="text-base font-bold tracking-tight text-slate-100">{config.title}</h2>
            <p className="text-xs text-slate-400">
              {items.length} options{ruleset ? ` • ${ruleset.slug}` : ''}
            </p>
          </div>
          <div className="flex items-center gap-2">
            {config.allowClear !== false && config.selectedSlug && (
              <button
                type="button"
                onClick={() => {
                  config.onSelect(null);
                  onClose();
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition hover:border-rose-500/50 hover:text-rose-200"
              >
                <Trash2 className="h-3.5 w-3.5" />
                {config.clearLabel ?? t('crafter.picker.clearSlot')}
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              aria-label={t('common.close')}
              className="rounded-lg border border-slate-800 bg-slate-900/80 p-1.5 text-slate-400 transition hover:border-slate-700 hover:text-slate-100"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Search & Filter bar */}
        <div className="flex flex-col gap-2.5 border-b border-slate-800/80 bg-[#0b0f19] px-4 py-3 sm:flex-row sm:items-center sm:px-5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-500" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('crafter.picker.searchPlaceholder')}
              className="w-full rounded-xl border border-slate-700/80 bg-[#111623] py-2 pl-9 pr-8 text-sm text-slate-100 placeholder-slate-500 focus:border-rose-500/70 focus:outline-none focus:ring-2 focus:ring-rose-500/20"
            />
            {query && (
              <button
                type="button"
                onClick={() => setQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-200"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          {ruleset && (
            <label className="inline-flex cursor-pointer items-center gap-2 rounded-xl border border-slate-800 bg-[#111623] px-3 py-2 text-xs font-medium text-slate-300 select-none hover:border-slate-700">
              <input
                type="checkbox"
                checked={hideBanned}
                onChange={(e) => onToggleHideBanned(e.target.checked)}
                className="h-3.5 w-3.5 rounded border-slate-600 bg-slate-900 accent-rose-500"
              />
              <EyeOff className="h-3.5 w-3.5 text-slate-400" />
              <span>{t('crafter.actions.hideBanned')}</span>
            </label>
          )}
        </div>

        {/* Scrollable grid */}
        <div className="flex-1 overflow-y-auto p-4 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:p-5">
          {items.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center text-sm text-slate-400">
              <p>{t('crafter.picker.noResults')}</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {items.map((item) => {
                const isSelected = item.slug === config.selectedSlug;
                const isRestricted = item.status !== 'allowed';
                const badge = config.getBadge?.(item.slug);
                return (
                  <button
                    key={item.slug}
                    type="button"
                    onClick={() => {
                      config.onSelect(item.slug);
                      onClose();
                    }}
                    className={`group flex items-start gap-3 rounded-xl border p-2.5 text-left transition ${
                      isSelected
                        ? 'border-sky-400/80 bg-sky-950/35 ring-1 ring-sky-400/40'
                        : isRestricted
                          ? 'border-rose-900/60 bg-rose-950/15 opacity-75 hover:opacity-100 hover:border-rose-500/60'
                          : `${rarityBorderClass(item.rarity)} bg-[#111623] hover:border-slate-500 hover:bg-[#161d2e]`
                    }`}
                  >
                    <EntityIcon
                      category={item.category}
                      slug={item.slug}
                      rarity={item.rarity}
                      role={item.role}
                      itemType={item.itemType}
                      label={item.displayName}
                      className="h-11 w-11 shrink-0"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-1">
                        <span className="truncate text-sm font-semibold text-slate-100 group-hover:text-white">
                          {item.displayName}
                        </span>
                        {isSelected && <Check className="h-4 w-4 shrink-0 text-sky-400" />}
                      </div>

                      {gameLocale !== 'en' && item.englishName !== item.displayName && (
                        <div className="truncate text-[11px] text-slate-400">
                          {item.englishName}
                        </div>
                      )}

                      <div className="mt-1 flex flex-wrap items-center gap-1">
                        {item.status === 'banned' && (
                          <span className="inline-flex items-center gap-0.5 rounded border border-rose-500/40 bg-rose-950/70 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-rose-300">
                            <Ban className="h-2.5 w-2.5" />
                            {t('crafter.picker.badgeBanned')}
                          </span>
                        )}
                        {item.status === 'out_of_pool' && (
                          <span className="inline-flex items-center gap-0.5 rounded border border-slate-600/60 bg-slate-800/80 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-300">
                            {t('crafter.picker.badgeOutOfPool')}
                          </span>
                        )}
                        {badge && <ColorBadge {...badge} />}
                        {item.rarity && (
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-medium capitalize ${rarityBadgeClass(
                              item.rarity,
                            )}`}
                          >
                            {item.rarity.replace('_', ' ')}
                          </span>
                        )}
                        {item.tags.slice(0, 2).map((tag) => (
                          <span
                            key={tag}
                            className="rounded bg-slate-800/90 px-1.5 py-0.5 text-[10px] text-slate-300"
                          >
                            {tag.replace('_', ' ')}
                          </span>
                        ))}
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
