import { compareNames, getCatalog, normalizeSearchText, resolveEntityName, searchCatalog } from '@rbd/catalog';
import { type BuildLoadout, type BuildViolation, isPublisherName } from '@rbd/core';
import type { ExportSheetDialogProps } from '../components/ExportSheetDialog';
import { getBuildSide, localizeViolation } from './buildState';
import { getPlayer, getRuleKillerSlug, getSlotContent, listLoadoutSlots } from './loadout';
import type {
  GalleryContent,
  GalleryKind,
  GallerySettings,
  PublicGallery,
  PublicGallerySheet,
  WatchBuild,
  WatchGallerySheet,
  WatchlistDetails,
} from './types';
import { isWebhookPaused, listPlayers, parseTargetPath, sameBuild, withoutPlayerNames } from './watch';

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** Limits of the API: longer texts are refused. */
export const INTRODUCTION_MAX = 1_000;
export const DESCRIPTION_MAX = 500;

// ---------------------------------------------------------------------------
// What the visitor looks at. It is in the address, so that a view can be shared.
// ---------------------------------------------------------------------------

export const GALLERY_KINDS = ['killer', 'survivor'] as const satisfies readonly GalleryKind[];
export type { GalleryKind };

/** In place of a Killer: Survivor builds that name no opponent. */
export const NO_KILLER = 'none';
/** In place of a Killer that a fixed embed names but nobody can read. No build is for it. */
const UNREADABLE_KILLER = 'invalid';

export interface GallerySearch {
  kind?: GalleryKind;
  /** A Killer's slug or `NO_KILLER`. */
  killer?: string;
  q?: string;
}

export function parseGallerySearch(search: Record<string, unknown>): GallerySearch {
  // The router reads a query such as `q=9` as a number.
  const q = typeof search.q === 'string' || typeof search.q === 'number' ? String(search.q).slice(0, 100) : '';
  return {
    // Links shared before the two Survivor filters were combined still open on that side.
    kind: search.kind === 'solo' || search.kind === 'team' ? 'survivor' : GALLERY_KINDS.find((kind) => kind === search.kind),
    killer: typeof search.killer === 'string' && /^[a-z0-9_]{1,80}$/.test(search.killer) ? search.killer : undefined,
    q: q.trim() ? q : undefined,
  };
}

/** The part of the view that a publisher or visitor fixed for an embed. An axis that is left out stays free. */
export type GalleryLocks = Pick<GallerySearch, 'kind' | 'killer'>;

/** The address of an embed. `fixed` is there only together with something to fix. */
export interface GalleryEmbedSearch extends GallerySearch {
  fixed?: 1;
}

export function parseGalleryEmbedSearch(search: Record<string, unknown>): GalleryEmbedSearch {
  const view = parseGallerySearch(search);
  if (String(search.fixed) !== '1') return view;
  // Without a Killer the embed would show the builds of all, which its publisher did not ask for.
  // The router reads JSON in an address, so that the value may be of any type.
  if (!view.killer && search.killer !== undefined && search.killer !== '') view.killer = UNREADABLE_KILLER;
  return view.kind || view.killer ? { ...view, fixed: 1 } : view;
}

export const galleryLocks = ({ fixed, kind, killer }: GalleryEmbedSearch): GalleryLocks =>
  fixed ? { ...(kind && { kind }), ...(killer && { killer }) } : {};

/** The view of a fixed embed: what the visitor chose, except where a lock says otherwise. */
export const withLocks = (chosen: GallerySearch, locks: GalleryLocks): GallerySearch => ({ ...chosen, ...locks });

export const hasLocks = ({ kind, killer }: GalleryLocks): boolean => Boolean(kind || killer);

/** What is filtered beyond the locks, which a visitor can clear. */
export const isNarrowed = (view: GallerySearch, locks: GalleryLocks = {}): boolean =>
  Boolean(view.q || (view.kind && !locks.kind) || (view.killer && !locks.killer));

/** Group by the Crafter's side without changing how each sheet is validated. */
export const galleryKind = getBuildSide;

/** Whatever holds a build can be grouped: published sheets, watched builds and candidates for a gallery. */
interface HasBuild {
  build: BuildLoadout;
}

/** Also on each card as `data-players`: in a grid, another number starts a new row. */
export const playerCount = (build: BuildLoadout): number => listPlayers(build).length;

export const sheetKiller = ({ build }: HasBuild): string => getRuleKillerSlug(build) || NO_KILLER;

export function killerName(slug: string, gameLocale: string): string {
  const { killers } = getCatalog();
  // The address may hold any word, also one that every object knows, such as `constructor`.
  return Object.hasOwn(killers, slug) ? resolveEntityName(killers[slug]!, gameLocale) : slug;
}

/** The Killers of a gallery by name, and last `NO_KILLER` if there are sheets for it. */
export function listKillers(sheets: readonly HasBuild[], gameLocale: string): string[] {
  const slugs = [...new Set(sheets.map(sheetKiller))];
  return slugs.sort((a, b) =>
    a === NO_KILLER || b === NO_KILLER
      ? Number(a === NO_KILLER) - Number(b === NO_KILLER)
      : compareNames(killerName(a, gameLocale), killerName(b, gameLocale), gameLocale),
  );
}

/** Below this the catalog only guesses, which finds something for almost every word. */
const MIN_ENTITY_SCORE = 600;

/** What a query names in the game, in any language or by a nickname. */
function namedEntities(query: string, gameLocale: string): Set<string> {
  const found = searchCatalog(query, { locale: gameLocale as 'en', limit: 200 });
  return new Set(
    found.flatMap(({ category, slug, score, matchedLocale }) =>
      score >= MIN_ENTITY_SCORE && matchedLocale !== 'metadata' ? [`${category}/${slug}`] : [],
    ),
  );
}

export function filterSheets(
  sheets: readonly PublicGallerySheet[],
  { kind, killer, q = '' }: GallerySearch,
  gameLocale: string,
): PublicGallerySheet[] {
  const query = normalizeSearchText(q);
  const words = query.split(' ').filter(Boolean);
  const named = words.length > 0 ? namedEntities(q, gameLocale) : new Set<string>();
  return sheets.filter((sheet) => {
    const { build } = sheet;
    if (kind && galleryKind(build) !== kind) return false;
    if (killer && sheetKiller(sheet) !== killer) return false;
    if (words.length === 0) return true;
    const slug = getRuleKillerSlug(build);
    if (slug && named.has(`killer/${slug}`)) return true;
    const players = listPlayers(build);
    const contents = players.flatMap((player) =>
      listLoadoutSlots(player).flatMap((slot) => getSlotContent(build, slot, gameLocale) ?? []),
    );
    if (contents.some((content) => named.has(`${content.category}/${content.slug}`))) return true;
    const text = normalizeSearchText(
      [
        sheet.title,
        sheet.description ?? '',
        ...players.map((player) => getPlayer(build, player)?.playerLabel ?? ''),
        ...(slug ? [killerName(slug, gameLocale)] : []),
        ...contents.map(({ name }) => name),
      ].join(' '),
    );
    return words.every((word) => text.includes(word));
  });
}

/** The builds of one side for one Killer. They are compared with each other, never with the other side's. */
export interface SheetSection<T extends HasBuild = PublicGallerySheet> {
  kind: GalleryKind;
  /** Who is played or faced: a Killer's slug or `NO_KILLER`. */
  killer: string;
  sheets: T[];
}

export interface SheetGroup<T extends HasBuild = PublicGallerySheet> {
  /** A Killer's slug or `NO_KILLER`. */
  key: string;
  sections: SheetSection<T>[];
}

/**
 * By Killer and then by side. Parts without sheets are left out.
 * Common rules come after every Killer, and a Killer's own builds before those against them.
 * Larger teams come first, because builds with another number of players are not alike.
 */
export function groupSheets<T extends HasBuild>(sheets: readonly T[], gameLocale: string): SheetGroup<T>[] {
  const section = (kind: GalleryKind, killer: string): SheetSection<T> => ({
    kind,
    killer,
    sheets: sheets
      .filter((sheet) => galleryKind(sheet.build) === kind && sheetKiller(sheet) === killer)
      .sort((a, b) => playerCount(b.build) - playerCount(a.build)),
  });
  return listKillers(sheets, gameLocale).map((killer) => ({
    key: killer,
    sections: GALLERY_KINDS.map((kind) => section(kind, killer)).filter((entry) => entry.sheets.length > 0),
  }));
}

export const countSheets = <T extends HasBuild>(sections: readonly SheetSection<T>[]): number =>
  sections.reduce((sum, { sheets }) => sum + sheets.length, 0);

/** What stands below one heading, or, if `alone`, builds that need none. */
export interface HeadingBlock<T extends HasBuild = PublicGallerySheet> extends SheetGroup<T> {
  alone: boolean;
}

/**
 * Which groups get a heading. A Killer with one build needs none, as the card shows the face, and such
 * Killers next to each other share a block. `all` decides that, so that a filter takes no heading away.
 */
export function headingBlocks<T extends HasBuild>(
  groups: readonly SheetGroup<T>[],
  all: readonly HasBuild[],
  /** Folded builds stay below a heading, which says that they are there. */
  isFolded: (sheet: T) => boolean = () => false,
): HeadingBlock<T>[] {
  const sizes = new Map<string, number>();
  for (const sheet of all) sizes.set(sheetKiller(sheet), (sizes.get(sheetKiller(sheet)) ?? 0) + 1);
  const blocks: HeadingBlock<T>[] = [];
  for (const { key, sections } of groups) {
    const alone = sizes.get(sections[0]!.killer) === 1 && !sections.some(({ sheets }) => sheets.some(isFolded));
    const last = blocks.at(-1);
    if (alone && last?.alone) last.sections.push(...sections);
    else blocks.push({ key, alone, sections: [...sections] });
  }
  return blocks;
}

/** Whole groups, until they have at least `minimum` builds: a count in a heading is then what stands below it. */
export function takeGroups<T extends HasBuild>(groups: readonly SheetGroup<T>[], minimum: number): SheetGroup<T>[] {
  const taken: SheetGroup<T>[] = [];
  let size = 0;
  for (const group of groups) {
    if (size >= minimum) break;
    taken.push(group);
    size += countSheets(group.sections);
  }
  return taken;
}

/** What a heading or a card calls its builds. The side is left out, because the builds show it. */
export function headingName(t: Translate, { killer }: Pick<SheetSection, 'killer'>, gameLocale: string): string {
  return killer === NO_KILLER ? t('gallery.commonRules') : killerName(killer, gameLocale);
}

/** "Playing" or "Against" and the Killer, for a sentence that has to tell the side. */
export function matchupName(t: Translate, { kind, killer }: Pick<SheetSection, 'kind' | 'killer'>, gameLocale: string): string {
  return killer === NO_KILLER ? t('gallery.commonRules') : t(`gallery.section.${kind}`, { killer: killerName(killer, gameLocale) });
}

/** What a view shows, as one sentence. A Killer's two sides are never named as a pair. */
export function viewSummary(t: Translate, { kind, killer, q }: GallerySearch, gameLocale: string): string {
  const summary = 'gallery.share.summary';
  let what: string;
  if (killer === NO_KILLER) what = t(`${summary}.common`);
  else if (killer) what = t(`${summary}.killer.${kind ?? 'both'}`, { killer: killerName(killer, gameLocale) });
  else what = t(`${summary}.${kind ? `side.${kind}` : 'all'}`);
  return q ? `${what}${t('gallery.share.summary.search', { q })}` : what;
}

/** The names of what is locked, for a sentence. */
export const lockNames = (t: Translate, { killer, kind }: GalleryLocks, gameLocale: string): string =>
  [killer && headingName(t, { killer }, gameLocale), kind && t(`crafter.role.${kind}`)].filter(Boolean).join(t('common.listSeparator'));

type Published = Pick<PublicGallery['gallery'], 'teamName' | 'publisherType'>;

/**
 * For a frame or a report, which only have text. What is known about the name comes before it, and the name
 * at the very end, so that nothing in it can pass for a word of RBD.
 */
export const galleryName = (t: Translate, { teamName, publisherType }: Published, part?: string): string =>
  [t('gallery.title'), part, teamName !== null && t(`gallery.publisher.${publisherType}`, { name: teamName })].filter(Boolean).join(' — ');

// ---------------------------------------------------------------------------
// The PNG of a published sheet
// ---------------------------------------------------------------------------

/**
 * Made from the public answer alone, because the image also carries its build and rules as data.
 * Null while the sheet is still to be checked: the image could not say whether it is valid.
 */
export function gallerySheetPng(
  sheet: PublicGallerySheet,
  ruleset: PublicGallery['ruleset'],
  /** The same violations as on the page, in the reader's language where that is possible. */
  violations: BuildViolation[],
  { t, gameLocale, rulesetName }: { t: Translate; gameLocale: string; rulesetName: string },
): ExportSheetDialogProps['sheet'] | null {
  if (sheet.status === 'checking') return null;
  const isValid = sheet.status === 'valid';
  const target = parseTargetPath(ruleset.path);
  return {
    build: sheet.build,
    title: sheet.title,
    locale: gameLocale,
    balancing:
      target?.type === 'ruleset'
        ? {
            orgSlug: target.orgSlug,
            orgName: ruleset.orgName,
            rulesetSlug: target.rulesetSlug,
            rulesetName,
            versionTag: ruleset.versionLabel,
          }
        : null,
    validation: { isValid, mode: sheet.build.mode, violations },
    compliance: isValid
      ? { status: 'compliant', violationCount: 0 }
      : {
          status: 'violations',
          violationCount: sheet.violationCount,
          summaryMessages: violations.map((violation) => localizeViolation(t, violation)),
        },
    catalog: getCatalog(),
  };
}

// ---------------------------------------------------------------------------
// Sharing
// ---------------------------------------------------------------------------

const viewQuery = ({ kind, killer, q }: GallerySearch): URLSearchParams =>
  new URLSearchParams(Object.entries({ kind, killer, q }).filter((entry): entry is [string, string] => Boolean(entry[1])));

const withQuery = (path: string, query: URLSearchParams): string => (query.size > 0 ? `${path}?${query}` : path);

/** The address of a gallery, with the view that a visitor has open. */
export const galleryUrl = (origin: string, galleryId: string, view: GallerySearch = {}): string =>
  withQuery(`${origin}/gallery/${encodeURIComponent(galleryId)}`, viewQuery(view));

export interface EmbedOptions {
  lang: string;
  /** What the embed shows at first. */
  view?: GallerySearch;
  /** Visitors of the embed cannot change the Killer and the side that `view` names. */
  fixed?: boolean;
  /** Of the frame in pixels. */
  height?: number;
}

export const EMBED_HEIGHT = { min: 320, max: 2000, step: 20, default: 800, fixed: 600 } as const;

/** The height that somebody typed, within the limits. Without a number, the usual one. */
export function embedHeight(typed: string, fixed: boolean): number {
  const height = Math.round(Number(typed));
  if (!typed.trim() || !Number.isFinite(height)) return fixed ? EMBED_HEIGHT.fixed : EMBED_HEIGHT.default;
  return Math.min(EMBED_HEIGHT.max, Math.max(EMBED_HEIGHT.min, height));
}

export function galleryEmbedUrl(origin: string, galleryId: string, { lang, view = {}, fixed = false }: EmbedOptions): string {
  const query = viewQuery(view);
  query.set('lang', lang);
  if (fixed && hasLocks(view)) query.set('fixed', '1');
  return withQuery(`${origin}/embed/gallery/${encodeURIComponent(galleryId)}`, query);
}

const escapeAttribute = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** What somebody pastes into their own website. */
export const embedCode = (origin: string, galleryId: string, title: string, options: EmbedOptions): string =>
  `<iframe src="${escapeAttribute(galleryEmbedUrl(origin, galleryId, options))}" title="${escapeAttribute(title)}" width="100%" height="${options.height ?? EMBED_HEIGHT.default}" style="border:0" loading="lazy" allow="clipboard-write"></iframe>`;

// ---------------------------------------------------------------------------
// Preparing what to publish
// ---------------------------------------------------------------------------

export interface GalleryDraft {
  settings: GallerySettings;
  /** The chosen builds. `update` replaces a published copy with the build as it is now. */
  sheets: Record<string, { description: string; update: boolean }>;
}

/** Which state of a gallery something is about. Within one epoch, only auto-publish raises the revision. */
export interface GalleryVersion {
  epoch: number;
  revision: number;
}

/** Without a gallery, an epoch that none has: the first publication is a decision as well. */
export const galleryVersion = (gallery: GalleryVersion | null): GalleryVersion => ({
  epoch: gallery?.epoch ?? -1,
  revision: gallery?.revision ?? 0,
});

/** How the gallery moved on since `seen`: by a person's decision, or only by auto-publish. */
export function galleryMove(seen: GalleryVersion, now: GalleryVersion): 'none' | 'auto' | 'decision' {
  if (seen.epoch !== now.epoch) return 'decision';
  return seen.revision === now.revision ? 'none' : 'auto';
}

/** Where a draft started: the gallery's version, and the draft before any change. */
export interface DraftBase extends GalleryVersion {
  draft: GalleryDraft;
}

/**
 * After the person withdrew the gallery themselves: that changed nothing in it, so their draft still
 * builds on it. Not if the epoch also counts a decision by somebody else, before or meanwhile. What
 * auto-publish wrote in between still shows as a newer revision.
 */
export const rebaseAfterWithdrawal = (base: DraftBase, before: GalleryVersion, after: GalleryVersion): DraftBase =>
  base.epoch === before.epoch && after.epoch === before.epoch + 1
    ? { ...base, epoch: after.epoch, revision: base.revision + 1 }
    : base;

const sameChoice = (a?: GalleryDraft['sheets'][string], b?: GalleryDraft['sheets'][string]): boolean =>
  a === b || (a !== undefined && b !== undefined && a.description === b.description && a.update === b.update);

/**
 * Puts what the person changed on top of the sheets that auto-publish wrote meanwhile. Settings and
 * every sheet that the person touched stay theirs; the others follow the gallery.
 */
export function rebaseOnAutoPublish(
  base: DraftBase,
  draft: GalleryDraft,
  details: Pick<WatchlistDetails, 'builds' | 'gallery'>,
): { base: DraftBase; draft: GalleryDraft } {
  const next = initialDraft(details);
  const changed = new Set(
    galleryCandidates(details, draft.settings).flatMap(({ build, state }) => (state === 'changed' ? [build.id] : [])),
  );
  const known = new Set(details.builds.map(({ id }) => id));
  const sheets: GalleryDraft['sheets'] = {};
  // The gallery's own first, in its order, as in a draft without changes.
  for (const id of new Set([...Object.keys(next.sheets), ...Object.keys(draft.sheets)])) {
    const mine = draft.sheets[id];
    const wanted = sameChoice(mine, base.draft.sheets[id]) ? next.sheets[id] : mine;
    if (wanted && known.has(id)) sheets[id] = { ...wanted, update: wanted.update && changed.has(id) };
  }
  return { base: { ...galleryVersion(details.gallery), draft: next }, draft: { settings: draft.settings, sheets } };
}

const DEFAULT_SETTINGS: GallerySettings = {
  teamName: null,
  logo: null,
  introduction: null,
  websiteUrl: null,
  discordUrl: null,
  showPlayerNames: false,
  showDates: false,
  violationDisplay: 'collapse',
};

/** The gallery as it is published now: nothing is chosen for the person, not even changed builds. */
export function initialDraft({ gallery }: Pick<WatchlistDetails, 'gallery'>): GalleryDraft {
  return {
    settings: gallery?.settings ?? DEFAULT_SETTINGS,
    sheets: Object.fromEntries(
      (gallery?.sheets ?? []).map(({ buildId, description }) => [buildId, { description: description ?? '', update: false }]),
    ),
  };
}

/** How many things a draft changes: sheets, and settings of the gallery. The order of the sheets is not one. */
export function countDraftChanges(base: GalleryDraft, draft: GalleryDraft): number {
  const settings = Object.keys({ ...base.settings, ...draft.settings }) as Array<keyof GallerySettings>;
  const sheets = new Set([...Object.keys(base.sheets), ...Object.keys(draft.sheets)]);
  return (
    settings.filter((key) => (base.settings[key] ?? null) !== (draft.settings[key] ?? null)).length +
    [...sheets].filter((id) => !sameChoice(base.sheets[id], draft.sheets[id])).length
  );
}

/** Whether the copy differs from the build as it is now. */
const hasDrifted = (published: Pick<WatchGallerySheet, 'title' | 'build'>, current: Pick<WatchBuild, 'title' | 'build'>): boolean =>
  published.title !== current.title || !sameBuild(published.build, current.build);

export type SheetState = 'unpublished' | 'published' | 'changed';

/** Neither version carries player names while the gallery does not show them. */
export interface GalleryCandidate {
  build: WatchBuild;
  published: WatchGallerySheet | null;
  state: SheetState;
  /** Gets published unless the person takes the current build. The older one, if only a name that is not shown differs. */
  defaultRevision: number;
  /** The gallery is public. The copies of a withdrawn one are not checked again. */
  isLive: boolean;
}

/**
 * The builds that may be in the gallery, in the order of the watchlist. They are compared as visitors
 * would see them: by the published setting, or by the one that a draft would publish.
 */
export function galleryCandidates(
  { builds, gallery }: Pick<WatchlistDetails, 'builds' | 'gallery'>,
  { showPlayerNames }: Pick<GallerySettings, 'showPlayerNames'> = gallery?.settings ?? DEFAULT_SETTINGS,
): GalleryCandidate[] {
  const visible = <T extends { build: BuildLoadout }>(copy: T): T =>
    showPlayerNames ? copy : { ...copy, build: withoutPlayerNames(copy.build) };
  const sheets = new Map((gallery?.sheets ?? []).map((sheet) => [sheet.buildId, sheet]));
  return builds.map((source) => {
    const copy = sheets.get(source.id);
    const build = visible(source);
    const published = copy ? visible(copy) : null;
    const defaultRevision = copy && hasDrifted(copy, source) ? copy.revision : source.revision;
    const state = !published ? 'unpublished' : hasDrifted(published, build) ? 'changed' : 'published';
    return { build, published, state, defaultRevision, isLive: published !== null && gallery!.isPublished };
  });
}

/** What would be published if the build is chosen: the copy that is there, until the person takes the build as it is now. */
export function shownCopy({ build, published, state, isLive }: GalleryCandidate, update: boolean): WatchBuild | WatchGallerySheet {
  if (!published) return build;
  // Both are the same without a change. The result of a public copy counts there, else the one still kept up to date.
  return (state === 'changed' ? !update : isLive) ? published : build;
}

export const CANDIDATE_FILTERS = ['all', 'chosen', 'attention'] as const;
export type CandidateFilter = (typeof CANDIDATE_FILTERS)[number];

export function matchesFilter(candidate: GalleryCandidate, filter: CandidateFilter, draft: GalleryDraft): boolean {
  if (filter === 'chosen') return draft.sheets[candidate.build.id] !== undefined;
  return filter === 'all' || candidate.state === 'changed' || shownCopy(candidate, false).status === 'invalid';
}

/** What deleting a build means outside the watchlist, as message keys: its sheet ends, and webhooks tell the team. */
export function galleryDeletionNotes({ gallery, webhooks }: Pick<WatchlistDetails, 'gallery' | 'webhooks'>, buildId: string): string[] {
  if (!gallery?.isPublished || !gallery.sheets.some((sheet) => sheet.buildId === buildId)) return [];
  return ['watch.build.deleteGalleryNote', ...(webhooks.every(isWebhookPaused) ? [] : ['watch.build.deleteWebhookNote'])];
}

/** Published sheets whose build has moved on. */
export const pendingChanges = (details: Pick<WatchlistDetails, 'builds' | 'gallery'>): number =>
  details.gallery?.isPublished ? galleryCandidates(details).filter(({ state }) => state === 'changed').length : 0;

export function draftContent(draft: GalleryDraft, candidates: readonly GalleryCandidate[]): GalleryContent {
  return {
    settings: draft.settings,
    sheets: candidates.flatMap(({ build, state, defaultRevision }) => {
      const chosen = draft.sheets[build.id];
      if (!chosen) return [];
      const takesCurrent = state === 'changed' && chosen.update;
      return [
        {
          buildId: build.id,
          revision: takesCurrent ? build.revision : defaultRevision,
          description: chosen.description.trim() || null,
        },
      ];
    }),
  };
}

const parseHttps = (value: string): URL | null => {
  if (!URL.canParse(value)) return null;
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password ? url : null;
};

/** Empty for an anonymous gallery. */
export const isPersonalName = (value: string | null): boolean => !value?.trim() || isPublisherName(value.trim());

export const isWebsiteUrl = (value: string | null): boolean => !value?.trim() || parseHttps(value.trim()) !== null;

export function isDiscordInvite(value: string | null): boolean {
  if (!value?.trim()) return true;
  const url = parseHttps(value.trim());
  if (!url) return false;
  return url.hostname === 'discord.gg'
    ? /^\/[\w-]+\/?$/.test(url.pathname)
    : /^(?:www\.)?discord(?:app)?\.com$/.test(url.hostname) && /^\/invite\/[\w-]+\/?$/.test(url.pathname);
}
