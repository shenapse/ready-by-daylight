import type { HotfixLogEntry } from '@rbd/core';

/** A step of the history, with every killer for whom it was the same. */
export interface GroupedLogEntry {
  entry: HotfixLogEntry;
  /** Empty for what is not about single killers. */
  killers: string[];
}

/** Puts the entries for single killers together that say the same about the same entity. */
export function groupLogEntries(entries: readonly HotfixLogEntry[]): GroupedLogEntry[] {
  const groups = new Map<string, GroupedLogEntry>();
  entries.forEach((entry, index) => {
    if (!('category' in entry) || entry.killer === undefined) return void groups.set(String(index), { entry, killers: [] });
    const { change, category, slug, verdict, reason, killer } = entry;
    const previous = 'previous' in entry ? entry.previous : undefined;
    const key = JSON.stringify([change, category, slug, verdict, reason, previous?.verdict, previous?.reason]);
    const group = groups.get(key);
    if (group) group.killers.push(killer);
    else groups.set(key, { entry, killers: [killer] });
  });
  return [...groups.values()];
}
