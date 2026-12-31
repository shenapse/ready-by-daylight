import React, { useMemo, useState } from 'react';
import { getCatalog, type LocalizedText, resolveEntityName, resolveLocalizedText } from '@rbd/catalog';
import {
  groupChangeLabel,
  type ListChange,
  type PoolCategory,
  type RequirementChange,
  type RuleCategory,
  type RuledCategory,
  type RulesetDiff,
  type ScopeDiff,
  type StatusChange,
} from '@rbd/core';
import { ArrowRight, CheckCircle2, CircleOff, MinusCircle, PlusCircle, RefreshCw } from 'lucide-react';
import { useI18n } from '../i18n';
import { searchDiff } from '../lib/diffSearch';
import { sortByKiller, sortKillerSlugs } from '../lib/entityOrder';
import { groupKillerDiffs } from '../lib/killerDiffGroups';
import { pooledRuleCategory } from '../lib/ruleCategories';
import { AfcLabel } from './AfcLabel';
import { EntityTag, EntityTags, KillerTags } from './EntityTag';
import { MoreList } from './MoreList';
import { SearchInput } from './SearchInput';

/** Entries that stay in view of a long list. */
const ENTRIES = 24;

export interface RulesetDiffViewProps {
  diff: RulesetDiff | null | undefined;
  locale: string;
  /** Killers that cannot be played on either side, marked as such. */
  unavailable?: readonly string[];
}

function resolveSlugLabel(slug: string, locale: string): string {
  const catalog = getCatalog();
  const entity =
    catalog.killers[slug] ??
    catalog.perks[slug] ??
    catalog.items[slug] ??
    catalog.itemAddons[slug] ??
    catalog.powerAddons[slug] ??
    catalog.offerings[slug] ??
    catalog.maps[slug] ??
    catalog.chapters[slug];
  return entity ? resolveEntityName(entity, locale) : slug;
}

function StatusChangeBadges({
  label,
  category,
  change,
  locale,
}: {
  label: string;
  category: RuledCategory;
  change: StatusChange;
  locale: string;
}): React.JSX.Element {
  const { t } = useI18n();
  const entries = [
    ...change.nowAllowed.map((slug) => ({ slug, status: 'allowed' as const, icon: PlusCircle })),
    ...change.nowBanned.map((slug) => ({ slug, status: 'banned' as const, icon: MinusCircle })),
    ...change.nowOutOfPool.map((slug) => ({ slug, status: 'out_of_pool' as const, icon: CircleOff })),
  ];
  return (
    <div className="rounded-lg border border-slate-800/80 bg-[#0c101a] p-2.5 text-xs">
      <div className="mb-1.5 font-semibold text-slate-300">{label}</div>
      <MoreList items={entries} limit={ENTRIES} keyOf={({ slug, status }) => `${status}-${slug}`} label={label}>
        {({ slug, status, icon }) => <EntityTag category={category} slug={slug} locale={locale} tone={status} icon={icon} mark={t(`review.status.${status}`)} />}
      </MoreList>
    </div>
  );
}

function ScopeDiffSection({
  scope,
  locale,
}: {
  scope: ScopeDiff;
  locale: string;
}): React.JSX.Element {
  const { t } = useI18n();
  const limitLabel = (key: string) => {
    if (key === 'killer.max_perks') return t('review.limit.killer_max_perks');
    if (key === 'killer.max_power_addons') return t('review.limit.killer_max_power_addons');
    const [kind, name] = key.split('.');
    if (kind === 'item_type_caps' && name) return t('review.limit.item_type_cap', { name: t(`explorer.itemType.${name}`) });
    if (kind === 'perk_repetition_overrides' && name) {
      return t('review.limit.perk_repetition', { name: resolveSlugLabel(name, locale) });
    }
    if (
      kind === 'max_perk_repetition' ||
      kind === 'max_survivors' ||
      kind === 'max_perks_per_survivor' ||
      kind === 'max_total_perks'
    ) {
      return t(`review.limit.${kind}`);
    }
    return key;
  };
  const ruleEntries = Object.entries(scope.rules) as [RuleCategory, StatusChange][];
  const reqEntries = Object.entries(scope.requirements ?? {}) as [RuleCategory, RequirementChange][];
  const flattenReqChanges = (change: RequirementChange) => [
    ...change.added.map(({ slugs, count }) => ({ slugs, before: null as number | null, after: count as number | null })),
    ...change.removed.map(({ slugs, count }) => ({ slugs, before: count as number | null, after: null as number | null })),
    ...change.changed.map(({ slugs, before, after }) => ({ slugs, before: before as number | null, after: after as number | null })),
  ];
  return (
    <div className="space-y-2">
      {ruleEntries.map(([cat, change]) => (
        <StatusChangeBadges
          key={cat}
          label={t(`explorer.category.${cat}`)}
          category={cat}
          change={change}
          locale={locale}
        />
      ))}

      {reqEntries.length > 0 && (
        <div className="rounded-lg border border-slate-800/80 bg-[#0c101a] p-2.5 text-xs">
          <div className="mb-1.5 font-semibold text-slate-300">{t('diff.requirements')}</div>
          <ul className="space-y-1 text-slate-300">
            {reqEntries.flatMap(([cat, change]) =>
              flattenReqChanges(change).map((req) => (
                <li key={`${cat}-${req.slugs.join('|')}`} className="flex flex-wrap items-center gap-2">
                  <span className="text-slate-400">{t(`explorer.category.${cat}`)}:</span>
                  <span className="font-medium text-slate-200">
                    {req.slugs.length > 1 && <span className="mr-1 text-sky-200">{t('review.anyOf')}</span>}
                    <EntityTags category={cat} slugs={req.slugs} joint="/" locale={locale} />
                  </span>
                  <span className="text-slate-400">
                    {req.before === null
                      ? t('review.requirementNone')
                      : t(cat.startsWith('survivor_') ? 'review.requirementSurvivors' : 'review.requirementSlots', { count: req.before })}
                  </span>
                  <ArrowRight className="h-3 w-3 text-slate-500" />
                  <span className="text-slate-300">
                    {req.after === null
                      ? t('review.requirementNone')
                      : t(cat.startsWith('survivor_') ? 'review.requirementSurvivors' : 'review.requirementSlots', { count: req.after })}
                  </span>
                </li>
              )),
            )}
          </ul>
        </div>
      )}

      {scope.constraints.length > 0 && (
        <div className="rounded-lg border border-slate-800/80 bg-[#0c101a] p-2.5 text-xs">
          <div className="mb-1.5 font-semibold text-slate-300">{t('diff.constraints')}</div>
          <ul className="space-y-1 text-slate-300">
            {scope.constraints.map((c) => (
              <li key={c.key} className="flex flex-wrap items-center gap-2">
                <span className="text-slate-400">{limitLabel(c.key)}:</span>
                <span className="text-rose-300">{c.before ?? t('review.limit.none')}</span>
                <ArrowRight className="h-3 w-3 text-slate-500" />
                <span className="text-emerald-300">{c.after ?? t('review.limit.none')}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {scope.survivorCombos && (
        <ComboChangeBlock title={t('review.comboKind.survivor')} category="survivor_perks" change={scope.survivorCombos} locale={locale} />
      )}
      {scope.survivorTeamCombos && (
        <ComboChangeBlock
          title={t('review.comboKind.survivor_team')}
          category="survivor_perks"
          change={scope.survivorTeamCombos}
          locale={locale}
        />
      )}
      {scope.killerCombos && (
        <ComboChangeBlock title={t('review.comboKind.killer')} category="killer_perks" change={scope.killerCombos} locale={locale} />
      )}
    </div>
  );
}

function ComboChangeBlock({
  title,
  category,
  change,
  locale,
}: {
  title: string;
  category: RuleCategory;
  change: { added: string[][]; removed: string[][] };
  locale: string;
}): React.JSX.Element {
  const { t } = useI18n();
  return (
    <div className="rounded-lg border border-slate-800/80 bg-[#0c101a] p-2.5 text-xs">
      <div className="mb-1.5 font-semibold text-slate-300">{title}</div>
      <div className="space-y-1">
        {change.added.map((combo, i) => (
          <div key={`add-${i}`} className="flex flex-wrap items-center gap-1.5 text-rose-300">
            + {t('review.comboBanned')}: <EntityTags category={category} slugs={combo} joint="+" locale={locale} />
          </div>
        ))}
        {change.removed.map((combo, i) => (
          <div key={`rem-${i}`} className="flex flex-wrap items-center gap-1.5 text-emerald-300">
            − {t('review.comboLifted')}: <EntityTags category={category} slugs={combo} joint="+" locale={locale} />
          </div>
        ))}
      </div>
    </div>
  );
}

/** Show every edited translation, including changes outside the selected game language. */
function translationsByLocale(text: LocalizedText | undefined): Map<string, string> {
  if (typeof text === 'string') return new Map([['', text]]);
  return new Map(Object.entries(text ?? {}));
}

function GroupDefinitions({ groups }: { groups: RulesetDiff['groups'] }): React.JSX.Element | null {
  const { t } = useI18n();
  if (!groups.added.length && !groups.removed.length && !groups.changed.length) return null;
  return (
    <section className="space-y-2 rounded-xl border border-slate-800 bg-[#111623] p-4 text-xs">
      <h4 className="font-bold uppercase tracking-wider text-amber-400">{t('diff.groups')}</h4>
      {(['added', 'removed'] as const).map((kind) =>
        groups[kind].length > 0 && (
          <div key={kind} className="flex flex-wrap items-center gap-2">
            <span className="text-slate-400">{t(`diff.${kind}`)}</span>
            {groups[kind].map((slug) => (
              <code key={slug} className={kind === 'added' ? 'text-emerald-300' : 'text-rose-300'}>
                {slug}
              </code>
            ))}
          </div>
        ),
      )}
      {groups.changed.map((group) => (
        <div key={group.slug} className="space-y-1 rounded-lg bg-[#0c101a] p-2.5">
          <code className="text-amber-300">{group.slug}</code>
          {(['name', 'color', 'notes'] as const).map((field) => {
            const change = group[field];
            if (!change) return null;
            const before = translationsByLocale(change.before);
            const after = translationsByLocale(change.after);
            return [...new Set([...before.keys(), ...after.keys()])].map((language) => {
              const from = before.get(language);
              const to = after.get(language);
              if (from === to) return null;
              return (
                <div key={`${field}-${language}`} className="flex flex-wrap items-center gap-2 whitespace-pre-wrap wrap-anywhere">
                  <span className="text-slate-400">
                    {t(`diff.${field}`)}{language && ` (${language})`}
                  </span>
                  <del className="min-w-0 text-rose-300">{from || t('common.none')}</del>
                  <ArrowRight className="h-3 w-3 text-slate-500" />
                  <ins className="min-w-0 text-emerald-300 no-underline">{to || t('common.none')}</ins>
                </div>
              );
            });
          })}
        </div>
      ))}
    </section>
  );
}

export function RulesetDiffView({
  diff: fullDiff,
  locale,
  unavailable,
}: RulesetDiffViewProps): React.JSX.Element {
  const { t } = useI18n();
  const [query, setQuery] = useState('');
  const diff = useMemo(
    () => fullDiff && searchDiff(fullDiff, query, locale),
    [fullDiff, query, locale],
  );

  if (!diff || !fullDiff?.hasChanges) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-slate-800 bg-[#111623] p-4 text-sm text-slate-400">
        <CheckCircle2 className="h-4 w-4 text-emerald-400" />
        <span>{t('diff.none')}</span>
      </div>
    );
  }

  const inOrder = (category: string, slugs: readonly string[] = []) =>
    category === 'killers' ? sortKillerSlugs(slugs, locale) : slugs;
  const chapterLabel = (slug: string | undefined) => (slug ? resolveSlugLabel(slug, locale) : t('common.none'));
  const hasPoolChanges =
    Boolean(diff.pool.untilChapter) ||
    Boolean(diff.pool.untilDate) ||
    Boolean(diff.pool.excludeChapters) ||
    Object.keys(diff.pool.outOfPool).length > 0;

  const hasGeneralChanges =
    Object.keys(diff.general.rules).length > 0 ||
    Object.keys(diff.general.requirements ?? {}).length > 0 ||
    diff.general.constraints.length > 0 ||
    Boolean(diff.general.survivorCombos) ||
    Boolean(diff.general.survivorTeamCombos) ||
    Boolean(diff.general.killerCombos) ||
    Boolean(diff.general.notes);

  return (
    <div className="space-y-4">
      <SearchInput
        value={query}
        onChange={setQuery}
        placeholder={t('common.searchChanges')}
        className="sm:max-w-sm"
      />
      {!diff.hasChanges && (
        <p role="status" className="py-4 text-center text-sm text-slate-400">
          {t('common.noMatches', { query: query.trim() })}
        </p>
      )}

      {/* Pool changes */}
      {hasPoolChanges && (
        <div className="rounded-xl border border-slate-800 bg-[#111623] p-4">
          <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-sky-400">
            {t('studio.changes.pool')}
          </h4>
          <div className="space-y-1.5 text-xs text-slate-300">
            {diff.pool.untilChapter && (
              <div className="flex items-center gap-2">
                <span className="text-slate-400">{t('diff.untilChapter')}:</span>
                <span>{chapterLabel(diff.pool.untilChapter.before)}</span>
                <ArrowRight className="h-3 w-3 text-slate-500" />
                <span className="text-sky-300">{chapterLabel(diff.pool.untilChapter.after)}</span>
              </div>
            )}
            {diff.pool.untilDate && (
              <div className="flex items-center gap-2">
                <span className="text-slate-400">{t('diff.untilDate')}:</span>
                <span>{diff.pool.untilDate.before ?? t('common.none')}</span>
                <ArrowRight className="h-3 w-3 text-slate-500" />
                <span className="text-sky-300">{diff.pool.untilDate.after ?? t('common.none')}</span>
              </div>
            )}
            {diff.pool.excludeChapters && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-slate-400">{t('diff.excludedChapters')}:</span>
                {diff.pool.excludeChapters.added.map((c) => (
                  <span key={`ex-add-${c}`} className="rounded bg-rose-950/60 px-1.5 py-0.5 text-rose-300">
                    +{resolveSlugLabel(c, locale)}
                  </span>
                ))}
                {diff.pool.excludeChapters.removed.map((c) => (
                  <span key={`ex-rem-${c}`} className="rounded bg-emerald-950/60 px-1.5 py-0.5 text-emerald-300">
                    -{resolveSlugLabel(c, locale)}
                  </span>
                ))}
              </div>
            )}
            {(Object.entries(diff.pool.outOfPool) as [PoolCategory, ListChange][]).map(([cat, change]) => (
              <div key={cat} className="flex flex-wrap items-center gap-1.5">
                <span className="text-slate-400">{t(`manage.poolCategory.${cat}`)}:</span>
                <MoreList
                  items={[
                    ...inOrder(cat, change.added).map((slug) => ({ slug, left: true })),
                    ...inOrder(cat, change.removed).map((slug) => ({ slug, left: false })),
                  ]}
                  limit={ENTRIES}
                  keyOf={({ slug }) => slug}
                  label={t(`manage.poolCategory.${cat}`)}
                >
                  {({ slug, left }) => (
                    <EntityTag
                      category={pooledRuleCategory(cat, slug) ?? 'killers'}
                      slug={slug}
                      locale={locale}
                      tone={left ? 'banned' : 'allowed'}
                      icon={left ? MinusCircle : PlusCircle}
                      mark={t(left ? 'studio.pool.removed' : 'studio.pool.added')}
                    />
                  )}
                </MoreList>
              </div>
            ))}
          </div>
        </div>
      )}

      <GroupDefinitions groups={diff.groups} />

      {/* Group membership & Killer availability */}
      {(diff.groupChanges.length > 0 || diff.availabilityChanges.length > 0) && (
        <div className="rounded-xl border border-slate-800 bg-[#111623] p-4">
          <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-amber-400">
            {t('diff.groupsAndAvailability')}
          </h4>
          <div className="grid gap-2 sm:grid-cols-2">
            {sortByKiller(diff.groupChanges, locale).map((tc) => (
              <div
                key={`group-${tc.killerSlug}`}
                className="flex items-center justify-between rounded-lg border border-slate-800 bg-[#0c101a] px-3 py-2 text-xs"
              >
                <EntityTag category="killers" slug={tc.killerSlug} locale={locale} named />
                <span className="flex flex-wrap items-center justify-end gap-1.5 font-mono">
                  {tc.removed.map((slug) => (
                    <span key={`left-${slug}`} className="text-slate-400">
                      −{slug}
                    </span>
                  ))}
                  {tc.added.map((slug) => (
                    <span key={`joined-${slug}`} className="text-amber-300">
                      +{slug}
                    </span>
                  ))}
                </span>
              </div>
            ))}
            {sortByKiller(diff.availabilityChanges, locale).map((ac) => (
              <div
                key={`avail-${ac.killerSlug}`}
                className="flex items-center justify-between rounded-lg border border-slate-800 bg-[#0c101a] px-3 py-2 text-xs"
              >
                <EntityTag category="killers" slug={ac.killerSlug} locale={locale} named />
                <span className="flex items-center gap-1.5 font-mono">
                  <span className="text-slate-400">{t(`review.status.${ac.from}`)}</span>
                  <ArrowRight className="h-3 w-3 text-slate-400" />
                  <span className={ac.to === 'allowed' ? 'text-emerald-300' : 'text-rose-300'}>
                    {t(`review.status.${ac.to}`)}
                  </span>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* General baseline changes */}
      {hasGeneralChanges && (
        <div className="rounded-xl border border-slate-800 bg-[#111623] p-4">
          <h4 className="mb-2 text-xs font-bold uppercase tracking-wider text-slate-300">
            {t('explorer.tab.general')}
          </h4>
          {diff.general.notes && (
            <div className="mb-2 rounded-lg border border-slate-800 bg-[#0c101a] p-2.5 text-xs text-slate-300">
              {t('diff.notes')}: {resolveLocalizedText(diff.general.notes.after, locale) || t('common.none')}
            </div>
          )}
          <ScopeDiffSection scope={diff.general} locale={locale} />
        </div>
      )}

      {/* Per-killer effective diffs */}
      {diff.killers.length > 0 && (
        <div className="rounded-xl border border-slate-800 bg-[#111623] p-4">
          <h4 className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-300">
            <RefreshCw className="h-3.5 w-3.5" />
            {t('studio.changes.killers')} ({diff.killers.length})
          </h4>
          <div className="space-y-3">
            {groupKillerDiffs(sortByKiller(diff.killers, locale), unavailable).map(({ killers, diff: k }) => (
              <div
                key={k.killerSlug}
                className="rounded-xl border border-slate-800/90 bg-[#0d1220] p-3"
              >
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1 basis-56 space-y-1.5">
                    {killers.length > 1 && <p className="text-xs font-semibold text-slate-300">{t('studio.changes.sameFor', { count: killers.length })}</p>}
                    <KillerTags slugs={killers} locale={locale} named={killers.length === 1} />
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-xs">
                    {unavailable?.includes(k.killerSlug) && (
                      <span className="rounded bg-slate-800 px-2 py-0.5 text-slate-300">{t('studio.changes.notPlayable')}</span>
                    )}
                    {k.notes && <span className="rounded bg-slate-800 px-2 py-0.5 text-slate-300">{t('studio.changes.notesChanged')}</span>}
                    {k.groups && (
                      <span className="rounded bg-amber-950/60 px-2 py-0.5 font-mono text-amber-300">
                        {groupChangeLabel(k.groups)}
                      </span>
                    )}
                    {k.availability && (
                      <span className="rounded bg-rose-950/60 px-2 py-0.5 text-rose-300">
                        {t(`review.status.${k.availability.from}`)} → {t(`review.status.${k.availability.to}`)}
                      </span>
                    )}
                    {k.antiFacecampPermitted && (
                      <AfcLabel
                        permitted={Boolean(k.antiFacecampPermitted.after)}
                        before={Boolean(k.antiFacecampPermitted.before)}
                        className="rounded bg-sky-950/60 px-2 py-0.5 text-sky-300"
                      />
                    )}
                  </div>
                </div>
                {k.maps && <StatusChangeBadges label={t('manage.poolCategory.maps')} category="maps" change={k.maps} locale={locale} />}
                <ScopeDiffSection scope={k} locale={locale} />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
