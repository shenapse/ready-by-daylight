import React, { useMemo, useState } from 'react';
import { type GameCatalog, getCatalog, resolveEntityName } from '@rbd/catalog';
import { type CompiledKiller, type CompiledRuleset, POOL_CATEGORIES, type PoolCategory } from '@rbd/core';
import { useI18n } from '../i18n';
import { type ComboEntry, comboEntries, type ComboKind } from '../lib/comboRules';

function perkName(slug: string, locale: string): string {
  const perk = getCatalog().perks[slug];
  return perk ? resolveEntityName(perk, locale) : slug;
}

/** Combination bans that concern one killer's matchup, with the exceptions that lift them. */
export function ComboSection({
  ruleset,
  killer,
  locale,
  killerName,
  groupName,
  kinds,
}: {
  ruleset: CompiledRuleset;
  killer: CompiledKiller;
  locale: string;
  killerName: (slug: string) => string;
  groupName: (slug: string) => string;
  /** Defaults to every kind. */
  kinds?: readonly ComboKind[];
}): React.JSX.Element {
  const { t } = useI18n();
  const entries = useMemo(() => comboEntries(ruleset, killer).filter(({ kind }) => !kinds || kinds.includes(kind)), [ruleset, killer, kinds]);
  const separator = t('common.listSeparator');
  const comboName = (perks: string[]) => perks.map((perk) => perkName(perk, locale)).join(' + ');
  const target = ({ killer: exceptKiller, group }: { killer?: string; group?: string }) =>
    exceptKiller ? killerName(exceptKiller) : group ? t('review.target.group', { group: groupName(group) }) : t('review.target.everyone');

  return (
    <div className="space-y-3">
      <p className="text-xs leading-relaxed text-slate-400">{t('manage.review.combosIntro')}</p>
      {entries.length === 0 ? (
        <p role="status" className="py-4 text-center text-sm text-slate-400">
          {t('manage.combos.none')}
        </p>
      ) : (
        <ul className="space-y-1.5">
          {entries.map((entry: ComboEntry, index) => (
            <li
              key={`${entry.kind}|${entry.file}|${index}`}
              className="flex flex-wrap items-start justify-between gap-2 rounded-xl border border-slate-800 bg-[#0b0f19] px-3 py-2 text-xs"
            >
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-semibold text-slate-100">{comboName(entry.perks)}</span>
                  <span className="text-xs text-slate-400">{t(`review.comboKind.${entry.kind}`)}</span>
                  <span
                    className={`rounded px-1.5 py-0.5 font-mono text-xs ${
                      entry.exemptBy ? 'bg-emerald-950/60 text-emerald-300' : 'bg-rose-950/70 text-rose-300'
                    }`}
                  >
                    {entry.exemptBy ? t('manage.combo.lifted') : t('manage.combo.inForce')}
                  </span>
                </div>
                <div className="font-mono text-xs text-slate-400">{entry.file}</div>
                {entry.exceptions.length > 0 && (
                  <div className="text-xs text-slate-400">
                    {t('manage.combo.exceptions', { targets: entry.exceptions.map(target).join(separator) })}
                  </div>
                )}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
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
}: {
  ruleset: CompiledRuleset;
  locale: string;
}): React.JSX.Element {
  const { t } = useI18n();
  const catalog = getCatalog();
  const versions = catalog.versions && catalog.versions.length > 0 ? catalog.versions : [catalog.version];
  const [category, setCategory] = useState<PoolCategory>('perks');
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
  const lockedLatest = ruleset.catalogVersion === versions[versions.length - 1];

  return (
    <div className="space-y-4">
      <p className="text-xs leading-relaxed text-slate-400">{t('manage.review.poolIntro')}</p>

      <section className="space-y-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3">
        <h3 className="text-xs font-bold text-slate-200">{t('manage.pool.catalogTitle')}</h3>
        <p className="text-xs text-slate-300">{t('manage.pool.locked', { version: ruleset.catalogVersion })}</p>
        {pool.selectedFromCatalog !== ruleset.catalogVersion && (
          <p className="text-xs text-amber-200">{t('manage.pool.selectedFrom', { version: pool.selectedFromCatalog })}</p>
        )}
        {lockedLatest && <p className="text-xs text-slate-400">{t('manage.pool.upToDate')}</p>}
      </section>

      <section className="space-y-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3 text-xs text-slate-300">
        <h3 className="text-xs font-bold text-slate-200">{t('manage.pool.cutoffTitle')}</h3>
        {pool.untilChapter && <p>{t('manage.pool.untilChapter', { chapter: chapterName(pool.untilChapter) })}</p>}
        {pool.untilDate && <p>{t('manage.pool.untilDate', { date: pool.untilDate })}</p>}
        {!pool.untilChapter && !pool.untilDate && <p>{t('manage.pool.noCutoff')}</p>}
        {pool.excludeChapters.length > 0 && (
          <p>{t('manage.pool.excludeChapters', { chapters: pool.excludeChapters.map(chapterName).join(t('common.listSeparator')) })}</p>
        )}
      </section>

      <section className="space-y-3 rounded-xl border border-slate-800 bg-[#0b0f19] p-3">
        <h3 className="text-xs font-bold text-slate-200">{t('manage.pool.listsTitle')}</h3>
        <div className="flex flex-wrap items-end gap-2">
          <label className="space-y-1 text-xs text-slate-400">
            <span>{t('manage.pool.category')}</span>
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as PoolCategory)}
              className="block rounded-xl border border-slate-700 bg-[#111623] px-3 py-1.5 text-xs text-slate-100"
            >
              {POOL_CATEGORIES.map((option) => (
                <option key={option} value={option}>
                  {t(`manage.poolCategory.${option}`)}
                </option>
              ))}
            </select>
          </label>
        </div>
        {(
          [
            ['include', included, t('manage.pool.included', { count: included.length })],
            ['disable', disabled, t('manage.pool.disabled', { count: disabled.length })],
            ...(category === 'maps' && pool.mapList?.list === 'whitelist'
              ? ([['whitelist', pool.mapList.slugs, t('manage.pool.mapWhitelist', { count: pool.mapList.slugs.length })]] as const)
              : []),
          ] as const
        ).map(([list, entries, title]) => (
          <div key={list} className="space-y-1">
            <h4 className="text-xs font-bold text-slate-300">{title}</h4>
            {entries.length === 0 ? (
              <p className="text-xs text-slate-400">{t('common.none')}</p>
            ) : (
              <ul className="flex flex-wrap gap-1.5">
                {entries.map((entry) => (
                  <li key={entry} className="flex items-center gap-1.5 rounded-lg border border-slate-800 px-2 py-1 text-xs text-slate-200">
                    <span>{name(entry)}</span>
                    <span className="font-mono text-xs text-slate-400">{entry}</span>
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
