import React, { useId } from 'react';
import { useI18n } from '../i18n';
import { useKept } from './preview/memory';
import { FOCUS_OUTLINE } from './ui';

export interface MoreListProps<T> {
  items: readonly T[];
  /** How many stay in view. One more than that is shown as well: a button would take its place. */
  limit: number;
  keyOf: (item: T) => string;
  children: (item: T) => React.ReactNode;
  /** Within the editor, keeps the list unfolded when its place is left or checked again. */
  id?: string;
  /** What is listed, for screen readers. */
  label?: string;
  className?: string;
  itemClassName?: string;
}

/** A list whose first entries are in view, with the number of the others on the button that shows them. */
export function MoreList<T>({ items, limit, keyOf, children, id, label, className = 'flex flex-wrap items-center gap-1.5', itemClassName }: MoreListProps<T>): React.JSX.Element {
  const { t } = useI18n();
  const own = useId();
  const [all, setAll] = useKept(`more:${id ?? own}`, false);
  const long = items.length > limit + 1;
  const toggle = all ? t('review.showLess') : t('common.more', { count: items.length - limit });
  return (
    <ul aria-label={label} className={className}>
      {(long && !all ? items.slice(0, limit) : items).map((item) => (
        <li key={keyOf(item)} className={itemClassName}>
          {children(item)}
        </li>
      ))}
      {long && (
        <li key="more:toggle" className={itemClassName}>
          <button
            type="button"
            aria-expanded={all}
            aria-label={label && `${toggle}: ${label}`}
            onClick={() => setAll(!all)}
            className={`rounded-md px-1.5 py-1 text-xs font-semibold text-sky-300 hover:text-sky-200 hover:underline pointer-coarse:min-h-9 ${FOCUS_OUTLINE}`}
          >
            {toggle}
          </button>
        </li>
      )}
    </ul>
  );
}
