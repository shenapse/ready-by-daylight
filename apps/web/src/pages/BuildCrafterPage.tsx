import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getCatalog, resolveEntityName, resolveLocalizedText } from '@rbd/catalog';
import {
  type AnyRuleset,
  type BuildLoadout,
  type BuildMode,
  type BuildSlotRef,
  type BuildViolation,
  type SurvivorBuildSlot,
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
  Upload,
  User,
  Users,
} from 'lucide-react';
import { HumanGate } from '../components/HumanGate';
import { KillerLoadoutCard, SlotButton, SurvivorLoadoutCard } from '../components/LoadoutCard';
import { SlotPickerModal, type SlotPickerConfig } from '../components/SlotPickerModal';
import { useI18n } from '../i18n';
import { ApiClientError, getPublicRuleset } from '../lib/api';
import {
  buildBalancingContext,
  createInitialBuild,
  downloadBlob,
  getDemoRuleset,
  getSlotViolations,
  loadDraftFromStorage,
  normalizeBuild,
  saveDraftToStorage,
  switchBuildMode,
} from '../lib/buildState';
import { useApp } from '../lib/context';
import type { BalancingSelection, PublicRulesetDetailResponse } from '../lib/types';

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

  // Balancing selection
  const [selection, setSelection] = useState<BalancingSelection>({ kind: 'unrestricted' });
  const [publicDetail, setPublicDetail] = useState<PublicRulesetDetailResponse | null>(null);
  const [loadingRuleset, setLoadingRuleset] = useState(false);

  // Mobile full-squad tab ('killer' | 0 | 1 | 2 | 3)
  const [mobileSquadTab, setMobileSquadTab] = useState<'killer' | number>('killer');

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
    saveDraftToStorage({ title, build });
  }, [title, build]);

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
          err instanceof Error ? err.message : 'Failed to load balancing ruleset.',
          'error',
        );
      } finally {
        setLoadingRuleset(false);
      }
    },
    [markHumanRequired, showToast],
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

  const localizeViolation = useCallback(
    (v: BuildViolation): string => {
      const translated = t(v.i18nKey, v.i18nParams);
      return translated === v.i18nKey ? v.message : translated;
    },
    [t],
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

  // Mutate a slot in the current build
  const updateSlot = useCallback(
    (slotRef: BuildSlotRef, slug: string | null) => {
      setBuild((prev) => {
        if (slotRef.role === 'killer') {
          if (prev.mode === 'solo_survivor') return prev;
          const killer = { ...prev.killer };
          if (slotRef.slotType === 'character' && slug) {
            killer.killerSlug = slug;
            // Clear power add-ons belonging to another killer
            killer.addons = killer.addons.map((a) => {
              if (!a) return null;
              const pa = catalog.powerAddons[a];
              return pa && pa.killerSlug === slug ? a : null;
            });
          } else if (slotRef.slotType === 'perk' && slotRef.slotIndex !== undefined) {
            const perks = [...killer.perks];
            perks[slotRef.slotIndex] = slug;
            killer.perks = perks;
          } else if (slotRef.slotType === 'addon' && slotRef.slotIndex !== undefined) {
            const addons = [...killer.addons];
            addons[slotRef.slotIndex] = slug;
            killer.addons = addons;
          } else if (slotRef.slotType === 'offering') {
            killer.offering = slug;
          }
          return { ...prev, killer };
        }

        // Survivor slot
        const applySurvivor = (slot: SurvivorBuildSlot): SurvivorBuildSlot => {
          const next: SurvivorBuildSlot = { ...slot };
          if (slotRef.slotType === 'character') {
            next.survivorSlug = slug;
          } else if (slotRef.slotType === 'perk' && slotRef.slotIndex !== undefined) {
            const perks = [...next.perks];
            perks[slotRef.slotIndex] = slug;
            next.perks = perks;
          } else if (slotRef.slotType === 'item') {
            next.item = slug;
            const nextItemType = slug ? catalog.items[slug]?.itemType : undefined;
            next.addons = next.addons.map((a) => {
              if (!a || !nextItemType) return null;
              const ia = catalog.itemAddons[a];
              return ia && ia.itemType === nextItemType ? a : null;
            });
          } else if (slotRef.slotType === 'addon' && slotRef.slotIndex !== undefined) {
            const addons = [...next.addons];
            addons[slotRef.slotIndex] = slug;
            next.addons = addons;
          } else if (slotRef.slotType === 'offering') {
            next.offering = slug;
          }
          return next;
        };

        if (prev.mode === 'solo_survivor') {
          return { ...prev, survivor: applySurvivor(prev.survivor) };
        }
        if (prev.mode === 'full_squad') {
          const idx = slotRef.survivorIndex ?? 0;
          const survivors = prev.survivors.map((s, i) => (i === idx ? applySurvivor(s) : s));
          return { ...prev, survivors };
        }
        return prev;
      });
    },
    [catalog.items, catalog.itemAddons, catalog.powerAddons],
  );

  // Build SlotPickerConfig from activeSlot
  const pickerConfig: SlotPickerConfig | null = useMemo(() => {
    if (!activeSlot) return null;

    const currentKillerSlug =
      build.mode === 'solo_killer' || build.mode === 'full_squad'
        ? build.killer.killerSlug
        : build.againstKillerSlug ?? null;

    if (activeSlot.role === 'killer') {
      if (build.mode === 'solo_survivor') {
        // Not a loadout slot: the killer only decides which rules apply to the Survivor.
        return {
          title: t('crafter.survivor.againstKiller'),
          category: 'killer',
          role: 'killer',
          ruleCategory: 'killers',
          selectedSlug: build.againstKillerSlug ?? null,
          clearLabel: t('crafter.survivor.anyKiller'),
          onSelect: (slug) =>
            setBuild((prev) =>
              prev.mode === 'solo_survivor' ? { ...prev, againstKillerSlug: slug } : prev,
            ),
        };
      }
      if (activeSlot.slotType === 'character') {
        return {
          title: t('crafter.killer.selectKiller'),
          category: 'killer',
          role: 'killer',
          ruleCategory: 'killers',
          selectedSlug: build.killer.killerSlug,
          allowClear: false,
          onSelect: (slug) => {
            if (slug) updateSlot(activeSlot, slug);
          },
        };
      }
      if (activeSlot.slotType === 'perk') {
        const idx = activeSlot.slotIndex ?? 0;
        return {
          title: t('crafter.slot.perk', { index: idx + 1 }),
          category: 'perk',
          role: 'killer',
          ruleCategory: 'killer_perks',
          ruleKillerSlug: currentKillerSlug,
          selectedSlug: build.killer.perks[idx] ?? null,
          onSelect: (slug) => updateSlot(activeSlot, slug),
        };
      }
      if (activeSlot.slotType === 'addon') {
        const idx = activeSlot.slotIndex ?? 0;
        return {
          title: t('crafter.slot.addon', { index: idx + 1 }),
          category: 'power_addon',
          role: 'killer',
          killerSlug: build.killer.killerSlug,
          ruleCategory: 'killer_power_addons',
          ruleKillerSlug: currentKillerSlug,
          selectedSlug: build.killer.addons[idx] ?? null,
          onSelect: (slug) => updateSlot(activeSlot, slug),
        };
      }
      return {
        title: t('crafter.slot.offering'),
        category: 'offering',
        role: 'killer',
        ruleCategory: 'killer_offerings',
        ruleKillerSlug: currentKillerSlug,
        selectedSlug: build.killer.offering ?? null,
        onSelect: (slug) => updateSlot(activeSlot, slug),
      };
    }

    // Survivor slot
    const survSlot =
      build.mode === 'solo_survivor'
        ? build.survivor
        : build.mode === 'full_squad'
          ? build.survivors[activeSlot.survivorIndex ?? 0]
          : null;
    if (!survSlot) return null;

    if (activeSlot.slotType === 'character') {
      return {
        title: t('crafter.slot.character'),
        category: 'survivor',
        role: 'survivor',
        selectedSlug: survSlot.survivorSlug ?? null,
        onSelect: (slug) => updateSlot(activeSlot, slug),
      };
    }
    if (activeSlot.slotType === 'perk') {
      const idx = activeSlot.slotIndex ?? 0;
      return {
        title: t('crafter.slot.perk', { index: idx + 1 }),
        category: 'perk',
        role: 'survivor',
        ruleCategory: 'survivor_perks',
        ruleKillerSlug: currentKillerSlug,
        selectedSlug: survSlot.perks[idx] ?? null,
        onSelect: (slug) => updateSlot(activeSlot, slug),
      };
    }
    if (activeSlot.slotType === 'item') {
      return {
        title: t('crafter.slot.item'),
        category: 'item',
        role: 'survivor',
        ruleCategory: 'survivor_items',
        ruleKillerSlug: currentKillerSlug,
        selectedSlug: survSlot.item ?? null,
        onSelect: (slug) => updateSlot(activeSlot, slug),
      };
    }
    if (activeSlot.slotType === 'addon') {
      const idx = activeSlot.slotIndex ?? 0;
      const itemType = survSlot.item ? catalog.items[survSlot.item]?.itemType : undefined;
      return {
        title: t('crafter.slot.addon', { index: idx + 1 }),
        category: 'item_addon',
        role: 'survivor',
        itemType,
        ruleCategory: 'survivor_item_addons',
        ruleKillerSlug: currentKillerSlug,
        selectedSlug: survSlot.addons[idx] ?? null,
        onSelect: (slug) => updateSlot(activeSlot, slug),
      };
    }
    return {
      title: t('crafter.slot.offering'),
      category: 'offering',
      role: 'survivor',
      ruleCategory: 'survivor_offerings',
      ruleKillerSlug: currentKillerSlug,
      selectedSlug: survSlot.offering ?? null,
      onSelect: (slug) => updateSlot(activeSlot, slug),
    };
  }, [activeSlot, build, catalog.items, t, updateSlot]);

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
              summaryMessages: validation.violations.slice(0, 4).map(localizeViolation),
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
      showToast(`Exported ${result.filename}`, 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to generate PNG sheet.', 'error');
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

  const againstKiller =
    build.mode === 'solo_survivor' && build.againstKillerSlug
      ? catalog.killers[build.againstKillerSlug]
      : undefined;
  const againstKillerName = againstKiller ? resolveEntityName(againstKiller, gameLocale) : undefined;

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
          <div className="inline-flex rounded-xl border border-slate-800 bg-[#090d16] p-1">
            {(
              [
                { id: 'solo_killer', icon: Skull, label: t('crafter.mode.solo_killer') },
                { id: 'solo_survivor', icon: User, label: t('crafter.mode.solo_survivor') },
                { id: 'full_squad', icon: Users, label: t('crafter.mode.full_squad') },
              ] as const
            ).map((item) => {
              const Icon = item.icon;
              const active = build.mode === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setBuild((prev) => switchBuildMode(prev, item.id as BuildMode))}
                  className={`flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-semibold transition sm:flex-none sm:text-sm ${
                    active
                      ? 'bg-rose-600 text-white shadow-sm shadow-rose-950/70'
                      : 'text-slate-400 hover:text-slate-100'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{item.label}</span>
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
                  <optgroup label="Published Organizations">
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
              Title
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
            {validation.violations.map((v, idx) => (
              <li
                key={`${v.code}-${idx}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-rose-500/20 bg-[#140d14] px-3 py-2 text-xs text-rose-100"
              >
                <span>{localizeViolation(v)}</span>
                {v.provenance && (
                  <span className="rounded border border-slate-700/80 bg-slate-900/90 px-2 py-0.5 font-mono text-[10px] text-slate-300">
                    {v.provenance.layer} • {v.provenance.file}
                    {v.provenance.reason ? ` — ${v.provenance.reason}` : ''}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Main Loadout Area */}
      {build.mode === 'solo_killer' && (
        <div className="mx-auto max-w-2xl">
          <KillerLoadoutCard
            killer={build.killer}
            violations={validation.violations}
            gameLocale={gameLocale}
            showPlayerLabel
            onChangePlayerLabel={(playerLabel) =>
              setBuild((prev) =>
                prev.mode === 'solo_killer'
                  ? { ...prev, killer: { ...prev.killer, playerLabel } }
                  : prev,
              )
            }
            onPickSlot={setActiveSlot}
          />
        </div>
      )}

      {build.mode === 'solo_survivor' && (
        <div className="mx-auto max-w-2xl space-y-4">
          {/* Optional Facing Killer Context Selector */}
          <div className="grid rounded-2xl border border-slate-800 bg-[#111623] p-4">
            <SlotButton
              label={t('crafter.survivor.againstKiller')}
              emptyLabel={t('crafter.survivor.anyKiller')}
              category="killer"
              slug={build.againstKillerSlug}
              displayName={againstKillerName}
              role="killer"
              violations={getSlotViolations(validation.violations, {
                role: 'killer',
                slotType: 'character',
              })}
              onClick={() => setActiveSlot({ role: 'killer', slotType: 'character' })}
            />
          </div>

          <SurvivorLoadoutCard
            survivor={build.survivor}
            survivorIndex={0}
            violations={validation.violations}
            gameLocale={gameLocale}
            showPlayerLabel
            onChangePlayerLabel={(playerLabel) =>
              setBuild((prev) =>
                prev.mode === 'solo_survivor'
                  ? { ...prev, survivor: { ...prev.survivor, playerLabel } }
                  : prev,
              )
            }
            onPickSlot={setActiveSlot}
          />
        </div>
      )}

      {build.mode === 'full_squad' && (
        <div className="space-y-4">
          {/* Mobile Squad Selector Tabs (<768px) */}
          <div className="flex gap-1.5 overflow-x-auto pb-1 md:hidden">
            <button
              type="button"
              onClick={() => setMobileSquadTab('killer')}
              className={`shrink-0 rounded-xl border px-3 py-2 text-xs font-bold ${
                mobileSquadTab === 'killer'
                  ? 'border-rose-500 bg-rose-600 text-white'
                  : 'border-slate-800 bg-[#111623] text-slate-300'
              }`}
            >
              {t('crafter.killer.heading')}
            </button>
            {[0, 1, 2, 3].map((idx) => (
              <button
                key={idx}
                type="button"
                onClick={() => setMobileSquadTab(idx)}
                className={`shrink-0 rounded-xl border px-3 py-2 text-xs font-bold ${
                  mobileSquadTab === idx
                    ? 'border-sky-500 bg-sky-600 text-white'
                    : 'border-slate-800 bg-[#111623] text-slate-300'
                }`}
              >
                S{idx + 1}
              </button>
            ))}
          </div>

          {/* Mobile Single Active Card */}
          <div className="md:hidden">
            {mobileSquadTab === 'killer' ? (
              <KillerLoadoutCard
                killer={build.killer}
                violations={validation.violations}
                gameLocale={gameLocale}
                showPlayerLabel
                onChangePlayerLabel={(playerLabel) =>
                  setBuild((prev) =>
                    prev.mode === 'full_squad'
                      ? { ...prev, killer: { ...prev.killer, playerLabel } }
                      : prev,
                  )
                }
                onPickSlot={setActiveSlot}
              />
            ) : (
              <SurvivorLoadoutCard
                survivor={build.survivors[mobileSquadTab]!}
                survivorIndex={mobileSquadTab}
                violations={validation.violations}
                gameLocale={gameLocale}
                showPlayerLabel
                onChangePlayerLabel={(playerLabel) =>
                  setBuild((prev) =>
                    prev.mode === 'full_squad'
                      ? {
                          ...prev,
                          survivors: prev.survivors.map((s, i) =>
                            i === mobileSquadTab ? { ...s, playerLabel } : s,
                          ),
                        }
                      : prev,
                  )
                }
                onPickSlot={setActiveSlot}
              />
            )}
          </div>

          {/* Desktop Full 4v1 Tactical Grid */}
          <div className="hidden gap-4 md:grid lg:grid-cols-12">
            <div className="lg:col-span-5">
              <KillerLoadoutCard
                killer={build.killer}
                violations={validation.violations}
                gameLocale={gameLocale}
                showPlayerLabel
                onChangePlayerLabel={(playerLabel) =>
                  setBuild((prev) =>
                    prev.mode === 'full_squad'
                      ? { ...prev, killer: { ...prev.killer, playerLabel } }
                      : prev,
                  )
                }
                onPickSlot={setActiveSlot}
              />
            </div>
            <div className="grid gap-4 sm:grid-cols-2 lg:col-span-7">
              {build.survivors.map((surv, idx) => (
                <SurvivorLoadoutCard
                  key={idx}
                  survivor={surv}
                  survivorIndex={idx}
                  violations={validation.violations}
                  gameLocale={gameLocale}
                  showPlayerLabel
                  onChangePlayerLabel={(playerLabel) =>
                    setBuild((prev) =>
                      prev.mode === 'full_squad'
                        ? {
                            ...prev,
                            survivors: prev.survivors.map((s, i) =>
                              i === idx ? { ...s, playerLabel } : s,
                            ),
                          }
                        : prev,
                    )
                  }
                  onPickSlot={setActiveSlot}
                />
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Responsive Slot Picker Modal / Mobile Bottom Sheet */}
      <SlotPickerModal
        config={pickerConfig}
        ruleset={activeRuleset}
        gameLocale={gameLocale}
        hideBanned={hideBanned}
        onToggleHideBanned={setHideBanned}
        onClose={() => setActiveSlot(null)}
      />
    </div>
  );
}
