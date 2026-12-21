import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { getCatalog, resolveEntityName, resolveLocalizedText } from '@rbd/catalog';
import {
  describeCheck,
  exportRulesetText,
  packBundleZip,
  type PublicationReview,
  reviewPublication,
  RULE_CATEGORIES,
  type RuleCategory,
  type RuleLayer,
  type RuleStatus,
} from '@rbd/core';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  FileCode2,
  FlaskConical,
  FileText,
  GitCompare,
  Layers,
  Loader2,
  Radio,
  RefreshCw,
  RotateCcw,
  Share2,
  SlidersHorizontal,
  Terminal,
  Wrench,
} from 'lucide-react';
import { DemoFileEditor, type EditorJump } from '../components/DemoFileEditor';
import { PublicationReviewDialog, PublicationReviewPanel } from '../components/PublicationReview';
import { RuleManager } from '../components/RuleManager';
import { RulesetDiffView } from '../components/RulesetDiffView';
import { SearchInput } from '../components/SearchInput';
import { SlotPickerModal, type SlotPickerConfig } from '../components/SlotPickerModal';
import { useI18n } from '../i18n';
import {
  createEphemeralEvent,
  getSandboxFile,
  mutateSandbox,
  reviewToAcknowledge,
  resetSandboxSnapshot,
  sandboxExportMarkdownUrl,
  sandboxExportZipUrl,
} from '../lib/api';
import { downloadBlob, downloadText } from '../lib/buildState';
import { useApp } from '../lib/context';
import { createSlugFilter } from '../lib/entitySearch';
import { isDemoPath } from '../lib/demoSandbox';
import type { RuleEdit, RuleEditPreview } from '../lib/ruleEditing';

type SandboxTab = 'diagnostics' | 'manage' | 'provenance' | 'diff' | 'mcp';
type ProvenanceCategory = RuleCategory | 'maps';

const LAYER_BADGE: Record<RuleLayer, string> = {
  catalog: 'border-slate-700 bg-slate-800/80 text-slate-300',
  pool: 'border-sky-500/40 bg-sky-950/50 text-sky-300',
  general: 'border-violet-500/40 bg-violet-950/50 text-violet-300',
  tier: 'border-amber-500/40 bg-amber-950/50 text-amber-300',
  killer: 'border-rose-500/40 bg-rose-950/50 text-rose-300',
  hotfix: 'border-fuchsia-500/40 bg-fuchsia-950/50 text-fuchsia-300',
};

const PROVENANCE_CATEGORIES: { id: ProvenanceCategory; label: string }[] = [
  ...RULE_CATEGORIES.map((c) => ({ id: c as ProvenanceCategory, label: c.replace(/_/g, ' ') })),
  { id: 'maps', label: 'maps' },
];

function CopyCodeBlock({
  title,
  code,
  onCopied,
}: {
  title: string;
  code: string;
  onCopied: () => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      onCopied();
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore
    }
  };

  return (
    <div className="rounded-xl border border-slate-800 bg-[#0b0f19] p-4">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-xs font-bold uppercase tracking-wider text-slate-300">{title}</span>
        <button
          type="button"
          onClick={() => void handleCopy()}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800/80 px-2.5 py-1 text-xs text-slate-200 transition hover:border-slate-500"
        >
          {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
          <span>{copied ? t('common.copied') : t('common.copy')}</span>
        </button>
      </div>
      <pre className="overflow-x-auto rounded-lg border border-slate-800/80 bg-[#070a10] p-3 font-mono text-xs text-emerald-200">
        {code}
      </pre>
    </div>
  );
}

export function SandboxStudioPage(): React.JSX.Element {
  const { t } = useI18n();
  const navigate = useNavigate();
  const {
    gameLocale,
    auth,
    sandbox,
    refreshSandbox,
    demoSandbox,
    startDemoSandbox,
    setDemoDraft,
    getDemoDraft,
    applyDemoDrafts,
    resetDemoSandbox,
    snapshotDemoBaseline,
    dismissDemoRestoreIssue,
    dismissDemoStorageWarning,
    setCraftTarget,
    showToast,
  } = useApp();
  const catalog = getCatalog();
  const isDemo = sandbox.mode === 'demo';
  const [editorJump, setEditorJump] = useState<EditorJump | null>(null);
  const draftCount = demoSandbox?.draftPaths.length ?? 0;
  const applyShortcut = useMemo(
    () =>
      typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)
        ? '⌘S'
        : 'Ctrl+S',
    [],
  );

  const handleApplyDrafts = useCallback(async () => {
    if (!demoSandbox?.draftPaths.length || demoSandbox.compiling) return;
    const result = await applyDemoDrafts();
    if (result.ok) {
      showToast(t('sandbox.demo.applied'), 'success');
      return;
    }
    if (result.reason === 'timeout') {
      showToast(t('sandbox.demo.applyTimeout'), 'error');
    } else if (result.reason === 'file_too_large') {
      showToast(t('sandbox.demo.fileTooLarge', { file: result.path ?? '' }), 'error');
    } else if (result.reason === 'total_too_large') {
      showToast(t('sandbox.demo.totalTooLarge'), 'error');
    } else {
      showToast(t('sandbox.demo.applyFailed'), 'error');
    }
  }, [demoSandbox?.draftPaths.length, demoSandbox?.compiling, applyDemoDrafts, showToast, t]);

  // Ctrl/⌘+S (or Ctrl/⌘+Enter) validates and applies, like saving a file in the local sandbox.
  useEffect(() => {
    if (!isDemo) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.key.toLowerCase() !== 's' && event.key !== 'Enter') return;
      event.preventDefault();
      void handleApplyDrafts();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isDemo, handleApplyDrafts]);

  // Drafts live in memory only: warn before a reload or a closed tab drops them.
  useEffect(() => {
    if (!isDemo || draftCount === 0) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [isDemo, draftCount]);

  const [activeTab, setActiveTab] = useState<SandboxTab>('diagnostics');
  const [selectedFile, setSelectedFile] = useState<string>('');
  const [fileContent, setFileContent] = useState<string>('');
  const [fileLoading, setFileLoading] = useState(false);

  const [selectedKillerSlug, setSelectedKillerSlug] = useState<string>('the_trapper');
  const [selectedCategory, setSelectedCategory] = useState<ProvenanceCategory>('survivor_perks');
  const [killerPickerOpen, setKillerPickerOpen] = useState(false);
  const [hideBannedKillers, setHideBannedKillers] = useState(false);
  const [provQuery, setProvQuery] = useState('');
  const [provStatusFilter, setProvStatusFilter] = useState<'all' | RuleStatus>('all');
  const [resettingBaseline, setResettingBaseline] = useState(false);
  const [publishingEvent, setPublishingEvent] = useState(false);
  const [eventReview, setEventReview] = useState<PublicationReview | null>(null);

  const state = sandbox.state;
  const ruleset = state?.ruleset ?? null;

  const errorCount = useMemo(
    () => (state?.diagnostics ?? []).filter((d) => d.severity === 'error').length,
    [state?.diagnostics],
  );
  const warningCount = useMemo(
    () => (state?.diagnostics ?? []).filter((d) => d.severity === 'warning').length,
    [state?.diagnostics],
  );

  // Without a local sandbox server, run the in-browser demo instead.
  useEffect(() => {
    if (sandbox.loading || sandbox.mode !== null) return;
    startDemoSandbox().catch(() => showToast(t('sandbox.demo.loadFailed'), 'error'));
  }, [sandbox.loading, sandbox.mode, startDemoSandbox, showToast, t]);

  // Auto-select first YAML file for inspector
  useEffect(() => {
    if (!selectedFile && state?.files.length) {
      setSelectedFile(state.files.includes('manifest.yaml') ? 'manifest.yaml' : state.files[0]!);
    }
  }, [state?.files, selectedFile]);

  // Fetch selected raw file content whenever file or workspace updates
  useEffect(() => {
    if (!sandbox.active || !selectedFile) return;
    let cancelled = false;
    setFileLoading(true);
    void getSandboxFile(selectedFile)
      .then((res) => {
        if (!cancelled) setFileContent(res.content);
      })
      .catch(() => {
        if (!cancelled) setFileContent('# Failed to load file');
      })
      .finally(() => {
        if (!cancelled) setFileLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sandbox.active, selectedFile, state?.updatedAt]);

  const shownKiller = ruleset?.killers[selectedKillerSlug] ?? Object.values(ruleset?.killers ?? {})[0];
  const shownKillerSlug = shownKiller?.killerSlug ?? selectedKillerSlug;
  const killerEntity = catalog.killers[shownKillerSlug];
  const selectedKillerName = killerEntity
    ? resolveEntityName(killerEntity, gameLocale)
    : shownKillerSlug;

  const killerPickerConfig: SlotPickerConfig | null = useMemo(
    () =>
      killerPickerOpen && ruleset
        ? {
            title: t('crafter.killer.selectKiller'),
            category: 'killer',
            role: 'killer',
            ruleCategory: 'killers',
            selectedSlug: shownKillerSlug,
            allowClear: false,
            allowedSlugs: new Set(Object.keys(ruleset.killers)),
            onSelect: (slug) => {
              if (slug) setSelectedKillerSlug(slug);
            },
          }
        : null,
    [killerPickerOpen, ruleset, shownKillerSlug, t],
  );
  const closeKillerPicker = useCallback(() => setKillerPickerOpen(false), []);

  const provenanceRows = useMemo(() => {
    if (!shownKiller) return [];
    const eff =
      selectedCategory === 'maps' ? shownKiller.maps : shownKiller.rules[selectedCategory];
    if (!eff) return [];

    const allSlugs: Array<{ slug: string; status: RuleStatus }> = [
      ...eff.banned.map((slug) => ({ slug, status: 'banned' as const })),
      ...eff.outOfPool.map((slug) => ({ slug, status: 'out_of_pool' as const })),
      ...eff.allowed.map((slug) => ({ slug, status: 'allowed' as const })),
    ];

    const q = provQuery.trim().toLowerCase();
    const matches = createSlugFilter(
      provQuery,
      ['perk', 'item', 'item_addon', 'power_addon', 'offering', 'map'],
      allSlugs.map(({ slug }) => slug),
      gameLocale,
    );
    return allSlugs
      .map(({ slug, status }) => {
        const entity =
          catalog.perks[slug] ??
          catalog.items[slug] ??
          catalog.itemAddons[slug] ??
          catalog.powerAddons[slug] ??
          catalog.offerings[slug] ??
          catalog.maps[slug];
        const name = entity ? resolveEntityName(entity, gameLocale) : slug;
        const prov = eff.provenance?.[slug];
        return {
          slug,
          name,
          status,
          layer: prov?.layer ?? 'catalog',
          file: prov?.file ?? 'catalog',
          reason: prov?.reason ?? '',
          checks: prov?.checks ?? [],
        };
      })
      .filter((row) => {
        if (provStatusFilter !== 'all' && row.status !== provStatusFilter) return false;
        if (!matches) return true;
        return (
          matches(row.slug) ||
          row.file.toLowerCase().includes(q) ||
          row.reason.toLowerCase().includes(q)
        );
      });
  }, [shownKiller, selectedCategory, provQuery, provStatusFilter, catalog, gameLocale]);

  const handleResetBaseline = async () => {
    if (isDemo) {
      snapshotDemoBaseline();
      showToast('Snapshot baseline updated.', 'success');
      return;
    }
    setResettingBaseline(true);
    try {
      await resetSandboxSnapshot();
      await refreshSandbox();
      showToast('Snapshot baseline updated.', 'success');
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Failed to reset baseline.', 'error');
    } finally {
      setResettingBaseline(false);
    }
  };

  const openDiagnostic = (file: string, line?: number) => {
    setSelectedFile(file);
    if (isDemo && line) setEditorJump({ line, nonce: Date.now() });
  };

  const handleDemoExportZip = () => {
    if (!demoSandbox || !ruleset) return;
    const bytes = packBundleZip(demoSandbox.files);
    const blob = new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/zip' });
    downloadBlob(blob, `${ruleset.slug}.zip`);
  };

  const handleDemoExportMarkdown = () => {
    if (!state?.ok || !ruleset) return;
    downloadText(
      exportRulesetText(ruleset, { locale: gameLocale }),
      `${ruleset.slug}-rulebook.md`,
      'text/markdown;charset=utf-8',
    );
  };

  const handleResetDemo = () => {
    if (!window.confirm(t('sandbox.demo.resetConfirm'))) return;
    resetDemoSandbox();
    showToast(t('sandbox.demo.resetDone'), 'success');
  };

  const publishableFiles = demoSandbox?.files ?? state?.rawFiles;

  /** Applies a previewed rule edit: the local sandbox writes it to disk, the demo applies it in memory. */
  const handleApplyRuleEdit = async (edit: RuleEdit, preview: RuleEditPreview): Promise<boolean> => {
    try {
      if (isDemo) {
        for (const path of preview.changedFiles) setDemoDraft(path, preview.files[path]!);
        const result = await applyDemoDrafts();
        if (!result.ok) {
          showToast(t('manage.applyFailed'), 'error');
          return false;
        }
      } else {
        await mutateSandbox(edit.type, edit.input as unknown as Record<string, unknown>);
        await refreshSandbox();
      }
      showToast(t('manage.applied'), 'success');
      return true;
    } catch (err) {
      showToast(err instanceof Error ? err.message : t('manage.applyFailed'), 'error');
      return false;
    }
  };

  /** A temporary event is always a first publication: review what exceptions and inclusions allow. */
  const handlePublishDemoEvent = async () => {
    if (!publishableFiles || !ruleset || !state?.ok) return;
    if (!auth.authenticated) {
      showToast(t('sandbox.demo.publishLoginRequired'), 'info');
      void navigate({ to: '/organizer' });
      return;
    }
    const review = reviewPublication(null, ruleset, { diagnostics: state.diagnostics });
    if (review.acknowledgement.required) {
      setEventReview(review);
      return;
    }
    await publishEvent(undefined);
  };

  const publishEvent = async (acknowledgeNewlyAllowed: string | undefined) => {
    if (!publishableFiles) return;
    setPublishingEvent(true);
    try {
      const res = await createEphemeralEvent({
        files: publishableFiles,
        durationDays: 14,
        ...(acknowledgeNewlyAllowed ? { acknowledgeNewlyAllowed } : {}),
      });
      setEventReview(null);
      showToast(t('events.manager.created'), 'success');
      if (typeof window !== 'undefined') {
        const shareUrl = `${window.location.origin}/e/${encodeURIComponent(res.event.id)}`;
        void navigator.clipboard.writeText(shareUrl).catch(() => undefined);
      }
      void navigate({ to: '/e/$eventId', params: { eventId: res.event.id } });
    } catch (err) {
      const review = reviewToAcknowledge(err);
      if (review) {
        setEventReview(review);
        showToast(t('review.required'), 'info');
        return;
      }
      showToast(err instanceof Error ? err.message : 'Failed to publish temporary event.', 'error');
    } finally {
      setPublishingEvent(false);
    }
  };

  // The demo runs on the public site, where no MCP server listens: point at a local sandbox.
  const sandboxOrigin =
    typeof window !== 'undefined' && !isDemo ? window.location.origin : 'http://localhost:4321';
  const localSetupCmd = `git clone https://github.com/shenapse/ready-by-daylight.git
cd ready-by-daylight
pnpm install
pnpm dev:sandbox            # http://localhost:4321 (examples/sample-league)

# Or against your own balancing folder
pnpm rbd serve ./my-league`;

  // Local MCP: stdio against a folder (no server needed), or HTTP while `rbd serve` runs.
  const claudeStdioCmd = `# Run inside the ready-by-daylight checkout
claude mcp add rbd-local -- npx tsx apps/sandbox/src/cli.ts mcp /path/to/balancing`;
  const claudeHttpCmd = `claude mcp add --transport http rbd-sandbox ${sandboxOrigin}/mcp`;
  const cursorJson = JSON.stringify(
    {
      mcpServers: {
        'rbd-local': {
          command: 'npx',
          args: ['tsx', 'apps/sandbox/src/cli.ts', 'mcp', '/path/to/balancing'],
        },
      },
    },
    null,
    2,
  );
  const cliCheatSheet = `# Initialize a new multi-file YAML balancing repo
pnpm rbd init ./my-balancing

# Validate YAML syntax, schema, and entity slugs
pnpm rbd validate ./my-balancing

# Inspect effective rules & file provenance for a killer
pnpm rbd explain ./my-balancing --killer the_nurse

# Structural diff between two directories
pnpm rbd diff ./baseline ./my-balancing

# Review what publishing would newly allow or prohibit (newly allowed first)
pnpm rbd review ./live ./my-balancing

# Migrate a legacy Balanced by Daylight DEBUG.json preset
pnpm rbd import-bbd ./DEBUG.json --out ./my-balancing

# Export production .zip bundle or Discord Markdown
pnpm rbd export ./my-balancing --format zip --out ./release.zip
pnpm rbd export ./my-balancing --format markdown --locale ja

# Publish: upload release.zip on the Organizer page, or link the Git repository under
# Organizer → GitHub (read-only GitHub App; newly allowed content always waits for approval).`;

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <section className="rounded-2xl border border-slate-800/90 bg-[#111623] p-4 shadow-lg shadow-black/30 sm:p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              {isDemo ? (
                <FlaskConical className="h-5 w-5 text-violet-400" />
              ) : (
                <Terminal className="h-5 w-5 text-emerald-400" />
              )}
              <h1 className="text-lg font-bold text-slate-100 sm:text-xl">
                {isDemo ? t('sandbox.demo.title') : t('sandbox.title')}
              </h1>
              {isDemo ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-violet-500/40 bg-violet-950/50 px-2.5 py-0.5 text-xs font-semibold text-violet-200">
                  {t('sandbox.demo.badge')}
                </span>
              ) : (
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${
                    sandbox.active && sandbox.wsConnected
                      ? 'border-emerald-500/40 bg-emerald-950/50 text-emerald-300'
                      : 'border-amber-500/40 bg-amber-950/40 text-amber-300'
                  }`}
                >
                  <Radio
                    className={`h-3 w-3 ${sandbox.wsConnected ? 'animate-pulse text-emerald-400' : ''}`}
                  />
                  {sandbox.active && sandbox.wsConnected
                    ? t('sandbox.liveConnected')
                    : t('sandbox.liveDisconnected')}
                </span>
              )}
            </div>
            {ruleset && (
              <p className="mt-1 text-xs text-slate-400">
                {resolveLocalizedText(ruleset.name, gameLocale)} •{' '}
                <span className="font-mono text-slate-300">{ruleset.slug}</span>
                {state?.workspaceDir ? ` • ${state.workspaceDir}` : ''}
              </p>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {isDemo && ruleset && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setCraftTarget({ kind: 'sandbox' });
                    void navigate({ to: '/', search: {} });
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-rose-500"
                >
                  <Wrench className="h-4 w-4" />
                  <span>{t('explorer.export.craftWithThis')}</span>
                </button>
                <button
                  type="button"
                  disabled={!state?.ok || publishingEvent || draftCount > 0}
                  title={
                    draftCount > 0
                      ? t('sandbox.demo.applyBeforePublish')
                      : !state?.ok
                        ? t('sandbox.demo.exportNeedsCompile')
                        : undefined
                  }
                  onClick={() => void handlePublishDemoEvent()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-violet-500 disabled:opacity-50"
                >
                  {publishingEvent ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Share2 className="h-4 w-4" />
                  )}
                  <span>{t('sandbox.demo.publishTempEvent')}</span>
                </button>
                <button
                  type="button"
                  onClick={handleDemoExportZip}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-950/40 px-3 py-2 text-xs font-semibold text-sky-200 transition hover:bg-sky-900/50"
                >
                  <Archive className="h-4 w-4" />
                  <span>{t('sandbox.exportZip')}</span>
                </button>
                <button
                  type="button"
                  disabled={!state?.ok}
                  title={state?.ok ? undefined : t('sandbox.demo.exportNeedsCompile')}
                  onClick={handleDemoExportMarkdown}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-500 disabled:opacity-50"
                >
                  <FileText className="h-4 w-4" />
                  <span>{t('sandbox.exportMarkdown')}</span>
                </button>
                <button
                  type="button"
                  disabled={!demoSandbox?.editedPaths.length && draftCount === 0}
                  onClick={handleResetDemo}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-[#0b0f19] px-3 py-2 text-xs text-slate-300 hover:border-slate-600 disabled:opacity-50"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  <span>{t('sandbox.demo.reset')}</span>
                </button>
              </>
            )}
            {sandbox.active && ruleset && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setCraftTarget({ kind: 'sandbox' });
                    void navigate({ to: '/', search: {} });
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-rose-500"
                >
                  <Wrench className="h-4 w-4" />
                  <span>{t('explorer.export.craftWithThis')}</span>
                </button>
                <button
                  type="button"
                  disabled={!state?.ok || publishingEvent || draftCount > 0}
                  title={
                    draftCount > 0
                      ? t('sandbox.demo.applyBeforePublish')
                      : !state?.ok
                        ? t('sandbox.demo.exportNeedsCompile')
                        : undefined
                  }
                  onClick={() => void handlePublishDemoEvent()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-violet-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-violet-500 disabled:opacity-50"
                >
                  {publishingEvent ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Share2 className="h-4 w-4" />
                  )}
                  <span>{t('sandbox.demo.publishTempEvent')}</span>
                </button>
                <a
                  href={sandboxExportZipUrl()}
                  download
                  className="inline-flex items-center gap-1.5 rounded-xl border border-sky-500/40 bg-sky-950/40 px-3 py-2 text-xs font-semibold text-sky-200 transition hover:bg-sky-900/50"
                >
                  <Archive className="h-4 w-4" />
                  <span>{t('sandbox.exportZip')}</span>
                </a>
                <a
                  href={sandboxExportMarkdownUrl(gameLocale)}
                  download
                  className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-500"
                >
                  <FileText className="h-4 w-4" />
                  <span>{t('sandbox.exportMarkdown')}</span>
                </a>
              </>
            )}
            {!isDemo && (
              <button
                type="button"
                onClick={() => void refreshSandbox()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-[#0b0f19] px-3 py-2 text-xs text-slate-300 hover:border-slate-600"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                <span>{t('common.refresh')}</span>
              </button>
            )}
          </div>
        </div>

        {/* Status Pills */}
        {state && (
          <div className="mt-4 flex flex-wrap gap-2 text-xs">
            <span
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 font-semibold ${
                state.ok
                  ? 'border-emerald-500/40 bg-emerald-950/40 text-emerald-300'
                  : 'border-rose-500/40 bg-rose-950/40 text-rose-300'
              }`}
            >
              {state.ok ? (
                <CheckCircle2 className="h-3.5 w-3.5" />
              ) : (
                <AlertCircle className="h-3.5 w-3.5" />
              )}
              {state.ok ? 'Compile OK' : 'Compile Failed'}
            </span>
            <span className="rounded-lg border border-slate-800 bg-[#0b0f19] px-2.5 py-1 font-mono text-rose-300">
              {errorCount} Errors
            </span>
            <span className="rounded-lg border border-slate-800 bg-[#0b0f19] px-2.5 py-1 font-mono text-amber-300">
              {warningCount} Warnings
            </span>
            <span className="rounded-lg border border-slate-800 bg-[#0b0f19] px-2.5 py-1 font-mono text-slate-300">
              {state.files.length} Files
            </span>
            {draftCount > 0 && (
              <button
                type="button"
                disabled={demoSandbox?.compiling}
                onClick={() => void handleApplyDrafts()}
                title={`${t('sandbox.demo.apply')} (${applyShortcut})`}
                className="rounded-lg border border-amber-500/50 bg-amber-950/40 px-2.5 py-1 font-semibold text-amber-200 transition hover:bg-amber-900/50 disabled:opacity-60"
              >
                {t('sandbox.demo.pending', { count: draftCount })}
              </button>
            )}
          </div>
        )}
      </section>

      {isDemo && demoSandbox?.restoreIssue && (
        <section
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-rose-500/45 bg-rose-950/30 p-4 text-xs text-rose-100"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-rose-300" />
            <p className="leading-relaxed">
              {demoSandbox.restoreIssue === 'timeout'
                ? t('sandbox.demo.restoreTimeout')
                : demoSandbox.restoreIssue === 'oversized'
                  ? t('sandbox.demo.restoreOversized')
                  : t('sandbox.demo.restoreFailed')}
            </p>
          </div>
          <div className="flex shrink-0 gap-2">
            <button
              type="button"
              onClick={() => {
                resetDemoSandbox();
                showToast(t('sandbox.demo.resetDone'), 'success');
              }}
              className="rounded-lg bg-rose-600 px-3 py-1.5 font-semibold text-white transition hover:bg-rose-500"
            >
              {t('sandbox.demo.resetSavedEdits')}
            </button>
            <button
              type="button"
              onClick={dismissDemoRestoreIssue}
              className="rounded-lg border border-rose-500/40 px-3 py-1.5 font-semibold text-rose-200 transition hover:bg-rose-900/40"
            >
              {t('common.close')}
            </button>
          </div>
        </section>
      )}

      {isDemo && demoSandbox?.storageWarning && (
        <section
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-amber-500/45 bg-amber-950/25 p-4 text-xs text-amber-100"
        >
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-300" />
            <p className="leading-relaxed">
              {demoSandbox.storageWarning === 'quota_exceeded'
                ? t('sandbox.demo.storageQuotaExceeded')
                : t('sandbox.demo.storageUnavailable')}
            </p>
          </div>
          <button
            type="button"
            onClick={dismissDemoStorageWarning}
            className="rounded-lg border border-amber-500/40 px-3 py-1.5 font-semibold text-amber-200 transition hover:bg-amber-900/40"
          >
            {t('common.close')}
          </button>
        </section>
      )}

      {isDemo && (
        <section className="rounded-2xl border border-violet-500/35 bg-violet-950/20 p-4 text-sm text-violet-100 sm:p-5">
          <p className="font-semibold">{t('sandbox.demo.intro')}</p>
          <ul className="mt-2 list-disc space-y-1 pl-5 text-xs text-violet-200/90">
            <li>{t('sandbox.demo.tryEdit')}</li>
            <li>{t('sandbox.demo.storage')}</li>
            <li>{t('sandbox.demo.localDifference')}</li>
          </ul>
          <Link
            to="/organizer"
            className="mt-3 inline-flex text-xs font-semibold text-violet-300 underline decoration-dotted hover:text-white"
          >
            {t('sandbox.demo.guideLink')}
          </Link>
        </section>
      )}

      {!sandbox.loading && !sandbox.active && !isDemo && (
        <div className="flex items-center gap-2 rounded-2xl border border-slate-800 bg-[#111623] p-5 text-sm text-slate-300">
          <Loader2 className="h-4 w-4 animate-spin" />
          <span>{t('sandbox.demo.loading')}</span>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex gap-1.5 overflow-x-auto pb-1">
        {(
          [
            { id: 'diagnostics', icon: AlertTriangle, label: t('sandbox.tab.diagnostics') },
            { id: 'manage', icon: SlidersHorizontal, label: t('sandbox.tab.manage') },
            { id: 'provenance', icon: Layers, label: t('sandbox.tab.provenance') },
            { id: 'diff', icon: GitCompare, label: t('sandbox.tab.diff') },
            { id: 'mcp', icon: Terminal, label: t('sandbox.tab.mcp') },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-4 py-2 text-xs font-semibold sm:text-sm ${
                active
                  ? 'border-emerald-500 bg-emerald-600 text-white'
                  : 'border-slate-800 bg-[#111623] text-slate-300 hover:border-slate-700'
              }`}
            >
              <Icon className="h-4 w-4" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* DIAGNOSTICS + RAW YAML INSPECTOR */}
      {activeTab === 'diagnostics' && (
        <div className="grid gap-4 lg:grid-cols-12">
          <div className="space-y-3 lg:col-span-5">
            <div className="rounded-2xl border border-slate-800 bg-[#111623] p-4">
              <h2 className="mb-3 text-xs font-bold uppercase tracking-wider text-slate-400">
                Diagnostics ({state?.diagnostics.length ?? 0})
              </h2>
              {!state || state.diagnostics.length === 0 ? (
                <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-950/25 p-3 text-xs text-emerald-300">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>No errors or warnings detected in workspace.</span>
                </div>
              ) : (
                <ul className="space-y-2">
                  {state.diagnostics.map((diag, idx) => (
                    <li
                      key={`${diag.file}-${diag.code}-${idx}`}
                      className={`rounded-xl border p-3 text-xs ${
                        diag.severity === 'error'
                          ? 'border-rose-500/40 bg-rose-950/25 text-rose-100'
                          : 'border-amber-500/40 bg-amber-950/20 text-amber-100'
                      }`}
                    >
                      <div className="mb-1 flex flex-wrap items-center justify-between gap-1 font-mono text-[11px]">
                        <button
                          type="button"
                          onClick={() => openDiagnostic(diag.file, diag.line)}
                          className="underline decoration-dotted hover:text-white"
                        >
                          {diag.file}
                          {diag.line ? `:${diag.line}` : ''}
                          {diag.column ? `:${diag.column}` : ''}
                        </button>
                        <span className="rounded bg-black/30 px-1.5 py-0.5 uppercase">
                          {diag.code}
                        </span>
                      </div>
                      <p className="leading-relaxed">{diag.message}</p>
                      {diag.suggestions && diag.suggestions.length > 0 && (
                        <div className="mt-2 flex flex-wrap items-center gap-1">
                          <span className="text-[10px] text-slate-400">Did you mean:</span>
                          {diag.suggestions.map((sug) => (
                            <span
                              key={sug}
                              className="rounded bg-slate-900/90 px-1.5 py-0.5 font-mono text-[10px] text-sky-300"
                            >
                              {sug}
                            </span>
                          ))}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div className="rounded-2xl border border-slate-800 bg-[#111623] p-4 lg:col-span-7">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <h2 className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wider text-slate-400">
                <FileCode2 className="h-4 w-4 text-sky-400" />
                {isDemo ? t('sandbox.demo.editorHeading') : 'Workspace File Inspector'}
              </h2>
              <select
                value={selectedFile}
                onChange={(e) => setSelectedFile(e.target.value)}
                className="rounded-lg border border-slate-700 bg-[#0b0f19] px-2.5 py-1.5 font-mono text-xs text-slate-200 focus:border-sky-500 focus:outline-none"
              >
                {(state?.files ?? []).map((f) => (
                  <option key={f} value={f}>
                    {[
                      demoSandbox?.draftPaths.includes(f) ? '*' : '',
                      demoSandbox?.editedPaths.includes(f) ? '●' : '',
                      f,
                    ]
                      .filter(Boolean)
                      .join(' ')}
                  </option>
                ))}
              </select>
            </div>
            {isDemo && demoSandbox ? (
              <>
                <DemoFileEditor
                  key={selectedFile}
                  path={selectedFile}
                  appliedContent={demoSandbox.files[selectedFile] ?? ''}
                  initialDraft={getDemoDraft(selectedFile)}
                  hasDraft={demoSandbox.draftPaths.includes(selectedFile)}
                  onDraft={setDemoDraft}
                  jump={editorJump}
                />
                <div className="mt-2.5 flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    disabled={draftCount === 0 || demoSandbox.compiling}
                    onClick={() => void handleApplyDrafts()}
                    className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-emerald-500 disabled:bg-slate-800 disabled:text-slate-500"
                  >
                    {demoSandbox.compiling ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-4 w-4" />
                    )}
                    <span>
                      {demoSandbox.compiling
                        ? t('sandbox.demo.compiling')
                        : t('sandbox.demo.apply')}
                    </span>
                    {!demoSandbox.compiling && (
                      <kbd className="rounded border border-white/25 px-1 font-mono text-[10px]">
                        {applyShortcut}
                      </kbd>
                    )}
                  </button>
                  <span
                    role="status"
                    className={`text-xs ${draftCount > 0 ? 'font-semibold text-amber-300' : 'text-slate-500'}`}
                  >
                    {draftCount > 0
                      ? t('sandbox.demo.pending', { count: draftCount })
                      : t('sandbox.demo.upToDate')}
                  </span>
                </div>
                <p className="mt-2 text-[11px] text-slate-500">
                  {t('sandbox.demo.editorHint', { shortcut: applyShortcut })}
                </p>
              </>
            ) : fileLoading ? (
              <div className="flex items-center justify-center py-12 text-xs text-slate-400">
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                {t('common.loading')}
              </div>
            ) : (
              <pre className="max-h-[60vh] overflow-auto rounded-xl border border-slate-800 bg-[#070a10] p-3.5 font-mono text-xs leading-relaxed text-slate-200">
                {fileContent || '# Select a file to inspect its YAML contents'}
              </pre>
            )}
          </div>
        </div>
      )}

      {/* RULE MANAGER */}
      {activeTab === 'manage' && (
        <div className="rounded-2xl border border-slate-800 bg-[#111623] p-4 sm:p-5">
          {ruleset ? (
            <RuleManager
              ruleset={ruleset}
              diagnostics={state?.diagnostics ?? []}
              files={publishableFiles}
              locale={gameLocale}
              canCreateFile={isDemo ? (path) => isDemoPath({}, path) : () => true}
              editBlockedReason={
                !state?.ok
                  ? t('manage.blocked.errors')
                  : isDemo && draftCount > 0
                    ? t('manage.blocked.drafts')
                    : !publishableFiles
                      ? t('manage.blocked.noFiles')
                      : undefined
              }
              onApply={handleApplyRuleEdit}
            />
          ) : (
            <p className="text-sm text-slate-400">{t('common.none')}</p>
          )}
        </div>
      )}

      {/* PROVENANCE INSPECTOR */}
      {activeTab === 'provenance' && (
        <div className="rounded-2xl border border-slate-800 bg-[#111623] p-4 sm:p-5 space-y-4">
          <div className="grid gap-3 md:grid-cols-4">
            <button
              type="button"
              aria-haspopup="dialog"
              aria-label={`${t('explorer.killer.change')}: ${selectedKillerName}`}
              onClick={() => setKillerPickerOpen(true)}
              className="flex min-w-0 items-center justify-between gap-2 rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-left text-xs text-slate-100 hover:border-rose-500/70"
            >
              <span className="truncate">{selectedKillerName}</span>
              <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
            </button>

            <select
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value as ProvenanceCategory)}
              className="rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs capitalize text-slate-100"
            >
              {PROVENANCE_CATEGORIES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </select>

            <select
              value={provStatusFilter}
              onChange={(e) => setProvStatusFilter(e.target.value as 'all' | RuleStatus)}
              className="rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100"
            >
              <option value="all">All Statuses</option>
              <option value="banned">Banned</option>
              <option value="out_of_pool">Out of Pool</option>
              <option value="allowed">Allowed</option>
            </select>

            <SearchInput value={provQuery} onChange={setProvQuery} />
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-[#0b0f19] text-[11px] uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="px-3 py-2.5">Entity</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5">Layer</th>
                  <th className="px-3 py-2.5">Source File</th>
                  <th className="px-3 py-2.5">Reason / Comment</th>
                  <th className="px-3 py-2.5">{t('manage.col.restrictions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {provenanceRows.map((row) => (
                  <tr key={row.slug} className="hover:bg-slate-900/50">
                    <td className="px-3 py-2">
                      <div className="font-semibold text-slate-100">{row.name}</div>
                      <div className="font-mono text-[10px] text-slate-500">{row.slug}</div>
                    </td>
                    <td className="px-3 py-2">
                      <span
                        className={`rounded px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${
                          row.status === 'banned'
                            ? 'bg-rose-950/70 text-rose-300'
                            : row.status === 'out_of_pool'
                              ? 'bg-slate-800 text-slate-300'
                              : 'bg-emerald-950/60 text-emerald-300'
                        }`}
                      >
                        {row.status}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <span
                        className={`rounded border px-2 py-0.5 font-mono text-[10px] uppercase ${LAYER_BADGE[row.layer]}`}
                      >
                        {row.layer}
                      </span>
                    </td>
                    <td className="px-3 py-2 font-mono text-slate-300">{row.file}</td>
                    <td className="px-3 py-2 text-slate-400">{row.reason || '—'}</td>
                    <td className="px-3 py-2">
                      {row.checks.length === 0 ? (
                        <span className="text-slate-600">—</span>
                      ) : (
                        <ul className="space-y-0.5">
                          {row.checks.map((check, index) => (
                            <li key={index} className="font-mono text-[10px] text-slate-400">
                              <span
                                className={
                                  check.outcome === 'banned'
                                    ? 'text-rose-300'
                                    : check.outcome === 'exempt'
                                      ? 'text-emerald-300'
                                      : 'text-sky-300'
                                }
                              >
                                {t(`manage.outcome.${check.outcome}`)}
                              </span>{' '}
                              {check.kind === 'hotfix' ? t('manage.hotfix') : describeCheck(check)}
                              {check.exception &&
                                ` (${check.exception.killer ?? (check.exception.tier ? t('review.target.tier', { tier: check.exception.tier }) : t('review.target.everyone'))})`}
                            </li>
                          ))}
                        </ul>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {provenanceRows.length === 0 && (
            <p role="status" className="py-4 text-center text-sm text-slate-400">
              {provQuery.trim()
                ? t('common.noMatches', { query: provQuery.trim() })
                : t('common.none')}
            </p>
          )}
          <SlotPickerModal
            config={killerPickerConfig}
            ruleset={ruleset}
            gameLocale={gameLocale}
            hideBanned={hideBannedKillers}
            onToggleHideBanned={setHideBannedKillers}
            onClose={closeKillerPicker}
          />
        </div>
      )}

      {/* WORKSPACE DIFF */}
      {activeTab === 'diff' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-800 bg-[#111623] p-4">
            <div className="text-xs text-slate-300">
              Compare live workspace compilation against the in-memory baseline snapshot.
            </div>
            <button
              type="button"
              disabled={(!sandbox.active && !isDemo) || resettingBaseline}
              onClick={() => void handleResetBaseline()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-amber-500/40 bg-amber-950/35 px-3 py-2 text-xs font-semibold text-amber-200 transition hover:bg-amber-900/40 disabled:opacity-50"
            >
              {resettingBaseline ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <RefreshCw className="h-3.5 w-3.5" />
              )}
              <span>{t('sandbox.resetBaseline')}</span>
            </button>
          </div>
          {state?.review && (
            <PublicationReviewPanel
              review={state.review}
              locale={gameLocale}
              title={t('review.baselineTitle')}
              description={t('review.comparedWithBaseline')}
            />
          )}
          <RulesetDiffView diff={state?.diff} locale={gameLocale} />
        </div>
      )}

      {/* LLM & MCP SETUP */}
      {activeTab === 'mcp' && (
        <div className="space-y-4">
          <div className="rounded-2xl border border-sky-500/35 bg-sky-950/20 p-4 text-sm text-sky-100">
            <p className="font-semibold">{t('sandbox.mcp.remoteTitle')}</p>
            <p className="mt-1 text-xs leading-relaxed text-sky-100/85">{t('sandbox.mcp.remoteBody')}</p>
            <button
              type="button"
              onClick={() => void navigate({ to: '/organizer' })}
              className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-sky-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-sky-500"
            >
              {t('sandbox.mcp.openOrganizer')}
            </button>
          </div>
          <p className="text-xs leading-relaxed text-slate-400">
            {isDemo ? t('sandbox.demo.mcpNotice') : t('sandbox.mcp.localBody')}
          </p>
          {isDemo && (
            <CopyCodeBlock
              title={t('sandbox.demo.localSetup')}
              code={localSetupCmd}
              onCopied={() => showToast(t('common.copied'), 'success')}
            />
          )}
          <CopyCodeBlock
            title="Claude Code — local stdio MCP (rbd mcp)"
            code={claudeStdioCmd}
            onCopied={() => showToast(t('common.copied'), 'success')}
          />
          <CopyCodeBlock
            title="Cursor / Claude Desktop — local stdio mcpServers JSON"
            code={cursorJson}
            onCopied={() => showToast(t('common.copied'), 'success')}
          />
          <CopyCodeBlock
            title="Claude Code — HTTP MCP of a running rbd serve"
            code={claudeHttpCmd}
            onCopied={() => showToast(t('common.copied'), 'success')}
          />
          <CopyCodeBlock
            title="rbd CLI Cheat Sheet"
            code={cliCheatSheet}
            onCopied={() => showToast(t('common.copied'), 'success')}
          />
        </div>
      )}

      {eventReview && (
        <PublicationReviewDialog
          review={eventReview}
          locale={gameLocale}
          busy={publishingEvent}
          onConfirm={(token) => void publishEvent(token)}
          onCancel={() => setEventReview(null)}
        />
      )}
    </div>
  );
}
