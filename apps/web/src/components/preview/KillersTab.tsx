import React, { useEffect, useMemo, useState } from 'react';
import { compareNames, resolveLocalizedText } from '@rbd/catalog';
import {
  COMPARE_CATEGORIES,
  type CompiledKiller,
  groupPath,
  type HealthEntry,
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
import type { ComboKind } from '../../lib/comboRules';
import type { DraftChange } from '../../lib/draftChanges';
import { createSlugFilter } from '../../lib/entitySearch';
import {
  changedCount,
  changedStatus,
  type CompareSelection,
  inheritedBans,
  KILLER_SECTIONS,
  type KillerSection,
  type RuleSide,
  SIDE_CATEGORIES,
} from '../../lib/projectPreview';
import { RULE_CATEGORY_INFO, sortRuleSlugs } from '../../lib/ruleCategories';
import { authoredVerdict } from '../../lib/ruleEditing';
import { CollapsibleNotes } from '../CollapsibleNotes';
import { EntityIcon } from '../EntityIcon';
import { RuleChecks, StatusBadge } from '../RuleChecks';
import { ComboSection } from '../RuleReviewSections';
import { SearchInput } from '../SearchInput';
import { Badge, Button, Notice, Panel } from '../ui';
import { AuthoredBlock } from './AuthoredRules';
import { againstKiller, BuildTester, type TestBuild } from './BuildTester';
import { DifferenceList } from './CompareTab';
import { usePreview } from './context';
import { KillerAvailability } from './edit/Availability';
import { KillerBasicsEditor, KillerMapActions, KillerMaps } from './edit/KillerEditor';
import { LimitsEditor } from './edit/LimitsEditor';
import { NotesEditor } from './edit/NotesEditor';
import { SideRulesEditor, useRuleEdits } from './edit/RuleEditor';
import { HealthCard } from './HealthTab';
import { EntityChip, entityCategoryOf, GroupChip, GroupChips, KillerSelect, Segmented, selectClass, SEVERITY_STYLE, useLimitLabel } from './parts';
import { CategoryCard, RuleCard, SideSection, useBlockSummary } from './RuleCard';

export interface KillersTabProps {
  build: TestBuild;
  onBuild: (build: TestBuild) => void;
}

/** The kinds of combination bans that belong to each side. */
const COMBOS_OF: Record<RuleSide, readonly ComboKind[]> = { killer: ['killer'], survivor: ['survivor', 'survivor_team'] };

/** The part of the page that shows a change of the draft; `undefined` for one the heading shows. */
export function sectionOfChange({ scope, subject }: DraftChange, killerSlug: string): KillerSection | undefined {
  if (scope.kind !== 'killer' || scope.killerSlug !== killerSlug) return undefined;
  switch (subject.kind) {
    case 'groups':
    case 'antiFacecamp':
      return 'basics';
    case 'limit':
      return 'limits';
    case 'combo':
      return subject.combo === 'killerCombos' ? 'killer' : 'survivor';
    case 'entry':
    case 'list':
    case 'rarity':
      return subject.category === 'maps' ? 'maps' : RULE_CATEGORY_INFO[subject.category].role;
    default:
      return undefined;
  }
}

/** One killer in full: what is set for it alone, what other rules make of it, and a build check. */
export function KillersTab({ build, onBuild }: KillersTabProps): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, search, go, health, killerName, groupName, gameLocale, base, comparison, editing } = usePreview();
  const section = search.section ?? 'basics';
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
  const unsaved = (id: KillerSection) => editing?.changes.filter((change) => sectionOfChange(change, slug) === id).length ?? 0;

  return (
    <div className="space-y-4">
      <section className="space-y-3 rounded-2xl border border-slate-800 bg-[#111623] p-4 sm:p-5">
        <div className="flex flex-wrap items-center gap-3">
          <EntityIcon category="killer" slug={slug} label={name} alt="" className="h-14 w-14" />
          <div className="min-w-0 space-y-1">
            <h2 className="flex flex-wrap items-center gap-2 text-lg font-bold text-white">
              {name} {!editing && <StatusBadge status={killer.status} />}
            </h2>
            <GroupChips slugs={killer.groupSlugs ?? []} fixed={editing !== null} />
          </div>
          <div className="ml-auto flex flex-wrap items-center gap-2">
            <KillerSelect all value={slug} label={t('manage.killer')} onChange={(next) => go.select({ killer: next })} />
            <Button tone="info" icon={GitCompareArrows} onClick={() => go.compareFrom({ kind: 'killer', killerSlug: slug } satisfies CompareSelection['base'])}>
              {t('studio.killers.compare')}
            </Button>
          </div>
        </div>
        {editing ? (
          <div key={slug} className="space-y-3">
            <KillerAvailability killer={killer} />
            <NotesEditor scope={{ kind: 'killer', killerSlug: slug }} />
          </div>
        ) : (
          <>
            {killer.status !== 'allowed' && (
              <div className="text-xs">
                <RuleChecks status={killer.status} provenance={killer.provenance} killerName={killerName} groupName={groupName} />
              </div>
            )}
            <p className="text-xs text-slate-300">
              {t('explorer.killer.antiFacecamp')}: {t(killer.antiFacecampPermitted ? 'explorer.killer.permitted' : 'explorer.killer.disabled')}
            </p>
            {killer.notes && <CollapsibleNotes key={slug} text={resolveLocalizedText(killer.notes, gameLocale)} />}
          </>
        )}
        {diagnostics.length > 0 && <Findings key={`${slug}-findings`} entries={diagnostics} />}
      </section>

      <Segmented
        label={t('studio.killers.section')}
        value={section}
        onChange={(next) => go.select({ section: next === 'basics' ? undefined : next })}
        options={KILLER_SECTIONS.map((id) => {
          const count = unsaved(id);
          return {
            value: id,
            label: (
              <span className="inline-flex items-center gap-1.5">
                {t(`studio.killers.section.${id}`)}
                {count > 0 && (
                  <span title={t('studio.edit.unsavedHere', { count })} className="rounded-full bg-amber-400 px-1.5 text-xs font-bold leading-4 text-slate-950">
                    <span aria-hidden="true">{count}</span>
                    <span className="sr-only">{t('studio.edit.unsavedHere', { count })}</span>
                  </span>
                )}
              </span>
            ),
          };
        })}
      />
      {editing && section !== 'build' && <p className="text-xs text-slate-400">{t('studio.edit.killerNote', { file: `killers/${slug}.yaml` })}</p>}

      {/* Nothing opened or typed for one killer belongs to the next. */}
      <div key={`${slug}-${section}`} className="space-y-3">
        {section === 'basics' && (
          <>
            {editing && <KillerBasicsEditor killer={killer} />}
            <Panel title={t('studio.killers.delta')} description={t('studio.killers.deltaNote')}>
              {delta.entities.length + delta.combos.length + delta.limits.length === 0 ? (
                <p className="text-xs text-slate-400">{t('studio.killers.deltaNone')}</p>
              ) : (
                <DifferenceList differences={unshared(delta)} base={{ kind: 'groups', groupSlugs: killer.groupSlugs ?? [] }} targets={[]} />
              )}
            </Panel>
          </>
        )}
        {(section === 'killer' || section === 'survivor') && <SideRules side={section} killer={killer} delta={delta} />}
        {section === 'maps' && (
          <CategoryCard category="maps" summary={t('studio.card.mapsAllowed', { count: killer.maps.allowed.length })} actions={editing && <KillerMapActions killer={killer} />}>
            <KillerMaps killer={killer} />
            <Inherited killer={killer} category="maps" delta={delta} />
          </CategoryCard>
        )}
        {section === 'limits' && (
          <>
            {editing && (
              <RuleCard title={t('studio.killers.ownLimits')}>
                <LimitsEditor scope={{ kind: 'killer', killerSlug: slug }} />
              </RuleCard>
            )}
            <RuleCard title={t('studio.killers.limitsInForce')}>
              <KillerLimits killer={killer} />
            </RuleCard>
          </>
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
    </div>
  );
}

/** What the health report says about the killer, folded: the summary tells how bad it is. */
function Findings({ entries }: { entries: HealthEntry[] }): React.JSX.Element {
  const { t } = useI18n();
  const worst = (['error', 'warning', 'notice'] as const).find((severity) => entries.some((entry) => entry.severity === severity))!;
  const { icon: Icon, text } = SEVERITY_STYLE[worst];
  return (
    <details>
      <summary className="cursor-pointer text-xs font-semibold text-slate-200">
        <Icon className={`mr-1.5 inline h-4 w-4 align-text-bottom ${text}`} aria-label={t(`studio.severity.${worst}`)} />
        {t('studio.killers.health', { count: entries.reduce((sum, { items }) => sum + items.length, 0) })}
      </summary>
      <div className="space-y-3 pt-3">
        {entries.map((entry) => (
          <HealthCard key={`${entry.severity}-${entry.code}`} entry={entry} killers={false} />
        ))}
      </div>
    </details>
  );
}

/** One side's rules: for each category what the killer's own file sets, then what other files do. */
function SideRules({ side, killer, delta }: { side: RuleSide; killer: CompiledKiller; delta: ScopeDifferences }): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, editing, gameLocale, killerName, groupName } = usePreview();
  const summary = useBlockSummary();
  const combos = <ComboSection ruleset={ruleset} killer={killer} locale={gameLocale} killerName={killerName} groupName={groupName} kinds={COMBOS_OF[side]} />;
  const inherited = (category: RuleCategory) => <Inherited killer={killer} category={category} delta={delta} />;
  if (editing) {
    return (
      <SideRulesEditor
        side={side}
        scope={{ kind: 'killer', killerSlug: killer.killerSlug }}
        after={inherited}
        afterCombos={
          <details className="border-t border-slate-800 pt-3">
            <summary className="cursor-pointer font-semibold text-sky-300 hover:text-sky-200">{t('studio.killers.allCombos')}</summary>
            <div className="pt-2">{combos}</div>
          </details>
        }
      />
    );
  }
  return (
    <SideSection quiet title={t(`studio.side.${side}`)}>
      {SIDE_CATEGORIES[side].map((category) => {
        const block = killer.overrides?.rules[category];
        return (
          <CategoryCard key={category} category={category} summary={`${t('studio.killers.ownFile')}: ${summary(block)}`}>
            <AuthoredBlock category={category} block={block} />
            {inherited(category)}
          </CategoryCard>
        );
      })}
      <RuleCard title={t('manage.section.combos')}>{combos}</RuleCard>
    </SideSection>
  );
}

/** What other files ban against the killer, by file, and every entry with its reasons. Folded: it is not set here. */
function Inherited({ killer, category, delta }: { killer: CompiledKiller; category: RuledCategory; delta: ScopeDifferences }): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, changes, go, editing, gameLocale, nameOf } = usePreview();
  const [all, setAll] = useState(false);
  const sources = useMemo(() => inheritedBans(killer, category), [killer, category]);
  const count = sources.reduce((sum, { slugs }) => sum + slugs.length, 0);
  const changed = changedCount(changes, killer.killerSlug, category);
  const link = 'font-semibold text-sky-300 hover:text-sky-200';
  return (
    <div className="space-y-2 border-t border-slate-800 pt-3 first:border-t-0 first:pt-0">
      {count > 0 && (
        <details>
          <summary className={`cursor-pointer ${link}`}>{t('studio.killers.inherited', { count })}</summary>
          <ul className="space-y-3 pt-2">
            {sources.map(({ layer, file, slugs }) => {
              const group = layer === 'group' ? ruleset.groups.find(({ slug }) => groupPath(slug) === file) : undefined;
              return (
                <li key={file} className="space-y-1.5">
                  <p className="flex flex-wrap items-center gap-2 text-slate-300">
                    {group ? (
                      <GroupChip slug={group.slug} />
                    ) : layer === 'general' && editing ? (
                      <button type="button" className={link} onClick={() => go.tab('overview')}>
                        {t('explorer.tab.general')}
                      </button>
                    ) : (
                      <span className="font-semibold">{layer === 'general' ? t('explorer.tab.general') : layer === 'hotfix' ? t('manage.hotfix') : file}</span>
                    )}
                    <span className="text-slate-400">{t('studio.card.banned', { count: slugs.length })}</span>
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {sortEntities(category, slugs, nameOf, gameLocale).map((slug) => (
                      <EntityChip key={slug} category={category} slug={slug} tone="banned" onClick={editing ? null : undefined} />
                    ))}
                  </div>
                </li>
              );
            })}
          </ul>
        </details>
      )}
      <details onToggle={(e) => setAll(e.currentTarget.open)}>
        <summary className={`cursor-pointer ${link}`}>
          {t('studio.killers.rules')}
          {changed > 0 && <span className="ml-2 text-amber-200">{t('studio.killers.changed', { count: changed })}</span>}
        </summary>
        {/* Hundreds of rows: only once they are asked for. */}
        {all && (
          <div className="pt-2">
            <Rulings killer={killer} category={category} delta={delta} />
          </div>
        )}
      </details>
    </div>
  );
}

const sortEntities = (category: RuledCategory, slugs: readonly string[], nameOf: (category: RuledCategory, slug: string) => string, locale: string): string[] =>
  category === 'maps' ? [...slugs].sort((a, b) => compareNames(nameOf(category, a), nameOf(category, b), locale)) : sortRuleSlugs(category, slugs, locale);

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

/** Every ruling of one category with the rules behind it. */
export function Rulings({ killer, category, delta }: { killer: CompiledKiller; category: RuledCategory; delta: ScopeDifferences }): React.JSX.Element {
  const { t } = useI18n();
  const { changes, comparison, killerName, groupName, nameOf, gameLocale, editing } = usePreview();
  const [filter, setFilter] = useState<Filter>('restricted');
  const [query, setQuery] = useState('');
  const rules = category === 'maps' ? killer.maps : killer.rules[category];
  const own = useMemo(() => new Set(delta.entities.filter((difference) => difference.category === category).map(({ slug }) => slug)), [delta, category]);
  const changed = (slug: string) => changedStatus(changes, killer.killerSlug, category, slug) !== undefined;

  // Only the killer's own file has rules for these, so there is nothing to tell apart.
  const differs = COMPARE_CATEGORIES.some((compared) => compared === category);
  const sorted = (slugs: readonly string[]) => sortEntities(category, slugs, nameOf, gameLocale);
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
        <select aria-label={t('manage.show')} value={activeFilter} onChange={(e) => setFilter(e.target.value as Filter)} className={selectClass}>
          <option value="restricted">{t('manage.filter.restricted')}</option>
          {differs && <option value="own">{t('studio.killers.ownOnly')}</option>}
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
        <ul className="divide-y divide-slate-800/70 rounded-xl border border-slate-800 bg-[#0b0f19] text-xs">
          {rows.map(({ slug, status }) => (
            <li
              key={slug}
              className={`grid gap-x-3 gap-y-1.5 px-3 py-2 md:items-start ${
                // Only some rows have a button: the column is as wide for the others.
                editing ? 'md:grid-cols-[minmax(12rem,1fr)_16rem_minmax(0,2fr)]' : 'md:grid-cols-[minmax(12rem,1fr)_auto_minmax(0,2fr)]'
              }`}
            >
              <div className="flex flex-wrap items-center gap-1.5">
                <EntityChip category={category} slug={slug} onClick={editing || category === 'killer_power_addons' ? null : undefined} />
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
