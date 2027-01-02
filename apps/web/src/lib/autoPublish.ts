import { galleryCandidates, pendingChanges } from './gallery';
import type {
  AutoPublishPause,
  GalleryAddResult,
  GalleryEditResult,
  GallerySettings,
  WatchlistDetails,
  WatchlistSummary,
} from './types';

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** What saving does to the gallery, as far as the page knows. `none` also stands for people whose changes wait for a manager. */
export type AutoPublishExpectation = 'none' | 'will_update' | `paused:${AutoPublishPause}`;

export const pauseOf = (expectation: AutoPublishExpectation): AutoPublishPause | null =>
  expectation.startsWith('paused:') ? (expectation.slice('paused:'.length) as AutoPublishPause) : null;

const expectation = (status: 'active' | 'paused' | 'off', pauseReason: AutoPublishPause | null): AutoPublishExpectation =>
  status === 'active' ? 'will_update' : status === 'paused' && pauseReason ? `paused:${pauseReason}` : 'none';

/** For an edit of this build. One that is not in the gallery never gets there by an edit. */
export function autoPublishFor({ gallery }: Pick<WatchlistDetails, 'gallery'>, buildId: string): AutoPublishExpectation {
  if (!gallery?.canAutoPublish || !gallery.sheets.some((sheet) => sheet.buildId === buildId)) return 'none';
  return expectation(gallery.autoPublish.status, gallery.autoPublish.pauseReason);
}

/** For builds that this person adds on the page of the watchlist. */
export const autoPublishForNew = ({ gallery }: Pick<WatchlistDetails, 'gallery'>): AutoPublishExpectation =>
  gallery?.canAutoPublish ? expectation(gallery.autoPublish.status, gallery.autoPublish.pauseReason) : 'none';

/** For a build that this person adds to one of their lists. */
export const autoPublishInto = (list: Pick<WatchlistSummary, 'gallery'> | null): AutoPublishExpectation =>
  list?.gallery?.canAutoPublish ? expectation(list.gallery.autoPublish, list.gallery.pauseReason) : 'none';

/** The `publish` of a request: nothing gets published that the page did not announce. */
export const mayPublish = (expected: AutoPublishExpectation, optOut: boolean): boolean => expected !== 'none' && !optOut;

/** Whether the public copy of a build is older than the build, so that saving publishes more than the edit. */
export const hasPendingChange = (details: Pick<WatchlistDetails, 'builds' | 'gallery'>, buildId: string): boolean =>
  galleryCandidates(details).some(({ build, state }) => build.id === buildId && state === 'changed');

export const pauseReason = (t: Translate, pause: AutoPublishPause): string => t(`watch.auto.pause.${pause}`);

/** The sentence after "Saved." about new builds, or null where nobody expects one. */
export function addedNote(t: Translate, { added, skipped, reason }: GalleryAddResult): string | null {
  if (added > 0) return t('watch.auto.added.published', { count: added });
  if (skipped === 0 || !reason || reason === 'off') return null;
  return reason === 'opted_out' || reason === 'guest'
    ? t(`watch.auto.added.${reason}`)
    : t('watch.auto.added.paused', { reason: pauseReason(t, reason) });
}

/** The sentence after "Saved." about an edit, or null if it makes no difference to visitors. */
export function editedNote(t: Translate, { outcome, reason }: GalleryEditResult): string | null {
  if (outcome === 'updated') return t('watch.auto.edited.published');
  if (outcome !== 'skipped' || !reason) return null;
  if (reason === 'off') return t('watch.names.savedPublished');
  return reason === 'opted_out' || reason === 'guest'
    ? t(`watch.auto.edited.${reason}`)
    : t('watch.auto.edited.paused', { reason: pauseReason(t, reason) });
}

/** `text` may be a sentence or, like "Updated · rev 2", only a part of one. */
export const withNote = (text: string, note: string | null): string => (note ? `${text}${/[.。]$/.test(text) ? ' ' : ' · '}${note}` : text);

/** What a manager agrees to by turning auto-publish on, line by line. */
export function autoPublishTerms(
  t: Translate,
  details: Pick<WatchlistDetails, 'builds' | 'gallery'>,
  { showPlayerNames, violationDisplay }: Pick<GallerySettings, 'showPlayerNames' | 'violationDisplay'>,
): string[] {
  const unpublished = galleryCandidates(details).filter(({ state }) => state === 'unpublished').length;
  const pending = pendingChanges(details);
  const existing = unpublished && pending ? 'both' : unpublished ? 'unpublished' : pending ? 'pending' : null;
  return [
    t('watch.auto.terms.added'),
    t('watch.auto.terms.edited'),
    t('watch.auto.terms.violations', { display: t(`watch.gallery.violations.${violationDisplay}`) }),
    t(showPlayerNames ? 'watch.auto.terms.namesOn' : 'watch.auto.terms.namesOff'),
    t('watch.auto.terms.settings'),
    t('watch.auto.terms.editors'),
    t('watch.auto.terms.optOut'),
    ...(existing ? [t(`watch.auto.terms.existing.${existing}`, { unpublished, pending })] : []),
  ];
}
