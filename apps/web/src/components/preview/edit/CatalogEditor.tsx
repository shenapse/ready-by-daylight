import React from 'react';
import { type GameCatalog, getCatalog } from '@rbd/catalog';
import { mutateCatalogVersion } from '@rbd/core';
import { useI18n } from '../../../i18n';
import { catalogChoices } from '../../../lib/ruleEditing';
import { usePreview } from '../context';
import { selectClass } from '../parts';

/** The game data the ruleset is locked to (`catalog_version` in `manifest.yaml`). */
export function CatalogEditor({ catalog = getCatalog() }: { catalog?: GameCatalog }): React.JSX.Element | null {
  const { t } = useI18n();
  const { ruleset, editing } = usePreview();
  if (!editing) return null;
  const { catalogVersion, pool } = ruleset;
  // All versions of the software, not of `editing.catalog`, which ends at the locked one.
  const choices = catalogChoices(catalog, ruleset);
  return (
    <div className="space-y-2 rounded-xl border border-slate-800 bg-[#0b0f19] p-3 text-xs">
      <label className="flex flex-wrap items-center gap-2 font-semibold text-slate-300">
        {t('manage.pool.catalogTitle')}
        <select
          value={catalogVersion}
          onChange={(e) => {
            const version = e.target.value;
            editing.apply(t('studio.edit.did.catalog', { version }), (files) => mutateCatalogVersion(files, version, catalog));
          }}
          className={`${selectClass} py-1`}
        >
          {choices.map(({ version, available }) => (
            <option key={version} value={version} disabled={!available}>
              {version === catalog.version ? t('studio.edit.catalog.newest', { version }) : version}
            </option>
          ))}
        </select>
      </label>
      {pool.selectedFromCatalog !== catalogVersion && <p className="text-amber-200">{t('manage.pool.selectedFrom', { version: pool.selectedFromCatalog })}</p>}
      <p className="text-[11px] text-slate-400">{t('studio.edit.catalog.note')}</p>
      {choices.length === 1 && <p className="text-[11px] text-slate-400">{t('studio.edit.catalog.only')}</p>}
      {choices.some(({ available }) => !available) && <p className="text-[11px] text-slate-400">{t('studio.edit.catalog.tooOld', { version: pool.selectedFromCatalog })}</p>}
    </div>
  );
}
