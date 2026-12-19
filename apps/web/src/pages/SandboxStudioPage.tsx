import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { getCatalog, resolveEntityName, resolveLocalizedText } from '@rbd/catalog';
import { RULE_CATEGORIES, type RuleCategory, type RuleLayer, type RuleStatus } from '@rbd/core';
import { useNavigate } from '@tanstack/react-router';
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  FileCode2,
  FileText,
  GitCompare,
  Layers,
  Loader2,
  Radio,
  RefreshCw,
  Terminal,
  Wrench,
} from 'lucide-react';
import { RulesetDiffView } from '../components/RulesetDiffView';
import { SearchInput } from '../components/SearchInput';
import { SlotPickerModal, type SlotPickerConfig } from '../components/SlotPickerModal';
import { useI18n } from '../i18n';
import {
  getSandboxFile,
  resetSandboxSnapshot,
  sandboxExportMarkdownUrl,
  sandboxExportZipUrl,
} from '../lib/api';
import { useApp } from '../lib/context';
import { createSlugFilter } from '../lib/entitySearch';

type SandboxTab = 'diagnostics' | 'provenance' | 'diff' | 'mcp';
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
  const { gameLocale, sandbox, refreshSandbox, setCraftTarget, showToast } = useApp();
  const catalog = getCatalog();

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

  const sandboxOrigin =
    typeof window !== 'undefined' ? window.location.origin : 'http://localhost:4321';

  const claudeHttpCmd = `claude mcp add --transport http rbd-sandbox ${sandboxOrigin}/mcp`;
  const claudeStdioCmd = `npx tsx apps/sandbox/src/cli.ts mcp /path/to/balancing`;
  const cursorJson = JSON.stringify(
    {
      mcpServers: {
        'rbd-sandbox': {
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

# Migrate a legacy Balanced by Daylight DEBUG.json preset
pnpm rbd import-bbd ./DEBUG.json --out ./my-balancing

# Export production .zip bundle or Discord Markdown
pnpm rbd export ./my-balancing --format zip --out ./release.zip
pnpm rbd export ./my-balancing --format markdown --locale ja

# Publish directly via short-lived API key
pnpm rbd publish ./my-balancing --org my-org --ruleset season-1 --version v1.2.0 --token rbd_live_...`;

  return (
    <div className="space-y-5">
      {/* Header Banner */}
      <section className="rounded-2xl border border-slate-800/90 bg-[#111623] p-4 shadow-lg shadow-black/30 sm:p-5">
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="flex flex-wrap items-center gap-2.5">
              <Terminal className="h-5 w-5 text-emerald-400" />
              <h1 className="text-lg font-bold text-slate-100 sm:text-xl">
                {t('sandbox.title')}
              </h1>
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
            {sandbox.active && ruleset && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setCraftTarget({ kind: 'sandbox' });
                    void navigate({ to: '/' });
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-rose-500"
                >
                  <Wrench className="h-4 w-4" />
                  <span>{t('explorer.export.craftWithThis')}</span>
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
            <button
              type="button"
              onClick={() => void refreshSandbox()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-800 bg-[#0b0f19] px-3 py-2 text-xs text-slate-300 hover:border-slate-600"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              <span>{t('common.refresh')}</span>
            </button>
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
          </div>
        )}
      </section>

      {!sandbox.loading && !sandbox.active && (
        <div className="rounded-2xl border border-amber-500/35 bg-amber-950/25 p-5 text-sm text-amber-200">
          <p className="font-medium">{t('sandbox.offlineNotice')}</p>
        </div>
      )}

      {/* Navigation Tabs */}
      <div className="flex gap-1.5 overflow-x-auto pb-1">
        {(
          [
            { id: 'diagnostics', icon: AlertTriangle, label: t('sandbox.tab.diagnostics') },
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
                          onClick={() => setSelectedFile(diag.file)}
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
                Workspace File Inspector
              </h2>
              <select
                value={selectedFile}
                onChange={(e) => setSelectedFile(e.target.value)}
                className="rounded-lg border border-slate-700 bg-[#0b0f19] px-2.5 py-1.5 font-mono text-xs text-slate-200 focus:border-sky-500 focus:outline-none"
              >
                {(state?.files ?? []).map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </div>
            {fileLoading ? (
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
              disabled={!sandbox.active || resettingBaseline}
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
          <RulesetDiffView diff={state?.diff} locale={gameLocale} />
        </div>
      )}

      {/* LLM & MCP SETUP */}
      {activeTab === 'mcp' && (
        <div className="space-y-4">
          <CopyCodeBlock
            title="Claude Code — Streamable HTTP MCP"
            code={claudeHttpCmd}
            onCopied={() => showToast(t('common.copied'), 'success')}
          />
          <CopyCodeBlock
            title="Claude Code / CLI — Stdio MCP Server"
            code={claudeStdioCmd}
            onCopied={() => showToast(t('common.copied'), 'success')}
          />
          <CopyCodeBlock
            title="Cursor / Claude Desktop — mcpServers JSON"
            code={cursorJson}
            onCopied={() => showToast(t('common.copied'), 'success')}
          />
          <CopyCodeBlock
            title="rbd CLI Cheat Sheet"
            code={cliCheatSheet}
            onCopied={() => showToast(t('common.copied'), 'success')}
          />
        </div>
      )}
    </div>
  );
}
