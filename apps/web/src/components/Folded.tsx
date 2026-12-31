import React, { useEffect, useState } from 'react';
import { getCatalog, resolveEntityName } from '@rbd/catalog';
import { MAX_NAMED_KILLERS } from '@rbd/core';
import { useI18n } from '../i18n';
import { sortKillerSlugs } from '../lib/entityOrder';

/** Longer lists show only their first entries until they are asked for the rest. */
export const COLLAPSED_ENTRIES = 12;

/** Whether something is unfolded. It unfolds by itself when there is a need to, and people can still fold it. */
export function useUnfolded(isNeeded: boolean, initially = false) {
  const [isOpen, setOpen] = useState(isNeeded || initially);
  useEffect(() => {
    if (isNeeded) setOpen(true);
  }, [isNeeded]);
  return [isOpen, setOpen] as const;
}

export function FoldedList<T>({
  items,
  className,
  limit = COLLAPSED_ENTRIES,
  needs,
  children,
}: {
  items: readonly T[];
  className?: string;
  limit?: number;
  /** Tells the entries that must not stay hidden. */
  needs?: (item: T) => boolean;
  /** Renders one `li`. */
  children: (item: T, index: number) => React.ReactNode;
}): React.JSX.Element {
  const { t } = useI18n();
  const [expanded, setExpanded] = useUnfolded(needs !== undefined && items.slice(limit).some(needs));
  return (
    <>
      <ul className={className}>{(expanded ? items : items.slice(0, limit)).map(children)}</ul>
      {items.length > limit && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="text-xs font-semibold text-sky-300 hover:text-sky-200"
        >
          {expanded ? t('review.showLess') : t('review.showAll', { count: items.length })}
        </button>
      )}
    </>
  );
}

const killerLabel = (slug: string, locale: string): string => {
  const killer = getCatalog().killers[slug];
  return killer ? resolveEntityName(killer, locale) : slug;
};

/**
 * A sentence about killers. Up to ten are named in it; more are counted, and their names unfold. `text` puts
 * the names or the count into the sentence.
 */
export function KillerText({
  killers,
  locale,
  text = (who) => who,
  className,
}: {
  killers: readonly string[];
  locale: string;
  text?: (who: string) => string;
  className?: string;
}): React.JSX.Element {
  const { t } = useI18n();
  const names = sortKillerSlugs(killers, locale).map((slug) => killerLabel(slug, locale)).join(t('common.listSeparator'));
  if (killers.length <= MAX_NAMED_KILLERS) return <span className={className}>{text(names)}</span>;
  return (
    <details className={`inline-block align-top ${className ?? ''}`}>
      <summary className="cursor-pointer">{text(t('studio.killerCount', { count: killers.length }))}</summary>
      <span className="wrap-anywhere text-slate-300">{names}</span>
    </details>
  );
}
