import React, { useEffect, useMemo, useRef } from 'react';
import { compareNames } from '@rbd/catalog';
import { lookupEntity, type RuledCategory, type RuleStatus } from '@rbd/core';
import { Ban, CircleCheck, CircleDashed, Search } from 'lucide-react';
import { useI18n } from '../../i18n';
import { allowedMatchups } from '../../lib/entityImpact';
import { findLookupEntry, isOffering, LOOKUP_FILTERS, LOOKUP_KINDS, lookupEntries, type LookupEntry, lookupFilterOf, searchLookup } from '../../lib/lookup';
import { changedStatus } from '../../lib/projectPreview';
import { RuleChecks, StatusBadge } from '../RuleChecks';
import { SearchInput } from '../SearchInput';
import { Badge, Button, Notice, Panel, StateText } from '../ui';
import { usePreview } from './context';
import { PerkCombosEditor } from './edit/ComboEditor';
import { chipToggleClass } from './edit/fields';
import { EntityRulesEditor } from './edit/RuleEditor';
import { KeptDetails, useKept, useKeptScroll } from './memory';
import { categoryLabel, ComboChips, comboLabel, EntityChip, FoldedKillers, GroupChips, KillerChip, selectClass, useLookupLabel, useOfferingUser } from './parts';
import { BELOW_HEADERS } from './SectionNav';

/** More than this many are not worth scrolling through: searching is quicker. */
const LISTED = 200;

/** From one perk, item, add-on, offering or map to every killer's ruling on it. */
export function EquipmentTab(): React.JSX.Element {
  const { t } = useI18n();
  const { search, editing } = usePreview();
  const found = findLookupEntry(search.category, search.entity);
  // Everything about a power add-on is on the page of its killer.
  const selected = found?.kind === 'killer_power_addons' ? undefined : found;
  return (
    <div className="space-y-4">
      <div data-part-top className={`!m-0 h-0 ${BELOW_HEADERS}`} />
      <Lookup selected={selected} />
      {selected ? <EntityPage key={`${selected.kind}-${selected.slug}`} entry={selected} editing={editing !== null} /> : <Notice>{t('studio.equipment.choose')}</Notice>}
    </div>
  );
}

const lookupId = ({ kind, slug }: LookupEntry) => `${kind}:${slug}`;

/** Searches everything by name, or lists one kind. Once something is chosen, one line is left of it. */
function Lookup({ selected }: { selected: LookupEntry | undefined }): React.JSX.Element {
  const { t } = useI18n();
  const { search, go, gameLocale, nameOf } = usePreview();
  const lookupLabel = useLookupLabel();
  const filter = lookupFilterOf(search);
  const [query, setQuery] = useKept('lookup:query', '');
  // The results are unfolded for one entity: choosing another one, or following a link to it, folds them.
  const [unfoldedFor, setUnfoldedFor] = useKept<string | null>('lookup:unfolded', null);
  const folded = selected !== undefined && unfoldedFor !== lookupId(selected);
  const change = useRef<HTMLSpanElement>(null);
  const chosen = useRef(false);
  useEffect(() => {
    // The button that was pressed is gone with the results.
    if (folded && chosen.current) change.current?.querySelector('button')?.focus({ preventScroll: true });
    chosen.current = false;
  }, [folded, selected]);

  const matches = useMemo(() => {
    const found = searchLookup(query, filter, gameLocale) ?? (filter === 'all' ? null : lookupEntries().filter(({ kind }) => kind === filter));
    if (!found) return null;
    const name = new Map(found.map((entry) => [entry, nameOf(entry.categories[0]!, entry.slug)]));
    const byKind = new Map(LOOKUP_KINDS.map((kind) => [kind, found.filter((entry) => entry.kind === kind).sort((a, b) => compareNames(name.get(a)!, name.get(b)!, gameLocale))]));
    return { count: found.length, byKind };
  }, [query, filter, gameLocale, nameOf]);
  const list = useKeptScroll<HTMLDivElement>(`lookup:${filter}:${query}`);

  if (folded) {
    return (
      <Panel title={t('studio.equipment.heading')}>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="text-slate-400">{t('studio.equipment.selected')}</span>
          <EntityChip category={selected.categories[0]!} slug={selected.slug} onClick={null} />
          <span className="text-slate-400">{lookupLabel(selected.kind)}</span>
          <span ref={change} className="sm:ml-auto">
            <Button icon={Search} aria-expanded={false} onClick={() => setUnfoldedFor(lookupId(selected))}>
              {matches && query.trim() ? t('studio.equipment.backToResults', { query: query.trim(), count: matches.count }) : t('studio.equipment.change')}
            </Button>
          </span>
        </div>
      </Panel>
    );
  }
  const pick = (entry: LookupEntry) => {
    chosen.current = true;
    setUnfoldedFor(null);
    const [category] = entry.categories;
    if (entry.kind === 'killer_power_addons') go.entity(category!, entry.slug);
    // The filter stays as it is, also one that came from the category of the address.
    else go.select({ filter: filter === 'all' ? undefined : filter, category, entity: entry.slug });
  };
  let room = LISTED;
  return (
    <Panel
      title={t('studio.equipment.heading')}
      description={t('studio.equipment.note')}
      actions={selected && <Button onClick={() => setUnfoldedFor(null)}>{t('studio.equipment.fold')}</Button>}
    >
      <SearchInput value={query} onChange={setQuery} placeholder={t('studio.equipment.search')} />
      <div role="group" aria-label={t('studio.equipment.filter')} className="flex flex-wrap gap-1.5">
        {LOOKUP_FILTERS.map((option) => (
          <button
            key={option}
            type="button"
            aria-pressed={option === filter}
            // A selection stays: the filter is only about what is listed.
            onClick={() => go.select({ filter: option === 'all' ? undefined : option, ...(selected === undefined && { category: undefined, entity: undefined }) })}
            className={`min-h-8 pointer-coarse:min-h-10 ${chipToggleClass(option === filter)}`}
          >
            {lookupLabel(option)}
          </button>
        ))}
      </div>
      {!matches ? (
        <p className="text-xs text-slate-400">{t('studio.equipment.start')}</p>
      ) : matches.count === 0 ? (
        <div role="status" className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
          {t('common.noMatches', { query: query.trim() })}
          {filter !== 'all' && <Button onClick={() => go.select({ filter: undefined, ...(selected === undefined && { category: undefined }) })}>{t('studio.equipment.searchAll')}</Button>}
        </div>
      ) : (
        <>
          <p role="status" className="text-xs text-slate-400">
            {t('studio.equipment.found', { count: matches.count })}
          </p>
          <div {...list} className="max-h-[50vh] space-y-3 overflow-y-auto p-1">
            {[...matches.byKind].map(([kind, entries]) => {
              const shown = entries.slice(0, room);
              room -= shown.length;
              return (
                shown.length > 0 && (
                  <section key={kind} aria-label={lookupLabel(kind)} className="space-y-1.5">
                    {filter === 'all' && (
                      <h3 className="text-xs font-bold text-slate-300">
                        {lookupLabel(kind)} ({entries.length})
                      </h3>
                    )}
                    {kind === 'killer_power_addons' && <p className="text-xs text-slate-400">{t('studio.equipment.powerNote')}</p>}
                    {kind === 'offerings' ? (
                      <OfferingResults entries={shown} selected={selected} onPick={pick} />
                    ) : (
                      <div className="flex flex-wrap gap-1.5">
                        {shown.map((entry) => (
                          <EntityChip key={entry.slug} category={entry.categories[0]!} slug={entry.slug} pressed={entry === selected} onClick={() => pick(entry)} />
                        ))}
                      </div>
                    )}
                  </section>
                )
              );
            })}
          </div>
        </>
      )}
      {matches && matches.count > LISTED && <p className="text-xs text-slate-400">{t('studio.equipment.more', { count: matches.count - LISTED })}</p>}
    </Panel>
  );
}

/** Each offering once, with who can use it and how it fares for each of them: the two may differ. */
function OfferingResults({ entries, selected, onPick }: { entries: readonly LookupEntry[]; selected: LookupEntry | undefined; onPick: (entry: LookupEntry) => void }): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset } = usePreview();
  const allowed = useMemo(
    () => ({ killer_offerings: allowedMatchups(ruleset, 'killer_offerings'), survivor_offerings: allowedMatchups(ruleset, 'survivor_offerings') }),
    [ruleset],
  );
  return (
    <ul className="divide-y divide-slate-800/70">
      {entries.map((entry) => (
        <li key={entry.slug} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-xs">
          <EntityChip category={entry.categories[0]!} slug={entry.slug} pressed={entry === selected} onClick={() => onPick(entry)} />
          <span className="flex flex-wrap gap-x-3 gap-y-1">
            {entry.categories.filter(isOffering).map((category) => {
              const { counts, total } = allowed[category];
              const count = counts.get(entry.slug) ?? 0;
              const state = count === 0 ? 'none' : count === total ? 'all' : 'some';
              return (
                <StateText key={category} tone={state === 'all' ? 'good' : state === 'none' ? 'bad' : 'neutral'} icon={state === 'all' ? CircleCheck : state === 'none' ? Ban : CircleDashed}>
                  {t(`studio.offerings.side.${category === 'killer_offerings' ? 'killer' : 'survivor'}`)}: {t(`studio.offerings.state.${state}`, { count, total })}
                </StateText>
              );
            })}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** What is decided about one entity: while editing, the verdict and the edits first, the rest once asked for. */
function EntityPage({ entry: { slug, categories }, editing }: { entry: LookupEntry; editing: boolean }): React.JSX.Element {
  const { t } = useI18n();
  const { editing: draft } = usePreview();
  const offeringUser = useOfferingUser();
  const [category] = categories;
  const isPerk = category === 'survivor_perks' || category === 'killer_perks';
  const rulings = categories.map((each) => <EntityRulings key={each} category={each} slug={slug} user={offeringUser({ kind: 'general' }, each)} />);
  if (!editing) return <>{rulings}</>;
  const unsavedCombos = draft?.changes.some(({ subject }) => subject.kind === 'combo' && subject.perks.includes(slug)) ?? false;
  const fold = 'rounded-2xl border border-slate-800 bg-[#111623] p-3';
  const summary = 'cursor-pointer text-sm font-bold text-slate-100';
  return (
    <>
      <EntityRulesEditor categories={categories} slug={slug} />
      {isPerk && (
        <KeptDetails id="lookup:combos" open={unsavedCombos} className={fold}>
          <summary className={summary}>{t('studio.equipment.combosFold')}</summary>
          <div className="pt-3">
            <PerkCombosEditor category={category} slug={slug} />
          </div>
        </KeptDetails>
      )}
      <KeptDetails id="lookup:rulings" className={fold}>
        <summary className={summary}>{t('studio.equipment.rulingsFold')}</summary>
        <div className="space-y-4 pt-3">{rulings}</div>
      </KeptDetails>
    </>
  );
}

function EntityRulings({ category, slug, user }: { category: RuledCategory; slug: string; user?: string }): React.JSX.Element {
  const { t } = useI18n();
  const { ruleset, editing, changes, comparison, nameOf, killerName, groupName, gameLocale } = usePreview();
  const kept = `rulings:${category}:${slug}`;
  const [group, setGroup] = useKept(`${kept}:group`, '');
  const [status, setStatus] = useKept<RuleStatus | ''>(`${kept}:status`, '');
  const [changedOnly, setChangedOnly] = useKept(`${kept}:changed`, false);
  const { verdicts, baseline, combos } = useMemo(() => lookupEntity(ruleset, category, slug), [ruleset, category, slug]);
  const changed = (killerSlug: string) => changedStatus(changes, killerSlug, category, slug) !== undefined;
  const rows = verdicts
    .filter(
      (row) =>
        (group === '' || (group === '-' ? row.groupSlugs.length === 0 : row.groupSlugs.includes(group))) &&
        (status === '' || row.status === status) &&
        (!changedOnly || !comparison || changed(row.killerSlug)),
    )
    .sort((a, b) => compareNames(killerName(a.killerSlug), killerName(b.killerSlug), gameLocale));
  const count = (wanted: RuleStatus) => verdicts.filter((row) => row.status === wanted).length;
  return (
    <>
      <Panel title={nameOf(category, slug)} description={user ?? categoryLabel(t, category)}>
        {/* While editing, the verdict beside the rules says this already. */}
        {!editing && (
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <Badge tone="good">{t('explorer.killer.allowedCount', { count: count('allowed') })}</Badge>
            <Badge tone="bad">{t('explorer.killer.bannedCount', { count: count('banned') })}</Badge>
            {count('out_of_pool') > 0 && <Badge>{t('review.status.out_of_pool')}</Badge>}
          </div>
        )}
        {!editing && baseline && (
          <div className="flex flex-wrap items-start gap-2 text-xs">
            <span className="text-slate-400">{t('explorer.tab.general')}:</span>
            <StatusBadge status={baseline.status} />
            <RuleChecks status={baseline.status} provenance={baseline.provenance} killerName={killerName} groupName={groupName} />
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <select aria-label={t('explorer.tab.groups')} value={group} onChange={(e) => setGroup(e.target.value)} className={selectClass}>
            <option value="">{t('studio.equipment.allGroups')}</option>
            {ruleset.groups.map((option) => (
              <option key={option.slug} value={option.slug}>
                {groupName(option.slug)}
              </option>
            ))}
            <option value="-">{t('studio.noGroup')}</option>
          </select>
          <select aria-label={t('manage.col.status')} value={status} onChange={(e) => setStatus(e.target.value as RuleStatus | '')} className={selectClass}>
            <option value="">{t('studio.equipment.allStatuses')}</option>
            {(['allowed', 'banned', 'out_of_pool'] as const).map((option) => (
              <option key={option} value={option}>
                {t(`review.status.${option}`)}
              </option>
            ))}
          </select>
          {comparison && (
            <label className="inline-flex items-center gap-1.5 text-xs text-slate-200">
              <input type="checkbox" checked={changedOnly} onChange={(e) => setChangedOnly(e.target.checked)} />
              {t('studio.changedOnly')}
            </label>
          )}
        </div>
        {rows.length === 0 ? (
          <p role="status" className="py-3 text-center text-sm text-slate-400">
            {t('common.none')}
          </p>
        ) : (
          <ul className="divide-y divide-slate-800/70 text-xs">
            {rows.map((row) => (
              <li key={row.killerSlug} className="grid gap-x-3 gap-y-1.5 py-2 md:grid-cols-[minmax(14rem,1fr)_auto_minmax(0,2fr)] md:items-start">
                <div className="flex flex-wrap items-center gap-1.5">
                  <KillerChip slug={row.killerSlug} muted={row.killerStatus !== 'allowed'} />
                  <GroupChips slugs={row.groupSlugs} />
                  {row.killerStatus === 'banned' && <Badge tone="bad">{t('studio.killerBanned')}</Badge>}
                  {changed(row.killerSlug) && <Badge tone="warning">{t(`studio.changed.${row.status}`)}</Badge>}
                </div>
                <div className="pt-0.5">
                  <StatusBadge status={row.status} />
                </div>
                <div className="min-w-0 pt-0.5">
                  <RuleChecks status={row.status} provenance={row.provenance} killerName={killerName} groupName={groupName} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {(category === 'survivor_perks' || category === 'killer_perks') && (
        <Panel title={t('studio.equipment.combos')}>
          {combos.length === 0 ? (
            <p className="text-xs text-slate-400">{t('studio.equipment.noCombos')}</p>
          ) : (
            <ul className="divide-y divide-slate-800/70 text-xs">
              {combos.map(({ kind, perks, sources, killers, baseline: general, liftedFor }) => (
                <li key={`${kind}-${perks.join('+')}`} className="space-y-1.5 py-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <ComboChips kind={kind} perks={perks} tone="banned" />
                    <span className="text-xs text-slate-400">{comboLabel(t, kind)}</span>
                    {general && <Badge>{t('explorer.tab.general')}</Badge>}
                  </div>
                  {sources.map(({ provenance, killers: affected }) => (
                    <div key={provenance?.file} className="flex flex-wrap items-start gap-2">
                      <span className="pt-1 font-mono text-xs text-slate-400">{provenance?.file}</span>
                      <FoldedKillers slugs={affected} />
                    </div>
                  ))}
                  {killers.length === 0 && <p className="text-slate-400">{t('studio.equipment.comboUnused')}</p>}
                  {liftedFor.length > 0 && (
                    <div className="flex flex-wrap items-start gap-2">
                      <span className="pt-1 text-emerald-300">{t('manage.outcome.exempt')}</span>
                      <FoldedKillers slugs={liftedFor} />
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Panel>
      )}
    </>
  );
}
