import React, { useMemo, useState } from 'react';
import { getCatalog, type LocalizedText, resolveEntityName, resolveLocalizedText } from '@rbd/catalog';
import { groupChangeLabel, type RuleCategory, type RulesetDiff, type ScopeDiff, type StatusChange } from '@rbd/core';
import { ArrowRight, CheckCircle2, MinusCircle, PlusCircle, RefreshCw } from 'lucide-react';
import { useI18n } from '../i18n';
import { searchDiff } from '../lib/diffSearch';
import { SearchInput } from './SearchInput';

export interface RulesetDiffViewProps {
  diff: RulesetDiff | null | undefined;
  locale: string;
}

const CATEGORY_LABELS: Record<RuleCategory, string> = {
  survivor_perks: 'Survivor Perks',
  killer_perks: 'Killer Perks',
  survivor_items: 'Survivor Items',
  survivor_item_addons: 'Item Add-ons',
  killer_power_addons: 'Power Add-ons',
  survivor_offerings: 'Survivor Offerings',
  killer_offerings: 'Killer Offerings',
};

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
  change,
  locale,
}: {
  label: string;
  change: StatusChange;
  locale: string;
}): React.JSX.Element {
  return (
    <div className="rounded-lg border border-slate-800/80 bg-[#0c101a] p-2.5 text-xs">
      <div className="mb-1.5 font-semibold text-slate-300">{label}</div>
      <div className="flex flex-wrap gap-1.5">
        {change.nowAllowed.map((slug) => (
          <span
            key={`allow-${slug}`}
            className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-950/40 px-2 py-0.5 text-emerald-300"
          >
            <PlusCircle className="h-3 w-3" />
            {resolveSlugLabel(slug, locale)}
          </span>
        ))}
        {change.nowBanned.map((slug) => (
          <span
            key={`ban-${slug}`}
            className="inline-flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-950/40 px-2 py-0.5 text-rose-300"
          >
            <MinusCircle className="h-3 w-3" />
            {resolveSlugLabel(slug, locale)}
          </span>
        ))}
        {change.nowOutOfPool.map((slug) => (
          <span
            key={`oop-${slug}`}
            className="inline-flex items-center gap-1 rounded-md border border-slate-600/50 bg-slate-800/70 px-2 py-0.5 text-slate-300"
          >
            Out of pool: {resolveSlugLabel(slug, locale)}
          </span>
        ))}
      </div>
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
  const ruleEntries = Object.entries(scope.rules) as [RuleCategory, StatusChange][];
  return (
    <div className="space-y-2">
      {ruleEntries.map(([cat, change]) => (
        <StatusChangeBadges
          key={cat}
          label={CATEGORY_LABELS[cat] ?? cat}
          change={change}
          locale={locale}
        />
      ))}

      {scope.constraints.length > 0 && (
        <div className="rounded-lg border border-slate-800/80 bg-[#0c101a] p-2.5 text-xs">
          <div className="mb-1.5 font-semibold text-slate-300">Team Constraints</div>
          <ul className="space-y-1 text-slate-300">
            {scope.constraints.map((c) => (
              <li key={c.key} className="flex items-center gap-2 font-mono">
                <span className="text-slate-400">{c.key}:</span>
                <span className="text-rose-300">{c.before ?? 'unlimited'}</span>
                <ArrowRight className="h-3 w-3 text-slate-500" />
                <span className="text-emerald-300">{c.after ?? 'unlimited'}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {scope.survivorCombos && (
        <ComboChangeBlock title="Survivor Combos" change={scope.survivorCombos} locale={locale} />
      )}
      {scope.survivorTeamCombos && (
        <ComboChangeBlock
          title="Survivor Team Combos"
          change={scope.survivorTeamCombos}
          locale={locale}
        />
      )}
      {scope.killerCombos && (
        <ComboChangeBlock title="Killer Combos" change={scope.killerCombos} locale={locale} />
      )}
    </div>
  );
}

function ComboChangeBlock({
  title,
  change,
  locale,
}: {
  title: string;
  change: { added: string[][]; removed: string[][] };
  locale: string;
}): React.JSX.Element {
  return (
    <div className="rounded-lg border border-slate-800/80 bg-[#0c101a] p-2.5 text-xs">
      <div className="mb-1.5 font-semibold text-slate-300">{title}</div>
      <div className="space-y-1">
        {change.added.map((combo, i) => (
          <div key={`add-${i}`} className="text-rose-300">
            + Banned: {combo.map((s) => resolveSlugLabel(s, locale)).join(' + ')}
          </div>
        ))}
        {change.removed.map((combo, i) => (
          <div key={`rem-${i}`} className="text-emerald-300">
            - Lifted: {combo.map((s) => resolveSlugLabel(s, locale)).join(' + ')}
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

  const hasPoolChanges =
    Boolean(diff.pool.untilChapter) ||
    Boolean(diff.pool.untilDate) ||
    Boolean(diff.pool.excludeChapters) ||
    Object.keys(diff.pool.outOfPool).length > 0;

  const hasGeneralChanges =
    Object.keys(diff.general.rules).length > 0 ||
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
            Content Pool Changes
          </h4>
          <div className="space-y-1.5 text-xs text-slate-300">
            {diff.pool.untilChapter && (
              <div className="flex items-center gap-2 font-mono">
                <span className="text-slate-400">until_chapter:</span>
                <span>{diff.pool.untilChapter.before ?? 'none'}</span>
                <ArrowRight className="h-3 w-3 text-slate-500" />
                <span className="text-sky-300">{diff.pool.untilChapter.after ?? 'none'}</span>
              </div>
            )}
            {diff.pool.untilDate && (
              <div className="flex items-center gap-2 font-mono">
                <span className="text-slate-400">until_date:</span>
                <span>{diff.pool.untilDate.before ?? 'none'}</span>
                <ArrowRight className="h-3 w-3 text-slate-500" />
                <span className="text-sky-300">{diff.pool.untilDate.after ?? 'none'}</span>
              </div>
            )}
            {diff.pool.excludeChapters && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-slate-400">Excluded chapters:</span>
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
            {Object.entries(diff.pool.outOfPool).map(([cat, change]) => (
              <div key={cat} className="flex flex-wrap items-center gap-1.5">
                <span className="font-mono text-slate-400">{cat}:</span>
                {change?.added.map((s) => (
                  <span key={`oop-a-${s}`} className="rounded bg-rose-950/50 px-1.5 py-0.5 text-rose-300">
                    out: {resolveSlugLabel(s, locale)}
                  </span>
                ))}
                {change?.removed.map((s) => (
                  <span key={`oop-r-${s}`} className="rounded bg-emerald-950/50 px-1.5 py-0.5 text-emerald-300">
                    in: {resolveSlugLabel(s, locale)}
                  </span>
                ))}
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
            Group &amp; Availability Shifts
          </h4>
          <div className="grid gap-2 sm:grid-cols-2">
            {diff.groupChanges.map((tc) => (
              <div
                key={`group-${tc.killerSlug}`}
                className="flex items-center justify-between rounded-lg border border-slate-800 bg-[#0c101a] px-3 py-2 text-xs"
              >
                <span className="font-medium text-slate-200">
                  {resolveSlugLabel(tc.killerSlug, locale)}
                </span>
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
            {diff.availabilityChanges.map((ac) => (
              <div
                key={`avail-${ac.killerSlug}`}
                className="flex items-center justify-between rounded-lg border border-slate-800 bg-[#0c101a] px-3 py-2 text-xs"
              >
                <span className="font-medium text-slate-200">
                  {resolveSlugLabel(ac.killerSlug, locale)}
                </span>
                <span className="flex items-center gap-1.5 font-mono">
                  <span className="text-slate-400">{ac.from}</span>
                  <ArrowRight className="h-3 w-3 text-slate-400" />
                  <span className={ac.to === 'allowed' ? 'text-emerald-300' : 'text-rose-300'}>
                    {ac.to}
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
            General Rules Baseline
          </h4>
          {diff.general.notes && (
            <div className="mb-2 rounded-lg border border-slate-800 bg-[#0c101a] p-2.5 text-xs text-slate-300">
              Notes updated: {resolveLocalizedText(diff.general.notes.after, locale) || '(cleared)'}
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
            Affected Killers ({diff.killers.length})
          </h4>
          <div className="space-y-3">
            {diff.killers.map((k) => (
              <div
                key={k.killerSlug}
                className="rounded-xl border border-slate-800/90 bg-[#0d1220] p-3"
              >
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm font-semibold text-slate-100">
                    {resolveSlugLabel(k.killerSlug, locale)}
                  </span>
                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    {k.groups && (
                      <span className="rounded bg-amber-950/60 px-2 py-0.5 font-mono text-amber-300">
                        {groupChangeLabel(k.groups)}
                      </span>
                    )}
                    {k.availability && (
                      <span className="rounded bg-rose-950/60 px-2 py-0.5 font-mono text-rose-300">
                        {k.availability.from} → {k.availability.to}
                      </span>
                    )}
                    {k.antiFacecampPermitted && (
                      <span className="rounded bg-sky-950/60 px-2 py-0.5 text-sky-300">
                        Anti-facecamp: {String(k.antiFacecampPermitted.before)} →{' '}
                        {String(k.antiFacecampPermitted.after)}
                      </span>
                    )}
                  </div>
                </div>
                {k.maps && <StatusChangeBadges label="Maps" change={k.maps} locale={locale} />}
                <ScopeDiffSection scope={k} locale={locale} />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
