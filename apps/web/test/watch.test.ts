import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BuildLoadout } from '@rbd/core';
import type { BuildSheetMetadataPayload } from '@rbd/sheet';
import { UI_LOCALES } from '../src/i18n/index.js';
import {
  ApiClientError,
  buildToReconcile,
  deleteWatchBuild,
  listWatchlists,
  updateWatchBuild,
} from '../src/lib/api.js';
import { normalizeRoster, openBuild } from '../src/lib/buildState.js';
import { relativeTime } from '../src/lib/relativeTime.js';
import type { WatchBuild, WatchHistoryEntry, WatchlistSummary } from '../src/lib/types.js';
import {
  buildFromCrafter,
  canonicalBuild,
  checkBuildsCommand,
  describeHistory,
  describeModeChange,
  diffBuilds,
  groupByTarget,
  parseTargetPath,
  preferredWatchlist,
  readSheets,
  renamedBuild,
  sameBuild,
  sheetMismatch,
  sortWatchlists,
  suggestBuildTitle,
  targetOfPickerValue,
  targetPath,
  watchCurl,
  watchFixState,
  watchState,
} from '../src/lib/watch.js';
import { inviteOutcome } from '../src/pages/WatchInvitePage.js';
import { parseWatchlistSearch } from '../src/pages/WatchlistPage.js';

const nurse = (perks: string[] = [], playerLabel?: string): BuildLoadout =>
  ({ mode: 'solo_killer', killer: { killerSlug: 'the_nurse', perks, addons: [], playerLabel } }) as unknown as BuildLoadout;

const survivor = (perk: string) => ({ perks: [perk], addons: [] });
/** A Survivor squad of `count` players carrying no loadout. */
const emptySquad = (count: number): BuildLoadout =>
  ({
    mode: 'survivor_squad',
    againstKillerSlug: null,
    survivors: Array.from({ length: count }, () => ({ perks: [], addons: [] })),
  }) as unknown as BuildLoadout;
const fullSquad = {
  mode: 'full_squad',
  killer: { killerSlug: 'the_nurse', perks: ['corrupt_intervention'], addons: [], playerLabel: 'Ana' },
  survivors: ['adrenaline', 'sprint_burst', 'lithe', 'kindred'].map(survivor),
} as unknown as BuildLoadout;

const list = (id: string, over: Partial<WatchlistSummary> = {}): WatchlistSummary =>
  ({
    id,
    name: id,
    status: 'active',
    notifyMode: 'regression',
    totalBuilds: 2,
    invalidBuilds: 0,
    updatedAt: 1,
    target: { path: '/rules/org/cup' },
    ...over,
  }) as unknown as WatchlistSummary;

describe('relativeTime', () => {
  const now = Date.UTC(2026, 0, 31);
  const ago = (seconds: number, locale = 'en') => relativeTime(now - seconds * 1000, locale, now);

  it('uses the largest whole unit, in both directions', () => {
    expect(ago(59)).toBe('now');
    expect(ago(60)).toBe('1 minute ago');
    expect(ago(2 * 3600 - 1)).toBe('1 hour ago');
    expect(ago(86_400)).toBe('yesterday');
    expect(ago(15 * 86_400)).toBe('2 weeks ago');
    expect(ago(-3 * 86_400)).toBe('in 3 days');
    // A server clock slightly ahead.
    expect(ago(-120)).toBe('now');
  });

  it('follows the language', () => {
    expect(ago(2 * 3600, 'ja')).toBe('2 時間前');
  });
});

describe('watchlists', () => {
  it('shows one state per list, the most urgent one', () => {
    expect(watchState(list('a', { status: 'target_ended', invalidBuilds: 1 } as Partial<WatchlistSummary>))).toBe('ended');
    expect(watchState({ ...list('a', { invalidBuilds: 1 }), uncheckedBuilds: 1 })).toBe('broken');
    expect(watchState({ ...list('a'), uncheckedBuilds: 1 })).toBe('unchecked');
    expect(watchState(list('a'))).toBe('valid');
    expect(watchState(list('a', { lastEvaluatedAt: null }))).toBe('unchecked');
    expect(watchState(list('a', { totalBuilds: 0 }))).toBe('empty');
    expect(watchState(list('a', { totalBuilds: 0, notifyMode: 'ruleset_updates' }))).toBe('pings_only');
  });

  it('puts broken lists first, then the latest change', () => {
    const lists = [list('old'), list('new', { updatedAt: 5 }), list('broken', { invalidBuilds: 1 })];
    expect(sortWatchlists(lists).map(({ id }) => id)).toEqual(['broken', 'new', 'old']);
  });

  it('preselects a list of the same rules with room left', () => {
    const lists = [list('other', { target: { path: '/e/x' } } as Partial<WatchlistSummary>), list('a'), list('b')];
    const { matching, others } = groupByTarget(lists, { type: 'ruleset', orgSlug: 'org', rulesetSlug: 'cup' });
    expect(others.map(({ id }) => id)).toEqual(['other']);
    expect(preferredWatchlist(matching, 'b', () => false)).toBe('b');
    expect(preferredWatchlist(matching, 'b', ({ id }) => id === 'b')).toBe('a');
    expect(preferredWatchlist(matching, null, () => true)).toBeNull();
    expect(groupByTarget(lists, null).matching).toEqual([]);
  });

  it('reads targets back from their pages and from the ruleset picker', () => {
    for (const path of ['/rules/org/cup', '/e/abc']) expect(targetPath(parseTargetPath(path)!)).toBe(path);
    for (const path of [null, '', '/rules/org', '/e/abc/craft', '/other/x']) expect(parseTargetPath(path)).toBeNull();
    expect(targetOfPickerValue('public:org/cup')).toEqual({ type: 'ruleset', orgSlug: 'org', rulesetSlug: 'cup' });
    expect(targetOfPickerValue('event:abc')).toEqual({ type: 'ephemeral_ruleset', id: 'abc' });
    expect(targetOfPickerValue('sandbox')).toBeNull();
  });

  it('ignores unknown tabs and filters in the address', () => {
    expect(parseWatchlistSearch({ tab: 'team', filter: 'violations' })).toMatchObject({ tab: 'team', filter: 'violations' });
    const { tab, filter } = parseWatchlistSearch({ tab: 'x', filter: 3 });
    expect([tab, filter]).toEqual([undefined, undefined]);
  });
});

describe('build changes', () => {
  it('names the slots, the Killer and the player that changed', () => {
    const diff = diffBuilds(nurse(['corrupt_intervention'], 'Ana'), nurse(['lethal_pursuer'], 'Bo'), 'en');
    expect(diff.mode).toBeNull();
    expect(diff.slots).toHaveLength(1);
    expect(diff.slots[0]).toMatchObject({ slot: { role: 'killer', slotType: 'perk' } });
    expect(diff.slots[0]!.before).not.toBeNull();
    expect(diff.slots[0]!.after).not.toBeNull();
    expect(diff.labels).toEqual([{ player: { role: 'killer' }, before: 'Ana', after: 'Bo' }]);

    const other = { mode: 'solo_killer', killer: { killerSlug: 'the_trapper', perks: [], addons: [] } } as unknown as BuildLoadout;
    expect(diffBuilds(nurse(), other, 'en').slots.map(({ slot }) => slot.slotType)).toEqual(['character']);
  });

  it('finds nothing between equal builds, however they are written', () => {
    expect(diffBuilds(nurse(), canonicalBuild(nurse([], '  ')), 'en')).toEqual({ mode: null, teamSize: null, slots: [], labels: [] });
    expect(sameBuild(nurse(), nurse([], ' '))).toBe(true);
    expect(sameBuild(nurse(), nurse(['lethal_pursuer']))).toBe(false);
  });

  it('reports a changed team size, even when the added or removed Survivors carry no loadout', () => {
    const grown = diffBuilds(emptySquad(2), emptySquad(4), 'en');
    expect(grown.teamSize).toEqual({ before: 2, after: 4 });
    // The empty seats leave no slot or label changes, so the count is the only signal.
    expect(grown.slots).toEqual([]);
    expect(grown.labels).toEqual([]);
    expect(grown.mode).toBeNull();
    // Builds that differ only in team size are not the same build.
    expect(sameBuild(emptySquad(2), emptySquad(4))).toBe(false);
    // An unchanged count adds no team-size row.
    expect(diffBuilds(emptySquad(3), emptySquad(3), 'en').teamSize).toBeNull();
    // A mode change already carries the change; the squad count is not reported on top of it.
    expect(diffBuilds(nurse(), emptySquad(2), 'en').teamSize).toBeNull();
  });

  it('compares each revision with the one before it', () => {
    const entry = (action: string, title: string, build: BuildLoadout) => ({ action, title, build }) as unknown as WatchHistoryEntry;
    const [latest, first] = describeHistory(
      [entry('updated', 'B', nurse(['lethal_pursuer'])), entry('created', 'A', nurse())],
      'en',
    );
    expect(latest!.changes!.title).toEqual({ before: 'A', after: 'B' });
    expect(latest!.changes!.build.slots).toHaveLength(1);
    expect(first!.changes).toBeNull();
    // The server dropped what came before.
    expect(describeHistory([entry('updated', 'B', nurse())], 'en')[0]!.changes).toBeNull();
  });

  it('keeps both sides of a full match through the Crafter', () => {
    const { build, roster } = openBuild(fullSquad, normalizeRoster(null));
    expect(build.mode).toBe('survivor_squad');
    expect(sameBuild(buildFromCrafter(build, roster, true), fullSquad)).toBe(true);
  });

  it('has a title for every kind of build', () => {
    const t = (key: string) => UI_LOCALES[0]!.messages[key] ?? key;
    expect(suggestBuildTitle(nurse(), t, 'en')).toContain('Nurse');
    expect(suggestBuildTitle(fullSquad, t, 'en')).toMatch(/^Full match · .*Nurse/);
  });

  it('uses one Survivor label but explains different checks on incompatible sheets', () => {
    const one = { mode: 'solo_survivor', survivor: survivor('lithe') } as unknown as BuildLoadout;
    for (const locale of UI_LOCALES) {
      const t = (key: string) => locale.messages[key] ?? key;
      for (const build of [one, emptySquad(1), emptySquad(4)]) {
        expect(suggestBuildTitle(build, t, 'en')).toBe(t('crafter.role.survivor'));
      }
      const change = describeModeChange(t, 'solo_survivor', 'survivor_squad');
      expect(change.checkChanged).toBe(true);
      expect(change.before).not.toBe(change.after);
      expect(describeModeChange(t, 'solo_killer', 'solo_survivor').checkChanged).toBe(false);
    }
  });

  it('refuses sheets of another mode, and knows which one can be converted', () => {
    const personal = { mode: 'solo_survivor', survivor: survivor('lithe') } as unknown as BuildLoadout;
    expect(sheetMismatch(personal, 'solo_survivor')).toBeNull();
    expect(sheetMismatch(emptySquad(1), 'survivor_squad')).toBeNull();
    expect(sheetMismatch(emptySquad(1), 'solo_survivor')).toBe('team_of_one');
    expect(sheetMismatch(emptySquad(2), 'solo_survivor')).toBe('mode');
    expect(sheetMismatch(personal, 'survivor_squad')).toBe('mode');
    expect(sheetMismatch(emptySquad(1), 'full_squad')).toBe('mode');
  });

  it('says where a fix stands', () => {
    const state = (over: object) =>
      watchFixState({
        loading: false, synced: false, targetAvailable: true, outdated: false, dirty: false, saved: false, violationCount: 1,
        ...over,
      });
    expect(state({})).toBe('broken');
    expect(state({ dirty: true })).toBe('dirty_broken');
    expect(state({ dirty: true, violationCount: 0 })).toBe('dirty_valid');
    expect(state({ saved: true, violationCount: 0 })).toBe('saved');
    expect(state({ saved: true })).toBe('saved_broken');
    expect(state({ saved: true, dirty: true, violationCount: 0 })).toBe('dirty_valid');
    expect(state({ outdated: true, dirty: true })).toBe('outdated');
    expect(state({ synced: true })).toBe('synced');
    expect(state({ targetAvailable: false })).toBe('ended');
  });
});

describe('renamedBuild', () => {
  const slot = (playerLabel?: string) => ({ perks: ['bond', null, null, null], item: null, addons: [null, null], offering: null, playerLabel });
  const base = (title = 'T', labels: Array<string | undefined> = ['Ada', undefined]): { title: string; build: BuildLoadout } => ({
    title,
    build: { mode: 'survivor_squad', againstKillerSlug: null, survivors: labels.map(slot) },
  });
  const labels = (build?: BuildLoadout) => (build?.mode === 'survivor_squad' ? build.survivors.map(({ playerLabel }) => playerLabel) : null);

  it('sends only what changed', () => {
    expect(renamedBuild(base(), { labels: {} })).toBeNull();
    expect(renamedBuild(base(), { title: ' T ', labels: { 0: 'Ada ', 1: ' ' } })).toBeNull();
    expect(renamedBuild(base(), { title: 'New', labels: {} })).toEqual({ title: 'New' });
    const named = renamedBuild(base(), { labels: { 1: ' Bo ' } });
    expect(named).not.toHaveProperty('title');
    expect(labels(named?.build)).toEqual(['Ada', 'Bo']);
  });

  it('removes a name whose text is empty', () => {
    const cleared = renamedBuild(base(), { title: '', labels: { 0: '' } });
    expect(cleared?.title).toBe('');
    expect(JSON.stringify(cleared?.build)).not.toContain('playerLabel');
  });

  it('keeps what somebody else changed meanwhile, also where a player is gone', () => {
    const theirs = base('Theirs', ['Cy']);
    const merged = renamedBuild(theirs, { labels: { 0: 'Ada 2', 1: 'Bo' } });
    expect(merged).not.toHaveProperty('title');
    expect(labels(merged?.build)).toEqual(['Ada 2']);
  });
});

describe('readSheets', () => {
  const sheet = (build: BuildLoadout, over: object = {}) => ({ build, ...over }) as unknown as BuildSheetMetadataPayload;
  const read = (sheets: Array<BuildSheetMetadataPayload | null | Error>, over: object = {}) =>
    readSheets(
      sheets.map((_, index) => ({ name: `${index}.png` })),
      {
        read: async (index) => {
          const found = sheets[index]!;
          if (found instanceof Error) throw found;
          return found;
        },
        existing: [],
        capacity: 10,
        path: '/rules/org/cup',
        titleFor: () => 'Suggested',
        ...over,
      },
    );

  it('adds what is new and says why the rest was skipped', async () => {
    const progress = vi.fn();
    const result = await read(
      [
        sheet(nurse(), { title: ' Mine ' }),
        sheet(nurse()),
        null,
        new Error('damaged'),
        sheet(nurse(['not a slug!'])),
        sheet(nurse(['lethal_pursuer'])),
        sheet(nurse(['corrupt_intervention'])),
        sheet(nurse(['barbecue_and_chilli'])),
      ],
      { existing: [{ build: nurse(['lethal_pursuer']) }], capacity: 2, onProgress: progress },
    );
    expect(result.builds.map(({ title }) => title)).toEqual(['Mine', 'Suggested']);
    expect(result.skipped).toEqual([
      { file: '1.png', reason: 'duplicate' },
      { file: '2.png', reason: 'not_a_sheet' },
      { file: '3.png', reason: 'not_a_sheet' },
      { file: '4.png', reason: 'not_a_sheet' },
      { file: '5.png', reason: 'duplicate' },
      { file: '7.png', reason: 'full' },
    ]);
    expect(progress).toHaveBeenLastCalledWith(8);
  });

  it('notices sheets that were made for other rules', async () => {
    const made = (rulesetSlug: string) => sheet(nurse(), { balancing: { orgSlug: 'org', rulesetSlug } });
    expect((await read([made('cup')])).hasOtherTarget).toBe(false);
    expect((await read([made('league')])).hasOtherTarget).toBe(true);
    expect((await read([sheet(nurse())])).hasOtherTarget).toBe(false);
  });
});

describe('the watch API client', () => {
  afterEach(() => vi.unstubAllGlobals());
  const answer = (status: number, body: unknown) => {
    const fetch = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(body, { status }));
    vi.stubGlobal('fetch', fetch);
    return fetch;
  };

  it('sends the revision that an edit is based on', async () => {
    const fetch = answer(200, { build: { id: 'b' } });
    expect(await updateWatchBuild('l/1', 'b', { title: 'T', expectedRevision: 3 })).toEqual({ id: 'b' });
    const [url, init] = fetch.mock.calls[0]!;
    expect([url, init!.method]).toEqual(['/api/watch/lists/l%2F1/builds/b', 'PATCH']);
    expect(JSON.parse(init!.body as string)).toEqual({ title: 'T', expectedRevision: 3 });

    await deleteWatchBuild('l', 'b', 4);
    expect(fetch.mock.calls[1]![0]).toBe('/api/watch/lists/l/builds/b?expectedRevision=4');
  });

  it('hands over the other version of a conflict', async () => {
    const theirs = { id: 'b', revision: 5 } as WatchBuild;
    answer(409, { error: 'build_changed', message: 'Changed', build: theirs });
    const error = await updateWatchBuild('l', 'b', { expectedRevision: 3 }).catch((reason: unknown) => reason);
    expect(error).toBeInstanceOf(ApiClientError);
    expect(buildToReconcile(error)).toEqual(theirs);
    expect(buildToReconcile(new Error('offline'))).toBeNull();
  });

  it('keeps the code of other errors', async () => {
    answer(403, { error: 'not_eligible', message: 'No' });
    await expect(listWatchlists()).rejects.toMatchObject({ status: 403, code: 'not_eligible' });
  });

  it('tells apart why an invite was refused', async () => {
    expect(inviteOutcome(new ApiClientError(409, 'already_member', '', { watchlistId: 'l' }))).toEqual({ kind: 'member', listId: 'l' });
    expect(inviteOutcome(new ApiClientError(409, 'member_limit_exceeded', ''))).toEqual({ kind: 'full' });
    expect(inviteOutcome(new ApiClientError(404, 'not_found', ''))).toEqual({ kind: 'gone' });
    expect(inviteOutcome(new ApiClientError(500, 'internal', ''))).toBeNull();
  });
});

describe('snippets for engineers', () => {
  it('uses the paths and flags that exist', () => {
    const endpoint = 'https://site.test/api/watch/v1/lists/l';
    expect(watchCurl(endpoint, 'tok', 'read')).toBe(`curl -H 'Authorization: Bearer tok' \\\n  ${endpoint}`);
    expect(watchCurl(endpoint, 'tok', 'sync')).toMatch(/^curl -X PUT [\s\S]*\/api\/watch\/v1\/lists\/l\/builds$/);
    expect(checkBuildsCommand({ type: 'ruleset', orgSlug: 'org', rulesetSlug: 'cup' }, 'https://site.test')).toBe(
      'rbd check-builds ./builds --ruleset org/cup --api-url https://site.test',
    );
  });
});

describe('texts', () => {
  it('has every text that the pages name', () => {
    const src = new URL('../src/', import.meta.url);
    const code = readdirSync(src, { recursive: true, encoding: 'utf8' })
      .filter((file) => /\.tsx?$/.test(file))
      .map((file) => readFileSync(new URL(file.replaceAll('\\', '/'), src), 'utf8'))
      .join('\n');
    const named = [...code.matchAll(/'(watch\.[\w.]+)'/g)].map(([, key]) => key!);
    expect(named.length).toBeGreaterThan(100);
    expect(named.filter((key) => !(key in UI_LOCALES[0]!.messages))).toEqual([]);
  });
});
