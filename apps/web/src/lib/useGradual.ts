import { startTransition, useEffect, useState } from 'react';

/** More than two screens on any device. */
export const FIRST_ENTRIES = 24;
const STEP = 60;

/**
 * How many entries of a long list to render: enough for the first screens at once, then the rest without
 * being asked, so that the browser's search and links find everything. Entries are only ever added at
 * the end. Another `key`, such as another filter, starts anew.
 */
export function useGradual(total: number, key: string): number {
  const [state, setState] = useState({ key, count: FIRST_ENTRIES });
  const count = state.key === key ? state.count : FIRST_ENTRIES;
  useEffect(() => {
    if (count >= total) return;
    // After the browser has painted what is there.
    const timer = window.setTimeout(() => startTransition(() => setState({ key, count: count + STEP })));
    return () => window.clearTimeout(timer);
  }, [key, count, total]);
  return count;
}
