import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { getCatalog, resolveEntityName, resolveLocalizedText } from '@rbd/catalog';
import {
  describeCheck,
  exportRulesetText,
  RULE_CATEGORIES,
  type RuleCategory,
  type RuleLayer,
  type RuleStatus,
} from '@rbd/core';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Eye,
  FileCode2,
  FlaskConical,
  FileText,
  GitCompare,
  Layers,
  Loader2,
  Radio,
  RefreshCw,
  SlidersHorizontal,
  Terminal,
  Wrench,
} from 'lucide-react';
import { PublicationReviewPanel } from '../components/PublicationReview';
import { DiagnosticCodeLink } from '../components/Diagnostics';
import { RuleReview } from '../components/RuleReview';
import { RulesetDiffView } from '../components/RulesetDiffView';
import { SearchInput } from '../components/SearchInput';
import { SlotPickerModal, type SlotPickerConfig } from '../components/SlotPickerModal';
import { useI18n } from '../i18n';
import {
  getSandboxFile,
  resetSandboxSnapshot,
  sandboxExportMarkdownUrl,
} from '../lib/api';
import { defaultKillerSlug, downloadText } from '../lib/buildState';
import { chooseSelection } from '../lib/crafterStorage';
import { useApp } from '../lib/context';
import { useErrorMessage } from '../lib/eligibility';
import { usePageParams } from '../lib/usePageParams';
import { createSlugFilter } from '../lib/entitySearch';
import { DEMO_EXAMPLE } from '../lib/demoSandbox';
import { SELECTED_TAB } from '../components/ui';
import { DEFAULT_RULE_CATEGORY, sortRuleSlugs } from '../lib/ruleCategories';

const TABS = ['diagnostics', 'rules', 'provenance', 'diff', 'mcp'] as const;
type SandboxTab = (typeof TABS)[number];
type ProvenanceCategory = RuleCategory | 'maps';

const LAYER_BADGE: Record<RuleLayer, string> = {
  catalog: 'border-slate-700 bg-slate-800/80 text-slate-300',
  pool: 'border-sky-500/40 bg-sky-950/50 text-sky-300',
  general: 'border-violet-500/40 bg-violet-950/50 text-violet-300',
  group: 'border-amber-500/40 bg-amber-950/50 text-amber-300',
  killer: 'border-teal-500/40 bg-teal-950/50 text-teal-300',
  hotfix: 'border-fuchsia-500/40 bg-fuchsia-950/50 text-fuchsia-300',
};

const PROVENANCE_CATEGORIES: readonly ProvenanceCategory[] = [...RULE_CATEGORIES, 'maps'];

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
  const errorMessage = useErrorMessage();
  const navigate = useNavigate();
  const {
    gameLocale,
    sandbox,
    refreshSandbox,
    startDemoSandbox,
    setCraftTarget,
    showToast,
  } = useApp();
  const catalog = getCatalog();
  const perkName = (slug: string) => resolveEntityName(catalog.perks[slug]!, gameLocale);
  const killerName = (slug: string) => resolveEntityName(catalog.killers[slug]!, gameLocale);
  const isDemo = sandbox.mode === 'demo';
  // Local work starts at the diagnostics; the demo at the effect of its example edit.
  const [params, setParams] = usePageParams();
  const setActiveTab = (tab: SandboxTab) => setParams({ tab });
  const activeTab = TABS.find((tab) => tab === params.tab) ?? (isDemo ? 'diff' : 'diagnostics');
  const [selectedFile, setSelectedFile] = useState<string>('');
  const [fileContent, setFileContent] = useState<string>('');
  const [fileLoading, setFileLoading] = useState(false);

  const [selectedKillerSlug, setSelectedKillerSlug] = useState<string | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<ProvenanceCategory>(DEFAULT_RULE_CATEGORY);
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

  const wantedKillerSlug = selectedKillerSlug ?? defaultKillerSlug(ruleset);
  const shownKiller = ruleset?.killers[wantedKillerSlug] ?? Object.values(ruleset?.killers ?? {})[0];
  const shownKillerSlug = shownKiller?.killerSlug ?? wantedKillerSlug;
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

    const sorted = (slugs: readonly string[]) =>
      selectedCategory === 'maps' ? slugs : sortRuleSlugs(selectedCategory, slugs, gameLocale);
    const allSlugs: Array<{ slug: string; status: RuleStatus }> = [
      ...sorted(eff.banned).map((slug) => ({ slug, status: 'banned' as const })),
      ...sorted(eff.outOfPool).map((slug) => ({ slug, status: 'out_of_pool' as const })),
      ...sorted(eff.allowed).map((slug) => ({ slug, status: 'allowed' as const })),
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
    setResettingBaseline(true);
    try {
      await resetSandboxSnapshot();
      await refreshSandbox();
      showToast(t('sandbox.baselineReset'), 'success');
    } catch (err) {
      showToast(errorMessage(err, t('common.actionFailed')), 'error');
    } finally {
      setResettingBaseline(false);
    }
  };

  const handleDemoExportMarkdown = () => {
    if (!ruleset) return;
    downloadText(
      exportRulesetText(ruleset, { locale: gameLocale }),
      `${ruleset.slug}-rulebook.md`,
      'text/markdown;charset=utf-8',
    );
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
  const codexStdioCmd = `# Run inside the ready-by-daylight checkout
codex mcp add rbd-local -- npx tsx apps/sandbox/src/cli.ts mcp /path/to/balancing`;
  const geminiStdioCmd = `# Run inside the ready-by-daylight checkout
agy mcp add rbd-local -- npx tsx apps/sandbox/src/cli.ts mcp /path/to/balancing`;
  const codexHttpCmd = `codex mcp add rbd-sandbox --url ${sandboxOrigin}/mcp`;
  const geminiHttpCmd = `agy mcp add rbd-sandbox ${sandboxOrigin}/mcp`;
  const jsonConfig = JSON.stringify(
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

# Publish: upload release.zip on the Organizer page, or connect the Git repository under
# Projects → GitHub (read-only GitHub App; newly allowed content always waits for approval).`;

  const remoteMcpPanel = (
    <div className="rounded-2xl border border-sky-500/35 bg-sky-950/20 p-4 text-sm text-sky-100">
      <p className="font-semibold">{t('sandbox.mcp.remoteTitle')}</p>
      <p className="mt-1 text-xs leading-relaxed text-sky-100/85">{t('sandbox.mcp.remoteBody')}</p>
      <button
        type="button"
        onClick={() => void navigate({ to: '/workspace' })}
        className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-sky-700 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-sky-600"
      >
        {t('sandbox.mcp.openOrganizer')}
      </button>
    </div>
  );
  // A running `rbd serve` takes edits here: the Studio itself only reviews them.
  const httpMcpBlock = (
    <>
      {(
        [
          ['sandbox.mcp.claudeHttp', claudeHttpCmd],
          ['sandbox.mcp.codexHttp', codexHttpCmd],
          ['sandbox.mcp.geminiHttp', geminiHttpCmd],
        ] as const
      ).map(([title, code]) => (
        <CopyCodeBlock
          key={title}
          title={t(title)}
          code={code}
          onCopied={() => showToast(t('common.copied'), 'success')}
        />
      ))}
    </>
  );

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
            {ruleset && (sandbox.active || isDemo) && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    chooseSelection({ kind: 'sandbox' });
                    setCraftTarget({ kind: 'sandbox' });
                    void navigate({ to: '/', search: {} });
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-sky-700 px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-sky-600"
                >
                  <Wrench className="h-4 w-4" />
                  <span>{t('explorer.export.craftWithThis')}</span>
                </button>
                {isDemo ? (
                  <button
                    type="button"
                    onClick={handleDemoExportMarkdown}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-500"
                  >
                    <FileText className="h-4 w-4" />
                    <span>{t('sandbox.exportMarkdown')}</span>
                  </button>
                ) : (
                  <a
                    href={sandboxExportMarkdownUrl(gameLocale)}
                    download
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-slate-500"
                  >
                    <FileText className="h-4 w-4" />
                    <span>{t('sandbox.exportMarkdown')}</span>
                  </a>
                )}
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
              {t(state.ok ? 'sandbox.compile.ok' : 'sandbox.compile.failed')}
            </span>
            <span className={`rounded-lg border border-slate-800 bg-[#0b0f19] px-2.5 py-1 font-mono ${errorCount > 0 ? 'text-rose-300' : 'text-slate-300'}`}>
              {t('sandbox.count.errors', { count: errorCount })}
            </span>
            <span className={`rounded-lg border border-slate-800 bg-[#0b0f19] px-2.5 py-1 font-mono ${warningCount > 0 ? 'text-amber-300' : 'text-slate-300'}`}>
              {t('sandbox.count.warnings', { count: warningCount })}
            </span>
            <span className="rounded-lg border border-slate-800 bg-[#0b0f19] px-2.5 py-1 font-mono text-slate-300">
              {t('sandbox.count.files', { count: state.files.length })}
            </span>
          </div>
        )}
      </section>

      {isDemo && (
        <section className="space-y-3 rounded-2xl border border-violet-500/35 bg-violet-950/20 p-4 text-violet-100 sm:p-5">
          <div>
            <p className="text-sm font-semibold">{t('sandbox.demo.intro')}</p>
            <p className="mt-1 text-xs leading-relaxed text-violet-200/90">{t('sandbox.demo.body')}</p>
          </div>
          <figure className="rounded-xl border border-violet-500/30 bg-[#0b0f19] p-3">
            <figcaption className="text-xs font-bold uppercase tracking-wider text-violet-300">
              {t('sandbox.demo.exampleHeading')}
            </figcaption>
            <blockquote className="mt-1.5 text-sm leading-relaxed text-slate-100">
              {t('sandbox.demo.exampleInstruction', {
                allowed: perkName(DEMO_EXAMPLE.allowedPerk),
                killer: killerName(DEMO_EXAMPLE.allowedAgainst),
                banned: perkName(DEMO_EXAMPLE.bannedPerk),
              })}
            </blockquote>
            <p className="mt-1.5 text-xs leading-relaxed text-slate-400">{t('sandbox.demo.exampleNote')}</p>
          </figure>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs font-semibold">
            <button
              type="button"
              onClick={() => setActiveTab('diff')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-violet-500/40 px-3 py-2 text-violet-200 transition hover:bg-violet-900/40"
            >
              <GitCompare className="h-4 w-4" />
              <span>{t('sandbox.demo.showChanges')}</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('mcp')}
              className="inline-flex items-center gap-1.5 rounded-xl border border-violet-500/40 px-3 py-2 text-violet-200 transition hover:bg-violet-900/40"
            >
              <Terminal className="h-4 w-4" />
              <span>{t('sandbox.review.connect')}</span>
            </button>
            <Link to="/organizer" className="text-violet-300 underline decoration-dotted hover:text-white">
              {t('sandbox.demo.guideLink')}
            </Link>
          </div>
        </section>
      )}

      {sandbox.active && (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-emerald-500/35 bg-emerald-950/20 p-4 text-emerald-100">
          <div className="flex min-w-0 flex-1 items-start gap-2.5">
            <Eye className="mt-0.5 h-4 w-4 shrink-0 text-emerald-300" />
            <div>
              <p className="text-sm font-semibold">{t('sandbox.review.title')}</p>
              <p className="mt-1 text-xs leading-relaxed text-emerald-100/85">{t('sandbox.review.body')}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setActiveTab('mcp')}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-emerald-500/40 px-3 py-2 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-900/40"
          >
            <Terminal className="h-4 w-4" />
            <span>{t('sandbox.review.connect')}</span>
          </button>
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
            { id: 'rules', icon: SlidersHorizontal, label: t('sandbox.tab.rules') },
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
                  ? SELECTED_TAB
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
                {t('sandbox.tab.diagnostics')} ({state?.diagnostics.length ?? 0})
              </h2>
              {!state || state.diagnostics.length === 0 ? (
                <div className="flex items-center gap-2 rounded-xl border border-emerald-500/30 bg-emerald-950/25 p-3 text-xs text-emerald-300">
                  <CheckCircle2 className="h-4 w-4 shrink-0" />
                  <span>{t('sandbox.diagnostics.none')}</span>
                </div>
              ) : (
                <ul className="space-y-2">
                  {state.diagnostics.map((diag, idx) => (
                    <li
                      key={`${diag.file}-${diag.code}-${idx}`}
                      className={`rounded-xl border p-3 text-xs ${
                        diag.severity === 'error'
                          ? 'border-rose-500/40 bg-rose-950/25 text-rose-100'
                          : diag.severity === 'warning'
                            ? 'border-amber-500/40 bg-amber-950/20 text-amber-100'
                            : 'border-sky-500/40 bg-sky-950/20 text-sky-100'
                      }`}
                    >
                      <div className="mb-1 flex flex-wrap items-center justify-between gap-1 font-mono text-xs">
                        <button
                          type="button"
                          onClick={() => setSelectedFile(diag.file)}
                          className="underline decoration-dotted hover:text-white"
                        >
                          {diag.file}
                          {diag.line ? `:${diag.line}` : ''}
                          {diag.column ? `:${diag.column}` : ''}
                        </button>
                        <DiagnosticCodeLink code={diag.code} />
                      </div>
                      <p className="leading-relaxed">{diag.message}</p>
                      {diag.suggestions && diag.suggestions.length > 0 && (
                        <div className="mt-2 flex flex-wrap items-center gap-1">
                          <span className="text-xs text-slate-400">{t('sandbox.diagnostics.didYouMean')}</span>
                          {diag.suggestions.map((sug) => (
                            <span
                              key={sug}
                              className="rounded bg-slate-900/90 px-1.5 py-0.5 font-mono text-xs text-sky-300"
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
                {t('sandbox.review.inspectorHeading')}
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
                {(isDemo ? state?.rawFiles?.[selectedFile] : fileContent) || '# Select a file to inspect its YAML contents'}
              </pre>
            )}
          </div>
        </div>
      )}

      {/* RULES & EXCEPTIONS */}
      {activeTab === 'rules' && (
        <div className="rounded-2xl border border-slate-800 bg-[#111623] p-4 sm:p-5">
          {ruleset ? (
            <RuleReview ruleset={ruleset} locale={gameLocale} />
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
              className="flex min-w-0 items-center justify-between gap-2 rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-left text-xs text-slate-100 hover:border-sky-500/70"
            >
              <span className="truncate">{selectedKillerName}</span>
              <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
            </button>

            <select
              value={selectedCategory}
              onChange={(e) => setSelectedCategory(e.target.value as ProvenanceCategory)}
              className="rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100"
            >
              {PROVENANCE_CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c === 'maps' ? t('manage.poolCategory.maps') : t(`explorer.category.${c}`)}
                </option>
              ))}
            </select>

            <select
              value={provStatusFilter}
              onChange={(e) => setProvStatusFilter(e.target.value as 'all' | RuleStatus)}
              className="rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100"
            >
              <option value="all">{t('sandbox.provenance.allStatuses')}</option>
              <option value="banned">{t('review.status.banned')}</option>
              <option value="out_of_pool">{t('review.status.out_of_pool')}</option>
              <option value="allowed">{t('review.status.allowed')}</option>
            </select>

            <SearchInput value={provQuery} onChange={setProvQuery} />
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-[#0b0f19] text-xs uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="px-3 py-2.5">{t('manage.col.entity')}</th>
                  <th className="px-3 py-2.5">{t('manage.col.status')}</th>
                  <th className="px-3 py-2.5">{t('sandbox.provenance.layer')}</th>
                  <th className="px-3 py-2.5">{t('sandbox.provenance.file')}</th>
                  <th className="px-3 py-2.5">{t('sandbox.provenance.reason')}</th>
                  <th className="px-3 py-2.5">{t('manage.col.restrictions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {provenanceRows.map((row) => (
                  <tr key={row.slug} className="hover:bg-slate-900/50">
                    <td className="px-3 py-2">
                      <div className="font-semibold text-slate-100">{row.name}</div>
                      <div className="font-mono text-xs text-slate-400">{row.slug}</div>
                    </td>
                    <td className="px-3 py-2">
                      <span
                        className={`rounded px-2 py-0.5 font-mono text-xs font-bold uppercase ${
                          row.status === 'banned'
                            ? 'bg-rose-950/70 text-rose-300'
                            : row.status === 'out_of_pool'
                              ? 'bg-slate-800 text-slate-300'
                              : 'bg-emerald-950/60 text-emerald-300'
                        }`}
                      >
                        {t(`review.status.${row.status}`)}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <span
                        className={`rounded border px-2 py-0.5 font-mono text-xs uppercase ${LAYER_BADGE[row.layer]}`}
                      >
                        {t(`sandbox.layer.${row.layer}`)}
                      </span>
                    </td>
                    <td className="px-3 py-2 font-mono text-slate-300">{row.file}</td>
                    <td className="px-3 py-2 text-slate-400">{row.reason || '—'}</td>
                    <td className="px-3 py-2">
                      {row.checks.length === 0 ? (
                        <span className="text-slate-400">—</span>
                      ) : (
                        <ul className="space-y-0.5">
                          {row.checks.map((check, index) => (
                            <li key={index} className="font-mono text-xs text-slate-400">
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
                              {check.layer === 'hotfix' ? t('manage.hotfix') : describeCheck(check)}
                              {check.exception &&
                                ` (${check.exception.killer ?? (check.exception.group ? t('review.target.group', { group: check.exception.group }) : t('review.target.everyone'))})`}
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
              {t(isDemo ? 'sandbox.demo.diffIntro' : 'sandbox.review.diffIntro')}
            </div>
            {!isDemo && (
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
            )}
          </div>
          {state?.review && (
            <PublicationReviewPanel
              review={state.review}
              locale={gameLocale}
              title={t(isDemo ? 'sandbox.demo.reviewTitle' : 'review.baselineTitle')}
              description={t(isDemo ? 'sandbox.demo.reviewDescription' : 'review.comparedWithBaseline')}
            />
          )}
          <RulesetDiffView diff={state?.diff} locale={gameLocale} />
        </div>
      )}

      {/* LLM & MCP SETUP */}
      {activeTab === 'mcp' && (
        <div className="space-y-4">
          {isDemo && remoteMcpPanel}
          <p className="text-xs leading-relaxed text-slate-400">
            {isDemo ? t('sandbox.demo.mcpNotice') : t('sandbox.mcp.localBody')}
          </p>
          {!isDemo && httpMcpBlock}
          {isDemo && (
            <CopyCodeBlock
              title={t('sandbox.demo.localSetup')}
              code={localSetupCmd}
              onCopied={() => showToast(t('common.copied'), 'success')}
            />
          )}
          <CopyCodeBlock
            title={t('sandbox.mcp.claudeStdio')}
            code={claudeStdioCmd}
            onCopied={() => showToast(t('common.copied'), 'success')}
          />
          <CopyCodeBlock
            title={t('sandbox.mcp.codexStdio')}
            code={codexStdioCmd}
            onCopied={() => showToast(t('common.copied'), 'success')}
          />
          <CopyCodeBlock
            title={t('sandbox.mcp.geminiStdio')}
            code={geminiStdioCmd}
            onCopied={() => showToast(t('common.copied'), 'success')}
          />
          <CopyCodeBlock
            title={t('sandbox.mcp.jsonConfig')}
            code={jsonConfig}
            onCopied={() => showToast(t('common.copied'), 'success')}
          />
          {isDemo && httpMcpBlock}
          <CopyCodeBlock
            title={t('sandbox.mcp.cli')}
            code={cliCheatSheet}
            onCopied={() => showToast(t('common.copied'), 'success')}
          />
          {!isDemo && remoteMcpPanel}
        </div>
      )}

    </div>
  );
}
