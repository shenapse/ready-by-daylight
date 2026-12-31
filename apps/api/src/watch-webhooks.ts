import { type LocalizedText, resolveLocalizedText } from '@rbd/catalog';
import type { BuildViolation } from '@rbd/core';
import { decryptText, encryptText, hmacSha256Hex } from './crypto.js';
import { ApiError } from './http.js';
import { sessionSecret } from './middleware.js';
import type {
  Env,
  ServiceContext,
  WatchBuildStatus,
  WatchEventType,
  WatchlistWebhookRow,
  WatchTargetType,
  WatchWebhookKind,
} from './types.js';

/**
 * Outgoing webhooks of Build Watch. People choose the URLs, so they are checked before they are stored
 * and again before every request, redirects are never followed, and nothing of a response except its
 * status is read or shown.
 */

const TIMEOUT_MS = 8_000;
export const MAX_CONSECUTIVE_FAILURES = 5;
/** Deliveries kept for each watchlist. */
const DELIVERIES_KEPT = 50;
const MAX_URL_LENGTH = 2_000;
/** Violations listed for each build in a generic payload. */
const MAX_PAYLOAD_VIOLATIONS = 20;

// ---------------------------------------------------------------------------
// URLs and secrets
// ---------------------------------------------------------------------------

const DISCORD_WEBHOOK =
  /^https:\/\/(?:canary\.|ptb\.)?discord\.com\/api\/webhooks\/(\d{15,22})\/[A-Za-z0-9_-]{20,200}$/;
/** Names that never belong to a public service. */
const PRIVATE_SUFFIX = /(?:^|\.)(?:localhost|local|internal|intranet|lan|home|corp|private|test|invalid|onion|home\.arpa)$/;

const invalidUrl = (message: string) => new ApiError(400, 'invalid_webhook_url', message);

/** Checks a webhook URL and returns it normalized, or throws `400 invalid_webhook_url`. */
export function parseWebhookUrl(kind: WatchWebhookKind, input: string): string {
  const text = input.trim();
  if (kind === 'discord') {
    if (!DISCORD_WEBHOOK.test(text)) {
      throw invalidUrl('Expected a Discord webhook URL: https://discord.com/api/webhooks/<id>/<token>');
    }
    return text;
  }
  if (text.length > MAX_URL_LENGTH || !URL.canParse(text)) throw invalidUrl('Expected an https URL');
  const url = new URL(text);
  if (url.protocol !== 'https:') throw invalidUrl('Expected an https URL');
  if (url.username || url.password) throw invalidUrl('The URL must not contain credentials');
  // The URL parser has already turned forms such as 0x7f.1 or 2130706433 into dotted IPv4.
  const host = url.hostname.replace(/\.+$/, '');
  if (host.startsWith('[') || /^[\d.]+$/.test(host)) throw invalidUrl('Use a host name, not an IP address');
  if (!host.includes('.') || PRIVATE_SUFFIX.test(host)) throw invalidUrl('The host must be public');
  url.hostname = host;
  url.hash = '';
  return url.href;
}

/** Recognizable, without the parts that authorize a request. */
export function maskWebhookUrl(kind: WatchWebhookKind, url: string): string {
  if (kind === 'discord') return `https://discord.com/api/webhooks/…${DISCORD_WEBHOOK.exec(url)![1]!.slice(-4)}/…`;
  const { origin, pathname, search } = new URL(url);
  return pathname === '/' && !search ? `${origin}/` : `${origin}/…`;
}

const secretContext = (webhookId: string, field: 'url' | 'secret') => `watchlist_webhooks:${webhookId}:${field}`;

export const encryptWebhookField = (env: Env, webhookId: string, field: 'url' | 'secret', value: string) =>
  encryptText(value, sessionSecret(env), secretContext(webhookId, field));

const decryptWebhookField = (env: Env, webhookId: string, field: 'url' | 'secret', stored: string) =>
  decryptText(stored, sessionSecret(env), secretContext(webhookId, field));

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

/** A violation without provenance, which could name private groups. */
export type WatchViolation = Omit<BuildViolation, 'provenance'>;

export interface NotifiedBuild {
  id: string;
  title: string;
  externalId: string | null;
  externalUrl: string | null;
  status: WatchBuildStatus;
  violationCount: number;
  violations: WatchViolation[];
}

/** A sheet that left the gallery because its build was deleted. */
export type EndedSheet = Pick<NotifiedBuild, 'id' | 'title' | 'externalId' | 'externalUrl'>;

export interface WatchNotification {
  type: WatchEventType;
  watchlist: { id: string; name: string };
  target: {
    type: WatchTargetType;
    id: string | null;
    name: LocalizedText;
    /** Path on the site, when the target can be opened. */
    path: string | null;
    versionKey: string | null;
    versionLabel: string | null;
    previousVersionLabel: string | null;
  };
  /** Builds that became invalid or got other violations. */
  regressions: NotifiedBuild[];
  /** Builds that became valid. */
  resolved: NotifiedBuild[];
  /** The same for the published copies in the watchlist's gallery, under the IDs of their builds. */
  gallery?: { regressions: NotifiedBuild[]; resolved: NotifiedBuild[] };
  /** `gallery_sheets_removed`: the sheets, under the IDs of the deleted builds. */
  removedSheets?: EndedSheet[];
  totals: { builds: number; invalid: number };
  /** `team_fix`: who fixed it. */
  actorName?: string;
}

export const buildUrl = (origin: string | undefined, watchlistId: string, buildId?: string): string | null =>
  origin === undefined
    ? null
    : `${origin}/?watch=${encodeURIComponent(watchlistId)}${buildId ? `&build=${encodeURIComponent(buildId)}` : ''}`;

export const galleryUrl = (origin: string | undefined, watchlistId: string): string | null =>
  origin === undefined ? null : `${origin}/watch/${encodeURIComponent(watchlistId)}?tab=gallery`;

export function genericPayload(event: WatchNotification, deliveryId: string, now: number, origin?: string) {
  const { path, ...target } = event.target;
  const listed = (url: (id: string) => string | null) => ({ violations, ...item }: NotifiedBuild) => ({
    ...item,
    url: url(item.id),
    violations: violations.slice(0, MAX_PAYLOAD_VIOLATIONS),
  });
  const build = listed((id) => buildUrl(origin, event.watchlist.id, id));
  const sheet = listed(() => galleryUrl(origin, event.watchlist.id));
  return {
    event: event.type,
    deliveryId,
    createdAt: now,
    watchlist: { ...event.watchlist, url: buildUrl(origin, event.watchlist.id) },
    target: { ...target, url: origin && path ? `${origin}${path}` : null },
    totals: event.totals,
    regressions: event.regressions.map(build),
    resolved: event.resolved.map(build),
    ...(event.gallery && {
      gallery: { regressions: event.gallery.regressions.map(sheet), resolved: event.gallery.resolved.map(sheet) },
    }),
    ...(event.removedSheets && {
      removedSheets: event.removedSheets.map((item) => ({ ...item, url: galleryUrl(origin, event.watchlist.id) })),
    }),
    ...(event.actorName !== undefined && { actorName: event.actorName }),
  };
}

// Discord allows 256 characters in an embed's title and 4096 in its description.
const TITLE_LIMIT = 256;
const DESCRIPTION_LIMIT = 4_096;
/** Room for the line that says how many builds were left out. */
const DESCRIPTION_RESERVE = 200;
const VIOLATIONS_SHOWN = 3;
const COLORS: Record<WatchEventType, number> = {
  build_regression: 0xd83c3e,
  build_resolved: 0x2d9d5f,
  ruleset_updated: 0x4f6bed,
  team_fix: 0x2d9d5f,
  gallery_sheets_removed: 0xd9902f,
  test: 0x7a7f87,
};

const cut = (text: string, limit: number): string => {
  const characters = [...text];
  return characters.length <= limit ? text : `${characters.slice(0, limit - 1).join('')}…`;
};
/** Text written by people, shown literally: no Markdown, links or mentions. */
const plain = (text: string, limit: number): string =>
  cut(text.replace(/\s+/g, ' ').trim(), limit).replace(/[\\*_~`|>#[\]()<@:-]/g, (char) => `\\${char}`);

/** `published`: the copy in the gallery is meant, or is concerned as well. */
type DiscordItem = NotifiedBuild & { published?: 'only' | 'too' };

/** One entry per build, even if its published copy changed as well. */
function discordItems(builds: NotifiedBuild[], sheets: NotifiedBuild[] = []): DiscordItem[] {
  const published = new Set(sheets.map(({ id }) => id));
  const listed = new Set(builds.map(({ id }) => id));
  return [
    ...builds.map((build) => (published.has(build.id) ? { ...build, published: 'too' as const } : build)),
    ...sheets.filter(({ id }) => !listed.has(id)).map((sheet) => ({ ...sheet, published: 'only' as const })),
  ];
}

const sourceLink = ({ externalUrl }: Pick<NotifiedBuild, 'externalUrl'>): string =>
  externalUrl ? ` · [Source](${externalUrl.replaceAll('(', '%28').replaceAll(')', '%29')})` : '';

/** People may leave a build without a title. */
const boldTitle = (title: string): string => `**${plain(title, 100) || 'Untitled build'}**`;

function buildLines(build: DiscordItem, event: WatchNotification, origin?: string): string {
  const url =
    build.published === 'only'
      ? galleryUrl(origin, event.watchlist.id)
      : buildUrl(origin, event.watchlist.id, build.id);
  const suffix = { only: ' (published sheet)', too: ' (also published)' };
  const title = `${boldTitle(build.title)}${build.published ? suffix[build.published] : ''}`;
  const heading = `${title}${url ? ` · [${build.status === 'invalid' ? 'Fix' : 'Open'}](${url})` : ''}${sourceLink(build)}`;
  if (build.status !== 'invalid') return `✅ ${heading}`;
  const shown = build.violations.slice(0, VIOLATIONS_SHOWN).map(({ message }) => `- ${plain(message, 160)}`);
  const more = build.violationCount - shown.length;
  return [`❌ ${heading}`, ...shown, ...(more > 0 ? [`- and ${more} more`] : [])].join('\n');
}

export function discordPayload(event: WatchNotification, now: number, origin?: string) {
  const { target, totals } = event;
  const regressions = discordItems(event.regressions, event.gallery?.regressions);
  const resolved = discordItems(event.resolved, event.gallery?.resolved);
  const removed = event.removedSheets ?? [];
  const count = (n: number, text: string) => `${n} build${n === 1 ? '' : 's'} ${text}`;
  const title = {
    build_regression: `${count(regressions.length, regressions.length === 1 ? 'needs' : 'need')} a fix`,
    build_resolved: `${count(resolved.length, resolved.length === 1 ? 'is' : 'are')} valid again`,
    ruleset_updated: 'Ruleset updated',
    gallery_sheets_removed: `${removed.length} published sheet${removed.length === 1 ? '' : 's'} removed`,
    team_fix: `Build fixed${event.actorName ? ` by ${cut(event.actorName, 60)}` : ''}`,
    test: 'Test notification',
  }[event.type];

  const version =
    target.previousVersionLabel && target.previousVersionLabel !== target.versionLabel
      ? `${plain(target.previousVersionLabel, 80)} → ${plain(target.versionLabel ?? '', 80)}`
      : plain(target.versionLabel ?? '', 80);
  const intro = [
    `**${plain(resolveLocalizedText(target.name), 200)}**${version ? ` · ${version}` : ''}`,
    ...(event.type === 'test' ? ['This webhook receives the notifications of this watchlist.'] : []),
    ...(event.type === 'gallery_sheets_removed'
      ? ['Their builds were deleted, so they are no longer in the public gallery.']
      : []),
    ...(event.type === 'ruleset_updated' && totals.builds > 0
      ? [`${totals.invalid} of ${count(totals.builds, 'invalid')}`]
      : []),
  ].join('\n');

  const items = [
    ...[...regressions, ...resolved].map((item) => buildLines(item, event, origin)),
    ...removed.map((sheet) => `➖ ${boldTitle(sheet.title)}${sourceLink(sheet)}`),
  ];
  let description = intro;
  let shown = 0;
  for (const item of items) {
    const next = `${description}\n\n${item}`;
    // Discord's own unit is unclear for emoji; UTF-16 length is the larger count.
    if (next.length > DESCRIPTION_LIMIT - DESCRIPTION_RESERVE) break;
    description = next;
    shown += 1;
  }
  if (shown < items.length) description += `\n\nand ${items.length - shown} more in the watchlist`;

  const url = (event.type === 'gallery_sheets_removed' ? galleryUrl : buildUrl)(origin, event.watchlist.id);
  return {
    username: 'Ready by Daylight',
    // Titles are written by people and must never ping anyone.
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: cut(title, TITLE_LIMIT),
        ...(url && { url }),
        description,
        color: COLORS[event.type],
        footer: { text: cut(`Build Watch · ${event.watchlist.name}`, 200) },
        timestamp: new Date(now).toISOString(),
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Delivery
// ---------------------------------------------------------------------------

export interface DeliveryResult {
  ok: boolean;
  httpStatus: number | null;
  /** A stable code. The original error is not kept: it may contain the URL. */
  error: string | null;
}

async function send(
  c: ServiceContext,
  webhook: WatchlistWebhookRow,
  event: WatchNotification,
  deliveryId: string,
  origin: string | undefined,
): Promise<DeliveryResult> {
  const failed = (error: string, httpStatus: number | null = null) => ({ ok: false, httpStatus, error });
  const { env } = c;
  const now = c.var.deps.now();
  const stored = await decryptWebhookField(env, webhook.id, 'url', webhook.url_encrypted);
  const secret =
    webhook.secret_encrypted === null
      ? null
      : await decryptWebhookField(env, webhook.id, 'secret', webhook.secret_encrypted);
  if (stored === null || (webhook.kind === 'generic' && secret === null)) return failed('secret_unreadable');
  let url: string;
  try {
    url = parseWebhookUrl(webhook.kind, stored);
  } catch {
    return failed('invalid_webhook_url');
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'User-Agent': 'ReadyByDaylight-BuildWatch/1.0',
  };
  let body: string;
  if (webhook.kind === 'discord') {
    body = JSON.stringify(discordPayload(event, now, origin));
  } else {
    body = JSON.stringify(genericPayload(event, deliveryId, now, origin));
    const timestamp = String(Math.floor(now / 1000));
    headers['X-RBD-Event'] = event.type;
    headers['X-RBD-Delivery'] = deliveryId;
    headers['X-RBD-Timestamp'] = timestamp;
    headers['X-RBD-Signature-256'] = `sha256=${await hmacSha256Hex(secret!, `${timestamp}.${body}`)}`;
  }
  try {
    const response = await c.var.deps.fetch(url, {
      method: 'POST',
      headers,
      body,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    await response.body?.cancel().catch(() => undefined);
    return response.status >= 200 && response.status < 300
      ? { ok: true, httpStatus: response.status, error: null }
      : failed(`http_${response.status}`, response.status);
  } catch (error) {
    return failed(error instanceof Error && error.name === 'TimeoutError' ? 'timeout' : 'network_error');
  }
}

/** Sends one event to one webhook and records the outcome. Pauses a webhook that keeps failing. */
export async function deliver(
  c: ServiceContext,
  webhook: WatchlistWebhookRow,
  event: WatchNotification,
  origin: string | undefined,
): Promise<DeliveryResult> {
  const db = c.env.DB;
  const deliveryId = crypto.randomUUID();
  const result = await send(c, webhook, event, deliveryId, origin);
  const now = c.var.deps.now();
  const gone = webhook.kind === 'discord' && (result.httpStatus === 404 || result.httpStatus === 410);
  // Discord asks to slow down, for example when many builds are deleted one by one. That message is lost,
  // but the webhook works: it must not be paused, or later violations would go unnoticed.
  const failures = webhook.kind === 'discord' && result.httpStatus === 429 ? 0 : 1;
  // Retrying cannot help with these.
  const pauseNow = gone ? 'webhook_gone' : result.error === 'secret_unreadable' ? result.error : null;
  await db.batch([
    result.ok
      ? db
          .prepare(
            `UPDATE watchlist_webhooks SET consecutive_failures = 0, last_delivered_at = ?2,
               last_status_code = ?3, last_error = NULL WHERE id = ?1`,
          )
          .bind(webhook.id, now, result.httpStatus)
      : db
          .prepare(
            `UPDATE watchlist_webhooks SET consecutive_failures = consecutive_failures + ?7,
               last_status_code = ?3, last_error = ?4,
               paused_reason = CASE WHEN paused_at IS NOT NULL THEN paused_reason
                 WHEN ?5 IS NOT NULL THEN ?5
                 WHEN consecutive_failures + ?7 >= ?6 THEN 'repeated_failures' END,
               paused_at = CASE WHEN paused_at IS NOT NULL THEN paused_at
                 WHEN ?5 IS NOT NULL OR consecutive_failures + ?7 >= ?6 THEN ?2 END
             WHERE id = ?1`,
          )
          .bind(webhook.id, now, result.httpStatus, result.error, pauseNow, MAX_CONSECUTIVE_FAILURES, failures),
    // Selected from the webhook, so that one deleted meanwhile does not fail the batch.
    db
      .prepare(
        `INSERT INTO watchlist_deliveries (id, watchlist_id, webhook_id, event_type, version_key, status,
           http_status, error_message, created_at)
         SELECT ?1, watchlist_id, id, ?3, ?4, ?5, ?6, ?7, ?8 FROM watchlist_webhooks WHERE id = ?2`,
      )
      .bind(
        deliveryId,
        webhook.id,
        event.type,
        event.target.versionKey,
        result.ok ? 'sent' : 'failed',
        result.httpStatus,
        result.error,
        now,
      ),
    db
      .prepare(
        `DELETE FROM watchlist_deliveries WHERE watchlist_id = ?1 AND rowid NOT IN (
           SELECT rowid FROM watchlist_deliveries WHERE watchlist_id = ?1
           ORDER BY created_at DESC, rowid DESC LIMIT ${DELIVERIES_KEPT})`,
      )
      .bind(webhook.watchlist_id),
  ]);
  return result;
}

/** Sends an event to every active webhook of its watchlist. Never throws. */
export async function notify(
  c: ServiceContext,
  event: WatchNotification,
  origin: string | undefined,
  kind?: WatchWebhookKind,
): Promise<void> {
  try {
    const { results } = await c.env.DB.prepare(
      `SELECT * FROM watchlist_webhooks
       WHERE watchlist_id = ?1 AND enabled = 1 AND paused_at IS NULL AND (?2 IS NULL OR kind = ?2)`,
    )
      .bind(event.watchlist.id, kind ?? null)
      .all<WatchlistWebhookRow>();
    const outcomes = await Promise.allSettled(results.map((webhook) => deliver(c, webhook, event, origin)));
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') console.error('Build Watch delivery failed', outcome.reason);
    }
  } catch (error) {
    console.error('Build Watch notification failed', event.watchlist.id, error);
  }
}
