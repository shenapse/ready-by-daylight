import type { KillerDiff } from '@rbd/core';

export interface KillerDiffGroup {
  killers: string[];
  /** What changes for each of them. Its own `killerSlug` is that of the first. */
  diff: KillerDiff;
}

/** Without the order of keys and entries, which differs between killers and means nothing. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).sort().join()}]`;
  if (value !== null && typeof value === 'object') {
    return `{${Object.entries(value)
      .filter(([, entry]) => entry !== undefined)
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
      .sort()
      .join()}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

/** Killers for whom exactly the same changes, together. Any difference at all keeps them apart. */
export function groupKillerDiffs(diffs: readonly KillerDiff[], unavailable: readonly string[] = []): KillerDiffGroup[] {
  const groups = new Map<string, KillerDiffGroup>();
  for (const diff of diffs) {
    const { killerSlug, killerName: _, ...changes } = diff;
    const key = `${unavailable.includes(killerSlug)}|${canonical(changes)}`;
    const group = groups.get(key);
    if (group) group.killers.push(killerSlug);
    else groups.set(key, { killers: [killerSlug], diff });
  }
  return [...groups.values()];
}
