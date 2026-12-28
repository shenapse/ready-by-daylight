import { getCatalog, resolveEntityName, resolveLocalizedText } from '@rbd/catalog';
import type { BuildLoadout, BuildMode, BuildSlotRef, BuildViolation } from '@rbd/core';
import type { BuildSheetMetadataPayload } from '@rbd/sheet';
import {
  type Roster,
  createInitialBuild,
  getSoleCheck,
  normalizeBuild,
  switchBuildMode,
} from './buildState';
import {
  getPlayer,
  getRuleKillerSlug,
  getSlotContent,
  getSlotSlug,
  getSurvivors,
  listLoadoutSlots,
  type PlayerRef,
  setPlayerLabel,
  type SlotContent,
} from './loadout';
import type { SavedSelection } from './crafterStorage';
import type {
  AuthMeResponse,
  BalancingSelection,
  Eligibility,
  OrgMembership,
  WatchActor,
  WatchBuild,
  WatchBuildInput,
  WatchHistoryEntry,
  WatchlistSummary,
  WatchTargetInput,
  WatchWebhook,
} from './types';

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** Limits of the API: longer texts are refused. */
export const WATCH_NAME_MAX = 80;
export const WATCH_TITLE_MAX = 120;
export const PLAYER_LABEL_MAX = 40;
const SLUG = /^[A-Za-z0-9_-]{1,80}$/;

// ---------------------------------------------------------------------------
// Targets
// ---------------------------------------------------------------------------

/** The page of a target, as the API names it. This is how a target and a choice are compared. */
export function targetPath(target: WatchTargetInput): string {
  return target.type === 'ruleset' ? `/rules/${target.orgSlug}/${target.rulesetSlug}` : `/e/${target.id}`;
}

/** The reverse of `targetPath`. Null for anything else. */
export function parseTargetPath(path: string | null): WatchTargetInput | null {
  const [, root, first, second, ...rest] = (path ?? '').split('/');
  if (rest.length > 0 || !first) return null;
  if (root === 'rules' && second) return { type: 'ruleset', orgSlug: first, rulesetSlug: second };
  if (root === 'e' && second === undefined) return { type: 'ephemeral_ruleset', id: first };
  return null;
}

/** What a new watchlist would track. Null for choices that are not published. */
export function targetOfSelection(selection: BalancingSelection | SavedSelection | null): WatchTargetInput | null {
  if (selection?.kind === 'public') {
    return { type: 'ruleset', orgSlug: selection.orgSlug, rulesetSlug: selection.rulesetSlug };
  }
  if (selection?.kind === 'event') return { type: 'ephemeral_ruleset', id: selection.eventId };
  return null;
}

/** The target behind a value of the `RulesetPicker`. */
export function targetOfPickerValue(value: string): WatchTargetInput | null {
  if (value.startsWith('event:')) return parseTargetPath(`/e/${value.slice('event:'.length)}`);
  if (value.startsWith('public:')) return parseTargetPath(`/rules/${value.slice('public:'.length)}`);
  return null;
}

export function targetName(t: Translate, target: Pick<WatchlistSummary['target'], 'name'>, gameLocale: string): string {
  return (target.name && resolveLocalizedText(target.name, gameLocale)) || t('watch.target.unknown');
}

// ---------------------------------------------------------------------------
// Watchlists
// ---------------------------------------------------------------------------

export type WatchState = 'ended' | 'broken' | 'unchecked' | 'valid' | 'pings_only' | 'empty';

/** The one state that a watchlist's badge shows. Results of an ended target are outdated, so it comes first. */
export function watchState(
  list: Pick<WatchlistSummary, 'status' | 'totalBuilds' | 'invalidBuilds' | 'notifyMode' | 'lastEvaluatedAt'> & { uncheckedBuilds?: number },
): WatchState {
  if (list.status !== 'active') return 'ended';
  if (list.invalidBuilds > 0) return 'broken';
  if (list.totalBuilds === 0) return list.notifyMode === 'ruleset_updates' ? 'pings_only' : 'empty';
  return list.uncheckedBuilds || list.lastEvaluatedAt === null ? 'unchecked' : 'valid';
}

const STATE_ORDER: Partial<Record<WatchState, number>> = { broken: 0, ended: 1 };

/** What needs attention first, then the most recently changed. */
export function sortWatchlists(lists: readonly WatchlistSummary[]): WatchlistSummary[] {
  const rank = (list: WatchlistSummary) => STATE_ORDER[watchState(list)] ?? 2;
  return [...lists].sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt);
}

/** Splits the save dialog's lists: those that check against the current choice come first. */
export function groupByTarget(
  lists: readonly WatchlistSummary[],
  target: WatchTargetInput | null,
): { matching: WatchlistSummary[]; others: WatchlistSummary[] } {
  const path = target && targetPath(target);
  const matches = (list: WatchlistSummary) => path !== null && list.target.path === path;
  return { matching: lists.filter(matches), others: lists.filter((list) => !matches(list)) };
}

/** The list to preselect, or null for a new one. */
export function preferredWatchlist(
  matching: readonly WatchlistSummary[],
  lastListId: string | null,
  isFull: (list: WatchlistSummary) => boolean,
): string | null {
  const open = matching.filter((list) => !isFull(list));
  return (open.find(({ id }) => id === lastListId) ?? open[0])?.id ?? null;
}

const LAST_LIST_KEY = 'rbd:watch:lastList';

export function loadLastWatchlist(): string | null {
  try {
    return window.localStorage.getItem(LAST_LIST_KEY);
  } catch {
    return null;
  }
}

export function saveLastWatchlist(listId: string): void {
  try {
    window.localStorage.setItem(LAST_LIST_KEY, listId);
  } catch {
    // Only the preselection is lost.
  }
}

/** Organizations where the person may create and set up watchlists. */
export const manageableOrgs = (memberships: readonly OrgMembership[]): OrgMembership[] =>
  memberships.filter(({ role, suspendedAt }) => role !== 'editor' && !suspendedAt);

/**
 * The requirement the person does not meet yet, or null. `manage` is creating a watchlist and changing
 * its settings, `edit` is changing its builds. Whoever edits an organization's list without belonging to
 * the organization needs what any invited editor needs. The server has the last word.
 */
export function unmetForWatch(
  auth: Pick<AuthMeResponse, 'eligibility' | 'memberships'>,
  action: 'manage' | 'edit',
  orgSlug?: string | null,
): Eligibility | null {
  const { eligibility } = auth;
  if (!eligibility) return null;
  let needed: Eligibility | undefined;
  const role = auth.memberships.find((membership) => membership.orgSlug === orgSlug)?.role;
  if (!orgSlug) {
    needed = action === 'manage' ? eligibility.personalWatchlist : eligibility.watchlistMember;
  } else if (action === 'edit') {
    needed = role ? eligibility.orgCollaborator : eligibility.watchlistMember;
  } else {
    needed = role === 'owner' ? eligibility.orgOwner : eligibility.orgManager;
  }
  return needed && !needed.eligible ? needed : null;
}

/** Nothing is sent to it until somebody resumes it. */
export const isWebhookPaused = (webhook: Pick<WatchWebhook, 'enabled' | 'pausedAt'>): boolean =>
  webhook.pausedAt !== null || !webhook.enabled;

/** Null for a deleted account. */
export const actorName = (actor: WatchActor): string | null =>
  actor === null ? null : actor.kind === 'token' ? actor.name : (actor.user.displayName ?? actor.user.username);

// ---------------------------------------------------------------------------
// Builds
// ---------------------------------------------------------------------------

/** The build as the API stores it: always the same shape, so that two builds can be compared. */
export function canonicalBuild(build: BuildLoadout): BuildLoadout {
  const labeled = <T extends { playerLabel?: string }>({ playerLabel, ...slot }: T) => {
    const label = playerLabel?.trim().slice(0, PLAYER_LABEL_MAX);
    return { ...slot, ...(label && { playerLabel: label }) } as T;
  };
  const normalized = normalizeBuild(build);
  switch (normalized.mode) {
    case 'solo_killer':
      return { ...normalized, killer: labeled(normalized.killer) };
    case 'solo_survivor':
      return { ...normalized, survivor: labeled(normalized.survivor) };
    case 'survivor_squad':
      return { ...normalized, survivors: normalized.survivors.map(labeled) };
    case 'full_squad':
      return { ...normalized, killer: labeled(normalized.killer), survivors: normalized.survivors.map(labeled) };
  }
}

/** The build as visitors get it while player names are not shown. */
export function withoutPlayerNames(build: BuildLoadout): BuildLoadout {
  const nameless = <T extends { playerLabel?: string }>({ playerLabel: _, ...slot }: T) => slot as T;
  switch (build.mode) {
    case 'solo_killer':
      return { ...build, killer: nameless(build.killer) };
    case 'solo_survivor':
      return { ...build, survivor: nameless(build.survivor) };
    case 'survivor_squad':
      return { ...build, survivors: build.survivors.map(nameless) };
    case 'full_squad':
      return { ...build, killer: nameless(build.killer), survivors: build.survivors.map(nameless) };
  }
}

const buildKey = (build: BuildLoadout): string => JSON.stringify(canonicalBuild(build));

export const sameBuild = (a: BuildLoadout, b: BuildLoadout): boolean => buildKey(a) === buildKey(b);

/**
 * What the Build Crafter saves. It shows full matches as their Survivors, so the Killer's loadout comes
 * back from the roster.
 */
export function buildFromCrafter(build: BuildLoadout, roster: Roster, isFullSquad: boolean): BuildLoadout {
  return canonicalBuild(isFullSquad ? switchBuildMode(build, 'full_squad', roster) : build);
}

/** Only a change in the validation scope distinguishes two Survivor modes. */
export function describeModeChange(t: Translate, before: BuildMode, after: BuildMode) {
  const checkChanged =
    (before === 'solo_survivor' && after === 'survivor_squad') ||
    (before === 'survivor_squad' && after === 'solo_survivor');
  const label = (mode: BuildMode) => checkChanged
    ? t(mode === 'solo_survivor' ? 'crafter.survivor.check.personal' : 'watch.fix.wholeTeam')
    : t(`watch.build.mode.${mode}`);
  return { checkChanged, before: label(before), after: label(after) };
}

/** A name for a build without a title, such as "The Nurse" or "Survivor · The Nurse". */
export function suggestBuildTitle(build: BuildLoadout, t: Translate, gameLocale: string): string {
  const slug = getRuleKillerSlug(build);
  const killer = slug && getCatalog().killers[slug];
  const name = killer ? resolveEntityName(killer, gameLocale) : slug;
  if (build.mode === 'solo_killer') return name ?? t('watch.build.untitled');
  const mode = t(`watch.build.mode.${build.mode}`);
  return name ? `${mode} · ${name}` : mode;
}

/** What to call a build where it needs a name, as in a question or for screen readers. Its card shows no stand-in. */
export const buildName = ({ title, build }: Pick<WatchBuild, 'title' | 'build'>, t: Translate, gameLocale: string): string =>
  title.trim() || suggestBuildTitle(build, t, gameLocale);

export const cleanTitle = (title: string): string => title.trim().slice(0, WATCH_TITLE_MAX).trim();

/** What a person typed over a build's title and the Survivors' nicknames, by position. The rest is as the build has it. */
export interface NameChanges {
  title?: string;
  labels: Readonly<Record<number, string>>;
}

/** What to save, without what stays the same. Null if nothing would change. An empty text removes the name. */
export function renamedBuild(
  base: Pick<WatchBuild, 'title' | 'build'>,
  changes: NameChanges,
): Partial<Pick<WatchBuildInput, 'title' | 'build'>> | null {
  const title = cleanTitle(changes.title ?? base.title);
  const survivors = getSurvivors(base.build);
  let { build } = base;
  for (const [index, text] of Object.entries(changes.labels)) {
    const survivorIndex = Number(index);
    const label = text.trim().slice(0, PLAYER_LABEL_MAX).trim() || undefined;
    const slot = survivors[survivorIndex];
    // Only the names change here: everything else goes back as it came.
    if (slot && label !== (slot.playerLabel?.trim() || undefined)) build = setPlayerLabel(build, { role: 'survivor', survivorIndex }, label);
  }
  if (title === base.title && build === base.build) return null;
  return { ...(title !== base.title && { title }), ...(build !== base.build && { build }) };
}

/** Everyone in a build, the Killer first. */
export function listPlayers(build: BuildLoadout): PlayerRef[] {
  return [
    ...(getPlayer(build, { role: 'killer' }) ? [{ role: 'killer' as const }] : []),
    ...getSurvivors(build).map((_, survivorIndex) => ({ role: 'survivor' as const, survivorIndex })),
  ];
}

export interface SlotChange {
  slot: BuildSlotRef;
  before: SlotContent | null;
  after: SlotContent | null;
}

export interface BuildDiff {
  mode: { before: BuildMode; after: BuildMode } | null;
  /** Non-null only when the number of Survivors changed within the same (squad) mode. */
  teamSize: { before: number; after: number } | null;
  slots: SlotChange[];
  labels: Array<{ player: PlayerRef; before: string; after: string }>;
}

const KILLER_SLOT: BuildSlotRef = { role: 'killer', slotType: 'character' };

/** What differs between two builds, slot by slot. The opponent counts as the Killer's character. */
export function diffBuilds(before: BuildLoadout, after: BuildLoadout, gameLocale: string): BuildDiff {
  const [from, to] = [canonicalBuild(before), canonicalBuild(after)];
  const killerOf = (build: BuildLoadout): SlotContent | null => {
    const killerSlug = getRuleKillerSlug(build);
    return killerSlug ? getSlotContent(createInitialBuildFor(killerSlug), KILLER_SLOT, gameLocale) : null;
  };
  const slots: SlotChange[] = [];
  if (getRuleKillerSlug(from) !== getRuleKillerSlug(to)) {
    slots.push({ slot: KILLER_SLOT, before: killerOf(from), after: killerOf(to) });
  }
  const labels: BuildDiff['labels'] = [];
  const players: PlayerRef[] = [
    { role: 'killer' },
    ...[0, 1, 2, 3].map((survivorIndex) => ({ role: 'survivor' as const, survivorIndex })),
  ];
  for (const player of players) {
    for (const slot of listLoadoutSlots(player)) {
      if (getSlotSlug(from, slot) === getSlotSlug(to, slot)) continue;
      slots.push({ slot, before: getSlotContent(from, slot, gameLocale), after: getSlotContent(to, slot, gameLocale) });
    }
    const [was, is] = [getPlayer(from, player)?.playerLabel ?? '', getPlayer(to, player)?.playerLabel ?? ''];
    if (was !== is) labels.push({ player, before: was, after: is });
  }
  // A changed team size is otherwise invisible when the added or removed Survivors carry no loadout.
  const [fromSize, toSize] = [squadSize(from), squadSize(to)];
  const teamSize =
    fromSize !== null && toSize !== null && fromSize !== toSize ? { before: fromSize, after: toSize } : null;
  return { mode: from.mode === to.mode ? null : { before: from.mode, after: to.mode }, teamSize, slots, labels };
}

/** How many Survivors a squad build has, or null for modes that have no team. */
function squadSize(build: BuildLoadout): number | null {
  return build.mode === 'survivor_squad' || build.mode === 'full_squad' ? build.survivors.length : null;
}

/** An unknown slug keeps its place, unlike in `createInitialBuild`. */
function createInitialBuildFor(killerSlug: string): BuildLoadout {
  const build = createInitialBuild('solo_killer');
  return build.mode === 'solo_killer' ? { ...build, killer: { ...build.killer, killerSlug } } : build;
}

export interface HistoryItem {
  entry: WatchHistoryEntry;
  /** Null for the first entry, and for the oldest one that the server still has. */
  changes: { title: { before: string; after: string } | null; build: BuildDiff } | null;
}

/** Turns stored revisions, newest first, into what each one changed. */
export function describeHistory(history: readonly WatchHistoryEntry[], gameLocale: string): HistoryItem[] {
  return history.map((entry, index) => {
    const previous = history[index + 1];
    if (!previous || entry.action === 'created') return { entry, changes: null };
    return {
      entry,
      changes: {
        title: previous.title === entry.title ? null : { before: previous.title, after: entry.title },
        build: diffBuilds(previous.build, entry.build, gameLocale),
      },
    };
  });
}

// ---------------------------------------------------------------------------
// Fixing a build in the Crafter
// ---------------------------------------------------------------------------

export type WatchFixState = 'loading' | 'synced' | 'ended' | 'outdated' | 'broken' | 'valid' | 'dirty_broken' | 'dirty_valid' | 'saved' | 'saved_broken';

/** What the bar above a watched build says. */
export function watchFixState(input: {
  loading: boolean;
  /** The Sync API manages the build, so a change here would be overwritten. */
  synced: boolean;
  targetAvailable: boolean;
  /** Somebody else saved a newer revision, and the person chose to go on editing. */
  outdated: boolean;
  dirty: boolean;
  saved: boolean;
  violationCount: number;
}): WatchFixState {
  if (input.loading) return 'loading';
  if (input.synced) return 'synced';
  if (!input.targetAvailable) return 'ended';
  if (input.outdated) return 'outdated';
  if (input.dirty) return input.violationCount > 0 ? 'dirty_broken' : 'dirty_valid';
  if (input.saved) return input.violationCount > 0 ? 'saved_broken' : 'saved';
  return input.violationCount > 0 ? 'broken' : 'valid';
}

/**
 * Why a sheet cannot replace the loadout of a watched build, which keeps its mode. Null if it can.
 * `team_of_one` is the one that the Crafter can turn into the watched, personal build.
 */
export function sheetMismatch(sheet: BuildLoadout, watchedMode: BuildMode): 'mode' | 'team_of_one' | null {
  if (sheet.mode === watchedMode) return null;
  return watchedMode === 'solo_survivor' && getSoleCheck(sheet) === 'team' ? 'team_of_one' : 'mode';
}

// ---------------------------------------------------------------------------
// Importing Build Sheets
// ---------------------------------------------------------------------------

export type ImportSkipReason = 'not_a_sheet' | 'duplicate' | 'full';

export interface SheetImport {
  builds: WatchBuildInput[];
  skipped: Array<{ file: string; reason: ImportSkipReason }>;
  /** Some sheet was made for other rules than the watchlist's. */
  hasOtherTarget: boolean;
}

/** Whether the API accepts the build's contents. One bad build would refuse all of them. */
function isStorable(build: BuildLoadout): boolean {
  const slugs = [
    getRuleKillerSlug(build),
    ...listPlayers(build).flatMap((player) => listLoadoutSlots(player).map((slot) => getSlotSlug(build, slot))),
  ];
  return slugs.every((slug) => slug === null || SLUG.test(slug));
}

/** Reads PNG Build Sheets into builds to add: new ones only, and no more than fit. */
export async function readSheets(
  files: readonly { name: string }[],
  options: {
    read: (index: number) => Promise<BuildSheetMetadataPayload | null>;
    existing: readonly Pick<WatchBuild, 'build'>[];
    capacity: number;
    /** `targetPath` of the watchlist, if its target can be opened. */
    path: string | null;
    titleFor: (build: BuildLoadout) => string;
    onProgress?: (done: number) => void;
  },
): Promise<SheetImport> {
  const known = new Set(options.existing.map(({ build }) => buildKey(build)));
  const result: SheetImport = { builds: [], skipped: [], hasOtherTarget: false };
  for (const [index, { name }] of files.entries()) {
    let sheet: BuildSheetMetadataPayload | null = null;
    let build: BuildLoadout | null = null;
    try {
      sheet = await options.read(index);
      build = sheet && canonicalBuild(sheet.build);
    } catch {
      // A damaged sheet, or one of an unknown shape.
    }
    options.onProgress?.(index + 1);
    if (!sheet || !build || !isStorable(build)) {
      result.skipped.push({ file: name, reason: 'not_a_sheet' });
      continue;
    }
    const key = JSON.stringify(build);
    if (known.has(key)) {
      result.skipped.push({ file: name, reason: 'duplicate' });
      continue;
    }
    if (result.builds.length >= options.capacity) {
      result.skipped.push({ file: name, reason: 'full' });
      continue;
    }
    known.add(key);
    const { balancing } = sheet;
    const madeFor = balancing?.eventId
      ? `/e/${balancing.eventId}`
      : balancing?.orgSlug
        ? `/rules/${balancing.orgSlug}/${balancing.rulesetSlug}`
        : null;
    if (madeFor !== null && options.path !== null && madeFor !== options.path) result.hasOtherTarget = true;
    result.builds.push({ title: cleanTitle(sheet.title ?? '') || options.titleFor(build), build });
  }
  return result;
}

// ---------------------------------------------------------------------------
// The API tab
// ---------------------------------------------------------------------------

const quote = (text: string): string => `'${text.replaceAll("'", `'\\''`)}'`;

/** What an engineer pastes to read a watchlist, or to replace its synced builds. */
export function watchCurl(endpoint: string, token: string, access: 'read' | 'sync'): string {
  const auth = `-H ${quote(`Authorization: Bearer ${token}`)}`;
  if (access === 'read') return `curl ${auth} \\\n  ${endpoint}`;
  const body = {
    mode: 'replace',
    builds: [
      {
        externalId: 'nurse-1',
        title: 'Nurse',
        externalUrl: 'https://example.com/builds/nurse-1',
        build: { mode: 'solo_killer', killer: { killerSlug: 'the_nurse', perks: [], addons: [] } },
      },
    ],
  };
  return `curl -X PUT ${auth} \\\n  -H 'Content-Type: application/json' \\\n  --data ${quote(JSON.stringify(body, null, 2))} \\\n  ${endpoint}/builds`;
}

/** The same check without a watchlist, for a pipeline that keeps the builds. */
export function checkBuildsCommand(target: WatchTargetInput | null, origin: string): string {
  const rules = !target
    ? '--ruleset <org>/<slug>'
    : target.type === 'ruleset'
      ? `--ruleset ${target.orgSlug}/${target.rulesetSlug}`
      : `--event ${target.id}`;
  return `rbd check-builds ./builds ${rules} --api-url ${origin}`;
}
