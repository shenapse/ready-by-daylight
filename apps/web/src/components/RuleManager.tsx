import React, { useMemo, useState } from 'react';
import { getCatalog, resolveEntityName, resolveLocalizedText } from '@rbd/catalog';
import {
  type BalancingFileMap,
  type CompiledRuleset,
  describeCheck,
  RULE_CATEGORIES,
  type RestrictionCheck,
  type RuleCategory,
  type RuleStatus,
  type ValidationDiagnostic,
} from '@rbd/core';
import { AlertTriangle, Check, Loader2, Lock, X } from 'lucide-react';
import { useI18n } from '../i18n';
import { createSlugFilter } from '../lib/entitySearch';
import { resolveRuleEntity } from '../lib/ruleCategories';
import {
  comboStatus,
  previewRuleEdit,
  type RuleAction,
  ruleActions,
  type RuleEdit,
  type RuleEditPreview,
} from '../lib/ruleEditing';
import { PublicationReviewPanel } from './PublicationReview';
import { ComboSection, type EditRequest, perkName, PoolSection } from './RuleManagerSections';
import { SearchInput } from './SearchInput';

type StatusFilter = 'restricted' | 'all' | RuleStatus;
type Section = 'entities' | 'combos' | 'pool';
const SECTIONS: Section[] = ['entities', 'combos', 'pool'];

interface Pending extends EditRequest {
  preview: RuleEditPreview;
  /** The edited killer's matchup and, for entity edits, the entity to report on. */
  killerSlug: string;
  entity?: { category: RuleCategory; slug: string };
}

const OUTCOME_BADGE: Record<RestrictionCheck['outcome'], string> = {
  banned: 'border-rose-500/40 bg-rose-950/50 text-rose-300',
  exempt: 'border-emerald-500/40 bg-emerald-950/50 text-emerald-300',
  listed: 'border-sky-500/40 bg-sky-950/50 text-sky-300',
};

const STATUS_BADGE: Record<RuleStatus, string> = {
  banned: 'bg-rose-950/70 text-rose-300',
  out_of_pool: 'bg-slate-800 text-slate-300',
  allowed: 'bg-emerald-950/60 text-emerald-300',
};

export interface RuleManagerEditing {
  /** The workspace files the edits are previewed against. */
  files: BalancingFileMap | undefined;
  /** Why editing is unavailable right now, if it is. */
  blockedReason?: string;
  /** Whether an edit may create a file (the demo can only add killer files for catalog killers). */
  canCreateFile: (path: string) => boolean;
  onApply: (edit: RuleEdit, preview: RuleEditPreview) => Promise<boolean>;
}

export interface RuleManagerProps {
  ruleset: CompiledRuleset;
  diagnostics: readonly ValidationDiagnostic[];
  locale: string;
  /** Omit for a review-only view without any editing controls (the local Studio). */
  editing?: RuleManagerEditing;
}

/**
 * Every restriction that applies to each entity in one killer's matchup, with actions that change
 * the restriction itself: lifting a General or Tier ban records an exception on that ban. Without
 * `editing`, the same rules are shown for review only.
 */
export function RuleManager({
  ruleset,
  diagnostics,
  locale,
  editing,
}: RuleManagerProps): React.JSX.Element {
  const { t } = useI18n();
  const catalog = getCatalog();
  const killers = useMemo(
    () =>
      Object.values(ruleset.killers)
        .filter((killer) => killer.status !== 'out_of_pool')
        .map((killer) => {
          const entity = catalog.killers[killer.killerSlug];
          return { killer, name: entity ? resolveEntityName(entity, locale) : killer.killerSlug };
        })
        .sort((a, b) => a.name.localeCompare(b.name, locale)),
    [ruleset, catalog, locale],
  );
  const [killerSlug, setKillerSlug] = useState(killers[0]?.killer.killerSlug ?? '');
  const [category, setCategory] = useState<RuleCategory>('survivor_perks');
  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('restricted');
  const [section, setSection] = useState<Section>('entities');
  const [pending, setPending] = useState<Pending | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);

  const killer = ruleset.killers[killerSlug] ?? killers[0]?.killer;
  const killerName = (slug: string) => {
    const entity = catalog.killers[slug];
    return entity ? resolveEntityName(entity, locale) : slug;
  };
  const tierName = (slug: string) => {
    const tier = ruleset.tiers.find((candidate) => candidate.slug === slug);
    return tier?.name ? resolveLocalizedText(tier.name, locale) || slug : slug;
  };
  const entityName = (slug: string) => {
    const entity = resolveRuleEntity(category, slug);
    return entity ? resolveEntityName(entity, locale) : slug;
  };
  const statusLabel = (status: RuleStatus) => t(`review.status.${status}`);

  const rows = useMemo(() => {
    if (!killer) return [];
    const rules = killer.rules[category];
    const all: { slug: string; status: RuleStatus }[] = [
      ...rules.banned.map((slug) => ({ slug, status: 'banned' as const })),
      ...rules.outOfPool.map((slug) => ({ slug, status: 'out_of_pool' as const })),
      ...rules.allowed.map((slug) => ({ slug, status: 'allowed' as const })),
    ];
    const matches = createSlugFilter(
      query,
      ['perk', 'item', 'item_addon', 'power_addon', 'offering'],
      all.map(({ slug }) => slug),
      locale,
    );
    return all.filter(({ slug, status }) => {
      if (matches && !matches(slug)) return false;
      if (statusFilter === 'all') return true;
      if (statusFilter === 'restricted') {
        return status !== 'allowed' || (rules.provenance?.[slug]?.checks?.length ?? 0) > 0;
      }
      return status === statusFilter;
    });
  }, [killer, category, query, statusFilter, locale]);

  if (!killer) {
    return <p className="text-sm text-slate-400">{t('common.none')}</p>;
  }

  const actionLabel = (action: RuleAction) =>
    t(`manage.action.${action.kind}`, {
      killer: action.params.killer ? killerName(action.params.killer) : '',
      tier: action.params.tier ? tierName(action.params.tier) : '',
    });

  const checkText = (check: RestrictionCheck) => {
    const where = check.kind === 'hotfix' ? t('manage.hotfix') : describeCheck(check);
    const rarity = check.rarity ? ` [${check.rarity}]` : '';
    if (check.outcome !== 'exempt' || !check.exception) return `${where}${rarity}`;
    const { killer: exceptKiller, tier: exceptTier } = check.exception;
    const target = exceptKiller
      ? killerName(exceptKiller)
      : exceptTier
        ? t('review.target.tier', { tier: tierName(exceptTier) })
        : t('review.target.everyone');
    return `${where}${rarity} — ${t('manage.exceptionFor', { target })}`;
  };

  const requestPreview = (request: EditRequest, entity?: { category: RuleCategory; slug: string }) => {
    setPreviewError(null);
    if (!editing?.files) return;
    try {
      const preview = previewRuleEdit(
        editing.files,
        { ruleset, diagnostics },
        request.edit,
        entity && { killerSlug: killer.killerSlug, ...entity },
      );
      setPending({ ...request, preview, killerSlug: killer.killerSlug, ...(entity && { entity }) });
    } catch (error) {
      setPending(null);
      setPreviewError(error instanceof Error ? error.message : String(error));
    }
  };
  const startPreview = (action: RuleAction, slug: string) =>
    requestPreview({ label: actionLabel(action), subject: entityName(slug), edit: action.edit }, { category, slug });

  const apply = async () => {
    if (!pending || !editing) return;
    setApplying(true);
    try {
      if (await editing.onApply(pending.edit, pending.preview)) setPending(null);
    } finally {
      setApplying(false);
    }
  };

  const editable = Boolean(editing?.files) && !editing?.blockedReason;
  const preview = pending?.preview;
  const comboAfter =
    pending?.combo && preview?.result.ruleset
      ? comboStatus(preview.result.ruleset, pending.killerSlug, pending.combo.kind, pending.combo.key)
      : undefined;
  const previewErrors = preview?.newDiagnostics.filter((d) => d.severity === 'error') ?? [];
  const blockedFiles = preview?.newFiles.filter((path) => !editing?.canCreateFile(path)) ?? [];
  const blockedByNewFiles = blockedFiles.length > 0;

  return (
    <div className="space-y-4">
      <p className="text-xs leading-relaxed text-slate-400">{t(editing ? 'manage.intro' : 'manage.review.intro')}</p>
      {editing?.blockedReason && (
        <p className="flex items-center gap-2 rounded-xl border border-amber-500/40 bg-amber-950/25 px-3 py-2 text-xs text-amber-200">
          <Lock className="h-3.5 w-3.5" />
          {editing.blockedReason}
        </p>
      )}
      <div role="tablist" aria-label={t(editing ? 'sandbox.tab.manage' : 'sandbox.tab.rules')} className="flex flex-wrap gap-1.5">
        {SECTIONS.map((option) => (
          <button
            key={option}
            type="button"
            role="tab"
            aria-selected={section === option}
            onClick={() => {
              setSection(option);
              setPending(null);
            }}
            className={`rounded-xl border px-3 py-1.5 text-xs font-semibold ${
              section === option
                ? 'border-sky-500 bg-sky-950/40 text-sky-100'
                : 'border-slate-700 bg-slate-900/60 text-slate-300 hover:border-slate-500'
            }`}
          >
            {t(`manage.section.${option}`)}
          </button>
        ))}
      </div>
      {section !== 'pool' && (
        <div className={`grid gap-3 ${section === 'entities' ? 'md:grid-cols-4' : 'md:grid-cols-2'}`}>
          <label className="space-y-1 text-[11px] text-slate-400">
            <span>{t('manage.killer')}</span>
            <select
              value={killer.killerSlug}
              onChange={(e) => {
                setKillerSlug(e.target.value);
                setPending(null);
              }}
              className="w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100"
            >
              {killers.map(({ killer: option, name }) => (
                <option key={option.killerSlug} value={option.killerSlug}>
                  {name}
                  {option.tierSlug ? ` (${tierName(option.tierSlug)})` : ''}
                  {option.status === 'banned' ? ` — ${statusLabel('banned')}` : ''}
                </option>
              ))}
            </select>
          </label>
          {section === 'entities' && (
            <>
              <label className="space-y-1 text-[11px] text-slate-400">
                <span>{t('manage.category')}</span>
                <select
                  value={category}
                  onChange={(e) => {
                    setCategory(e.target.value as RuleCategory);
                    setPending(null);
                  }}
                  className="w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100"
                >
                  {RULE_CATEGORIES.map((option) => (
                    <option key={option} value={option}>
                      {t(`explorer.category.${option}`)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="space-y-1 text-[11px] text-slate-400">
                <span>{t('manage.show')}</span>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
                  className="w-full rounded-xl border border-slate-700 bg-[#0b0f19] px-3 py-2 text-xs text-slate-100"
                >
                  <option value="restricted">{t('manage.filter.restricted')}</option>
                  <option value="all">{t('common.all')}</option>
                  <option value="banned">{statusLabel('banned')}</option>
                  <option value="allowed">{statusLabel('allowed')}</option>
                  <option value="out_of_pool">{statusLabel('out_of_pool')}</option>
                </select>
              </label>
              <div className="self-end">
                <SearchInput value={query} onChange={setQuery} />
              </div>
            </>
          )}
        </div>
      )}

      {previewError && (
        <p role="alert" className="rounded-xl border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-200">
          {previewError}
        </p>
      )}

      {pending && preview && (
        <section
          aria-label={t('manage.preview.title', { action: pending.label })}
          className="space-y-3 rounded-2xl border border-sky-500/40 bg-sky-950/15 p-4"
        >
          <div className="flex items-start justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-100">
                {t('manage.preview.title', { action: pending.label })} — {pending.subject}
              </h3>
              <p className="mt-0.5 font-mono text-[11px] text-slate-400">
                {t('manage.preview.files', { files: preview.changedFiles.join(', ') || '—' })}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setPending(null)}
              aria-label={t('common.cancel')}
              className="rounded-lg p-1 text-slate-400 hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {pending.combo && comboAfter && (
            <p className={`text-xs ${comboAfter.banned ? 'text-rose-200' : 'text-emerald-300'}`}>
              {comboAfter.banned
                ? t('manage.preview.comboBanned', {
                    combo: pending.combo.perks.map((perk) => perkName(perk, locale)).join(' + '),
                    killer: killerName(pending.killerSlug),
                    files: comboAfter.files.join(t('common.listSeparator')),
                  })
                : t('manage.preview.comboLifted', {
                    combo: pending.combo.perks.map((perk) => perkName(perk, locale)).join(' + '),
                    killer: killerName(pending.killerSlug),
                  })}
            </p>
          )}

          {preview.after && pending.entity && (
            <div className="space-y-1 text-xs text-slate-200">
              <p>
                {t('manage.preview.after', {
                  entity: pending.subject,
                  status: statusLabel(preview.after.status),
                  killer: killerName(pending.killerSlug),
                })}
              </p>
              {preview.remainingBans.length > 0 ? (
                <>
                  <p className="font-semibold text-rose-200">{t('manage.preview.remaining')}</p>
                  <ul className="space-y-0.5 font-mono text-[11px] text-rose-200/90">
                    {preview.remainingBans.map((check, index) => (
                      <li key={index}>{checkText(check)}</li>
                    ))}
                  </ul>
                </>
              ) : (
                <p className="text-emerald-300">{t('manage.preview.noneRemaining')}</p>
              )}
            </div>
          )}

          {preview.newDiagnostics.length > 0 && (
            <ul className="space-y-1 text-xs">
              {preview.newDiagnostics.map((d, index) => (
                <li
                  key={index}
                  className={`flex gap-1.5 rounded-lg border px-3 py-1.5 ${
                    d.severity === 'error'
                      ? 'border-rose-500/40 bg-rose-950/30 text-rose-200'
                      : 'border-amber-500/40 bg-amber-950/25 text-amber-200'
                  }`}
                >
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>
                    <span className="font-mono">{d.file}: </span>
                    {d.message}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {blockedByNewFiles && (
            <p className="text-xs text-amber-200">{t('manage.demoNewFile', { file: blockedFiles.join(', ') })}</p>
          )}

          {preview.review && (
            <PublicationReviewPanel
              review={preview.review}
              locale={locale}
              title={t('manage.preview.consequences')}
              description={t('manage.preview.comparison')}
            />
          )}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setPending(null)}
              className="rounded-xl border border-slate-700 bg-slate-800/80 px-4 py-2 text-xs font-medium text-slate-200 hover:border-slate-500"
            >
              {t('common.cancel')}
            </button>
            <button
              type="button"
              disabled={applying || previewErrors.length > 0 || blockedByNewFiles || !editable}
              onClick={() => void apply()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              {applying ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
              {t('manage.apply')}
            </button>
          </div>
        </section>
      )}

      {section === 'combos' && (
        <ComboSection
          ruleset={ruleset}
          killer={killer}
          locale={locale}
          editable={editable}
          killerName={killerName}
          tierName={tierName}
          onRequest={editing && ((request) => requestPreview(request))}
        />
      )}
      {section === 'pool' && (
        <PoolSection
          ruleset={ruleset}
          locale={locale}
          editable={editable}
          onRequest={editing && ((request) => requestPreview(request))}
        />
      )}

      {section === 'entities' && (
        <>
          <div className="overflow-x-auto rounded-xl border border-slate-800">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-800 bg-[#0b0f19] text-[11px] uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="px-3 py-2.5">{t('manage.col.entity')}</th>
                  <th className="px-3 py-2.5">{t('manage.col.status')}</th>
                  <th className="px-3 py-2.5">{t('manage.col.restrictions')}</th>
                  {editing && <th className="px-3 py-2.5">{t('manage.col.actions')}</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {rows.map(({ slug, status }) => {
                  const provenance = killer.rules[category].provenance?.[slug];
                  const checks = provenance?.checks ?? [];
                  const actions = editing ? ruleActions(ruleset, killer, category, slug) : [];
                  const byCheck = (check: RestrictionCheck) => actions.filter((action) => action.check === check);
                  const general = actions.filter((action) => !action.check);
                  const actionButton = (action: RuleAction, index: number) => (
                    <button
                      key={`${action.kind}-${index}`}
                      type="button"
                      disabled={!editable}
                      onClick={() => startPreview(action, slug)}
                      className="rounded-lg border border-slate-700 bg-slate-800/70 px-2 py-0.5 text-[11px] text-slate-100 hover:border-sky-500 disabled:opacity-40"
                    >
                      {actionLabel(action)}
                    </button>
                  );
                  return (
                    <tr key={slug} className="align-top hover:bg-slate-900/50">
                      <td className="px-3 py-2">
                        <div className="font-semibold text-slate-100">{entityName(slug)}</div>
                        <div className="font-mono text-[10px] text-slate-500">{slug}</div>
                      </td>
                      <td className="px-3 py-2">
                        <span className={`rounded px-2 py-0.5 font-mono text-[10px] font-bold uppercase ${STATUS_BADGE[status]}`}>
                          {statusLabel(status)}
                        </span>
                      </td>
                      <td className="px-3 py-2">
                        {status === 'out_of_pool' ? (
                          <span className="text-slate-400">{provenance?.reason ?? t('review.cause.out_of_pool')}</span>
                        ) : checks.length === 0 ? (
                          <span className="text-slate-500">{t('manage.noRestrictions')}</span>
                        ) : (
                          <ul className="space-y-1">
                            {checks.map((check, index) => (
                              <li key={index} className="flex flex-wrap items-center gap-1.5">
                                <span className={`rounded border px-1.5 py-0.5 font-mono text-[10px] ${OUTCOME_BADGE[check.outcome]}`}>
                                  {t(`manage.outcome.${check.outcome}`)}
                                </span>
                                <span className="font-mono text-[11px] text-slate-300">{checkText(check)}</span>
                                {check.reason && check.kind !== 'pool' && (
                                  <span className="text-[11px] text-slate-500">— {check.reason}</span>
                                )}
                                {check.kind === 'hotfix' && (
                                  <span className="text-[11px] text-fuchsia-300">{t('manage.hotfixFixed')}</span>
                                )}
                                {byCheck(check).map(actionButton)}
                              </li>
                            ))}
                          </ul>
                        )}
                      </td>
                      {editing && (
                        <td className="px-3 py-2">
                          <div className="flex flex-wrap gap-1">{general.map(actionButton)}</div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {rows.length === 0 && (
            <p role="status" className="py-4 text-center text-sm text-slate-400">
              {query.trim() ? t('common.noMatches', { query: query.trim() }) : t('common.none')}
            </p>
          )}
        </>
      )}
    </div>
  );
}
