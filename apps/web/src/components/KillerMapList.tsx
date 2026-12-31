import React, { useId, useState } from 'react';
import type { CompiledKiller } from '@rbd/core';
import { AlertTriangle, ChevronDown, MapPin } from 'lucide-react';
import { useI18n } from '../i18n';
import { killerMaps, mapName, sortMaps } from '../lib/mapRules';

/** A longer list shows its first maps, and the rest on request. */
const FOLD_ABOVE = 12;

export interface KillerMapListProps {
  killer: Pick<CompiledKiller, 'mapsRestricted' | 'mapList' | 'maps'>;
  gameLocale: string;
}

/** The maps a killer may be played on. A hotfix that takes some away or adds some is mentioned. */
export function KillerMapList({ killer, gameLocale }: KillerMapListProps): React.JSX.Element {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const listId = useId();
  const { unrestricted, allowed, hotfixed, permitted } = killerMaps(killer);
  const maps = sortMaps(allowed, gameLocale);
  const foldable = maps.length > FOLD_ABOVE;
  const shown = open ? maps : unrestricted ? [] : maps.slice(0, FOLD_ABOVE);
  const toggle = (label: string) => (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={listId}
      onClick={() => setOpen(!open)}
      className="inline-flex items-center gap-1 rounded-md border border-slate-700 bg-[#0b0f19] px-2 py-0.5 font-semibold text-slate-200 transition hover:border-slate-500"
    >
      {label}
      <ChevronDown className={`h-3.5 w-3.5 transition ${open ? 'rotate-180' : ''}`} aria-hidden="true" />
    </button>
  );

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-slate-800 pt-3 text-xs">
      <h3 className="flex items-center gap-1.5 font-bold uppercase tracking-wider text-slate-400">
        <MapPin className="h-3.5 w-3.5 text-sky-400" aria-hidden="true" />
        {t('explorer.killer.maps')}
      </h3>
      {maps.length === 0 && <p className="text-rose-300">{t('explorer.maps.none')}</p>}
      {unrestricted && toggle(t('explorer.killer.allMaps', { count: maps.length }))}
      <ul id={listId} hidden={shown.length === 0} className={shown.length === 0 ? undefined : 'flex flex-wrap gap-1.5'}>
        {shown.map((slug) => (
          <li key={slug} className="rounded-md border border-emerald-500/30 bg-emerald-950/40 px-2 py-0.5 text-emerald-200">
            {mapName(slug, gameLocale)}
          </li>
        ))}
      </ul>
      {!unrestricted && foldable && toggle(open ? t('explorer.maps.showLess') : t('explorer.maps.showAll', { count: maps.length }))}
      {(
        [
          ['explorer.maps.hotfix', hotfixed],
          ['explorer.maps.hotfixAllowed', permitted],
        ] as const
      ).map(([key, slugs]) => slugs.length > 0 && (
        <p key={key} className="flex basis-full items-start gap-1.5 text-amber-200">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0 text-amber-300" aria-hidden="true" />
          {t(key, {
            maps: sortMaps(slugs, gameLocale)
              .map((slug) => mapName(slug, gameLocale))
              .join(t('common.listSeparator')),
          })}
        </p>
      ))}
    </div>
  );
}
