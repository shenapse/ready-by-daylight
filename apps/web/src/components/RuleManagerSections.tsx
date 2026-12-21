import React, { useMemo, useState } from 'react';
import { type GameCatalog, getCatalog, resolveEntityName } from '@rbd/catalog';
import { type CompiledKiller, type CompiledRuleset, type MutationScope, POOL_CATEGORIES, type PoolCategory } from '@rbd/core';
import { X } from 'lucide-react';
import { useI18n } from '../i18n';
import { createSlugFilter } from '../lib/entitySearch';
import {
  checkComboBan,
  type ComboAction,
  type ComboEntry,
  comboEntries,
  COMBO_KINDS,
  type ComboKind,
  MAX_BUILD_PERKS,
  poolCutoffEdit,
  poolListEdit,
  type RuleEdit,
} from '../lib/ruleEditing';
import { SearchInput } from './SearchInput';

/** What the Rule Manager needs to preview an edit made in one of its sections. */
export interface EditRequest {
  label: string;
  subject: string;
  edit: RuleEdit;
  /** For combination edits: the combination to report on in the edited killer's matchup. */
  combo?: { kind: ComboKind; key: string; perks: string[] };
}

const BUTTON =
  'rounded-lg border border-slate-700 bg-slate-800/70 px-2 py-0.5 text-[11px] text-slate-100 hover:border-sky-500 disabled:opacity-40';

export function perkName(slug: string, locale: string): string {
  const perk = getCatalog().perks[slug];
  return perk ? resolveEntityName(perk, locale) : slug;
}

/** Combination bans that concern one killer's matchup, with actions on the ban they come from. */
export function ComboSection({
  ruleset,
  killer,
  locale,
  editable,
  killerName,
  tierName,
  onRequest,
}: {
  ruleset: CompiledRuleset;
  killer: CompiledKiller;
  locale: string;
  editable: boolean;
  killerName: (slug: string) => string;
  tierName: (slug: string) => string;
  /** Omit for a review-only view. */
  onRequest?: (request: EditRequest) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const entries = useMemo(() => comboEntries(ruleset, killer), [ruleset, killer]);
  const separator = t('common.listSeparator');
  const comboName = (perks: string[]) => perks.map((perk) => perkName(perk, locale)).join(' + ');
  const target = ({ killer: exceptKiller, tier }: { killer?: string; tier?: string }) =>
    exceptKiller ? killerName(exceptKiller) : tier ? t('review.target.tier', { tier: tierName(tier) }) : t('review.target.everyone');
  const label = (action: ComboAction) =>
    t(`manage.comboAction.${action.kind}`, {
      killer: action.params.killer ? killerName(action.params.killer) : '',
      tier: action.params.tier ? tierName(action.params.tier) : '',
    });

  return (
    <div className="space-y-3">
      <p className="text-xs leading-relaxed text-slate-400">{t(onRequest ? 'manage.combos.intro' : 'manage.review.combosIntro')}</p>
      {onRequest && (
        <ComboBanForm
          ruleset={ruleset}
          killer={killer}
          locale={locale}
          editable={editable}
          killerName={killerName}
          tierName={tierName}
          onRequest={onRequest}
        />
      )}
      {entries.length === 0 ? (
        <p role="status" className="py-4 text-center text-sm text-slate-400">
          {t('manage.combos.none')}
        </p>
      ) : (
        <ul className="space-y-1.5">
          {entries.map((entry: ComboEntry, index) => (
            <li
              key={`${entry.kind}|${entry.file}|${entry.key}|${index}`}
              className="flex flex-wrap items-start justify-between gap-2 rounded-xl border border-slate-800 bg-[#0b0f19] px-3 py-2 text-xs"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-semibold text-slate-100">{comboName(entry.perks)}</span>
                  <span className="text-[11px] text-slate-400">{t(`review.comboKind.${entry.kind}`)}</span>
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                      entry.exemptBy ? 'bg-emerald-950/60 text-emerald-300' : 'bg-rose-950/70 text-rose-300'
                    }`}
                  >
                    {entry.exemptBy ? t('manage.combo.lifted') : t('manage.combo.inForce')}
                  </span>
                </div>
                <div className="font-mono text-[11px] text-slate-400">{entry.file}</div>
                {entry.exceptions.length > 0 && (
                  <div className="text-[11px] text-slate-400">
                    {t('manage.combo.exceptions', { targets: entry.exceptions.map(target).join(separator) })}
                  </div>
                )}
              </div>
              {onRequest && (
                <div className="flex flex-wrap gap-1">
                  {entry.actions.map((action, actionIndex) => (
                    <button
                      key={`${action.kind}-${actionIndex}`}
                      type="button"
                      disabled={!editable}
                      onClick={() =>
                        onRequest({
                          label: label(action),
                          subject: comboName(entry.perks),
                          edit: action.edit,
                          combo: { kind: entry.kind, key: entry.key, perks: entry.perks },
                        })
                      }
                      className={BUTTON}
                    >
                      {label(action)}
                    </button>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

const MAX_SUGGESTIONS = 12;

/** A new combination ban in any scope: General, any declared tier, or the selected killer's file. */
function ComboBanForm({
  ruleset,
  killer,
  locale,
  editable,
  killerName,
  tierName,
  onRequest,
}: {
  ruleset: CompiledRuleset;
  killer: CompiledKiller;
  locale: string;
  editable: boolean;
  killerName: (slug: string) => string;
  tierName: (slug: string) => string;
  onRequest: (request: EditRequest) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const catalog = getCatalog();
  const [scopeKey, setScopeKey] = useState('general');
  const [kind, setKind] = useState<ComboKind>('survivor');
  const [perks, setPerks] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const scope: MutationScope =
    scopeKey === 'general'
      ? { kind: 'general' }
      : scopeKey === 'killer'
        ? { kind: 'killer', killerSlug: killer.killerSlug }
        : { kind: 'tier', tierSlug: scopeKey.slice('tier:'.length) };
  const role = kind === 'killer' ? 'killer' : 'survivor';
  const candidates = useMemo(
    () => Object.values(catalog.perks).filter((perk) => perk.role === role),
    [catalog, role],
  );
  const outOfPool = new Set(ruleset.pool.outOfPool.perks);
  const suggestions = useMemo(() => {
    const matches = createSlugFilter(query, 'perk', candidates.map((perk) => perk.slug), locale);
    if (!matches) return [];
    return candidates.filter((perk) => matches(perk.slug) && !perks.includes(perk.slug)).slice(0, MAX_SUGGESTIONS);
  }, [query, candidates, perks, locale]);
  const check = checkComboBan(ruleset, killer, scope, kind, perks, catalog);
  const comboName = perks.map((perk) => perkName(perk, locale)).join(' + ');

  return (
    <section className="space-y-3 rounded-xl border border-slate-800 bg-[#0b0f19] p-3">
      <h3 className="text-xs font-bold text-slate-200">{t('manage.comboForm.title')}</h3>
      <div className="grid gap-3 md:grid-cols-2">
        <label className="space-y-1 text-[11px] text-slate-400">
          <span>{t('manage.comboForm.scope')}</span>
          <select
            value={scopeKey}
            onChange={(e) => setScopeKey(e.target.value)}
            className="block w-full rounded-xl border border-slate-700 bg-[#111623] px-3 py-1.5 text-xs text-slate-100"
          >
            <option value="general">{t('manage.comboForm.scopeGeneral')}</option>
            {ruleset.tiers.map((tier) => (
              <option key={tier.slug} value={`tier:${tier.slug}`}>
                {t('manage.comboForm.scopeTier', { tier: tierName(tier.slug) })}
              </option>
            ))}
            <option value="killer">{t('manage.comboForm.scopeKiller', { killer: killerName(killer.killerSlug) })}</option>
          </select>
        </label>
        <label className="space-y-1 text-[11px] text-slate-400">
          <span>{t('manage.comboForm.kind')}</span>
          <select
            value={kind}
            onChange={(e) => {
              const next = e.target.value as ComboKind;
              // Survivor and killer perks never mix: switching sides starts over.
              if ((next === 'killer') !== (kind === 'killer')) setPerks([]);
              setKind(next);
            }}
            className="block w-full rounded-xl border border-slate-700 bg-[#111623] px-3 py-1.5 text-xs text-slate-100"
          >
            {COMBO_KINDS.map((option) => (
              <option key={option} value={option}>
                {t(`review.comboKind.${option}`)}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="space-y-1">
        <span className="text-[11px] text-slate-400">{t('manage.comboForm.selected')}</span>
        {perks.length === 0 ? (
          <p className="text-[11px] text-slate-500">{t('manage.comboForm.noneSelected')}</p>
        ) : (
          <ul className="flex flex-wrap gap-1.5">
            {perks.map((perk) => (
              <li key={perk} className="flex items-center gap-1 rounded-lg border border-sky-500/40 bg-sky-950/30 px-2 py-0.5 text-[11px] text-sky-100">
                {perkName(perk, locale)}
                <button
                  type="button"
                  aria-label={t('manage.comboForm.remove', { perk: perkName(perk, locale) })}
                  onClick={() => setPerks(perks.filter((entry) => entry !== perk))}
                  className="rounded p-0.5 text-sky-300 hover:text-white"
                >
                  <X className="h-3 w-3" />
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="space-y-1">
        <SearchInput value={query} onChange={setQuery} placeholder={t('manage.comboForm.search')} />
        {suggestions.length > 0 && (
          <ul className="flex flex-wrap gap-1.5">
            {suggestions.map((perk) => (
              <li key={perk.slug}>
                <button
                  type="button"
                  onClick={() => {
                    setPerks([...perks, perk.slug]);
                    setQuery('');
                  }}
                  className={BUTTON}
                >
                  {resolveEntityName(perk, locale)}
                  {outOfPool.has(perk.slug) && <span className="ml-1 text-slate-400">({t('manage.comboForm.outOfPool')})</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {perks.length > 0 && check.problems.length > 0 && (
        <ul className="space-y-0.5 text-[11px] text-amber-200">
          {check.problems.map((problem) => (
            <li key={problem}>{t(`manage.comboForm.problem.${problem}`, { max: MAX_BUILD_PERKS })}</li>
          ))}
        </ul>
      )}
      {check.problems.length === 0 && check.alreadyBannedBy.length > 0 && (
        <p className="text-[11px] text-slate-400">
          {t('manage.comboForm.alreadyBanned', {
            killer: killerName(killer.killerSlug),
            files: check.alreadyBannedBy.join(t('common.listSeparator')),
          })}
        </p>
      )}
      <div className="flex justify-end">
        <button
          type="button"
          disabled={!editable || check.problems.length > 0}
          onClick={() =>
            onRequest({
              label: t('manage.comboForm.title'),
              subject: comboName,
              edit: check.edit,
              combo: { kind, key: check.key, perks: [...new Set(perks)] },
            })
          }
          className={BUTTON}
        >
          {t('manage.comboForm.preview')}
        </button>
      </div>
    </section>
  );
}

type Named = { slug: string; names: Record<string, string> };

function poolRecords(catalog: GameCatalog, category: PoolCategory): Record<string, Named> {
  switch (category) {
    case 'killers':
      return catalog.killers;
    case 'perks':
      return catalog.perks;
    case 'items':
      return catalog.items;
    case 'addons':
      return { ...catalog.itemAddons, ...catalog.powerAddons };
    case 'offerings':
      return catalog.offerings;
    case 'maps':
      return catalog.maps;
  }
}

/** The locked catalog version, the pool cutoffs, and the pool's explicit inclusions and removals. */
export function PoolSection({
  ruleset,
  locale,
  editable,
  onRequest,
}: {
  ruleset: CompiledRuleset;
  locale: string;
  editable: boolean;
  /** Omit for a review-only view. */
  onRequest?: (request: EditRequest) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const catalog = getCatalog();
  const versions = catalog.versions && catalog.versions.length > 0 ? catalog.versions : [catalog.version];
  const [version, setVersion] = useState(versions[versions.length - 1]!);
  const [category, setCategory] = useState<PoolCategory>('perks');
  const [slug, setSlug] = useState('');
  const records = poolRecords(catalog, category);
  const name = (entry: string) => {
    const record = records[entry];
    return record ? resolveEntityName(record, locale) : entry;
  };
  const chapterName = (chapter: string) => {
    const record = catalog.chapters[chapter];
    return record ? resolveEntityName(record, locale) : chapter;
  };
  const { pool } = ruleset;
  const included = pool.included[category] ?? [];
  const disabled = pool.disabled[category] ?? [];
  const outOfPool = new Set(pool.outOfPool[category] ?? []);
  const trimmed = slug.trim();
  const known = trimmed !== '' && records[trimmed] !== undefined;
  const listId = `pool-candidates-${category}`;
  const request = (list: 'include' | 'disable', action: 'add' | 'remove', entry: string, label: string) =>
    onRequest?.({ label, subject: name(entry), edit: poolListEdit(ruleset, list, category, entry, action) });

  const lockedLatest = ruleset.catalogVersion === versions[versions.length - 1];

  return (
    <div className="space-y-4">
      <p className="text-xs leading-relaxed text-slate-400">{t(onRequest ? 'manage.pool.intro' : 'manage.review.poolIntro')}</p>

      <section className="space-y-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3">
        <h3 className="text-xs font-bold text-slate-200">{t('manage.pool.catalogTitle')}</h3>
        <p className="text-xs text-slate-300">{t('manage.pool.locked', { version: ruleset.catalogVersion })}</p>
        {pool.selectedFromCatalog !== ruleset.catalogVersion && (
          <p className="text-xs text-amber-200">{t('manage.pool.selectedFrom', { version: pool.selectedFromCatalog })}</p>
        )}
        {onRequest && (
          <div className="flex flex-wrap items-end gap-2">
            <label className="space-y-1 text-[11px] text-slate-400">
              <span>{t('manage.pool.version')}</span>
              <select
                value={version}
                onChange={(e) => setVersion(e.target.value)}
                className="block rounded-xl border border-slate-700 bg-[#111623] px-3 py-1.5 text-xs text-slate-100"
              >
                {versions.map((option) => (
                  <option key={option} value={option}>
                    {option}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              disabled={!editable || version === ruleset.catalogVersion}
              onClick={() =>
                onRequest({
                  label: t('manage.pool.lockTo', { version }),
                  subject: 'manifest.yaml',
                  edit: { type: 'catalog_version', input: { version } },
                })
              }
              className={BUTTON}
            >
              {t('manage.pool.lockTo', { version })}
            </button>
          </div>
        )}
        {(onRequest || lockedLatest) && (
          <p className="text-[11px] text-slate-400">{lockedLatest ? t('manage.pool.upToDate') : t('manage.pool.lockNote')}</p>
        )}
      </section>

      <section className="space-y-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3 text-xs text-slate-300">
        <h3 className="text-xs font-bold text-slate-200">{t('manage.pool.cutoffTitle')}</h3>
        {pool.untilChapter && <p>{t('manage.pool.untilChapter', { chapter: chapterName(pool.untilChapter) })}</p>}
        {pool.untilDate && <p>{t('manage.pool.untilDate', { date: pool.untilDate })}</p>}
        {!pool.untilChapter && !pool.untilDate && <p>{t('manage.pool.noCutoff')}</p>}
        {pool.excludeChapters.length > 0 && (
          <p>{t('manage.pool.excludeChapters', { chapters: pool.excludeChapters.map(chapterName).join(t('common.listSeparator')) })}</p>
        )}
        {onRequest && (
          <CutoffForm
            key={`${pool.untilChapter ?? ''}|${pool.untilDate ?? ''}`}
            ruleset={ruleset}
            locale={locale}
            editable={editable}
            onRequest={onRequest}
          />
        )}
      </section>

      <section className="space-y-3 rounded-xl border border-slate-800 bg-[#0b0f19] p-3">
        <h3 className="text-xs font-bold text-slate-200">{t('manage.pool.listsTitle')}</h3>
        <div className="flex flex-wrap items-end gap-2">
          <label className="space-y-1 text-[11px] text-slate-400">
            <span>{t('manage.pool.category')}</span>
            <select
              value={category}
              onChange={(e) => {
                setCategory(e.target.value as PoolCategory);
                setSlug('');
              }}
              className="block rounded-xl border border-slate-700 bg-[#111623] px-3 py-1.5 text-xs text-slate-100"
            >
              {POOL_CATEGORIES.map((option) => (
                <option key={option} value={option}>
                  {t(`manage.poolCategory.${option}`)}
                </option>
              ))}
            </select>
          </label>
          {onRequest && (
            <>
              <label className="min-w-48 flex-1 space-y-1 text-[11px] text-slate-400">
                <span>{t('manage.pool.entity')}</span>
                <input
                  value={slug}
                  list={listId}
                  onChange={(e) => setSlug(e.target.value)}
                  placeholder="slug"
                  className="block w-full rounded-xl border border-slate-700 bg-[#111623] px-3 py-1.5 font-mono text-xs text-slate-100"
                />
                <datalist id={listId}>
                  {Object.values(records).map((record) => (
                    <option key={record.slug} value={record.slug}>
                      {resolveEntityName(record, locale)}
                      {outOfPool.has(record.slug) ? ` (${t('review.status.out_of_pool')})` : ''}
                    </option>
                  ))}
                </datalist>
              </label>
              <button
                type="button"
                disabled={!editable || !known || included.includes(trimmed) || !outOfPool.has(trimmed) || disabled.includes(trimmed)}
                onClick={() => request('include', 'add', trimmed, t('manage.pool.include'))}
                className={BUTTON}
              >
                {t('manage.pool.include')}
              </button>
              <button
                type="button"
                disabled={!editable || !known || disabled.includes(trimmed)}
                onClick={() => request('disable', 'add', trimmed, t('manage.pool.disable'))}
                className={BUTTON}
              >
                {t('manage.pool.disable')}
              </button>
            </>
          )}
        </div>
        {trimmed !== '' && !known && (
          <p className="text-[11px] text-amber-200">{t('manage.pool.unknown', { slug: trimmed })}</p>
        )}

        {(
          [
            ['include', included, t('manage.pool.included', { count: included.length }), t('manage.pool.withdrawInclusion')],
            ['disable', disabled, t('manage.pool.disabled', { count: disabled.length }), t('manage.pool.restore')],
          ] as const
        ).map(([list, entries, title, action]) => (
          <div key={list} className="space-y-1">
            <h4 className="text-[11px] font-bold text-slate-300">{title}</h4>
            {entries.length === 0 ? (
              <p className="text-[11px] text-slate-500">{t('common.none')}</p>
            ) : (
              <ul className="flex flex-wrap gap-1.5">
                {entries.map((entry) => (
                  <li key={entry} className="flex items-center gap-1.5 rounded-lg border border-slate-800 px-2 py-1 text-[11px] text-slate-200">
                    <span>{name(entry)}</span>
                    <span className="font-mono text-[10px] text-slate-500">{entry}</span>
                    {onRequest && (
                      <button
                        type="button"
                        disabled={!editable}
                        onClick={() => request(list, 'remove', entry, action)}
                        className={BUTTON}
                      >
                        {action}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </section>
    </div>
  );
}

/** Sets, changes or clears the pool's chapter and date cutoffs. */
function CutoffForm({
  ruleset,
  locale,
  editable,
  onRequest,
}: {
  ruleset: CompiledRuleset;
  locale: string;
  editable: boolean;
  onRequest: (request: EditRequest) => void;
}): React.JSX.Element {
  const { t } = useI18n();
  const catalog = getCatalog();
  const chapters = useMemo(() => Object.values(catalog.chapters).sort((a, b) => a.order - b.order), [catalog]);
  const [chapter, setChapter] = useState(ruleset.pool.untilChapter ?? '');
  const [date, setDate] = useState(ruleset.pool.untilDate ?? '');
  const wanted = { untilChapter: chapter || null, untilDate: date || null };
  const { edit, problems } = poolCutoffEdit(ruleset, wanted, catalog);

  return (
    <div className="space-y-2 border-t border-slate-800 pt-2">
      <div className="flex flex-wrap items-end gap-2">
        <label className="space-y-1 text-[11px] text-slate-400">
          <span>{t('manage.cutoff.chapter')}</span>
          <select
            value={chapter}
            onChange={(e) => setChapter(e.target.value)}
            className="block max-w-72 rounded-xl border border-slate-700 bg-[#111623] px-3 py-1.5 text-xs text-slate-100"
          >
            <option value="">{t('manage.cutoff.noChapter')}</option>
            {chapters.map((entry) => (
              <option key={entry.slug} value={entry.slug}>
                {resolveEntityName(entry, locale)} ({entry.releaseDate})
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-[11px] text-slate-400">
          <span>{t('manage.cutoff.date')}</span>
          <input
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className="block rounded-xl border border-slate-700 bg-[#111623] px-3 py-1.5 text-xs text-slate-100"
          />
        </label>
        <button type="button" disabled={!date} onClick={() => setDate('')} className={BUTTON}>
          {t('manage.cutoff.clearDate')}
        </button>
        <button
          type="button"
          disabled={!editable || !edit}
          onClick={() => edit && onRequest({ label: t('manage.cutoff.label'), subject: 'pool.yaml', edit })}
          className={BUTTON}
        >
          {t('manage.cutoff.preview')}
        </button>
      </div>
      {problems.map((problem) => (
        <p key={problem} className="text-[11px] text-amber-200">
          {t(`manage.cutoff.problem.${problem}`)}
        </p>
      ))}
      {wanted.untilChapter && wanted.untilDate && <p className="text-[11px] text-sky-200">{t('manage.cutoff.both')}</p>}
      <p className="text-[11px] text-slate-400">{t('manage.cutoff.keeps')}</p>
    </div>
  );
}
