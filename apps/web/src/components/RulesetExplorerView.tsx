import React, { useCallback, useMemo, useState } from 'react';
import { getCatalog, resolveEntityName, resolveLocalizedText } from '@rbd/catalog';
import { type AnyRuleset, type CompiledGroup, type CompiledKiller, RULE_CATEGORIES } from '@rbd/core';
import { Ban, BookOpen, CheckCircle2, ChevronDown, History, MapPin, Shield, type LucideIcon } from 'lucide-react';
import { useI18n } from '../i18n';
import type { ChangelogView } from '../lib/changelog';
import { useApp } from '../lib/context';
import { loadDisplayScale, saveDisplayScale } from '../lib/displayScale';
import { killerMapRule, type MapRule, poolMapRule } from '../lib/mapRules';
import { defaultKillerSlug } from '../lib/buildState';
import { sortKillerSlugs } from '../lib/entityOrder';
import { useEntityView } from '../lib/entityView';
import { GENERAL_RULE_CATEGORIES } from '../lib/ruleCategories';
import {
  type ExplorerScope,
  loadRuleListMode,
  type RuleListMode,
  type RuleView,
  saveRuleListMode,
} from '../lib/ruleViews';
import { ChangelogCard } from './ChangelogCard';
import { CollapsibleNotes } from './CollapsibleNotes';
import { ColorBadge } from './ColorBadge';
import { ContextBar } from './ContextBar';
import { EntityIcon } from './EntityIcon';
import { GroupRules } from './GroupRules';
import { RuleSectionsPanel, type RuleSectionsPanelProps } from './RuleSectionsPanel';
import { type SlotPickerConfig, SlotPickerModal } from './SlotPickerModal';
import { SELECTED_TAB } from './ui';

type ExplorerTab = 'rules' | 'changelog';

/** Where the explorer opens, when the page already knows what the reader is after. */
export interface ExplorerStart {
  activeTab?: ExplorerTab;
  scope?: ExplorerScope;
  ruleView?: RuleView;
  showListMode?: RuleListMode;
  ruleQuery?: string;
}

/** What is open and selected. Kept by the page, so that loading another ruleset does not reset it. */
export function useExplorerState(initial: ExplorerStart = {}) {
  const [activeTab, setActiveTab] = useState<ExplorerTab>(initial.activeTab ?? 'rules');
  const [scope, setScope] = useState<ExplorerScope>(initial.scope ?? { kind: 'killer', slug: null });
  const [ruleView, setRuleView] = useState<RuleView>(initial.ruleView ?? 'killer');
  const [showListMode, setShowListMode] = useState<RuleListMode>(
    () => initial.showListMode ?? loadRuleListMode(),
  );
  const [ruleQuery, setRuleQuery] = useState(initial.ruleQuery ?? '');
  const [displayScale, setDisplayScale] = useState(() => loadDisplayScale('explorer'));
  const [entityView, setEntityView] = useEntityView('explorer');
  const [scopePickerOpen, setScopePickerOpen] = useState(false);
  const [hideBannedKillers, setHideBannedKillers] = useState(false);
  return {
    activeTab, setActiveTab,
    scope, setScope,
    ruleView, setRuleView,
    showListMode, setShowListMode,
    ruleQuery, setRuleQuery,
    displayScale, setDisplayScale,
    entityView, setEntityView,
    scopePickerOpen, setScopePickerOpen,
    hideBannedKillers, setHideBannedKillers,
  };
}

export type ExplorerState = ReturnType<typeof useExplorerState>;

/**
 * The scope the ruleset can show: one it does not publish, or does not have, gives way to the
 * killer it opens with.
 */
export function resolveExplorerScope(
  ruleset: AnyRuleset,
  scope: ExplorerScope,
): { kind: 'general' } | { kind: 'group'; group: CompiledGroup } | { kind: 'killer'; killer: CompiledKiller | null } {
  if (scope.kind === 'general' && ruleset.visibility.showGeneralRules && ruleset.general) {
    return { kind: 'general' };
  }
  if (scope.kind === 'group' && ruleset.visibility.showGroups) {
    const group = ruleset.groups?.find((entry) => entry.slug === scope.slug);
    if (group) return { kind: 'group', group };
  }
  const slug = scope.kind === 'killer' ? scope.slug : null;
  return {
    kind: 'killer',
    killer:
      ruleset.killers[slug ?? defaultKillerSlug(ruleset)] ??
      ruleset.killers[defaultKillerSlug(ruleset)] ??
      Object.values(ruleset.killers)[0] ??
      null,
  };
}

export interface RulesetExplorerViewProps {
  state: ExplorerState;
  ruleset: AnyRuleset;
  changelog: ChangelogView[];
  /** Marks the changelog entry of the version on display. */
  currentVersion?: string;
  /** What the page puts in the bar around the scope: the ruleset before it, what to do with it after. */
  barLeading?: React.ReactNode;
  barTrailing?: React.ReactNode;
  /** Off where another header already stays in view. */
  sticky?: boolean;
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

/** The rules as participants read them: of a killer, of everyone or of a group, as far as `visibility` allows. */
export function RulesetExplorerView({
  state,
  ruleset: activeRuleset,
  changelog,
  currentVersion,
  barLeading,
  barTrailing,
  sticky = true,
}: RulesetExplorerViewProps): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = useApp();
  const catalog = getCatalog();
  const {
    activeTab, setActiveTab,
    scope, setScope,
    ruleView, setRuleView,
    showListMode, setShowListMode,
    ruleQuery, setRuleQuery,
    displayScale, setDisplayScale,
    entityView, setEntityView,
    scopePickerOpen, setScopePickerOpen,
    hideBannedKillers, setHideBannedKillers,
  } = state;

  const showGeneral = Boolean(activeRuleset.visibility.showGeneralRules && activeRuleset.general);
  const groups = (activeRuleset.visibility.showGroups && activeRuleset.groups) || [];
  const shown = useMemo(() => resolveExplorerScope(activeRuleset, scope), [activeRuleset, scope]);
  const selectedKiller = shown.kind === 'killer' ? shown.killer : null;

  const groupLabel = useCallback(
    (group: CompiledGroup) => resolveLocalizedText(group.name, gameLocale) || group.slug,
    [gameLocale],
  );
  const killerLabel = useCallback(
    (slug: string) => (catalog.killers[slug] ? resolveEntityName(catalog.killers[slug], gameLocale) : slug),
    [catalog, gameLocale],
  );

  const poolMaps = poolMapRule(activeRuleset.pool);
  const shownKillerSlug = selectedKiller?.killerSlug ?? null;
  const killerName = shownKillerSlug ? killerLabel(shownKillerSlug) : '';

  const getGroupBadges = useCallback(
    (killerSlug: string) =>
      (activeRuleset.killers[killerSlug]?.groupSlugs ?? []).flatMap((slug) => {
        const group = groups.find((entry) => entry.slug === slug);
        return group ? [{ key: slug, label: groupLabel(group), color: group.color }] : [];
      }),
    [activeRuleset, groups, groupLabel],
  );
  const selectedGroups = selectedKiller
    ? (selectedKiller.groupSlugs ?? []).flatMap((slug) => groups.find((entry) => entry.slug === slug) ?? [])
    : [];

  const choose = useCallback(
    (next: ExplorerScope) => {
      setScope(next);
      setActiveTab('rules');
      setScopePickerOpen(false);
    },
    [setScope, setActiveTab, setScopePickerOpen],
  );

  const scopePickerConfig: SlotPickerConfig | null = useMemo(() => {
    if (!scopePickerOpen) return null;
    const option = (selected: boolean) =>
      `inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
        selected ? SELECTED_TAB : 'border-slate-700 bg-[#0b0f19] text-slate-200 hover:border-slate-500'
      }`;
    return {
      title: t('explorer.scope.choose'),
      category: 'killer',
      role: 'killer',
      ruleCategory: 'killers',
      selectedSlug: shownKillerSlug,
      allowClear: false,
      allowedSlugs: new Set(Object.keys(activeRuleset.killers)),
      getBadges: getGroupBadges,
      // Whose rules to read is not always a killer's: everyone's, or what a group adds.
      extra: (showGeneral || groups.length > 0) && (
        <div className="flex flex-wrap items-center gap-1.5">
          {showGeneral && (
            <button
              type="button"
              aria-pressed={shown.kind === 'general'}
              onClick={() => choose({ kind: 'general' })}
              className={option(shown.kind === 'general')}
            >
              <Shield className="h-4 w-4" aria-hidden="true" />
              {t('explorer.tab.general')}
            </button>
          )}
          {groups.length > 0 && (
            <span className="ml-1 text-xs font-semibold text-slate-400">{t('explorer.tab.groups')}</span>
          )}
          {groups.map((group) => {
            const selected = shown.kind === 'group' && shown.group.slug === group.slug;
            return (
              <button
                key={group.slug}
                type="button"
                aria-pressed={selected}
                onClick={() => choose({ kind: 'group', slug: group.slug })}
                className={option(selected)}
              >
                <span
                  aria-hidden="true"
                  className="h-2.5 w-2.5 rounded-full"
                  style={{ backgroundColor: group.color ?? '#94a3b8' }}
                />
                {groupLabel(group)}
                <span className="font-normal text-slate-400">{group.killerSlugs.length}</span>
              </button>
            );
          })}
        </div>
      ),
      onSelect: (slug) => {
        if (slug) choose({ kind: 'killer', slug });
      },
    };
  }, [scopePickerOpen, activeRuleset, shown, shownKillerSlug, showGeneral, groups, getGroupBadges, groupLabel, choose, t]);
  const closeScopePicker = useCallback(() => setScopePickerOpen(false), [setScopePickerOpen]);

  const scopeName =
    shown.kind === 'general'
      ? t('explorer.tab.general')
      : shown.kind === 'group'
        ? groupLabel(shown.group)
        : killerName;

  // Shared by every scope, so that moving to another keeps the view.
  const rulePanelProps: Omit<RuleSectionsPanelProps, 'scope' | 'categories'> = {
    view: ruleView,
    onViewChange: setRuleView,
    mode: showListMode,
    onModeChange: (next) => {
      setShowListMode(next);
      saveRuleListMode(next);
    },
    query: ruleQuery,
    onQueryChange: setRuleQuery,
    scale: displayScale,
    onScaleChange: (next) => {
      setDisplayScale(next);
      saveDisplayScale('explorer', next);
    },
    entityView,
    onEntityViewChange: setEntityView,
    gameLocale,
    sticky,
  };

  const tabs: [ExplorerTab, LucideIcon, string][] = [
    ['rules', BookOpen, t('explorer.tab.rules')],
    ['changelog', History, t('explorer.tab.changelog')],
  ];

  return (
    <>
      <ContextBar label={t('explorer.scope.label')} sticky={sticky}>
        {barLeading}
        <button
          type="button"
          aria-haspopup="dialog"
          aria-label={`${t('explorer.scope.label')}: ${scopeName}`}
          title={t('explorer.scope.choose')}
          onClick={() => setScopePickerOpen(true)}
          className={`group inline-flex min-w-0 items-center gap-2 rounded-xl border border-slate-700/90 bg-[#0b0f19] p-1 pr-2 text-sm transition hover:border-sky-500/70 ${
            barLeading ? 'shrink-0 sm:max-w-64' : 'flex-1'
          }`}
        >
          {shown.kind === 'killer' && shownKillerSlug ? (
            <EntityIcon
              category="killer"
              slug={shownKillerSlug}
              role="killer"
              label={killerName}
              alt=""
              className="h-7 w-7 shrink-0 rounded-md"
            />
          ) : shown.kind === 'group' ? (
            <span className="flex h-7 w-7 shrink-0 items-center justify-center">
              <span
                aria-hidden="true"
                className="h-3.5 w-3.5 rounded-full"
                style={{ backgroundColor: shown.group.color ?? '#94a3b8' }}
              />
            </span>
          ) : (
            <Shield className="h-7 w-7 shrink-0 p-1 text-sky-300" aria-hidden="true" />
          )}
          <span className={`truncate font-semibold text-slate-100 ${barLeading ? 'max-sm:hidden' : ''}`}>
            {scopeName}
          </span>
          <ChevronDown
            className="h-4 w-4 shrink-0 text-slate-400 group-hover:text-sky-300"
            aria-hidden="true"
          />
        </button>
        {barTrailing}
      </ContextBar>

      <div className="flex gap-1.5">
        {tabs.map(([tab, Icon, label]) => (
          <button
            key={tab}
            type="button"
            aria-pressed={activeTab === tab}
            onClick={() => setActiveTab(tab)}
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-3.5 py-1.5 text-xs font-semibold sm:text-sm ${
              activeTab === tab
                ? SELECTED_TAB
                : 'border-slate-800 bg-[#111623] text-slate-300 hover:border-slate-700'
            }`}
          >
            <Icon className="h-4 w-4" />
            {label}
          </button>
        ))}
      </div>

      {/* A KILLER: what applies in its matches */}
      {activeTab === 'rules' && selectedKiller && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-slate-800 bg-[#111623] p-4 sm:p-5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs">
              <h2 className="text-base font-bold text-white">{killerName}</h2>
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
                  className={selectedKiller.antiFacecampPermitted ? 'text-emerald-300' : 'text-slate-400'}
                >
                  {selectedKiller.antiFacecampPermitted
                    ? t('explorer.killer.permitted')
                    : t('explorer.killer.disabled')}
                </strong>
              </span>

              {/* A group leads to what it adds. */}
              {selectedGroups.map((group) => (
                <button
                  key={group.slug}
                  type="button"
                  title={t('explorer.group.open', { group: groupLabel(group) })}
                  onClick={() => choose({ kind: 'group', slug: group.slug })}
                  className="rounded transition hover:brightness-150"
                >
                  <ColorBadge label={groupLabel(group)} color={group.color} />
                </button>
              ))}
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

          <RuleSectionsPanel {...rulePanelProps} scope={selectedKiller} categories={RULE_CATEGORIES} />
        </div>
      )}

      {/* EVERYONE: what applies whichever the killer */}
      {activeTab === 'rules' && shown.kind === 'general' && (
        <div className="space-y-4">
          {activeRuleset.general?.notes && (
            <CollapsibleNotes
              key={activeRuleset.slug}
              text={resolveLocalizedText(activeRuleset.general.notes, gameLocale)}
            />
          )}

          {activeRuleset.baseline ? (
            <RuleSectionsPanel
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

      {/* A GROUP: what it adds for its killers */}
      {activeTab === 'rules' && shown.kind === 'group' && (
        <div className="space-y-4 rounded-2xl border border-slate-800 bg-[#111623] p-4 sm:p-5">
          <div className="flex flex-wrap items-center gap-2">
            <span
              aria-hidden="true"
              className="h-3 w-3 rounded-full"
              style={{ backgroundColor: shown.group.color ?? '#94a3b8' }}
            />
            <h2 className="text-base font-bold text-white">{groupLabel(shown.group)}</h2>
            <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-xs text-slate-300">
              {t('explorer.groups.killerCount', { count: shown.group.killerSlugs.length })}
            </span>
          </div>
          {shown.group.notes && (
            <CollapsibleNotes
              key={shown.group.slug}
              text={resolveLocalizedText(shown.group.notes, gameLocale)}
            />
          )}

          <div>
            <h3 className="mb-1.5 text-xs font-bold uppercase tracking-wider text-slate-400">
              {t('explorer.group.members')}
            </h3>
            <div className="flex flex-wrap gap-1.5">
              {shown.group.killerSlugs.length === 0 ? (
                <span className="text-xs text-slate-400">{t('common.none')}</span>
              ) : (
                sortKillerSlugs(shown.group.killerSlugs, gameLocale).map((slug) => (
                  <button
                    key={slug}
                    type="button"
                    onClick={() => choose({ kind: 'killer', slug })}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-[#0b0f19] py-0.5 pl-0.5 pr-2.5 text-xs font-medium text-slate-200 transition hover:border-sky-500/60"
                  >
                    <EntityIcon
                      category="killer"
                      slug={slug}
                      role="killer"
                      label={killerLabel(slug)}
                      alt=""
                      className="h-7 w-7 shrink-0 rounded-md"
                    />
                    {killerLabel(slug)}
                  </button>
                ))
              )}
            </div>
          </div>

          <div className="border-t border-slate-800 pt-4">
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-300">
              {t('explorer.group.delta')}
            </h3>
            <p className="mb-3 mt-0.5 text-xs text-slate-400">{t('explorer.group.deltaHint')}</p>
            <GroupRules rules={shown.group} ruleset={activeRuleset} gameLocale={gameLocale} />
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
        config={scopePickerConfig}
        ruleset={activeRuleset}
        gameLocale={gameLocale}
        hideBanned={hideBannedKillers}
        onToggleHideBanned={setHideBannedKillers}
        onClose={closeScopePicker}
      />
    </>
  );
}
