import { useCallback } from 'react';
import { useNavigate, useSearch } from '@tanstack/react-router';

type PageParams = Record<string, string | undefined>;

/**
 * What is open on a page, such as its tab, kept in the address: Back from another page and a reload find it
 * open again. A change adds no entry to the history. The values are whatever the address says.
 */
export function usePageParams(): [Readonly<Record<string, unknown>>, (change: PageParams) => void] {
  const navigate = useNavigate();
  const params = useSearch({ strict: false }) as Record<string, unknown>;
  const change = useCallback(
    (next: PageParams) =>
      void navigate({ to: '.', search: (previous: Record<string, unknown>) => ({ ...previous, ...next }), replace: true, resetScroll: false } as never),
    [navigate],
  );
  return [params, change];
}
