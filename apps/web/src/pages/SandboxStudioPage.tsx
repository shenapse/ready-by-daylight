import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { getCatalog, resolveEntityName, resolveLocalizedText } from '@rbd/catalog';
import {
  describeCheck,
  RULE_CATEGORIES,
  type RuleCategory,
  type RuleLayer,
  type RuleStatus,
} from '@rbd/core';
import { Navigate, useNavigate, useSearch } from '@tanstack/react-router';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  ChevronDown,
  Copy,
  Eye,
  FileCode2,
  FileText,
  Layers,
  Flag,
  Radio,
  RefreshCw,
  Terminal,
  WifiOff,
  Wrench,
} from 'lucide-react';
import { useConfirm } from '../components/ConfirmDialog';
import { Diagnostics } from '../components/Diagnostics';
import { createTestBuild, type TestBuild } from '../components/preview/BuildTester';
import { previewNavigation } from '../components/preview/context';
import { RAIL_BUTTON } from '../components/preview/EditorRail';
import { createViewMemory } from '../components/preview/memory';
import { SearchInput } from '../components/SearchInput';
import { SlotPickerModal, type SlotPickerConfig } from '../components/SlotPickerModal';
import { StudioFiles } from '../components/StudioFiles';
import { useI18n } from '../i18n';
import {
  resetSandboxSnapshot,
  sandboxExportMarkdownUrl,
} from '../lib/api';
import { DEFAULT_KILLER_SLUG, defaultKillerSlug, replaceDefaultKiller } from '../lib/buildState';
import { chooseSelection } from '../lib/crafterStorage';
import { useApp } from '../lib/context';
import { useErrorMessage } from '../lib/eligibility';
import { compareFromTarget, type CompareSelection, GENERAL_ONLY } from '../lib/projectPreview';
import { parseStudioSearch, STUDIO_PROJECT, studioComparison, studioPreview, type StudioSearch } from '../lib/studio';
import { createSlugFilter } from '../lib/entitySearch';
import { Badge, Button, buttonClass, Loading, Notice, Panel, SELECTED_TAB } from '../components/ui';
import { DEFAULT_RULE_CATEGORY, sortRuleSlugs } from '../lib/ruleCategories';
import { LoadedPreview } from './ProjectPreviewPage';

/** In the npm package the visitor has the `rbd` command. Everywhere else it runs from a checkout. */
const HAS_RBD_COMMAND = import.meta.env.VITE_RBD_PACKAGED === '1';
const RBD = HAS_RBD_COMMAND ? 'rbd' : 'pnpm rbd';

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
  const { t, locale } = useI18n();
  const errorMessage = useErrorMessage();
  const navigate = useNavigate();
  const {
    gameLocale,
    sandbox,
    refreshSandbox,
    setCraftTarget,
    showToast,
  } = useApp();
  const catalog = getCatalog();
  const rawSearch = useSearch({ strict: false }) as Record<string, unknown>;
  const search = useMemo(() => parseStudioSearch(rawSearch), [rawSearch]);
  const update = useCallback(
    (next: Partial<StudioSearch>, options: { replace: boolean; resetScroll: boolean }) =>
      void navigate({ to: '/sandbox', search: (previous: Record<string, unknown>) => ({ ...parseStudioSearch(previous), ...next }), ...options }),
    [navigate],
  );
  const [selection, setSelection] = useState<CompareSelection>({ base: GENERAL_ONLY, targets: [] });
  const [build, setBuild] = useState<TestBuild>(createTestBuild);
  const go = useMemo(() => previewNavigation(update, (target) => setSelection((current) => compareFromTarget(current, target))), [update]);
  const [selectedCategory, setSelectedCategory] = useState<ProvenanceCategory>(DEFAULT_RULE_CATEGORY);
  const [killerPickerOpen, setKillerPickerOpen] = useState(false);
  const [hideBannedKillers, setHideBannedKillers] = useState(false);
  const [provQuery, setProvQuery] = useState('');
  const [provStatusFilter, setProvStatusFilter] = useState<'all' | RuleStatus>('all');
  const memory = useMemo(createViewMemory, []);
  const confirm = useConfirm();
  const resetting = useRef(false);

  const state = sandbox.state;
  const ruleset = state?.ruleset ?? null;
  const preview = useMemo(() => state && studioPreview(state), [state]);
  const comparison = useMemo(() => state && preview && studioComparison(state, preview), [state, preview]);

  // The killer that the build check starts with has to be one the rules allow.
  useEffect(() => {
    if (!ruleset) return;
    setBuild((current) => ({ ...current, build: replaceDefaultKiller(current.build, DEFAULT_KILLER_SLUG, ruleset) }));
  }, [ruleset]);

  // A moment without a connection is normal, such as while the page loads.
  const [lost, setLost] = useState(false);
  useEffect(() => {
    if (sandbox.wsConnected) return setLost(false);
    const timer = window.setTimeout(() => setLost(true), 1500);
    return () => window.clearTimeout(timer);
  }, [sandbox.wsConnected]);
  const openFile = useCallback((file: string, line?: number) => update({ view: 'files', file, line }, { replace: false, resetScroll: false }), [update]);
  const toFindings = () => update({ view: undefined, tab: 'health', mode: undefined, line: undefined }, { replace: false, resetScroll: false });
  const refresh = async () => {
    if (!(await refreshSandbox())) showToast(t('sandbox.lost'), 'error');
  };

  const wantedKillerSlug = search.killer ?? defaultKillerSlug(ruleset);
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
              if (slug) go.select({ killer: slug });
            },
          }
        : null,
    [killerPickerOpen, ruleset, shownKillerSlug, go, t],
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
    if (resetting.current) return;
    resetting.current = true;
    try {
      const agreed =
        !state?.diff?.hasChanges || (await confirm({ title: t('sandbox.resetConfirm'), body: t('sandbox.resetNote'), confirm: t('sandbox.resetBaseline') }));
      if (!agreed) return;
      await resetSandboxSnapshot();
      await refreshSandbox();
      showToast(t('sandbox.baselineReset'), 'success');
    } catch (err) {
      showToast(errorMessage(err, t('common.actionFailed')), 'error');
    } finally {
      resetting.current = false;
    }
  };

  const sandboxOrigin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:4321';

  // Local MCP: stdio against a folder (no server needed), or HTTP while `rbd serve` runs.
  const stdioNote = HAS_RBD_COMMAND ? '' : '# Run inside the ready-by-daylight checkout\n';
  const stdioServer = HAS_RBD_COMMAND
    ? { command: 'rbd', args: ['mcp', '/path/to/balancing'] }
    : { command: 'npx', args: ['tsx', 'apps/sandbox/src/cli.ts', 'mcp', '/path/to/balancing'] };
  const stdioCommand = [stdioServer.command, ...stdioServer.args].join(' ');
  const claudeStdioCmd = `${stdioNote}claude mcp add rbd-local -- ${stdioCommand}`;
  const claudeHttpCmd = `claude mcp add --transport http rbd-sandbox ${sandboxOrigin}/mcp`;
  const codexStdioCmd = `${stdioNote}codex mcp add rbd-local -- ${stdioCommand}`;
  const geminiStdioCmd = `${stdioNote}agy mcp add rbd-local -- ${stdioCommand}`;
  const codexHttpCmd = `codex mcp add rbd-sandbox --url ${sandboxOrigin}/mcp`;
  const geminiHttpCmd = `agy mcp add rbd-sandbox ${sandboxOrigin}/mcp`;
  const jsonConfig = JSON.stringify(
    {
      mcpServers: {
        'rbd-local': stdioServer,
      },
    },
    null,
    2,
  );
  const cliCheatSheet = `# Initialize a new multi-file YAML balancing repo
${RBD} init ./my-balancing

# Validate YAML syntax, schema, and entity slugs
${RBD} validate ./my-balancing

# Inspect effective rules & file provenance for a killer
${RBD} explain ./my-balancing --killer the_nurse

# Structural diff between two directories
${RBD} diff ./baseline ./my-balancing

# Review what publishing would newly allow or prohibit (newly allowed first)
${RBD} review ./live ./my-balancing

# Migrate a legacy Balanced by Daylight DEBUG.json preset
${RBD} import-bbd ./DEBUG.json --out ./my-balancing

# Export production .zip bundle or Discord Markdown
${RBD} export ./my-balancing --format zip --out ./release.zip
${RBD} export ./my-balancing --format markdown --locale ja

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

  // Only `rbd serve` has a workspace. Old links to the demo that the public site had here lead to the Web Editor.
  if (!sandbox.active) {
    return sandbox.loading ? <Loading label={t('common.loading')} /> : <Navigate to="/editor" search={{ guide: 1 }} replace />;
  }

  const invalid = state?.ok === false;
  const invalidNote = state && t('sandbox.invalidNote', { count: state.diagnostics.filter(({ severity }) => severity === 'error').length });
  const folder = state?.workspaceDir;
  const baselineAt = state?.baselineAt && new Date(state.baselineAt).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' });
  /** Tells that a save was read, also when it changes nothing on display. */
  const updated = state?.updatedAt ? t('sandbox.updated', { time: new Date(state.updatedAt).toLocaleTimeString(locale) }) : '';
  const railLabel = (long: string, short: string) => (
    <>
      <span className="sm:hidden">{short}</span>
      <span className="hidden sm:inline">{long}</span>
    </>
  );

  return (
    <div className="space-y-4">
      <p role="status" className="sr-only">
        {invalid ? (preview ? invalidNote : t('studio.noGood')) : t('sandbox.compile.ok')} {updated}
      </p>
      <section className="space-y-2.5 rounded-2xl border border-slate-800/90 bg-[#111623] p-3 sm:px-4">
        <div className="flex items-center gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-3 gap-y-1">
            <h1 className="flex items-center gap-2 text-base font-bold text-slate-100">
              <Terminal className="h-4 w-4 text-emerald-400" aria-hidden="true" />
              {t('sandbox.title')}
            </h1>
            <Badge tone={lost ? 'warning' : 'good'}>
              {lost ? <WifiOff className="h-3 w-3" /> : <Radio className="h-3 w-3" />}
              {t(lost ? 'sandbox.liveDisconnected' : 'sandbox.liveConnected')}
            </Badge>
            <Badge tone={invalid ? 'bad' : 'good'}>
              {invalid ? <AlertCircle className="h-3 w-3" /> : <CheckCircle2 className="h-3 w-3" />}
              {t(invalid ? 'sandbox.compile.failed' : 'sandbox.compile.ok')}
            </Badge>
            <span className="text-xs tabular-nums text-slate-400">{updated}</span>
            <span title={folder} className="min-w-0 truncate text-xs text-slate-400">
              {ruleset && resolveLocalizedText(ruleset.name, gameLocale)}
              {ruleset && folder && ' • '}
              {folder && <span className="font-mono">{folder.split(/[\\/]/).filter(Boolean).at(-1)}</span>}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2 self-start">
            {ruleset && (
              // A link cannot be disabled, and the server exports nothing while the files have errors.
              <a
                {...(invalid ? { role: 'link', 'aria-disabled': true } : { href: sandboxExportMarkdownUrl(gameLocale), download: true })}
                aria-label={invalid ? `${t('sandbox.exportMarkdown')}: ${t('sandbox.exportBlocked')}` : t('sandbox.exportMarkdown')}
                title={t(invalid ? 'sandbox.exportBlocked' : 'sandbox.exportMarkdown')}
                className={`${buttonClass()} ${invalid ? 'cursor-not-allowed opacity-50' : ''}`}
              >
                <FileText className="h-3.5 w-3.5" aria-hidden="true" />
                <span className="hidden md:inline">{t('sandbox.exportMarkdown')}</span>
              </a>
            )}
            <button type="button" aria-label={t('common.refresh')} title={t('common.refresh')} onClick={() => void refresh()} className={buttonClass()}>
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden md:inline">{t('common.refresh')}</span>
            </button>
          </div>
        </div>
      <nav aria-label={t('sandbox.views')} className="flex gap-1.5 overflow-x-auto">
        {(
          [
            { view: undefined, icon: Eye, label: t('sandbox.view.review') },
            { view: 'files', icon: FileCode2, label: t('sandbox.view.files') },
            { view: 'provenance', icon: Layers, label: t('sandbox.tab.provenance') },
            { view: 'mcp', icon: Terminal, label: t('sandbox.tab.mcp') },
          ] as const
        ).map(({ view, icon: Icon, label }) => {
          const active = search.view === view;
          return (
            <button
              key={view ?? 'review'}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => update({ view, line: undefined }, { replace: false, resetScroll: false })}
              className={`inline-flex shrink-0 items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold ${
                active ? SELECTED_TAB : 'border-slate-800 bg-[#111623] text-slate-300 hover:border-slate-700'
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              {label}
            </button>
          );
        })}
      </nav>
      </section>
      {lost && <Notice tone="warning">{t('sandbox.lostNote')}</Notice>}

      {/* THE REVIEW, as in the editors */}
      {search.view === undefined &&
        (preview ? (
          <LoadedPreview
            input={{
              project: STUDIO_PROJECT,
              preview,
              search,
              base: comparison ? 'baseline' : null,
              comparison,
              comparisonError: null,
              gameLocale,
              go,
              local: true,
              openFile,
            }}
            studio={{
              memory,
              status: (
                <>
                  {lost && (
                    <span title={t('sandbox.lostNote')} className={`${RAIL_BUTTON} border-amber-500/50 bg-amber-950/40 text-amber-200`}>
                      <WifiOff className="h-3.5 w-3.5" aria-label={t('sandbox.liveDisconnected')} />
                      <span className="hidden sm:inline">{t('sandbox.liveDisconnected')}</span>
                    </span>
                  )}
                  {invalid && (
                    <button type="button" title={invalidNote ?? undefined} onClick={toFindings} className={`${RAIL_BUTTON} border-rose-500/50 bg-rose-950/50 text-rose-100 hover:bg-rose-900/60`}>
                      <AlertCircle className="h-3.5 w-3.5" aria-hidden="true" />
                      {railLabel(t('sandbox.stale'), t('sandbox.staleShort'))}
                    </button>
                  )}
                </>
              ),
              baseline: (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-800 bg-[#111623] p-3">
                  <p className="min-w-0 flex-1 basis-60 text-xs text-slate-300">
                    {t(state?.baselineChosen ? 'sandbox.baseline.chosen' : 'sandbox.baseline.start', { time: baselineAt ?? '—' })}
                    {invalid && ` ${t('sandbox.resetBlocked')}`}
                  </p>
                  <Button icon={Flag} disabled={invalid} onClick={() => void handleResetBaseline()}>
                    {t('sandbox.resetBaseline')}
                  </Button>
                </div>
              ),
              build: (
                <p className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
                  {t('sandbox.crafterNote')}
                  <Button
                    icon={Wrench}
                    onClick={() => {
                      chooseSelection({ kind: 'sandbox' });
                      setCraftTarget({ kind: 'sandbox' });
                      void navigate({ to: '/', search: {} });
                    }}
                  >
                    {t('sandbox.openCrafter')}
                  </Button>
                </p>
              ),
            }}
            loading={false}
            onRefresh={() => void refresh()}
            selection={selection}
            onSelection={setSelection}
            build={build}
            onBuild={setBuild}
          />
        ) : (
          state && (
            <Panel title={t('studio.noGood')} icon={AlertCircle}>
              <p className="text-xs text-slate-300">{t('sandbox.neverValid')}</p>
              <Diagnostics items={state.diagnostics} locale={gameLocale} onOpen={openFile} />
            </Panel>
          )
        ))}

      {search.view === 'files' && state && (
        <StudioFiles
          files={state.files}
          contents={state.rawFiles ?? {}}
          diagnostics={state.diagnostics}
          gameLocale={gameLocale}
          file={search.file}
          line={search.line}
          onOpen={openFile}
          onAll={toFindings}
        />
      )}

      {/* PROVENANCE INSPECTOR */}
      {search.view === 'provenance' && (
        <Panel title={t('sandbox.tab.provenance')} icon={Layers} description={t('sandbox.provenance.note')}>
          {invalid && (
            <div className="sticky top-[5.75rem] z-10 sm:top-[3.75rem] rounded-xl bg-[#111623]">
            <Notice tone="error">
              <p>{preview ? invalidNote : `${t('studio.noGood')}. ${t('sandbox.neverValid')}`}</p>
              <Button onClick={toFindings}>{t('studio.source.show')}</Button>
            </Notice>
            </div>
          )}
          {ruleset && (
          <>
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
              aria-label={t('sandbox.provenance.category')}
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
              aria-label={t('manage.col.status')}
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
                    <td className="px-3 py-2 font-mono text-slate-300">
                      {state?.files.includes(row.file) ? (
                        <button type="button" onClick={() => openFile(row.file)} className="text-left text-sky-300 underline decoration-dotted underline-offset-2 hover:text-sky-200">
                          {row.file}
                        </button>
                      ) : (
                        row.file
                      )}
                    </td>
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
          </>
          )}
        </Panel>
      )}

      {/* LLM & MCP SETUP */}
      {search.view === 'mcp' && (
        <Panel title={t('sandbox.tab.mcp')} icon={Terminal} description={t('sandbox.mcp.localBody')}>
          {httpMcpBlock}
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
          <CopyCodeBlock
            title={t('sandbox.mcp.cli')}
            code={cliCheatSheet}
            onCopied={() => showToast(t('common.copied'), 'success')}
          />
          {remoteMcpPanel}
        </Panel>
      )}

    </div>
  );
}
