import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { getCatalog, resolveEntityName, resolveLocalizedText } from '@rbd/catalog';
import { type AnyRuleset, type CompiledKiller, RULE_CATEGORIES, type RuleCategory } from '@rbd/core';
import { Ban, CheckCircle2, ChevronDown, History, Layers, MapPin, Shield, Skull } from 'lucide-react';
import { useI18n } from '../i18n';
import type { ChangelogView } from '../lib/changelog';
import { useApp } from '../lib/context';
import { loadDisplayScale, saveDisplayScale } from '../lib/displayScale';
import { killerMapRule, type MapRule, poolMapRule } from '../lib/mapRules';
import { defaultKillerSlug } from '../lib/buildState';
import { sortKillerSlugs } from '../lib/entityOrder';
import { createSlugFilter } from '../lib/entitySearch';
import { useEntityView } from '../lib/entityView';
import { ADDON_ITEM_TYPES, type AddonItemTypeFilter, DEFAULT_RULE_CATEGORY, GENERAL_RULE_CATEGORIES } from '../lib/ruleCategories';
import { ChangelogCard } from './ChangelogCard';
import { CollapsibleNotes } from './CollapsibleNotes';
import { ColorBadge } from './ColorBadge';
import { EntityIcon } from './EntityIcon';
import { RuleCategoryPanel, type RuleCategoryPanelProps, type RuleListMode } from './RuleCategoryPanel';
import { SearchInput } from './SearchInput';
import { type SlotPickerConfig, SlotPickerModal } from './SlotPickerModal';
import { SELECTED_TAB } from './ui';

type ExplorerTab = 'killers' | 'general' | 'groups' | 'changelog';

/** Where the explorer opens, when the page already knows what the reader is after. */
export interface ExplorerStart {
  activeTab?: ExplorerTab;
  selectedKillerSlug?: string | null;
  selectedCategory?: RuleCategory;
  addonItemType?: AddonItemTypeFilter;
  showListMode?: RuleListMode;
  ruleQuery?: string;
}

/** What is open and selected. Kept by the page, so that loading another ruleset does not reset it. */
export function useExplorerState(initial: ExplorerStart = {}) {
  const [activeTab, setActiveTab] = useState<ExplorerTab>(initial.activeTab ?? 'killers');
  const [selectedKillerSlug, setSelectedKillerSlug] = useState<string | null>(initial.selectedKillerSlug ?? null);
  const [selectedCategory, setSelectedCategory] = useState<RuleCategory>(initial.selectedCategory ?? DEFAULT_RULE_CATEGORY);
  const [addonItemType, setAddonItemType] = useState<AddonItemTypeFilter>(
    initial.addonItemType ?? ADDON_ITEM_TYPES[0] ?? 'med_kit',
  );
  const [showListMode, setShowListMode] = useState<RuleListMode>(initial.showListMode ?? 'banned');
  const [ruleQuery, setRuleQuery] = useState(initial.ruleQuery ?? '');
  const [groupQuery, setGroupQuery] = useState('');
  const [displayScale, setDisplayScale] = useState(() => loadDisplayScale('explorer'));
  const [entityView, setEntityView] = useEntityView('explorer');
  const [killerPickerOpen, setKillerPickerOpen] = useState(false);
  const [hideBannedKillers, setHideBannedKillers] = useState(false);
  return {
    activeTab, setActiveTab,
    selectedKillerSlug, setSelectedKillerSlug,
    selectedCategory, setSelectedCategory,
    addonItemType, setAddonItemType,
    showListMode, setShowListMode,
    ruleQuery, setRuleQuery,
    groupQuery, setGroupQuery,
    displayScale, setDisplayScale,
    entityView, setEntityView,
    killerPickerOpen, setKillerPickerOpen,
    hideBannedKillers, setHideBannedKillers,
  };
}

export type ExplorerState = ReturnType<typeof useExplorerState>;

export interface RulesetExplorerViewProps {
  state: ExplorerState;
  ruleset: AnyRuleset;
  changelog: ChangelogView[];
  /** Marks the changelog entry of the version on display. */
  currentVersion?: string;
}

/** "Only these", "all except these" or simply all maps. */
function MapRuleText({ rule: { kind, slugs }, gameLocale }: { rule: MapRule; gameLocale: string }): React.JSX.Element {
  const { t } = useI18n();
  const catalog = getCatalog();
  if (kind === 'all') return <p className="text-slate-300">{t('explorer.killer.allMaps')}</p>;
  if (slugs.length === 0) return <p className="text-rose-300">{t('explorer.maps.none')}</p>;
  return (
    <>
      <p className="text-slate-300">{t(`explorer.maps.${kind}`)}</p>
      <ul className="flex flex-wrap gap-1.5">
        {slugs.map((slug) => (
          <li
            key={slug}
            className={`rounded-md border px-2 py-0.5 ${
              kind === 'only' ? 'border-sky-500/30 bg-sky-950/40 text-sky-200' : 'border-rose-500/30 bg-rose-950/40 text-rose-200'
            }`}
          >
            {catalog.maps[slug] ? resolveEntityName(catalog.maps[slug]!, gameLocale) : slug}
          </li>
        ))}
      </ul>
    </>
  );
}

/** The rules as participants read them: per killer, general, groups and changelog, as far as `visibility` allows. */
export function RulesetExplorerView({
  state,
  ruleset: activeRuleset,
  changelog,
  currentVersion,
}: RulesetExplorerViewProps): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const catalog = getCatalog();
  const {
    activeTab, setActiveTab,
    selectedKillerSlug, setSelectedKillerSlug,
    selectedCategory, setSelectedCategory,
    addonItemType, setAddonItemType,
    showListMode, setShowListMode,
    ruleQuery, setRuleQuery,
    groupQuery, setGroupQuery,
    displayScale, setDisplayScale,
    entityView, setEntityView,
    killerPickerOpen, setKillerPickerOpen,
    hideBannedKillers, setHideBannedKillers,
  } = state;

  const showGeneral = Boolean(
    activeRuleset && activeRuleset.visibility.showGeneralRules && activeRuleset.general,
  );
  const showGroups = Boolean(
    activeRuleset &&
      activeRuleset.visibility.showGroups &&
      activeRuleset.groups,
  );

  // Guard activeTab if visibility changes
  useEffect(() => {
    if (activeTab === 'general' && !showGeneral) setActiveTab('killers');
    if (activeTab === 'groups' && !showGroups) setActiveTab('killers');
  }, [activeTab, showGeneral, showGroups]);

  const selectedKiller: CompiledKiller | null = useMemo(() => {
    if (!activeRuleset) return null;
    return (
      activeRuleset.killers[selectedKillerSlug ?? defaultKillerSlug(activeRuleset)] ??
      Object.values(activeRuleset.killers)[0] ??
      null
    );
  }, [activeRuleset, selectedKillerSlug]);

  const groupNameBySlug = useMemo(() => {
    const map = new Map<string, { name: string; color?: string }>();
    if (activeRuleset?.groups) {
      for (const group of activeRuleset.groups) {
        map.set(group.slug, {
          name: resolveLocalizedText(group.name, gameLocale) || group.slug,
          color: group.color,
        });
      }
    }
    return map;
  }, [activeRuleset, gameLocale]);

  const poolMaps = activeRuleset ? poolMapRule(activeRuleset.pool) : undefined;
  const shownKillerSlug = selectedKiller?.killerSlug ?? null;
  const killerEntity = shownKillerSlug ? catalog.killers[shownKillerSlug] : undefined;
  const killerName = killerEntity
    ? resolveEntityName(killerEntity, gameLocale)
    : (shownKillerSlug ?? '');

  const getGroupBadges = useCallback(
    (killerSlug: string) =>
      (showGroups ? (activeRuleset?.killers[killerSlug]?.groupSlugs ?? []) : []).flatMap((slug) => {
        const group = groupNameBySlug.get(slug);
        return group ? [{ key: slug, label: group.name, color: group.color }] : [];
      }),
    [activeRuleset, showGroups, groupNameBySlug],
  );
  const selectedGroupBadges = shownKillerSlug ? getGroupBadges(shownKillerSlug) : [];

  const killerPickerConfig: SlotPickerConfig | null = useMemo(() => {
    if (!killerPickerOpen || !activeRuleset) return null;
    return {
      title: t('crafter.killer.selectKiller'),
      category: 'killer',
      role: 'killer',
      ruleCategory: 'killers',
      selectedSlug: shownKillerSlug,
      allowClear: false,
      allowedSlugs: new Set(Object.keys(activeRuleset.killers)),
      getBadges: getGroupBadges,
      onSelect: (slug) => {
        if (slug) setSelectedKillerSlug(slug);
      },
    };
  }, [killerPickerOpen, activeRuleset, shownKillerSlug, getGroupBadges, t]);
  const closeKillerPicker = useCallback(() => setKillerPickerOpen(false), []);

  /** Groups with their matching killers. A search drops the groups without any. */
  const shownGroups = useMemo(() => {
    const groups = activeRuleset?.groups ?? [];
    const matches = createSlugFilter(
      groupQuery,
      'killer',
      groups.flatMap((group) => group.killerSlugs),
      gameLocale,
    );
    return groups
      .map((group) => ({
        ...group,
        killerSlugs: sortKillerSlugs(matches ? group.killerSlugs.filter(matches) : group.killerSlugs, gameLocale),
      }))
      .filter((group) => !matches || group.killerSlugs.length > 0);
  }, [activeRuleset, groupQuery, gameLocale]);

  // Shared by the Per-Killer and General tabs, so that switching tabs keeps the view.
  const rulePanelProps: Omit<RuleCategoryPanelProps, 'scope' | 'categories'> = {
    category: selectedCategory,
    onCategoryChange: (next) => {
      setSelectedCategory(next);
      setRuleQuery('');
    },
    mode: showListMode,
    onModeChange: setShowListMode,
    query: ruleQuery,
    onQueryChange: setRuleQuery,
    scale: displayScale,
    onScaleChange: (next) => {
      setDisplayScale(next);
      saveDisplayScale('explorer', next);
    },
    view: entityView,
    onViewChange: setEntityView,
    addonItemType,
    onAddonItemTypeChange: (next) => {
      setAddonItemType(next);
      setRuleQuery('');
    },
    gameLocale,
  };

  return (
    <>
      {/* Section Tabs (strictly respecting VisibilityPolicy) */}
      <div className="flex gap-1.5 overflow-x-auto pb-1">
        <button
          type="button"
          onClick={() => setActiveTab('killers')}
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-semibold sm:text-sm ${
            activeTab === 'killers'
              ? SELECTED_TAB
              : 'border-slate-800 bg-[#111623] text-slate-300 hover:border-slate-700'
          }`}
        >
          <Skull className="h-4 w-4" />
          {t('explorer.tab.killers')}
        </button>

        {showGeneral && (
          <button
            type="button"
            onClick={() => setActiveTab('general')}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-semibold sm:text-sm ${
              activeTab === 'general'
                ? SELECTED_TAB
                : 'border-slate-800 bg-[#111623] text-slate-300 hover:border-slate-700'
            }`}
          >
            <Shield className="h-4 w-4" />
            {t('explorer.tab.general')}
          </button>
        )}

        {showGroups && (
          <button
            type="button"
            onClick={() => setActiveTab('groups')}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-semibold sm:text-sm ${
              activeTab === 'groups'
                ? SELECTED_TAB
                : 'border-slate-800 bg-[#111623] text-slate-300 hover:border-slate-700'
            }`}
          >
            <Layers className="h-4 w-4" />
            {t('explorer.tab.groups')}
          </button>
        )}

        <button
          type="button"
          onClick={() => setActiveTab('changelog')}
          className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-semibold sm:text-sm ${
            activeTab === 'changelog'
              ? SELECTED_TAB
              : 'border-slate-800 bg-[#111623] text-slate-300 hover:border-slate-700'
          }`}
        >
          <History className="h-4 w-4" />
          {t('explorer.tab.changelog')}
        </button>
      </div>

      {/* PER-KILLER RULES TAB */}
      {activeTab === 'killers' && selectedKiller && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-slate-800 bg-[#111623] p-4 sm:p-5">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
              <h2 className="min-w-0">
                <button
                  type="button"
                  aria-haspopup="dialog"
                  title={t('explorer.killer.change')}
                  onClick={() => setKillerPickerOpen(true)}
                  className="group flex max-w-full items-center gap-3 rounded-xl border border-slate-700 bg-[#0b0f19] p-2 pr-3 text-left transition hover:border-sky-500/70 hover:bg-[#161d2e]"
                >
                  <EntityIcon
                    category="killer"
                    slug={selectedKiller.killerSlug}
                    label={killerName}
                    alt=""
                    className="h-14 w-14 shrink-0"
                  />
                  <span className="min-w-0">
                    <span className="block break-words text-lg font-bold text-white">
                      {killerName}
                    </span>
                    <span className="block text-xs font-normal text-slate-400 group-hover:text-sky-300">
                      {t('explorer.killer.change')}
                    </span>
                  </span>
                  <ChevronDown
                    className="h-5 w-5 shrink-0 text-slate-400 group-hover:text-sky-300"
                    aria-hidden="true"
                  />
                </button>
              </h2>
              <div className="flex flex-wrap items-center gap-2 text-xs">
                {selectedGroupBadges.map(({ key, ...badge }) => (
                  <ColorBadge key={key} {...badge} />
                ))}
                <span
                  className={`inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-semibold ${
                    selectedKiller.status === 'allowed'
                      ? 'border-emerald-500/40 bg-emerald-950/40 text-emerald-300'
                      : 'border-rose-500/40 bg-rose-950/40 text-rose-300'
                  }`}
                >
                  {selectedKiller.status === 'allowed' ? (
                    <>
                      <CheckCircle2 className="h-3 w-3" />
                      {t('explorer.killer.permitted')}
                    </>
                  ) : (
                    <>
                      <Ban className="h-3 w-3" />
                      {t('explorer.killer.disabled')}
                    </>
                  )}
                </span>

                <span className="rounded-md border border-slate-700 bg-slate-900 px-2 py-0.5 text-slate-300">
                  {t('explorer.killer.antiFacecamp')}:{' '}
                  <strong
                    className={
                      selectedKiller.antiFacecampPermitted
                        ? 'text-emerald-300'
                        : 'text-slate-400'
                    }
                  >
                    {selectedKiller.antiFacecampPermitted
                      ? t('explorer.killer.permitted')
                      : t('explorer.killer.disabled')}
                  </strong>
                </span>
              </div>
            </div>

            {/* Notes */}
            {selectedKiller.notes && (
              <div className="mt-4">
                <CollapsibleNotes
                  key={selectedKiller.killerSlug}
                  text={resolveLocalizedText(selectedKiller.notes, gameLocale)}
                />
              </div>
            )}

            {/* Maps */}
            <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-slate-800 pt-3 text-xs">
              <h3 className="flex items-center gap-1.5 font-bold uppercase tracking-wider text-slate-400">
                <MapPin className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
                {t('explorer.killer.maps')}
              </h3>
              <MapRuleText rule={killerMapRule(selectedKiller)} gameLocale={gameLocale} />
              {poolMaps && (
                <div className="flex basis-full flex-wrap items-center gap-x-3 gap-y-2">
                  <h4 className="font-semibold text-slate-400">{t('explorer.pool.maps')}</h4>
                  <MapRuleText rule={poolMaps} gameLocale={gameLocale} />
                </div>
              )}
            </div>
          </div>

          <RuleCategoryPanel
            {...rulePanelProps}
            scope={selectedKiller}
            categories={RULE_CATEGORIES}
          />
        </div>
      )}

      {/* GENERAL RULES TAB */}
      {activeTab === 'general' && showGeneral && activeRuleset.general && (
        <div className="space-y-4">
          {activeRuleset.general.notes && (
            <CollapsibleNotes
              key={activeRuleset.slug}
              text={resolveLocalizedText(activeRuleset.general.notes, gameLocale)}
            />
          )}

          {activeRuleset.baseline ? (
            <RuleCategoryPanel
              {...rulePanelProps}
              scope={activeRuleset.baseline}
              categories={GENERAL_RULE_CATEGORIES}
            />
          ) : (
            <p className="rounded-2xl border border-slate-800 bg-[#111623] p-6 text-center text-sm text-slate-400">
              {t('explorer.general.noBaseline')}
            </p>
          )}
        </div>
      )}

      {/* GROUPS TAB */}
      {activeTab === 'groups' && showGroups && activeRuleset.groups && (
        <div className="space-y-4">
          <SearchInput
            value={groupQuery}
            onChange={setGroupQuery}
            placeholder={t('explorer.groups.search')}
            className="sm:max-w-sm"
          />
          {shownGroups.length === 0 && (
            <p role="status" className="py-6 text-center text-sm text-slate-400">
              {groupQuery.trim()
                ? t('explorer.groups.noMatches', { query: groupQuery.trim() })
                : t('common.none')}
            </p>
          )}
          <div className="grid gap-4 md:grid-cols-2">
            {shownGroups.map((group) => (
              <div
                key={group.slug}
                className="rounded-2xl border border-slate-800 bg-[#111623] p-4"
              >
                <div className="mb-2 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span
                      className="h-3 w-3 rounded-full"
                      style={{ backgroundColor: group.color ?? '#94a3b8' }}
                    />
                    <h3 className="text-base font-bold text-slate-100">
                      {resolveLocalizedText(group.name, gameLocale) || group.slug}
                    </h3>
                  </div>
                  <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-xs text-slate-300">
                    {t('explorer.groups.killerCount', { count: group.killerSlugs.length })}
                  </span>
                </div>
                {group.notes && (
                  <p className="mb-3 text-xs text-slate-400">
                    {resolveLocalizedText(group.notes, gameLocale)}
                  </p>
                )}
                <div className="flex flex-wrap gap-1.5">
                  {group.killerSlugs.length === 0 ? (
                    <span className="text-xs text-slate-400">{t('common.none')}</span>
                  ) : (
                    group.killerSlugs.map((slug) => (
                      <button
                        key={slug}
                        type="button"
                        onClick={() => {
                          setSelectedKillerSlug(slug);
                          setActiveTab('killers');
                        }}
                        className="rounded-lg border border-slate-700 bg-[#0b0f19] px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:border-sky-500/60"
                      >
                        {catalog.killers[slug]
                          ? resolveEntityName(catalog.killers[slug]!, gameLocale)
                          : slug}
                      </button>
                    ))
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* CHANGELOG TAB */}
      {activeTab === 'changelog' && (
        <div className="space-y-3">
          {changelog.length === 0 ? (
            <div className="rounded-2xl border border-slate-800 bg-[#111623] p-6 text-center text-sm text-slate-400">
              {t('common.none')}
            </div>
          ) : (
            changelog.map((entry, idx) => (
              <ChangelogCard
                key={`${entry.version}-${idx}`}
                entry={entry}
                gameLocale={gameLocale}
                isCurrent={entry.version === currentVersion}
              />
            ))
          )}
        </div>
      )}

      <SlotPickerModal
        config={killerPickerConfig}
        ruleset={activeRuleset}
        gameLocale={gameLocale}
        hideBanned={hideBannedKillers}
        onToggleHideBanned={setHideBannedKillers}
        onClose={closeKillerPicker}
      />
    </>
  );
}
