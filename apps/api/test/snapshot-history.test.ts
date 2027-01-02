import { describe, expect, it } from 'vitest';
import { expiredHistory, type HistoryEntry, maxHistory, SNAPSHOT_HISTORY } from '../src/snapshot-history.js';
import type { SnapshotVia } from '../src/types.js';

const MINUTE = 60_000;
const { personalMax, orgMax, recent } = SNAPSHOT_HISTORY;

interface Write {
  via?: SnapshotVia;
  by?: string | null;
  /** Minutes since the version before. */
  after?: number;
  /** Revisions in between that are not in the history. */
  skipped?: number;
}

/** A history out of writes, oldest first. Each version is named after its revision. */
function history(writes: Write[]): HistoryEntry[] {
  let revision = 0;
  let time = 0;
  return writes
    .map(({ via = 'mcp', by = 'ann', after = 1, skipped = 0 }) => {
      revision += 1 + skipped;
      time += after * MINUTE;
      return { id: `r${revision}`, revision, via, created_by_user_id: by, created_at: time };
    })
    .reverse();
}
const uploads = (count: number): Write[] => Array.from({ length: count }, () => ({ via: 'upload' as const }));
const expired = (writes: Write[], max: number = orgMax) => expiredHistory(history(writes), max).sort();

describe('the history of a project', () => {
  it('holds 20 versions of a personal project and 40 of an organization project', () => {
    expect([maxHistory({ org_id: null }), maxHistory({ org_id: 'org' })]).toEqual([20, 40]);
    for (const max of [personalMax, orgMax]) {
      expect(expired(uploads(max), max)).toEqual([]);
      expect(expired(uploads(max + 2), max)).toEqual(['r1', 'r2']);
    }
    expect(expired([])).toEqual([]);
  });

  it('never thins out the 10 newest versions', () => {
    expect(expired(Array.from({ length: recent }, () => ({})))).toEqual([]);
    // The eleventh was carried on by the tenth.
    expect(expired(Array.from({ length: recent + 1 }, () => ({})))).toEqual(['r1']);
  });

  it('keeps the last of a run of edits by an agent', () => {
    expect(expired([{}, {}, {}, ...uploads(recent)])).toEqual(['r1', 'r2']);
  });

  it('ends a run after 30 minutes, with another person, and with any other write', () => {
    expect(expired([{}, { after: 29.99 }, ...uploads(recent)])).toEqual(['r1']);
    expect(expired([{}, { after: 30 }, ...uploads(recent)])).toEqual([]);
    expect(expired([{}, { by: 'bob' }, ...uploads(recent)])).toEqual([]);
    expect(expired([{}, { via: 'restore' }, {}, ...uploads(recent)])).toEqual([]);
    // Accounts that were deleted are not known to be the same.
    expect(expired([{ by: null }, { by: null }, ...uploads(recent)])).toEqual([]);
    // What was in between had errors or was deleted, and may have been anybody's.
    expect(expired([{}, { skipped: 1 }, ...uploads(recent)])).toEqual([]);
  });

  it('thins out nothing but edits by agents', () => {
    for (const via of ['upload', 'github', 'restore', 'copy', 'publish', 'create'] as const) {
      expect(expired([{ via }, { via }, ...uploads(recent)])).toEqual([]);
    }
  });

  it('thins out before it counts, and comes to the same result write by write', () => {
    const writes = [...uploads(5), ...Array.from({ length: 30 }, (): Write => ({})), ...uploads(recent)];
    expect(expired(writes, personalMax)).toHaveLength(29);
    let kept: HistoryEntry[] = [];
    for (const entry of history(writes).reverse()) {
      kept = [entry, ...kept];
      const gone = new Set(expiredHistory(kept, personalMax));
      kept = kept.filter(({ id }) => !gone.has(id));
    }
    const once = new Set(expired(writes, personalMax));
    // The limit is never reached here, so nothing that had to go early is missing.
    expect(kept.map(({ id }) => id)).toEqual(history(writes).filter(({ id }) => !once.has(id)).map(({ id }) => id));
  });
});
