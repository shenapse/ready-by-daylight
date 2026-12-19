import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getCatalog, resolveEntityName, resolveLocalizedText } from '@rbd/catalog';
import {
  type AnyRuleset,
  type BuildLoadout,
  type BuildMode,
  type BuildSlotRef,
  validateBuild,
} from '@rbd/core';
import {
  readBuildSheetFromBlob,
  renderBuildSheetPng,
  type BuildSheetComplianceSummary,
} from '@rbd/sheet';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileImage,
  Loader2,
  RotateCcw,
  Shield,
  Skull,
  Sparkles,
  Swords,
  Upload,
  User,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { DisplaySizeSlider } from '../components/DisplaySizeSlider';
import { HumanGate } from '../components/HumanGate';
import { LoadoutCard, SlotButton } from '../components/LoadoutCard';
import { getSlotLabel, LoadoutTray } from '../components/LoadoutTray';
import {
  SlotPickerModal,
  type SlotPickerConfig,
  type TeammateSelection,
} from '../components/SlotPickerModal';
import { useI18n } from '../i18n';
import { ApiClientError, getPublicRuleset } from '../lib/api';
import {
  buildBalancingContext,
  createInitialBuild,
  describeViolationSource,
  downloadBlob,
  getDemoRuleset,
  getSlotViolations,
  loadDraftFromStorage,
  localizeViolation,
  normalizeBuild,
  normalizeRoster,
  saveDraftToStorage,
  switchBuildMode,
  updateRoster,
} from '../lib/buildState';
import { useApp } from '../lib/context';
import { loadDisplayScale, saveDisplayScale } from '../lib/displayScale';
import {
  clearPlayer,
  getAddonAvailability,
  getEquippedSlugs,
  getPlayer,
  getPlayerRef,
  getRuleKillerSlug,
  getSlotContent,
  getSlotKind,
  getSlotSlug,
  getSurvivors,
  getTeammateSelections,
  pickEntity,
  setPlayerLabel,
  setSlot,
  unequipSlot,
  type PickResult,
  type PlayerRef,
  type SlotContent,
} from '../lib/loadout';
import type { BalancingSelection, PublicRulesetDetailResponse } from '../lib/types';

const MODE_TABS: { mode: BuildMode; icon: LucideIcon }[] = [
  { mode: 'solo_killer', icon: Skull },
  { mode: 'solo_survivor', icon: User },
  { mode: 'survivor_squad', icon: Users },
  { mode: 'full_squad', icon: Swords },
];

const KILLER_CHARACTER_SLOT: BuildSlotRef = { role: 'killer', slotType: 'character' };

export function BuildCrafterPage(): React.JSX.Element {
  const { t } = useI18n();
  const {
    gameLocale,
    human,
    markHumanRequired,
    sandbox,
    publicRulesets,
    craftTarget,
    clearCraftTarget,
    showToast,
  } = useApp();

  const catalog = getCatalog();

  const initialDraft = useMemo(() => loadDraftFromStorage(), []);
  const [build, setBuild] = useState<BuildLoadout>(initialDraft.build);
  const [title, setTitle] = useState<string>(initialDraft.title);
  // Players hidden by the current mode, so that switching back restores them.
  const [roster, setRoster] = useState(initialDraft.roster);

  // Balancing selection
  const [selection, setSelection] = useState<BalancingSelection>({ kind: 'unrestricted' });
  const [publicDetail, setPublicDetail] = useState<PublicRulesetDetailResponse | null>(null);
  const [loadingRuleset, setLoadingRuleset] = useState(false);

  // Phones show one player of a team at a time ('killer' | 0 | 1 | 2 | 3)
  const [mobileSquadTab, setMobileSquadTab] = useState<'killer' | number>('killer');

  const [loadoutScale, setLoadoutScale] = useState(() => loadDisplayScale('loadout'));

  // Picker modal state
  const [activeSlot, setActiveSlot] = useState<BuildSlotRef | null>(null);
  const [hideBanned, setHideBanned] = useState(false);

  // PNG export / drag-drop import state
  const [exportingPng, setExportingPng] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);
  const [importBanner, setImportBanner] = useState<{ tone: 'success' | 'error'; text: string } | null>(
    null,
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Persist draft in localStorage
  useEffect(() => {
    saveDraftToStorage({ title, build, roster });
  }, [title, build, roster]);

  // Helper to load a published org ruleset + optional pinned version
  const loadPublicRuleset = useCallback(
    async (orgSlug: string, rulesetSlug: string, versionTag?: string) => {
      setLoadingRuleset(true);
      try {
        const detail = await getPublicRuleset(orgSlug, rulesetSlug, versionTag);
        setPublicDetail(detail);
        setSelection({
          kind: 'public',
          orgSlug: detail.org.slug,
          orgName: detail.org.name,
          rulesetSlug: detail.ruleset.slug,
          rulesetName: detail.ruleset.name,
          versionTag: detail.versionTag,
          latestVersionTag: detail.latestVersionTag,
          isOutdated: detail.isOutdated,
        });
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 403) {
          markHumanRequired();
        }
        showToast(
          err instanceof Error ? err.message : t('crafter.balancing.loadFailed'),
          'error',
        );
      } finally {
        setLoadingRuleset(false);
      }
    },
    [markHumanRequired, showToast, t],
  );

  // Consume craftTarget from Explorer / Sandbox navigation
  useEffect(() => {
    if (!craftTarget) return;
    if (craftTarget.kind === 'sandbox') {
      setSelection({ kind: 'sandbox' });
      setPublicDetail(null);
    } else if (craftTarget.kind === 'demo') {
      setSelection({ kind: 'demo' });
      setPublicDetail(null);
    } else if (craftTarget.kind === 'public' && craftTarget.orgSlug && craftTarget.rulesetSlug) {
      void loadPublicRuleset(
        craftTarget.orgSlug,
        craftTarget.rulesetSlug,
        craftTarget.versionTag,
      );
    }
    clearCraftTarget();
  }, [craftTarget, clearCraftTarget, loadPublicRuleset]);

  // Active compiled/projected ruleset
  const activeRuleset: AnyRuleset | null = useMemo(() => {
    if (selection.kind === 'unrestricted') return null;
    if (selection.kind === 'sandbox') return sandbox.state?.ruleset ?? null;
    if (selection.kind === 'demo') return getDemoRuleset();
    if (selection.kind === 'public') return publicDetail?.projection ?? null;
    return null;
  }, [selection, sandbox.state?.ruleset, publicDetail]);

  // Real-time <1ms validation
  const validation = useMemo(
    () => validateBuild(build, activeRuleset, catalog, { locale: gameLocale }),
    [build, activeRuleset, catalog, gameLocale],
  );

  // Select value string for the ruleset dropdown
  const selectValue = useMemo(() => {
    if (selection.kind === 'unrestricted') return 'unrestricted';
    if (selection.kind === 'sandbox') return 'sandbox';
    if (selection.kind === 'demo') return 'demo';
    return `public:${selection.orgSlug}/${selection.rulesetSlug}`;
  }, [selection]);

  const handleRulesetChange = (value: string) => {
    if (value === 'unrestricted') {
      setSelection({ kind: 'unrestricted' });
      setPublicDetail(null);
    } else if (value === 'sandbox') {
      setSelection({ kind: 'sandbox' });
      setPublicDetail(null);
    } else if (value === 'demo') {
      setSelection({ kind: 'demo' });
      setPublicDetail(null);
    } else if (value.startsWith('public:')) {
      const [orgSlug, rulesetSlug] = value.slice('public:'.length).split('/');
      if (orgSlug && rulesetSlug) {
        void loadPublicRuleset(orgSlug, rulesetSlug);
      }
    }
  };

  const playerHeading = useCallback(
    (player: PlayerRef): string =>
      player.role === 'killer'
        ? t('crafter.killer.heading')
        : t('crafter.survivor.heading', { index: (player.survivorIndex ?? 0) + 1 }),
    [t],
  );

  const closePicker = useCallback(() => setActiveSlot(null), []);

  // What the picker offers for the active slot
  const pickerConfig: SlotPickerConfig | null = useMemo(() => {
    if (!activeSlot) return null;

    if (
      activeSlot.role === 'killer' &&
      (build.mode === 'solo_survivor' || build.mode === 'survivor_squad')
    ) {
      // Not a loadout slot: the killer only decides which rules apply to the Survivors.
      return {
        ...getSlotKind(KILLER_CHARACTER_SLOT),
        title: t('crafter.survivor.againstKiller'),
        role: 'killer',
        selectedSlug: build.againstKillerSlug ?? null,
        clearLabel: t('crafter.survivor.anyKiller'),
        onSelect: (slug) => setBuild({ ...build, againstKillerSlug: slug }),
      };
    }

    const player = getPlayer(build, activeSlot);
    if (!player) return null;

    const isCharacter = activeSlot.slotType === 'character';
    const heading = playerHeading(activeSlot);
    const name = player.playerLabel?.trim();
    const selectedSlug = getSlotSlug(build, activeSlot);

    const teammates = getTeammateSelections(build, activeSlot);
    const survivors = getSurvivors(build);
    const describeTeammates = (slug: string): TeammateSelection | undefined => {
      const indices = teammates.get(slug);
      if (!indices) return undefined;
      const players = indices
        .map((index) => {
          const teammateName = survivors[index]?.playerLabel?.trim();
          const teammate = t('crafter.survivor.heading', { index: index + 1 });
          return teammateName ? `${teammate} (${teammateName})` : teammate;
        })
        .join(', ');
      return {
        badge: indices.map((i) => t('crafter.survivor.short', { index: i + 1 })).join(', '),
        label: t(isCharacter ? 'crafter.picker.teammatesSelected' : 'crafter.picker.teammates', {
          players,
        }),
      };
    };

    const base: SlotPickerConfig = {
      ...getSlotKind(activeSlot),
      title: name ? t('crafter.survivor.named', { player: heading, name }) : heading,
      subtitle: getSlotLabel(t, activeSlot),
      role: activeSlot.role,
      ruleKillerSlug: getRuleKillerSlug(build),
      selectedSlug,
      allowClear: activeSlot.role === 'survivor',
      ...(activeSlot.role === 'survivor' &&
        survivors.length > 1 && { getTeammates: describeTeammates }),
      onSelect: (slug) => setBuild(setSlot(build, activeSlot, slug)),
    };
    if (isCharacter) return base;

    const apply = (result: PickResult) => {
      setBuild(result.build);
      setActiveSlot(result.activeSlot);
    };
    const content = getSlotContent(build, activeSlot, gameLocale);
    const itemSlot: BuildSlotRef = { ...getPlayerRef(activeSlot), slotType: 'item' };
    const itemSlug = getSlotSlug(build, itemSlot);
    const addons = getAddonAvailability(build, activeSlot);
    return {
      ...base,
      subtitle: content ? `${base.subtitle}: ${content.name}` : base.subtitle,
      killerSlug: getRuleKillerSlug(build),
      itemType: itemSlug ? catalog.items[itemSlug]?.itemType : undefined,
      equippedSlugs: getEquippedSlugs(build, activeSlot),
      tray: (
        <LoadoutTray
          build={build}
          activeSlot={activeSlot}
          violations={validation.violations}
          gameLocale={gameLocale}
          onActivate={setActiveSlot}
          onUnequip={(slot) => apply(unequipSlot(build, activeSlot, slot))}
        />
      ),
      ...(activeSlot.slotType === 'addon' &&
        addons !== 'available' && {
          blocked: {
            message: t(
              addons === 'no_item' ? 'crafter.picker.itemFirst' : 'crafter.picker.itemWithoutAddons',
            ),
            actionLabel: t('crafter.picker.chooseItem'),
            onAction: () => setActiveSlot(itemSlot),
          },
        }),
      onSelect: (slug) => {
        if (slug) apply(pickEntity(build, activeSlot, slug));
      },
    };
  }, [activeSlot, build, catalog.items, gameLocale, playerHeading, t, validation.violations]);

  // PNG Export
  const handleExportPng = async () => {
    setExportingPng(true);
    try {
      const balancing = buildBalancingContext(selection, activeRuleset, gameLocale);
      const compliance: BuildSheetComplianceSummary =
        validation.violations.length > 0
          ? {
              status: 'violations',
              violationCount: validation.violations.length,
              summaryMessages: validation.violations.slice(0, 4).map((v) => localizeViolation(t, v)),
            }
          : activeRuleset
            ? { status: 'compliant', violationCount: 0 }
            : { status: 'unrestricted', violationCount: 0 };

      const result = await renderBuildSheetPng({
        build,
        title: title.trim() || undefined,
        locale: gameLocale,
        balancing,
        validation,
        compliance,
        catalog,
      });
      downloadBlob(result.blob, result.filename);
      showToast(t('crafter.actions.exported', { file: result.filename }), 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('crafter.actions.exportFailed'), 'error');
    } finally {
      setExportingPng(false);
    }
  };

  // PNG Import
  const handleImportPngFile = useCallback(
    async (file: File) => {
      try {
        const metadata = await readBuildSheetFromBlob(file);
        if (!metadata) {
          setImportBanner({ tone: 'error', text: t('crafter.import.noMetadata') });
          return;
        }
        setBuild(normalizeBuild(metadata.build));
        // Don't mix the previous team into the imported one.
        setRoster(normalizeRoster(null));
        setActiveSlot(null);
        setTitle(metadata.title ?? '');
        setImportBanner({ tone: 'success', text: t('crafter.import.success') });

        if (!metadata.balancing) {
          setSelection({ kind: 'unrestricted' });
          setPublicDetail(null);
        } else if (metadata.balancing.orgSlug === 'local-sandbox' && sandbox.active) {
          setSelection({ kind: 'sandbox' });
          setPublicDetail(null);
        } else if (metadata.balancing.orgSlug === 'demo') {
          setSelection({ kind: 'demo' });
          setPublicDetail(null);
        } else if (metadata.balancing.orgSlug && metadata.balancing.rulesetSlug) {
          await loadPublicRuleset(
            metadata.balancing.orgSlug,
            metadata.balancing.rulesetSlug,
            metadata.balancing.versionTag,
          );
        }
      } catch (err) {
        setImportBanner({
          tone: 'error',
          text: err instanceof Error ? err.message : t('crafter.import.noMetadata'),
        });
      }
    },
    [t, sandbox.active, loadPublicRuleset],
  );

  // Global drag-and-drop listener for PNG Build Sheets
  useEffect(() => {
    let dragCounter = 0;

    const onDragEnter = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes('Files')) {
        dragCounter += 1;
        setIsDraggingFile(true);
      }
    };
    const onDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types?.includes('Files')) {
        e.preventDefault();
      }
    };
    const onDragLeave = () => {
      dragCounter = Math.max(0, dragCounter - 1);
      if (dragCounter === 0) setIsDraggingFile(false);
    };
    const onDrop = (e: DragEvent) => {
      e.preventDefault();
      dragCounter = 0;
      setIsDraggingFile(false);
      const file = e.dataTransfer?.files?.[0];
      if (file) {
        void handleImportPngFile(file);
      }
    };

    window.addEventListener('dragenter', onDragEnter);
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('dragleave', onDragLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragenter', onDragEnter);
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('dragleave', onDragLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, [handleImportPngFile]);

  const complianceBadge = useMemo(() => {
    if (validation.violations.length > 0) {
      return {
        cls: 'border-rose-500/45 bg-rose-950/50 text-rose-200',
        icon: <AlertTriangle className="h-4 w-4 text-rose-400" />,
        label: t('crafter.status.violations', { count: validation.violations.length }),
      };
    }
    if (activeRuleset) {
      return {
        cls: 'border-emerald-500/45 bg-emerald-950/45 text-emerald-200',
        icon: <CheckCircle2 className="h-4 w-4 text-emerald-400" />,
        label: t('crafter.status.compliant'),
      };
    }
    return {
      cls: 'border-slate-700 bg-slate-800/70 text-slate-200',
      icon: <Shield className="h-4 w-4 text-slate-400" />,
      label: t('crafter.status.unrestricted'),
    };
  }, [validation.violations.length, activeRuleset, t]);

  const renderCard = (player: PlayerRef): React.JSX.Element => (
    <LoadoutCard
      build={build}
      player={player}
      violations={validation.violations}
      gameLocale={gameLocale}
      onChangePlayerLabel={(label) => setBuild((prev) => setPlayerLabel(prev, player, label))}
      onClear={() => setBuild((prev) => clearPlayer(prev, player))}
      onPickSlot={setActiveSlot}
    />
  );

  const opponentSlug = getRuleKillerSlug(build);
  const opponent: SlotContent | null = opponentSlug
    ? {
        category: 'killer',
        slug: opponentSlug,
        name: catalog.killers[opponentSlug]
          ? resolveEntityName(catalog.killers[opponentSlug], gameLocale)
          : opponentSlug,
        role: 'killer',
      }
    : null;
  const isTeam = build.mode === 'survivor_squad' || build.mode === 'full_squad';
  const shownTab =
    build.mode === 'survivor_squad' && mobileSquadTab === 'killer' ? 0 : mobileSquadTab;

  return (
    <div className="space-y-5">
      {/* Drag-and-drop full-screen overlay */}
      {isDraggingFile && (
        <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-slate-950/85 backdrop-blur-xs">
          <div className="flex flex-col items-center gap-3 rounded-3xl border-2 border-dashed border-rose-500/80 bg-[#111623] px-10 py-8 text-center shadow-2xl">
            <FileImage className="h-12 w-12 text-rose-400" />
            <p className="text-lg font-bold text-white">{t('crafter.actions.importPng')}</p>
            <p className="text-sm text-slate-400">{t('crafter.actions.dropHint')}</p>
          </div>
        </div>
      )}

      {/* Top Toolbar: Mode switcher + Title + Actions */}
      <section className="rounded-2xl border border-slate-800/90 bg-[#111623] p-4 shadow-lg shadow-black/30 sm:p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          {/* Build Mode Segmented Control */}
          <div className="grid grid-cols-2 rounded-xl border border-slate-800 bg-[#090d16] p-1 sm:inline-flex sm:self-start">
            {MODE_TABS.map(({ mode, icon: Icon }) => {
              const active = build.mode === mode;
              return (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={active}
                  onClick={() => {
                    setBuild(switchBuildMode(build, mode, roster));
                    setRoster(updateRoster(roster, build));
                  }}
                  className={`flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition sm:text-sm ${
                    active
                      ? 'bg-rose-600 text-white shadow-sm shadow-rose-950/70'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{t(`crafter.mode.${mode}`)}</span>
                </button>
              );
            })}
          </div>

          {/* Export / Import / Reset Actions */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={exportingPng}
              onClick={() => void handleExportPng()}
              className="inline-flex items-center gap-2 rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-rose-500 disabled:opacity-60 sm:text-sm"
            >
              {exportingPng ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Download className="h-4 w-4" />
              )}
              <span>
                {exportingPng ? t('crafter.actions.exportingPng') : t('crafter.actions.exportPng')}
              </span>
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept="image/png"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void handleImportPngFile(file);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-semibold text-slate-200 transition hover:border-slate-500 hover:bg-slate-800 sm:text-sm"
            >
              <Upload className="h-4 w-4" />
              <span>{t('crafter.actions.importPng')}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setBuild(createInitialBuild(build.mode));
                setTitle('');
              }}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-[#0b0f19] px-3 py-2 text-xs font-medium text-slate-400 transition hover:border-slate-600 hover:text-slate-100 sm:text-sm"
            >
              <RotateCcw className="h-4 w-4" />
              <span>{t('crafter.actions.reset')}</span>
            </button>
          </div>
        </div>

        {/* Second row: Balancing Ruleset Selector + Version Picker + Build Title + Compliance Badge */}
        <div className="mt-4 grid gap-3 md:grid-cols-12">
          <div className="md:col-span-5">
            <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              {t('crafter.balancing.label')}
            </label>
            <div className="flex gap-2">
              <select
                value={selectValue}
                onChange={(e) => handleRulesetChange(e.target.value)}
                className="w-full rounded-xl border border-slate-700/90 bg-[#0b0f19] px-3 py-2 text-sm text-slate-100 focus:border-rose-500/70 focus:outline-none"
              >
                <option value="unrestricted">{t('crafter.balancing.unrestricted')}</option>
                {sandbox.active && sandbox.state?.ruleset && (
                  <option value="sandbox">
                    ⚡ {t('crafter.balancing.sandbox')} ({sandbox.state.ruleset.slug})
                  </option>
                )}
                <option value="demo">✨ {t('crafter.balancing.demo')}</option>
                {publicRulesets.length > 0 && (
                  <optgroup label={t('crafter.balancing.published')}>
                    {publicRulesets.map((rs) => (
                      <option key={rs.id} value={`public:${rs.org.slug}/${rs.slug}`}>
                        {rs.org.name} — {resolveLocalizedText(rs.name, gameLocale) || rs.slug} (
                        {rs.latestVersionTag})
                      </option>
                    ))}
                  </optgroup>
                )}
              </select>

              {selection.kind === 'public' && publicDetail && publicDetail.versions.length > 1 && (
                <select
                  aria-label={t('explorer.version')}
                  value={selection.versionTag}
                  onChange={(e) =>
                    void loadPublicRuleset(
                      selection.orgSlug,
                      selection.rulesetSlug,
                      e.target.value,
                    )
                  }
                  className="w-28 shrink-0 rounded-xl border border-slate-700/90 bg-[#0b0f19] px-2.5 py-2 font-mono text-xs text-slate-100 focus:border-rose-500/70 focus:outline-none"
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

          <div className="md:col-span-4">
            <label className="mb-1 block text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              {t('crafter.buildTitle')}
            </label>
            <input
              type="text"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t('crafter.buildTitlePlaceholder')}
              className="w-full rounded-xl border border-slate-700/90 bg-[#0b0f19] px-3 py-2 text-sm text-slate-100 placeholder-slate-500 focus:border-rose-500/70 focus:outline-none"
            />
          </div>

          <div className="flex items-end md:col-span-3">
            <div
              className={`flex w-full items-center justify-center gap-2 rounded-xl border px-3 py-2 text-sm font-bold ${complianceBadge.cls}`}
            >
              {loadingRuleset ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                complianceBadge.icon
              )}
              <span>{complianceBadge.label}</span>
            </div>
          </div>
        </div>

        <p className="mt-2.5 flex items-center gap-1.5 text-[11px] text-slate-500">
          <Sparkles className="h-3.5 w-3.5 text-slate-500" />
          <span>{t('crafter.actions.dropHint')}</span>
        </p>
      </section>

      {/* Non-intrusive Human Gate if published org rulesets are locked */}
      {!human.loading && !human.verified && human.backendAvailable && !sandbox.active && (
        <HumanGate compact />
      )}

      {/* Outdated Version Warning Banner */}
      {selection.kind === 'public' && selection.isOutdated && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/45 bg-amber-950/35 px-4 py-3 text-sm text-amber-200">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 text-amber-400" />
            <span>
              {t('crafter.balancing.outdatedWarning', {
                current: selection.versionTag,
                latest: selection.latestVersionTag,
              })}
            </span>
          </div>
          <button
            type="button"
            onClick={() =>
              void loadPublicRuleset(
                selection.orgSlug,
                selection.rulesetSlug,
                selection.latestVersionTag,
              )
            }
            className="rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-bold text-slate-950 transition hover:bg-amber-400"
          >
            {t('crafter.balancing.switchLatest', { latest: selection.latestVersionTag })}
          </button>
        </div>
      )}

      {/* Import PNG feedback banner */}
      {importBanner && (
        <div
          className={`flex items-center justify-between gap-2 rounded-xl border px-4 py-2.5 text-sm ${
            importBanner.tone === 'success'
              ? 'border-emerald-500/40 bg-emerald-950/35 text-emerald-200'
              : 'border-rose-500/40 bg-rose-950/35 text-rose-200'
          }`}
        >
          <span>{importBanner.text}</span>
          <button
            type="button"
            onClick={() => setImportBanner(null)}
            className="text-xs underline opacity-80 hover:opacity-100"
          >
            {t('common.close')}
          </button>
        </div>
      )}

      {/* Violation Summary List */}
      {validation.violations.length > 0 && (
        <section className="rounded-2xl border border-rose-500/40 bg-rose-950/20 p-4">
          <h3 className="mb-2.5 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-rose-300">
            <AlertTriangle className="h-4 w-4 text-rose-400" />
            {t('crafter.violations.heading')} ({validation.violations.length})
          </h3>
          <ul className="space-y-1.5">
            {validation.violations.map((v, idx) => {
              const source = describeViolationSource(
                t,
                v,
                activeRuleset,
                getRuleKillerSlug(build),
                gameLocale,
              );
              return (
                <li
                  key={`${v.code}-${idx}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/20 bg-[#140d14] px-3 py-2 text-xs text-rose-100"
                >
                  <span>{localizeViolation(t, v)}</span>
                  {source && (
                    <span className="wrap-anywhere min-w-0 rounded border border-slate-700/80 bg-slate-900/90 px-2 py-0.5 text-[11px] text-slate-300">
                      {t('crafter.violationSource.label', { source })}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </section>
      )}

      {/* Main Loadout Area */}
      <div
        className="space-y-4"
        style={{ '--loadout-scale': loadoutScale / 100 } as React.CSSProperties}
      >
        <div className="flex sm:justify-end">
          <DisplaySizeSlider
            label={t('crafter.slot.displaySize')}
            scale={loadoutScale}
            onChange={(next) => {
              setLoadoutScale(next);
              saveDisplayScale('loadout', next);
            }}
          />
        </div>

        {(build.mode === 'solo_survivor' || build.mode === 'survivor_squad') && (
          <div className="loadout-solo grid rounded-2xl border border-slate-800 bg-[#111623] p-4">
            <SlotButton
              label={t('crafter.survivor.againstKiller')}
              emptyLabel={t('crafter.survivor.anyKiller')}
              content={opponent}
              violations={getSlotViolations(validation.violations, KILLER_CHARACTER_SLOT)}
              onClick={() => setActiveSlot(KILLER_CHARACTER_SLOT)}
            />
          </div>
        )}

        {build.mode === 'solo_killer' && (
          <div className="loadout-solo">{renderCard({ role: 'killer' })}</div>
        )}
        {build.mode === 'solo_survivor' && (
          <div className="loadout-solo">{renderCard({ role: 'survivor', survivorIndex: 0 })}</div>
        )}

        {isTeam && (
          <>
            {/* Phones show one player at a time */}
            <div
              role="group"
              aria-label={t('crafter.survivor.tabs')}
              className="flex gap-1.5 md:hidden"
            >
              {build.mode === 'full_squad' && (
                <button
                  type="button"
                  aria-pressed={shownTab === 'killer'}
                  onClick={() => setMobileSquadTab('killer')}
                  className={`flex-1 rounded-xl border px-2 py-2 text-xs font-bold ${
                    shownTab === 'killer'
                      ? 'border-rose-500 bg-rose-600 text-white'
                      : 'border-slate-800 bg-[#111623] text-slate-300'
                  }`}
                >
                  {t('crafter.killer.heading')}
                </button>
              )}
              {build.survivors.map((_, idx) => (
                <button
                  key={idx}
                  type="button"
                  aria-pressed={shownTab === idx}
                  aria-label={t('crafter.survivor.heading', { index: idx + 1 })}
                  onClick={() => setMobileSquadTab(idx)}
                  className={`flex-1 rounded-xl border px-2 py-2 text-xs font-bold ${
                    shownTab === idx
                      ? 'border-sky-500 bg-sky-600 text-white'
                      : 'border-slate-800 bg-[#111623] text-slate-300'
                  }`}
                >
                  {t('crafter.survivor.short', { index: idx + 1 })}
                </button>
              ))}
            </div>

            <div className={build.mode === 'full_squad' ? 'loadout-match' : undefined}>
              {build.mode === 'full_squad' && (
                <div className={shownTab === 'killer' ? undefined : 'max-md:hidden'}>
                  {renderCard({ role: 'killer' })}
                </div>
              )}
              <div className={`loadout-squad ${shownTab === 'killer' ? 'max-md:hidden' : ''}`}>
                {build.survivors.map((_, survivorIndex) => (
                  <div
                    key={survivorIndex}
                    className={shownTab === survivorIndex ? undefined : 'max-md:hidden'}
                  >
                    {renderCard({ role: 'survivor', survivorIndex })}
                  </div>
                ))}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Responsive Slot Picker Modal / Mobile Bottom Sheet */}
      <SlotPickerModal
        config={pickerConfig}
        ruleset={activeRuleset}
        gameLocale={gameLocale}
        hideBanned={hideBanned}
        onToggleHideBanned={setHideBanned}
        onClose={closePicker}
      />
    </div>
  );
}
