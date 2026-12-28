import { compareNames, getCatalog, normalizeSearchText, resolveEntityName, searchCatalog } from '@rbd/catalog';
import type { BuildLoadout, BuildViolation } from '@rbd/core';
import type { ExportSheetDialogProps } from '../components/ExportSheetDialog';
import { getBuildSide, localizeViolation } from './buildState';
import { getPlayer, getRuleKillerSlug, getSlotContent, listLoadoutSlots } from './loadout';
import type {
  GalleryContent,
  GalleryGroup,
  GallerySettings,
  PublicGallery,
  PublicGallerySheet,
  WatchBuild,
  WatchGallerySheet,
  WatchlistDetails,
} from './types';
import { isWebhookPaused, listPlayers, parseTargetPath, sameBuild } from './watch';

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** Limits of the API: longer texts are refused. */
export const TEAM_NAME_MAX = 80;
export const INTRODUCTION_MAX = 1_000;
export const DESCRIPTION_MAX = 500;
const LOGO_MAX_LENGTH = 280_000;
const LOGO_SIZE = 256;

// ---------------------------------------------------------------------------
// What the visitor looks at. It is in the address, so that a view can be shared.
// ---------------------------------------------------------------------------

export const GALLERY_KINDS = ['killer', 'survivor'] as const;
export type GalleryKind = (typeof GALLERY_KINDS)[number];

/** In place of a Killer: Survivor builds that name no opponent. */
export const NO_KILLER = 'none';

export interface GallerySearch {
  /** Absent for the publisher's own choice. */
  group?: GalleryGroup;
  kind?: GalleryKind;
  /** A Killer's slug or `NO_KILLER`. */
  killer?: string;
  q?: string;
}

export function parseGallerySearch(search: Record<string, unknown>): GallerySearch {
  // The router reads a query such as `q=9` as a number.
  const q = typeof search.q === 'string' || typeof search.q === 'number' ? String(search.q).slice(0, 100) : '';
  return {
    group: search.group === 'killer' || search.group === 'side' ? search.group : undefined,
    // Links shared before the two Survivor filters were combined still open on that side.
    kind: search.kind === 'solo' || search.kind === 'team' ? 'survivor' : GALLERY_KINDS.find((kind) => kind === search.kind),
    killer: typeof search.killer === 'string' && /^[a-z0-9_]{1,80}$/.test(search.killer) ? search.killer : undefined,
    q: q.trim() ? q : undefined,
  };
}

/** Group by the Crafter's side without changing how each sheet is validated. */
export const galleryKind = getBuildSide;

export const sheetKiller = (sheet: Pick<PublicGallerySheet, 'build'>): string => getRuleKillerSlug(sheet.build) ?? NO_KILLER;

export function killerName(slug: string, gameLocale: string): string {
  const killer = getCatalog().killers[slug];
  return killer ? resolveEntityName(killer, gameLocale) : slug;
}

/** The Killers of a gallery by name, and last `NO_KILLER` if there are sheets for it. */
export function listKillers(sheets: readonly Pick<PublicGallerySheet, 'build'>[], gameLocale: string): string[] {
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

export interface SheetGroup {
  /** A Killer's slug, `NO_KILLER`, or a `GalleryKind`. */
  key: string;
  sheets: PublicGallerySheet[];
}

/** Groups without sheets are left out. Within a Killer, their own builds come first. */
export function groupSheets(sheets: readonly PublicGallerySheet[], group: GalleryGroup, gameLocale: string): SheetGroup[] {
  const ofKind = (kind: GalleryKind, from: readonly PublicGallerySheet[]) => from.filter(({ build }) => galleryKind(build) === kind);
  const groups =
    group === 'side'
      ? GALLERY_KINDS.map((key) => ({ key, sheets: ofKind(key, sheets) }))
      : listKillers(sheets, gameLocale).map((key) => {
          const own = sheets.filter((sheet) => sheetKiller(sheet) === key);
          return { key, sheets: GALLERY_KINDS.flatMap((kind) => ofKind(kind, own)) };
        });
  return groups.filter((entry) => entry.sheets.length > 0);
}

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
          summaryMessages: violations.slice(0, 4).map((violation) => localizeViolation(t, violation)),
        },
    catalog: getCatalog(),
  };
}

// ---------------------------------------------------------------------------
// Sharing
// ---------------------------------------------------------------------------

/** The address of a gallery, with the view that a visitor has open. */
export function galleryUrl(origin: string, galleryId: string, view: GallerySearch = {}, embed = false): string {
  const query = new URLSearchParams(Object.entries(view).filter((entry): entry is [string, string] => Boolean(entry[1])));
  const suffix = query.size > 0 ? `?${query}` : '';
  return `${origin}${embed ? '/embed' : ''}/gallery/${encodeURIComponent(galleryId)}${suffix}`;
}

const escapeAttribute = (text: string): string =>
  text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

/** What a publisher pastes into their own website. */
export const embedCode = (origin: string, galleryId: string, title: string, lang: string): string =>
  `<iframe src="${escapeAttribute(`${galleryUrl(origin, galleryId, {}, true)}?${new URLSearchParams({ lang })}`)}" title="${escapeAttribute(title)}" width="100%" height="800" style="border:0" loading="lazy" allow="clipboard-write"></iframe>`;

// ---------------------------------------------------------------------------
// Preparing what to publish
// ---------------------------------------------------------------------------

export interface GalleryDraft {
  settings: GallerySettings;
  /** The chosen builds. `update` replaces a published copy with the build as it is now. */
  sheets: Record<string, { description: string; update: boolean }>;
}

/** Where a draft started: the gallery's revision, and the draft before any change. */
export interface DraftBase {
  revision: number;
  draft: GalleryDraft;
}

/**
 * After the person withdrew the gallery themselves: that changed nothing in it, so their draft still
 * builds on it. Not if the revision also counts a change by somebody else, before or meanwhile.
 */
export const rebaseAfterWithdrawal = (base: DraftBase, before: number, after: number): DraftBase =>
  base.revision === before && after === before + 1 ? { ...base, revision: after } : base;

const DEFAULT_SETTINGS: GallerySettings = {
  teamName: null,
  logo: null,
  introduction: null,
  websiteUrl: null,
  discordUrl: null,
  showPlayerNames: false,
  showDates: false,
  defaultGroup: 'killer',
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

/** Whether visitors see something else than the build as it is now. */
export const hasDrifted = (published: Pick<WatchGallerySheet, 'title' | 'build'>, current: Pick<WatchBuild, 'title' | 'build'>): boolean =>
  published.title !== current.title || !sameBuild(published.build, current.build);

export type SheetState = 'unpublished' | 'published' | 'changed';

export interface GalleryCandidate {
  build: WatchBuild;
  published: WatchGallerySheet | null;
  state: SheetState;
  /** Full matches are never published, although an earlier copy of the build may be. */
  canTakeCurrent: boolean;
}

/** The builds that may be in the gallery, in the order of the watchlist. */
export function galleryCandidates({ builds, gallery }: Pick<WatchlistDetails, 'builds' | 'gallery'>): GalleryCandidate[] {
  const sheets = new Map((gallery?.sheets ?? []).map((sheet) => [sheet.buildId, sheet]));
  return builds.flatMap((build) => {
    const published = sheets.get(build.id) ?? null;
    const canTakeCurrent = build.build.mode !== 'full_squad';
    if (!published && !canTakeCurrent) return [];
    const state = !published ? 'unpublished' : hasDrifted(published, build) ? 'changed' : 'published';
    return [{ build, published, state, canTakeCurrent }];
  });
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
    sheets: candidates.flatMap(({ build, published, state, canTakeCurrent }) => {
      const chosen = draft.sheets[build.id];
      if (!chosen) return [];
      const keepsCopy = published !== null && (!canTakeCurrent || (state === 'changed' && !chosen.update));
      return [
        {
          buildId: build.id,
          revision: keepsCopy ? published.revision : build.revision,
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

export const isWebsiteUrl = (value: string | null): boolean => !value?.trim() || parseHttps(value.trim()) !== null;

export function isDiscordInvite(value: string | null): boolean {
  if (!value?.trim()) return true;
  const url = parseHttps(value.trim());
  if (!url) return false;
  return url.hostname === 'discord.gg'
    ? /^\/[\w-]+\/?$/.test(url.pathname)
    : /^(?:www\.)?discord(?:app)?\.com$/.test(url.hostname) && /^\/invite\/[\w-]+\/?$/.test(url.pathname);
}

/** Draws the image anew: small enough to store, and without the camera data that a photo may carry. */
export async function readLogo(file: Blob): Promise<string> {
  const image = await createImageBitmap(file);
  try {
    for (let size = LOGO_SIZE; size >= 64; size /= 2) {
      const scale = Math.min(1, size / Math.max(image.width, image.height));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      const context = canvas.getContext('2d');
      if (!context) break;
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const url = canvas.toDataURL('image/png');
      if (url.length <= LOGO_MAX_LENGTH) return url;
    }
  } finally {
    image.close();
  }
  throw new Error('The image cannot be used as a logo');
}
