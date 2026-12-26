import React from 'react';
import type { EntityCategory } from '@rbd/catalog';
import { useI18n } from '../../../i18n';
import { createSlugFilter } from '../../../lib/entitySearch';
import { SearchInput } from '../../SearchInput';
import { usePreview } from '../context';
import { useKept } from '../memory';
import { ToggleChip } from './fields';

/** A shorter list is read at a glance. */
const SEARCHED_FROM = 13;

/** A list of entries with a search of its own once it is long. Searching hides entries and changes nothing. */
export function FilteredEntries({
  id,
  category,
  slugs,
  facets = [],
  children,
}: {
  /** Names the list within the editor, which keeps the search until the author is back. */
  id: string;
  /** Every kind the list mixes. */
  category: EntityCategory | EntityCategory[];
  slugs: readonly string[];
  /** Other ways to narrow the list. One that would keep all entries, or none, is not offered. */
  facets?: readonly { label: string; has: (slug: string) => boolean }[];
  children: (shown: (slug: string) => boolean) => React.ReactNode;
}): React.JSX.Element {
  const { t } = useI18n();
  const { gameLocale } = usePreview();
  const [query, setQuery] = useKept(`filter:${id}`, '');
  const [facet, setFacet] = useKept<string | null>(`facet:${id}`, null);
  const searched = slugs.length >= SEARCHED_FROM;
  const offered = searched ? facets.filter(({ has }) => slugs.some(has) && !slugs.every(has)) : [];
  const chosen = offered.find(({ label }) => label === facet);
  const matches = searched ? createSlugFilter(query, category, slugs, gameLocale) : null;
  const shown = (slug: string) => (!matches || matches(slug)) && (!chosen || chosen.has(slug));
  const found = slugs.filter(shown).length;
  return (
    <>
      {searched && (
        <div className="flex flex-wrap items-center gap-2 pt-1">
          <SearchInput value={query} onChange={setQuery} placeholder={t('studio.edit.filter.label')} className="min-w-48 flex-1 sm:max-w-sm" />
          {offered.map(({ label }) => (
            <ToggleChip key={label} pressed={label === facet} onClick={() => setFacet(label === facet ? null : label)}>
              {label}
            </ToggleChip>
          ))}
          <span role="status" className="text-xs text-slate-400">
            {t('studio.edit.filter.count', { shown: found, total: slugs.length })}
          </span>
        </div>
      )}
      {children(shown)}
    </>
  );
}
