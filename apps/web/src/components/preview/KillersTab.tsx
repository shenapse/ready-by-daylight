import React, { useEffect, useMemo, useState } from 'react';
import { compareNames, resolveLocalizedText } from '@rbd/catalog';
import {
  type CompiledKiller,
  killerDelta,
  killerHealth,
  limitValues,
  type RuleCategory,
  type RuledCategory,
  type RuleStatus,
  type ScopeDifferences,
} from '@rbd/core';
import { Ban, Check, GitCompareArrows } from 'lucide-react';
import { useI18n } from '../../i18n';
import { createSlugFilter } from '../../lib/entitySearch';
import { changedStatus, type CompareSelection, RULED_CATEGORIES } from '../../lib/projectPreview';
import { authoredVerdict } from '../../lib/ruleEditing';
import { CollapsibleNotes } from '../CollapsibleNotes';
import { EntityIcon } from '../EntityIcon';
import { RuleChecks, StatusBadge } from '../RuleChecks';
import { ComboSection } from '../RuleReviewSections';
import { SearchInput } from '../SearchInput';
import { Badge, Button, Notice, Panel } from '../ui';
import { againstKiller, BuildTester, type TestBuild } from './BuildTester';
import { DifferenceList } from './CompareTab';
import { usePreview } from './context';
import { KillerEditor } from './edit/KillerEditor';
import { useRuleEdits } from './edit/RuleEditor';
import { categoryLabel, EntityChip, entityCategoryOf, GroupChips, KillerSelect, Segmented, selectClass, useLimitLabel } from './parts';
import { HealthCard } from './HealthTab';
import { DEFAULT_RULE_CATEGORY, sortRuleSlugs } from '../../lib/ruleCategories';

export interface KillersTabProps {
  build: TestBuild;
  onBuild: (build: TestBuild) => void;
}

type Section = 'rules' | 'limits' | 'build';

/** One killer in full: every ruling with its reasons, what is special about it, and a build check. */
export function KillersTab({ build, onBuild }: KillersTabProps): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, search, go, health, killerName, groupName, gameLocale, base, comparison } = usePreview();
  const [section, setSection] = useState<Section>('rules');
  const killer = useMemo(() => shownKiller(ruleset.killers, search.killer), [ruleset, search.killer]);
  const shown = killer?.killerSlug;
  // The first allowed killer is only where the tab starts. Banning it must not bring up another one.
  useEffect(() => {
    if (shown !== undefined && search.killer !== shown) go.select({ killer: shown });
  }, [shown, search.killer, go]);
  const delta = useMemo(() => killer && killerDelta(ruleset, killer.killerSlug), [ruleset, killer]);
  const diagnostics = useMemo(() => (killer ? killerHealth(health, killer.killerSlug) : []), [health, killer]);
  const before = useMemo(
    () => (base && comparison ? { ruleset: comparison.before, label: t(`workspace.snapshot.${base}`) } : null),
    [base, comparison, t],
  );
  if (!killer || !delta) return <Notice>{t('common.none')}</Notice>;
  const slug = killer.killerSlug;
  const name = killerName(slug);
  const added = delta.entities.length + delta.combos.length + delta.limits.length;

  return (
    <div className="space-y-4">
      <section className="space-y-3 rounded-2xl border border-slate-800 bg-[#111623] p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-3">
          <EntityIcon category="killer" slug={slug} label={name} alt="" className="h-14 w-14" />
          <div className="min-w-0 space-y-1">
            <h2 className="flex flex-wrap items-center gap-2 text-lg font-bold text-white">
              {name} <StatusBadge status={killer.status} />
            </h2>
            <GroupChips slugs={killer.groupSlugs ?? []} />
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <KillerSelect all value={slug} label={t('manage.killer')} onChange={(next) => go.select({ killer: next })} />
            <Button tone="info" icon={GitCompareArrows} onClick={() => go.compareFrom({ kind: 'killer', killerSlug: slug } satisfies CompareSelection['base'])}>
              {t('studio.killers.compare')}
            </Button>
          </div>
        </div>
        {killer.status !== 'allowed' && (
          <div className="text-xs">
            <RuleChecks status={killer.status} provenance={killer.provenance} killerName={killerName} groupName={groupName} />
          </div>
        )}
        <p className="text-xs text-slate-300">
          {t('explorer.killer.antiFacecamp')}: {t(killer.antiFacecampPermitted ? 'explorer.killer.permitted' : 'explorer.killer.disabled')}
        </p>
        {killer.notes && <CollapsibleNotes key={slug} text={resolveLocalizedText(killer.notes, gameLocale)} />}
      </section>

      <KillerEditor killer={killer} />

      {diagnostics.length > 0 && (
        <details open={diagnostics.some(({ severity }) => severity !== 'notice')}>
          <summary className="cursor-pointer text-sm font-bold text-slate-200">
            {t('studio.killers.health', { count: diagnostics.reduce((sum, { items }) => sum + items.length, 0) })}
          </summary>
          <div className="space-y-3 pt-3">
            {diagnostics.map((entry) => (
              <HealthCard key={`${entry.severity}-${entry.code}`} entry={entry} killers={false} />
            ))}
          </div>
        </details>
      )}

      <Panel title={t('studio.killers.delta')} description={t('studio.killers.deltaNote')}>
        {added === 0 ? (
          <p className="text-xs text-slate-400">{t('studio.killers.deltaNone')}</p>
        ) : (
          <DifferenceList
            differences={unshared(delta)}
            base={{ kind: 'groups', groupSlugs: killer.groupSlugs ?? [] }}
            targets={[]}
            categories={RULED_CATEGORIES}
          />
        )}
      </Panel>

      <Segmented
        label={t('studio.killers.section')}
        value={section}
        onChange={setSection}
        options={[
          { value: 'rules', label: t('studio.killers.rules') },
          { value: 'limits', label: t('studio.killers.limits') },
          { value: 'build', label: t('studio.killers.build') },
        ]}
      />
      {section === 'rules' && <Rulings killer={killer} delta={delta} />}
      {section === 'limits' && (
        <div className="space-y-4">
          <Panel title={t('studio.teamLimits')}>
            <KillerLimits killer={killer} />
          </Panel>
          <Panel title={t('manage.section.combos')}>
            <ComboSection ruleset={ruleset} killer={killer} locale={gameLocale} killerName={killerName} groupName={groupName} />
          </Panel>
        </div>
      )}
      {section === 'build' && (
        <Panel title={t('studio.killers.build')} description={t(before ? 'studio.build.noteBase' : 'studio.build.note', { killer: name, base: before?.label ?? '' })}>
          <BuildTester
            ruleset={ruleset}
            value={againstKiller(build, slug)}
            onChange={onBuild}
            onKiller={(next) => next && go.select({ killer: next })}
            killerRequired
            before={before}
          />
        </Panel>
      )}
    </div>
  );
}

function shownKiller(killers: Record<string, CompiledKiller>, wanted: string | undefined): CompiledKiller | undefined {
  const chosen = wanted === undefined || !Object.hasOwn(killers, wanted) ? undefined : killers[wanted];
  return chosen ?? Object.values(killers).find(({ status }) => status === 'allowed') ?? Object.values(killers)[0];
}

const unshared = ({ entities, combos, limits }: ScopeDifferences) => ({
  entities: entities.map((difference) => ({ ...difference, sharedWith: [] })),
  combos: combos.map((difference) => ({ ...difference, sharedWith: [] })),
  limits: limits.map((difference) => ({ ...difference, sharedWith: [] })),
});

type Filter = 'restricted' | 'changed' | 'own' | 'all' | RuleStatus;

function Rulings({ killer, delta }: { killer: CompiledKiller; delta: ScopeDifferences }): React.JSX.Element {
  const { t } = useI18n();
  const { search, go, changes, comparison, killerName, groupName, nameOf, gameLocale, editing } = usePreview();
  const category: RuledCategory = search.category ?? DEFAULT_RULE_CATEGORY;
  const [filter, setFilter] = useState<Filter>('restricted');
  const [query, setQuery] = useState('');
  const rules = category === 'maps' ? killer.maps : killer.rules[category];
  const own = useMemo(() => new Set(delta.entities.filter((difference) => difference.category === category).map(({ slug }) => slug)), [delta, category]);
  const changed = (slug: string) => changedStatus(changes, killer.killerSlug, category, slug) !== undefined;

  const sorted = (slugs: readonly string[]) =>
    category === 'maps'
      ? [...slugs].sort((a, b) => compareNames(nameOf(category, a), nameOf(category, b), gameLocale))
      : sortRuleSlugs(category, slugs, gameLocale);

  const all = [
    ...sorted(rules.banned).map((slug) => ({ slug, status: 'banned' as const })),
    ...sorted(rules.outOfPool).map((slug) => ({ slug, status: 'out_of_pool' as const })),
    ...sorted(rules.allowed).map((slug) => ({ slug, status: 'allowed' as const })),
  ];
  const matches = createSlugFilter(query, entityCategoryOf(category), all.map(({ slug }) => slug), gameLocale);
  const activeFilter = filter === 'changed' && !comparison ? 'restricted' : filter;
  const rows = all.filter(({ slug, status }) => {
    if (matches && !matches(slug)) return false;
    switch (activeFilter) {
      case 'all':
        return true;
      case 'own':
        return own.has(slug);
      case 'changed':
        return changed(slug);
      case 'restricted':
        return status !== 'allowed' || (rules.provenance?.[slug]?.checks?.length ?? 0) > 0 || changed(slug);
      default:
        return status === activeFilter;
    }
  });
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <select
          aria-label={t('manage.category')}
          value={category}
          onChange={(e) => {
            go.select({ category: e.target.value as RuledCategory, entity: undefined });
            setQuery('');
          }}
          className={selectClass}
        >
          {RULED_CATEGORIES.map((option) => (
            <option key={option} value={option}>
              {categoryLabel(t, option)}
            </option>
          ))}
        </select>
        <select aria-label={t('manage.show')} value={activeFilter} onChange={(e) => setFilter(e.target.value as Filter)} className={selectClass}>
          <option value="restricted">{t('manage.filter.restricted')}</option>
          <option value="own">{t('studio.killers.ownOnly')}</option>
          {comparison && <option value="changed">{t('studio.changedOnly')}</option>}
          <option value="banned">{t('review.status.banned')}</option>
          <option value="allowed">{t('review.status.allowed')}</option>
          <option value="out_of_pool">{t('review.status.out_of_pool')}</option>
          <option value="all">{t('common.all')}</option>
        </select>
        <SearchInput value={query} onChange={setQuery} className="min-w-48 flex-1 sm:max-w-xs" />
      </div>
      {rows.length === 0 ? (
        <p role="status" className="py-4 text-center text-sm text-slate-400">
          {query.trim() ? t('common.noMatches', { query: query.trim() }) : t('common.none')}
        </p>
      ) : (
        <ul className="divide-y divide-slate-800/70 rounded-2xl border border-slate-800 bg-[#111623] text-xs">
          {rows.map(({ slug, status }) => (
            <li
              key={slug}
              className={`grid gap-x-3 gap-y-1.5 px-3 py-2 md:items-start ${
                // Only some rows have a button: the column is as wide for the others.
                editing ? 'md:grid-cols-[minmax(12rem,1fr)_16rem_minmax(0,2fr)]' : 'md:grid-cols-[minmax(12rem,1fr)_auto_minmax(0,2fr)]'
              }`}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <EntityChip category={category} slug={slug} />
                {own.has(slug) && <Badge tone="info">{t('studio.killers.own')}</Badge>}
                {changed(slug) && <Badge tone="warning">{t(`studio.changed.${status}`)}</Badge>}
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <StatusBadge status={status} />
                {editing && category !== 'maps' && <KillerRuleButton killer={killer} category={category} slug={slug} status={status} />}
              </div>
              <div className="min-w-0 pt-0.5">
                <RuleChecks status={status} provenance={rules.provenance?.[slug]} killerName={killerName} groupName={groupName} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Bans the entity in the killer's own file, or lifts that ban. Bans of other files stay. */
function KillerRuleButton({ killer, category, slug, status }: { killer: CompiledKiller; category: RuleCategory; slug: string; status: RuleStatus }): React.JSX.Element | null {
  const { t } = useI18n();
  const edits = useRuleEdits();
  const { banned } = authoredVerdict(killer.overrides, category, slug);
  // One more ban would change nothing.
  if (!banned && status !== 'allowed') return null;
  return (
    <Button
      tone={banned ? 'plain' : 'danger'}
      icon={banned ? Check : Ban}
      onClick={() => edits.rule({ kind: 'killer', killerSlug: killer.killerSlug }, category, slug, banned ? 'unban' : 'ban')}
    >
      {t(banned ? 'studio.edit.unbanKiller' : 'studio.edit.banKiller')}
    </Button>
  );
}

/** The team limits in force, each with the file that sets it. */
export function KillerLimits({ killer }: { killer: CompiledKiller }): React.JSX.Element {
  const { t } = useI18n();
  const { comparison } = usePreview();
  const limitLabel = useLimitLabel();
  const { teamConstraints } = killer;
  const changes = comparison?.diff.killers.find(({ killerSlug }) => killerSlug === killer.killerSlug)?.constraints ?? [];
  // Limits that were lifted since the reference have a row too.
  const changedKeys = (path: string) => changes.flatMap(({ key }) => (key.startsWith(`${path}.`) ? [key.slice(path.length + 1)] : []));
  const values = limitValues(
    teamConstraints,
    new Set([...Object.keys(teamConstraints.perkRepetitionOverrides), ...changedKeys('perk_repetition_overrides')]),
  );
  for (const key of changedKeys('item_type_caps')) {
    const path = `item_type_caps.${key}`;
    if (!values.has(path)) values.set(path, { limit: 'item_type_cap', key, value: null, path });
  }
  return (
    <ul className="divide-y divide-slate-800/70 text-xs text-slate-300">
      {[...values].map(([id, { limit, key, value, path }]) => {
        const provenance = teamConstraints.provenance?.[path];
        const change = changes.find((candidate) => candidate.key === id);
        return (
          <li key={id} className="flex flex-wrap items-center gap-2 py-2">
            <span>
              {limitLabel(limit, key)}: <strong className="text-slate-100">{value ?? t('review.limit.none')}</strong>
            </span>
            {change && <Badge tone="warning">{t('studio.limitChanged', { before: change.before ?? t('review.limit.none') })}</Badge>}
            <span className="text-xs text-slate-400">
              {provenance ? (
                <>
                  <span className="font-mono">{provenance.file}</span> — {provenance.reason}
                </>
              ) : (
                t('manage.noRestrictions')
              )}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
