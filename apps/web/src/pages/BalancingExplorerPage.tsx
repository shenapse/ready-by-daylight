import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { getCatalog, resolveEntityName, resolveLocalizedText, type EntityCategory } from '@rbd/catalog';
import {
  type AnyRuleset,
  type CompiledKiller,
  exportRulesetText,
  RULE_CATEGORIES,
  type RuleCategory,
} from '@rbd/core';
import { useNavigate } from '@tanstack/react-router';
import {
  AlertTriangle,
  Archive,
  Ban,
  BookOpen,
  Check,
  CheckCircle2,
  Copy,
  FileText,
  History,
  Layers,
  Loader2,
  Lock,
  MapPin,
  Search,
  Shield,
  Skull,
  Wrench,
} from 'lucide-react';
import { EntityIcon } from '../components/EntityIcon';
import { HumanGate } from '../components/HumanGate';
import { useI18n } from '../i18n';
import {
  ApiClientError,
  getPublicRuleset,
  publicExportUrl,
  sandboxExportZipUrl,
} from '../lib/api';
import { downloadText, getDemoRuleset } from '../lib/buildState';
import { useApp } from '../lib/context';
import type { PublicRulesetDetailResponse } from '../lib/types';

type ExplorerTab = 'killers' | 'general' | 'tiers' | 'changelog';

const CATEGORY_INFO: Record<
  RuleCategory,
  { label: string; entityCategory: EntityCategory; role?: 'killer' | 'survivor' }
> = {
  survivor_perks: { label: 'Survivor Perks', entityCategory: 'perk', role: 'survivor' },
  killer_perks: { label: 'Killer Perks', entityCategory: 'perk', role: 'killer' },
  survivor_items: { label: 'Survivor Items', entityCategory: 'item', role: 'survivor' },
  survivor_item_addons: { label: 'Item Add-ons', entityCategory: 'item_addon', role: 'survivor' },
  killer_power_addons: { label: 'Power Add-ons', entityCategory: 'power_addon', role: 'killer' },
  survivor_offerings: { label: 'Survivor Offerings', entityCategory: 'offering', role: 'survivor' },
  killer_offerings: { label: 'Killer Offerings', entityCategory: 'offering', role: 'killer' },
};

function resolveCatalogEntity(category: RuleCategory, slug: string) {
  const catalog = getCatalog();
  switch (category) {
    case 'survivor_perks':
    case 'killer_perks':
      return catalog.perks[slug];
    case 'survivor_items':
      return catalog.items[slug];
    case 'survivor_item_addons':
      return catalog.itemAddons[slug];
    case 'killer_power_addons':
      return catalog.powerAddons[slug];
    case 'survivor_offerings':
    case 'killer_offerings':
      return catalog.offerings[slug];
  }
}

export function BalancingExplorerPage(): React.JSX.Element {
  const { t } = useI18n();
  const navigate = useNavigate();
  const {
    gameLocale,
    human,
    markHumanRequired,
    sandbox,
    publicRulesets,
    setCraftTarget,
    showToast,
  } = useApp();

  const catalog = getCatalog();

  const [sourceKey, setSourceKey] = useState<string>(() =>
    sandbox.active ? 'sandbox' : 'demo',
  );
  const [publicDetail, setPublicDetail] = useState<PublicRulesetDetailResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<ExplorerTab>('killers');
  const [killerFilter, setKillerFilter] = useState('');
  const [selectedKillerSlug, setSelectedKillerSlug] = useState<string>('the_trapper');
  const [selectedCategory, setSelectedCategory] = useState<RuleCategory>('survivor_perks');
  const [showListMode, setShowListMode] = useState<'banned' | 'allowed'>('banned');
  const [copiedMd, setCopiedMd] = useState(false);

  const loadPublic = useCallback(
    async (orgSlug: string, rulesetSlug: string, versionTag?: string) => {
      setLoading(true);
      try {
        const detail = await getPublicRuleset(orgSlug, rulesetSlug, versionTag);
        setPublicDetail(detail);
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 403) {
          markHumanRequired();
        }
        showToast(err instanceof Error ? err.message : 'Failed to load ruleset.', 'error');
      } finally {
        setLoading(false);
      }
    },
    [markHumanRequired, showToast],
  );

  // Auto-select first published ruleset once available if still on demo and sandbox isn't active
  useEffect(() => {
    if (sourceKey === 'demo' && !sandbox.active && publicRulesets.length > 0) {
      const first = publicRulesets[0]!;
      const nextKey = `public:${first.org.slug}/${first.slug}`;
      setSourceKey(nextKey);
      void loadPublic(first.org.slug, first.slug);
    }
  }, [publicRulesets, sandbox.active, sourceKey, loadPublic]);

  const activeRuleset: AnyRuleset | null = useMemo(() => {
    if (sourceKey === 'sandbox') return sandbox.state?.ruleset ?? null;
    if (sourceKey === 'demo') return getDemoRuleset();
    if (sourceKey.startsWith('public:')) return publicDetail?.projection ?? null;
    return null;
  }, [sourceKey, sandbox.state?.ruleset, publicDetail]);

  const showGeneral = Boolean(
    activeRuleset && activeRuleset.visibility.showGeneralRules && activeRuleset.general,
  );
  const showTiers = Boolean(
    activeRuleset &&
      activeRuleset.visibility.showTiers &&
      activeRuleset.visibility.showTierAssignments &&
      activeRuleset.tiers,
  );
  const canDownloadZip = Boolean(activeRuleset?.visibility.allowDataDownload);

  // Guard activeTab if visibility changes
  useEffect(() => {
    if (activeTab === 'general' && !showGeneral) setActiveTab('killers');
    if (activeTab === 'tiers' && !showTiers) setActiveTab('killers');
  }, [activeTab, showGeneral, showTiers]);

  const killerEntries = useMemo(() => {
    if (!activeRuleset) return [];
    const q = killerFilter.trim().toLowerCase();
    return Object.values(activeRuleset.killers)
      .map((k) => {
        const entity = catalog.killers[k.killerSlug];
        const name = entity ? resolveEntityName(entity, gameLocale) : k.killerSlug;
        const enName = entity?.names.en ?? k.killerSlug;
        return { compiled: k, name, enName };
      })
      .filter(
        (entry) =>
          !q ||
          entry.name.toLowerCase().includes(q) ||
          entry.enName.toLowerCase().includes(q) ||
          entry.compiled.killerSlug.includes(q),
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [activeRuleset, killerFilter, catalog.killers, gameLocale]);

  const selectedKiller: CompiledKiller | null = useMemo(() => {
    if (!activeRuleset) return null;
    return (
      activeRuleset.killers[selectedKillerSlug] ??
      Object.values(activeRuleset.killers)[0] ??
      null
    );
  }, [activeRuleset, selectedKillerSlug]);

  const handleSourceChange = (val: string) => {
    setSourceKey(val);
    if (val.startsWith('public:')) {
      const [orgSlug, rulesetSlug] = val.slice('public:'.length).split('/');
      if (orgSlug && rulesetSlug) {
        void loadPublic(orgSlug, rulesetSlug);
      }
    } else {
      setPublicDetail(null);
    }
  };

  const handleCopyMarkdown = async () => {
    if (!activeRuleset) return;
    const md = exportRulesetText(activeRuleset, {
      format: 'discord_markdown',
      locale: gameLocale,
      catalog,
    });
    try {
      await navigator.clipboard.writeText(md);
      setCopiedMd(true);
      showToast(t('common.copied'), 'success');
      window.setTimeout(() => setCopiedMd(false), 2000);
    } catch {
      downloadText(md, `${activeRuleset.slug}-rulebook.md`, 'text/markdown;charset=utf-8');
    }
  };

  const handleDownloadText = () => {
    if (!activeRuleset) return;
    const txt = exportRulesetText(activeRuleset, {
      format: 'plain_text',
      locale: gameLocale,
      catalog,
    });
    downloadText(txt, `${activeRuleset.slug}-rulebook.txt`);
  };

  const handleCraftWithThis = () => {
    if (sourceKey === 'sandbox') {
      setCraftTarget({ kind: 'sandbox' });
    } else if (sourceKey === 'demo') {
      setCraftTarget({ kind: 'demo' });
    } else if (publicDetail) {
      setCraftTarget({
        kind: 'public',
        orgSlug: publicDetail.org.slug,
        rulesetSlug: publicDetail.ruleset.slug,
        versionTag: publicDetail.versionTag,
      });
    }
    void navigate({ to: '/' });
  };

  const zipDownloadHref = useMemo(() => {
    if (!canDownloadZip) return null;
    if (sourceKey === 'sandbox') return sandboxExportZipUrl();
    if (publicDetail) {
      return publicExportUrl(
        publicDetail.org.slug,
        publicDetail.ruleset.slug,
        publicDetail.versionTag,
        'zip',
        gameLocale,
      );
    }
    return null;
  }, [canDownloadZip, sourceKey, publicDetail, gameLocale]);

  const tierNameBySlug = useMemo(() => {
    const map = new Map<string, { name: string; color?: string }>();
    if (activeRuleset?.tiers) {
      for (const tier of activeRuleset.tiers) {
        map.set(tier.slug, {
          name: resolveLocalizedText(tier.name, gameLocale) || tier.slug,
          color: tier.color,
        });
      }
    }
    return map;
  }, [activeRuleset, gameLocale]);

  return (
    <div className="space-y-5">
      {/* Human Gate when public backend requires verification */}
      {!human.loading && !human.verified && human.backendAvailable && !sandbox.active && (
        <HumanGate />
      )}

      {/* Header & Ruleset Picker */}
      <section className="rounded-2xl border border-slate-800/90 bg-[#111623] p-4 shadow-lg shadow-black/30 sm:p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
          <div className="flex-1 space-y-2">
            <div className="flex items-center gap-2">
              <BookOpen className="h-5 w-5 text-rose-400" />
              <h1 className="text-lg font-bold text-slate-100 sm:text-xl">
                {t('explorer.title')}
              </h1>
            </div>

            <div className="flex flex-col gap-2 sm:flex-row">
              <select
                aria-label={t('explorer.selectRuleset')}
                value={sourceKey}
                onChange={(e) => handleSourceChange(e.target.value)}
                className="flex-1 rounded-xl border border-slate-700/80 bg-[#0b0f19] px-3 py-2 text-sm text-slate-100 focus:border-rose-500/70 focus:outline-none"
              >
                {sandbox.active && sandbox.state?.ruleset && (
                  <option value="sandbox">
                    ⚡ {t('crafter.balancing.sandbox')} ({sandbox.state.ruleset.slug})
                  </option>
                )}
                {publicRulesets.map((rs) => (
                  <option key={rs.id} value={`public:${rs.org.slug}/${rs.slug}`}>
                    {rs.org.name} — {resolveLocalizedText(rs.name, gameLocale) || rs.slug} (
                    {rs.latestVersionTag})
                  </option>
                ))}
                <option value="demo">✨ {t('crafter.balancing.demo')}</option>
              </select>

              {sourceKey.startsWith('public:') && publicDetail && (
                <select
                  aria-label={t('explorer.version')}
                  value={publicDetail.versionTag}
                  onChange={(e) =>
                    void loadPublic(
                      publicDetail.org.slug,
                      publicDetail.ruleset.slug,
                      e.target.value,
                    )
                  }
                  className="rounded-xl border border-slate-700/80 bg-[#0b0f19] px-3 py-2 font-mono text-xs text-slate-100 focus:border-rose-500/70 focus:outline-none sm:w-36"
                >
                  {publicDetail.versions.map((v) => (
                    <option key={v.versionTag} value={v.versionTag}>
                      {v.versionTag}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          {/* Action bar */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!activeRuleset}
              onClick={handleCraftWithThis}
              className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:opacity-50 sm:text-sm"
            >
              <Wrench className="h-4 w-4" />
              <span>{t('explorer.export.craftWithThis')}</span>
            </button>

            <button
              type="button"
              disabled={!activeRuleset}
              onClick={() => void handleCopyMarkdown()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-500"
            >
              {copiedMd ? <Check className="h-4 w-4 text-emerald-400" /> : <Copy className="h-4 w-4" />}
              <span>{t('explorer.export.markdown')}</span>
            </button>

            <button
              type="button"
              disabled={!activeRuleset}
              onClick={handleDownloadText}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-500"
            >
              <FileText className="h-4 w-4" />
              <span>{t('explorer.export.text')}</span>
            </button>

            {zipDownloadHref ? (
              <a
                href={zipDownloadHref}
                download
                className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-950/40 px-3 py-2 text-xs font-semibold text-sky-200 transition hover:bg-sky-900/50"
              >
                <Archive className="h-4 w-4" />
                <span>{t('explorer.export.zip')}</span>
              </a>
            ) : (
              <span
                title={t('explorer.export.downloadDisabled')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-[#0b0f19] px-3 py-2 text-xs text-slate-500"
              >
                <Lock className="h-3.5 w-3.5" />
                <span>.zip</span>
              </span>
            )}
          </div>
        </div>

        {/* Outdated version warning */}
        {publicDetail?.isOutdated && (
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-500/40 bg-amber-950/35 px-3.5 py-2.5 text-xs text-amber-200">
            <span className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 text-amber-400" />
              {t('crafter.balancing.outdatedWarning', {
                current: publicDetail.versionTag,
                latest: publicDetail.latestVersionTag,
              })}
            </span>
            <button
              type="button"
              onClick={() =>
                void loadPublic(
                  publicDetail.org.slug,
                  publicDetail.ruleset.slug,
                  publicDetail.latestVersionTag,
                )
              }
              className="rounded-lg bg-amber-500 px-2.5 py-1 text-xs font-bold text-slate-950"
            >
              {t('crafter.balancing.switchLatest', { latest: publicDetail.latestVersionTag })}
            </button>
          </div>
        )}

        {/* Active hotfix notice */}
        {activeRuleset?.hotfix && (
          <div className="mt-3 rounded-xl border border-rose-500/35 bg-rose-950/25 px-3.5 py-2 text-xs text-rose-200">
            <span className="font-bold uppercase tracking-wider text-rose-400">Hotfix Active: </span>
            {activeRuleset.hotfix.reason || 'Emergency balance overlay applied.'}
          </div>
        )}
      </section>

      {loading && (
        <div className="flex items-center justify-center py-16 text-slate-400">
          <Loader2 className="mr-2 h-5 w-5 animate-spin" />
          <span>{t('common.loading')}</span>
        </div>
      )}

      {!loading && activeRuleset && (
        <>
          {/* Section Tabs (strictly respecting VisibilityPolicy) */}
          <div className="flex gap-1.5 overflow-x-auto pb-1">
            <button
              type="button"
              onClick={() => setActiveTab('killers')}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-semibold sm:text-sm ${
                activeTab === 'killers'
                  ? 'border-rose-500 bg-rose-600 text-white'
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
                    ? 'border-rose-500 bg-rose-600 text-white'
                    : 'border-slate-800 bg-[#111623] text-slate-300 hover:border-slate-700'
                }`}
              >
                <Shield className="h-4 w-4" />
                {t('explorer.tab.general')}
              </button>
            )}

            {showTiers && (
              <button
                type="button"
                onClick={() => setActiveTab('tiers')}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-semibold sm:text-sm ${
                  activeTab === 'tiers'
                    ? 'border-rose-500 bg-rose-600 text-white'
                    : 'border-slate-800 bg-[#111623] text-slate-300 hover:border-slate-700'
                }`}
              >
                <Layers className="h-4 w-4" />
                {t('explorer.tab.tiers')}
              </button>
            )}

            <button
              type="button"
              onClick={() => setActiveTab('changelog')}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-semibold sm:text-sm ${
                activeTab === 'changelog'
                  ? 'border-rose-500 bg-rose-600 text-white'
                  : 'border-slate-800 bg-[#111623] text-slate-300 hover:border-slate-700'
              }`}
            >
              <History className="h-4 w-4" />
              {t('explorer.tab.changelog')}
            </button>
          </div>

          {/* PER-KILLER RULES TAB */}
          {activeTab === 'killers' && selectedKiller && (
            <div className="grid gap-4 lg:grid-cols-12">
              {/* Killer Search Sidebar / Mobile Horizontal Strip */}
              <div className="rounded-2xl border border-slate-800 bg-[#111623] p-3 lg:col-span-4 xl:col-span-3">
                <div className="relative mb-2.5">
                  <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
                  <input
                    type="text"
                    value={killerFilter}
                    onChange={(e) => setKillerFilter(e.target.value)}
                    placeholder={t('explorer.killer.searchPlaceholder')}
                    className="w-full rounded-xl border border-slate-700/80 bg-[#0b0f19] py-1.5 pl-8 pr-3 text-xs text-slate-100 placeholder-slate-500 focus:border-rose-500/70 focus:outline-none"
                  />
                </div>

                <div className="flex gap-1.5 overflow-x-auto pb-1 lg:max-h-[65vh] lg:flex-col lg:overflow-y-auto">
                  {killerEntries.map(({ compiled, name }) => {
                    const active = compiled.killerSlug === selectedKiller.killerSlug;
                    const tierInfo =
                      showTiers && compiled.tierSlug
                        ? tierNameBySlug.get(compiled.tierSlug)
                        : undefined;
                    return (
                      <button
                        key={compiled.killerSlug}
                        type="button"
                        onClick={() => setSelectedKillerSlug(compiled.killerSlug)}
                        className={`flex shrink-0 items-center gap-2 rounded-xl border px-2.5 py-2 text-left transition lg:w-full ${
                          active
                            ? 'border-rose-500/80 bg-rose-950/35 text-white'
                            : 'border-slate-800/80 bg-[#0c101a] text-slate-300 hover:border-slate-700'
                        }`}
                      >
                        <EntityIcon
                          category="killer"
                          slug={compiled.killerSlug}
                          label={name}
                          className="h-8 w-8 shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="truncate text-xs font-semibold">{name}</div>
                          <div className="flex items-center gap-1.5 text-[10px]">
                            {compiled.status !== 'allowed' && (
                              <span className="font-bold uppercase text-rose-400">
                                {t('explorer.killer.disabled')}
                              </span>
                            )}
                            {tierInfo && (
                              <span
                                className="rounded px-1.5 py-0.2 font-semibold text-slate-100"
                                style={{
                                  backgroundColor: tierInfo.color
                                    ? `${tierInfo.color}33`
                                    : '#1e293b',
                                }}
                              >
                                {tierInfo.name}
                              </span>
                            )}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Selected Killer Rule Details */}
              <div className="space-y-4 lg:col-span-8 xl:col-span-9">
                <div className="rounded-2xl border border-slate-800 bg-[#111623] p-4 sm:p-5">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="flex items-center gap-3">
                      <EntityIcon
                        category="killer"
                        slug={selectedKiller.killerSlug}
                        label={
                          catalog.killers[selectedKiller.killerSlug]
                            ? resolveEntityName(
                                catalog.killers[selectedKiller.killerSlug]!,
                                gameLocale,
                              )
                            : selectedKiller.killerSlug
                        }
                        className="h-14 w-14"
                      />
                      <div>
                        <h2 className="text-lg font-bold text-white">
                          {catalog.killers[selectedKiller.killerSlug]
                            ? resolveEntityName(
                                catalog.killers[selectedKiller.killerSlug]!,
                                gameLocale,
                              )
                            : selectedKiller.killerSlug}
                        </h2>
                        <div className="mt-1 flex flex-wrap items-center gap-2 text-xs">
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
                    </div>
                  </div>

                  {/* Notes */}
                  {selectedKiller.notes && (
                    <div className="mt-4 rounded-xl border border-slate-800 bg-[#0b0f19] p-3 text-sm text-slate-200">
                      <div className="mb-1 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                        {t('explorer.killer.notes')}
                      </div>
                      <p className="whitespace-pre-wrap">
                        {resolveLocalizedText(selectedKiller.notes, gameLocale)}
                      </p>
                    </div>
                  )}

                  {/* Maps + Team Constraints */}
                  <div className="mt-4 grid gap-3 sm:grid-cols-2">
                    <div className="rounded-xl border border-slate-800 bg-[#0b0f19] p-3">
                      <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                        <MapPin className="h-3.5 w-3.5 text-sky-400" />
                        {t('explorer.killer.maps')}
                      </div>
                      {!selectedKiller.mapsRestricted ? (
                        <p className="text-xs text-slate-300">{t('explorer.killer.allMaps')}</p>
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {selectedKiller.maps.allowed.map((mapSlug) => (
                            <span
                              key={mapSlug}
                              className="rounded-md border border-sky-500/30 bg-sky-950/40 px-2 py-0.5 text-xs text-sky-200"
                            >
                              {catalog.maps[mapSlug]
                                ? resolveEntityName(catalog.maps[mapSlug]!, gameLocale)
                                : mapSlug}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="rounded-xl border border-slate-800 bg-[#0b0f19] p-3 text-xs">
                      <div className="mb-1.5 text-[11px] font-bold uppercase tracking-wider text-slate-400">
                        {t('explorer.constraints.maxRepetition')}
                      </div>
                      <div className="font-mono text-sm font-bold text-slate-100">
                        {selectedKiller.teamConstraints.maxPerkRepetition} / 4
                      </div>
                      {Object.keys(selectedKiller.teamConstraints.itemTypeCaps).length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {Object.entries(selectedKiller.teamConstraints.itemTypeCaps).map(
                            ([itemType, cap]) => (
                              <span
                                key={itemType}
                                className="rounded bg-slate-800 px-2 py-0.5 font-mono text-[11px] text-slate-300"
                              >
                                {itemType}: max {cap}
                              </span>
                            ),
                          )}
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Combos */}
                  {(selectedKiller.survivorCombos.length > 0 ||
                    selectedKiller.survivorTeamCombos.length > 0 ||
                    selectedKiller.killerCombos.length > 0) && (
                    <div className="mt-4 grid gap-3 sm:grid-cols-2">
                      {selectedKiller.survivorCombos.length > 0 && (
                        <div className="rounded-xl border border-rose-900/40 bg-rose-950/15 p-3 text-xs">
                          <div className="mb-1.5 font-bold uppercase tracking-wider text-rose-300">
                            {t('explorer.constraints.comboBans')} (Survivor)
                          </div>
                          <ul className="space-y-1 text-rose-100">
                            {selectedKiller.survivorCombos.map((c, idx) => (
                              <li key={idx}>
                                {c.perks
                                  .map((p) =>
                                    catalog.perks[p]
                                      ? resolveEntityName(catalog.perks[p]!, gameLocale)
                                      : p,
                                  )
                                  .join(' + ')}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {selectedKiller.survivorTeamCombos.length > 0 && (
                        <div className="rounded-xl border border-amber-900/40 bg-amber-950/15 p-3 text-xs">
                          <div className="mb-1.5 font-bold uppercase tracking-wider text-amber-300">
                            {t('explorer.constraints.teamComboBans')}
                          </div>
                          <ul className="space-y-1 text-amber-100">
                            {selectedKiller.survivorTeamCombos.map((c, idx) => (
                              <li key={idx}>
                                {c.perks
                                  .map((p) =>
                                    catalog.perks[p]
                                      ? resolveEntityName(catalog.perks[p]!, gameLocale)
                                      : p,
                                  )
                                  .join(' + ')}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                      {selectedKiller.killerCombos.length > 0 && (
                        <div className="rounded-xl border border-rose-900/40 bg-rose-950/15 p-3 text-xs">
                          <div className="mb-1.5 font-bold uppercase tracking-wider text-rose-300">
                            {t('explorer.constraints.comboBans')} (Killer)
                          </div>
                          <ul className="space-y-1 text-rose-100">
                            {selectedKiller.killerCombos.map((c, idx) => (
                              <li key={idx}>
                                {c.perks
                                  .map((p) =>
                                    catalog.perks[p]
                                      ? resolveEntityName(catalog.perks[p]!, gameLocale)
                                      : p,
                                  )
                                  .join(' + ')}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Category Rule Matrix */}
                <div className="rounded-2xl border border-slate-800 bg-[#111623] p-4 sm:p-5">
                  <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap gap-1.5">
                      {RULE_CATEGORIES.map((cat) => {
                        const eff = selectedKiller.rules[cat];
                        const active = selectedCategory === cat;
                        return (
                          <button
                            key={cat}
                            type="button"
                            onClick={() => setSelectedCategory(cat)}
                            className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium transition ${
                              active
                                ? 'border-rose-500/80 bg-rose-600 text-white'
                                : 'border-slate-800 bg-[#0b0f19] text-slate-300 hover:border-slate-600'
                            }`}
                          >
                            {CATEGORY_INFO[cat].label}{' '}
                            <span className="opacity-75">({eff.banned.length})</span>
                          </button>
                        );
                      })}
                    </div>

                    <div className="inline-flex rounded-lg border border-slate-800 bg-[#0b0f19] p-0.5 text-xs">
                      <button
                        type="button"
                        onClick={() => setShowListMode('banned')}
                        className={`rounded-md px-2.5 py-1 font-semibold ${
                          showListMode === 'banned'
                            ? 'bg-rose-600 text-white'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {t('explorer.killer.bannedCount', {
                          count: selectedKiller.rules[selectedCategory].banned.length,
                        })}
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowListMode('allowed')}
                        className={`rounded-md px-2.5 py-1 font-semibold ${
                          showListMode === 'allowed'
                            ? 'bg-emerald-600 text-white'
                            : 'text-slate-400 hover:text-slate-200'
                        }`}
                      >
                        {t('explorer.killer.allowedCount', {
                          count: selectedKiller.rules[selectedCategory].allowed.length,
                        })}
                      </button>
                    </div>
                  </div>

                  {(() => {
                    const slugs =
                      showListMode === 'banned'
                        ? selectedKiller.rules[selectedCategory].banned
                        : selectedKiller.rules[selectedCategory].allowed;
                    const info = CATEGORY_INFO[selectedCategory];
                    if (slugs.length === 0) {
                      return (
                        <p className="py-6 text-center text-sm text-slate-500">
                          {t('common.none')}
                        </p>
                      );
                    }
                    return (
                      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
                        {slugs.map((slug) => {
                          const entity = resolveCatalogEntity(selectedCategory, slug);
                          const displayName = entity
                            ? resolveEntityName(entity, gameLocale)
                            : slug;
                          const rarity =
                            entity && 'rarity' in entity ? entity.rarity : undefined;
                          const itemType =
                            entity && 'itemType' in entity ? entity.itemType : undefined;
                          return (
                            <div
                              key={slug}
                              className={`flex items-center gap-2.5 rounded-xl border p-2 ${
                                showListMode === 'banned'
                                  ? 'border-rose-900/50 bg-rose-950/15'
                                  : 'border-slate-800/90 bg-[#0d1220]'
                              }`}
                            >
                              <EntityIcon
                                category={info.entityCategory}
                                slug={slug}
                                rarity={rarity}
                                role={info.role}
                                itemType={itemType}
                                label={displayName}
                                className="h-9 w-9 shrink-0"
                              />
                              <div className="min-w-0">
                                <div className="truncate text-xs font-semibold text-slate-100">
                                  {displayName}
                                </div>
                                <div className="truncate font-mono text-[10px] text-slate-500">
                                  {slug}
                                </div>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    );
                  })()}
                </div>
              </div>
            </div>
          )}

          {/* GENERAL RULES TAB */}
          {activeTab === 'general' && showGeneral && activeRuleset.general && (
            <div className="rounded-2xl border border-slate-800 bg-[#111623] p-5 space-y-4">
              {activeRuleset.general.notes && (
                <div className="rounded-xl border border-slate-800 bg-[#0b0f19] p-4 text-sm text-slate-200">
                  {resolveLocalizedText(activeRuleset.general.notes, gameLocale)}
                </div>
              )}

              {activeRuleset.baseline && (
                <div className="grid gap-4 md:grid-cols-2">
                  <div className="rounded-xl border border-slate-800 bg-[#0b0f19] p-4">
                    <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-sky-400">
                      {t('explorer.constraints.maxRepetition')}
                    </h3>
                    <p className="font-mono text-lg font-bold text-slate-100">
                      {activeRuleset.baseline.teamConstraints.maxPerkRepetition} / 4
                    </p>
                    {Object.keys(activeRuleset.baseline.teamConstraints.itemTypeCaps).length > 0 && (
                      <div className="mt-3">
                        <div className="mb-1 text-xs font-semibold text-slate-400">
                          {t('explorer.constraints.itemCaps')}
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {Object.entries(activeRuleset.baseline.teamConstraints.itemTypeCaps).map(
                            ([k, v]) => (
                              <span
                                key={k}
                                className="rounded-md bg-slate-800 px-2 py-0.5 font-mono text-xs text-slate-200"
                              >
                                {k}: {v}
                              </span>
                            ),
                          )}
                        </div>
                      </div>
                    )}
                  </div>

                  <div className="rounded-xl border border-slate-800 bg-[#0b0f19] p-4">
                    <h3 className="mb-2 text-xs font-bold uppercase tracking-wider text-rose-400">
                      Baseline Bans Summary
                    </h3>
                    <div className="space-y-1.5 text-xs text-slate-300">
                      {RULE_CATEGORIES.map((cat) => (
                        <div key={cat} className="flex justify-between">
                          <span>{CATEGORY_INFO[cat].label}</span>
                          <span className="font-mono text-rose-300">
                            {activeRuleset.baseline!.rules[cat].banned.length} banned
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TIERS TAB */}
          {activeTab === 'tiers' && showTiers && activeRuleset.tiers && (
            <div className="grid gap-4 md:grid-cols-2">
              {activeRuleset.tiers.map((tier) => (
                <div
                  key={tier.slug}
                  className="rounded-2xl border border-slate-800 bg-[#111623] p-4"
                >
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className="h-3 w-3 rounded-full"
                        style={{ backgroundColor: tier.color ?? '#94a3b8' }}
                      />
                      <h3 className="text-base font-bold text-slate-100">
                        {resolveLocalizedText(tier.name, gameLocale) || tier.slug}
                      </h3>
                    </div>
                    <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-xs text-slate-300">
                      {tier.killerSlugs.length} Killers
                    </span>
                  </div>
                  {tier.notes && (
                    <p className="mb-3 text-xs text-slate-400">
                      {resolveLocalizedText(tier.notes, gameLocale)}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-1.5">
                    {tier.killerSlugs.length === 0 ? (
                      <span className="text-xs text-slate-500">{t('common.none')}</span>
                    ) : (
                      tier.killerSlugs.map((slug) => (
                        <button
                          key={slug}
                          type="button"
                          onClick={() => {
                            setSelectedKillerSlug(slug);
                            setActiveTab('killers');
                          }}
                          className="rounded-lg border border-slate-700 bg-[#0b0f19] px-2.5 py-1 text-xs font-medium text-slate-200 transition hover:border-rose-500/60"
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
          )}

          {/* CHANGELOG TAB */}
          {activeTab === 'changelog' && (
            <div className="space-y-3">
              {publicDetail?.changelogMd && (
                <div className="rounded-2xl border border-rose-500/30 bg-[#111623] p-5">
                  <div className="mb-2 flex items-center justify-between">
                    <span className="font-mono text-sm font-bold text-rose-300">
                      {publicDetail.versionTag}
                    </span>
                    <span className="text-xs text-slate-400">Release Notes</span>
                  </div>
                  <pre className="whitespace-pre-wrap font-sans text-sm text-slate-200">
                    {publicDetail.changelogMd}
                  </pre>
                </div>
              )}
              {activeRuleset.changelog.length === 0 && !publicDetail?.changelogMd ? (
                <div className="rounded-2xl border border-slate-800 bg-[#111623] p-6 text-center text-sm text-slate-400">
                  {t('common.none')}
                </div>
              ) : (
                activeRuleset.changelog.map((entry, idx) => (
                  <div
                    key={`${entry.version}-${idx}`}
                    className="rounded-2xl border border-slate-800 bg-[#111623] p-5"
                  >
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-xs font-bold text-slate-100">
                          {entry.version}
                        </span>
                        {entry.title && (
                          <span className="text-sm font-semibold text-slate-200">
                            {resolveLocalizedText(entry.title, gameLocale)}
                          </span>
                        )}
                      </div>
                      {entry.date && (
                        <span className="font-mono text-xs text-slate-500">{entry.date}</span>
                      )}
                    </div>
                    <pre className="whitespace-pre-wrap font-sans text-sm text-slate-300">
                      {entry.body}
                    </pre>
                  </div>
                ))
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
