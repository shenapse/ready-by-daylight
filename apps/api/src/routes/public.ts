import { Hono } from 'hono';
import { z } from 'zod';
import { sha256Hex } from '../crypto.js';
import {
  effectiveVisibility,
  ephemeralEventJson,
  orgJson,
  rulesetEffectiveStatus,
  rulesetJson,
  versionSummaryJson,
} from '../db.js';
import {
  effectiveEphemeralVisibility,
  exportEphemeralResponse,
  findEphemeralEvent,
  loadEphemeralCompiled,
  projectEphemeral,
} from '../ephemeral.js';
import { findPublicGallery, galleryPath } from '../gallery.js';
import { ApiError, notFound, parseWith, readJson } from '../http.js';
import {
  clientIp,
  currentUser,
  findOrg,
  humanAccess,
  isDevelopment,
  issueCookie,
  membershipRole,
  rateLimit,
  requireHumanSession,
  TEST_SITE_KEY,
} from '../middleware.js';
import {
  exportResponse,
  findRuleset,
  getVersion,
  listVersions,
  loadCompiled,
  projectVersion,
  readExportQuery,
} from '../rulesets.js';
import type { AppContext, AppEnv, RulesetRow } from '../types.js';

/**
 * Cache lifetimes for reads that are the same for every visitor. Set them only once a response is
 * ready: a header set before an error is thrown would be sent with the error too.
 */
const CACHE_LIVE = 'public, max-age=30, s-maxage=60';
const CACHE_VERSION = 'public, max-age=60, s-maxage=300';
/** For downloads that only members or the owner may have. */
const CACHE_PRIVATE = 'private, no-store';

/** Unlisted rulesets are left out of the list but can still be opened by direct link. */
async function findPublished(c: AppContext, orgSlug: string, rulesetSlug: string) {
  const org = await findOrg(c.env.DB, orgSlug);
  const ruleset = org && (await findRuleset(c.env.DB, org.id, rulesetSlug));
  if (
    !org ||
    org.suspended_at !== null ||
    !ruleset?.latest_version_id ||
    ruleset.moderation_status === 'hidden'
  ) {
    throw notFound('Ruleset');
  }
  return { org, ruleset };
}

async function rulesetResponse(
  c: AppContext,
  orgSlug: string,
  rulesetSlug: string,
  versionTag?: string,
) {
  const { org, ruleset } = await findPublished(c, orgSlug, rulesetSlug);
  const allVersions = await listVersions(c.env.DB, ruleset.id);
  const visibleVersions = allVersions.filter((version) => version.hidden_at === null);
  const latest = visibleVersions[0];
  if (!latest) throw notFound('Ruleset');
  const version =
    versionTag === undefined
      ? latest
      : visibleVersions.find((candidate) => candidate.version_tag === versionTag);
  if (!version) throw notFound('Version');
  const hiddenTags = new Set(
    allVersions
      .filter((candidate) => candidate.hidden_at !== null)
      .map((candidate) => candidate.version_tag),
  );
  const loaded = await loadCompiled(c.env.STORAGE, version);
  const compiled =
    hiddenTags.size === 0
      ? loaded
      : {
          ...loaded,
          changelog: loaded.changelog.filter((entry) => !hiddenTags.has(entry.version)),
        };
  const body = {
    org: orgJson(org),
    ruleset: rulesetJson(ruleset, c.var.deps.now()),
    versionTag: version.version_tag,
    latestVersionTag: latest.version_tag,
    isOutdated: version.id !== latest.id,
    versions: visibleVersions.map(versionSummaryJson),
    ...projectVersion(compiled, version, effectiveVisibility(ruleset)),
  };
  c.header('Cache-Control', versionTag === undefined ? CACHE_LIVE : CACHE_VERSION);
  return c.json(body);
}

export const publicRoutes = new Hono<AppEnv>()
  .get('/human-status', async (c) => {
    const access = await humanAccess(c);
    return c.json({
      verified: access !== null,
      siteKey: c.env.TURNSTILE_SITE_KEY || (isDevelopment(c.env) ? TEST_SITE_KEY : ''),
      ...(access && { expiresAt: access.exp * 1000 }),
    });
  })

  .post('/human-verify', rateLimit('human-verify', 20), async (c) => {
    const { token } = await readJson(c, z.object({ token: z.string().min(1).max(2048) }));
    const human = await c.var.deps.turnstileVerifier(token, { env: c.env, ip: clientIp(c) });
    if (!human) throw new ApiError(403, 'human_verification_failed', 'The human check failed');
    const expiresAt = await issueCookie(c, 'human');
    return c.json({ verified: true, expiresAt });
  })

  .get('/rulesets', async (c) => {
    const query = parseWith(
      z.object({
        status: z.enum(['active', 'archived', 'all']).default('active'),
        org: z.string().trim().min(1).max(64).optional(),
      }),
      c.req.query(),
    );
    const now = c.var.deps.now();
    const { results } = await c.env.DB.prepare(
      `SELECT r.*, o.slug AS org_slug, o.name AS org_name, o.avatar_url AS org_avatar_url,
              v.version_tag
       FROM rulesets r
       JOIN organizations o ON o.id = r.org_id
       JOIN ruleset_versions v ON v.id = (
         SELECT rv.id FROM ruleset_versions rv
         WHERE rv.ruleset_id = r.id AND rv.hidden_at IS NULL
         ORDER BY rv.version_number DESC LIMIT 1
       )
       WHERE r.is_listed = 1 AND r.moderation_status = 'active' AND o.suspended_at IS NULL
       ORDER BY r.updated_at DESC`,
    ).all<
      RulesetRow & {
        org_slug: string;
        org_name: string;
        org_avatar_url: string | null;
        version_tag: string;
      }
    >();

    const orgMap = new Map<
      string,
      {
        slug: string;
        name: string;
        avatarUrl: string | null;
        activeCount: number;
        archivedCount: number;
      }
    >();
    const filtered: Array<
      ReturnType<typeof rulesetJson> & {
        org: { slug: string; name: string; avatarUrl: string | null };
        latestVersionTag: string;
      }
    > = [];

    for (const row of results) {
      const effectiveStatus = rulesetEffectiveStatus(row, now);
      let orgEntry = orgMap.get(row.org_slug);
      if (!orgEntry) {
        orgEntry = {
          slug: row.org_slug,
          name: row.org_name,
          avatarUrl: row.org_avatar_url,
          activeCount: 0,
          archivedCount: 0,
        };
        orgMap.set(row.org_slug, orgEntry);
      }
      if (effectiveStatus === 'active') orgEntry.activeCount += 1;
      else orgEntry.archivedCount += 1;

      if (query.status !== 'all' && effectiveStatus !== query.status) continue;
      if (query.org !== undefined && row.org_slug !== query.org) continue;

      filtered.push({
        ...rulesetJson(row, now),
        org: { slug: row.org_slug, name: row.org_name, avatarUrl: row.org_avatar_url },
        latestVersionTag: row.version_tag,
      });
    }

    const organizations = [...orgMap.values()].sort((a, b) => a.name.localeCompare(b.name));
    c.header('Cache-Control', CACHE_LIVE);
    return c.json({
      rulesets: filtered,
      organizations,
    });
  })

  .get('/rulesets/:orgSlug/:rulesetSlug', (c) =>
    rulesetResponse(c, c.req.param('orgSlug'), c.req.param('rulesetSlug')),
  )

  .get('/rulesets/:orgSlug/:rulesetSlug/versions/:versionTag', (c) =>
    rulesetResponse(
      c,
      c.req.param('orgSlug'),
      c.req.param('rulesetSlug'),
      c.req.param('versionTag'),
    ),
  )

  .get('/rulesets/:orgSlug/:rulesetSlug/versions/:versionTag/export', async (c) => {
    const { orgSlug, rulesetSlug, versionTag } = c.req.param();
    const query = readExportQuery(c);
    const { org, ruleset } = await findPublished(c, orgSlug, rulesetSlug);
    const isRaw = query.format === 'json' || query.format === 'zip';
    if (isRaw) {
      const user = ruleset.allow_data_download === 1 ? null : await currentUser(c);
      const allowed =
        ruleset.allow_data_download === 1 ||
        (user !== null && (await membershipRole(c.env.DB, org.id, user.id)) !== null);
      if (!allowed) {
        throw new ApiError(403, 'download_disabled', 'This organization does not share raw data');
      }
    }
    const version = await getVersion(c.env.DB, ruleset, versionTag);
    if (version.hidden_at !== null) throw notFound('Version');
    const response = await exportResponse(c, {
      ...query,
      version,
      filename: `${org.slug}-${ruleset.slug}-${version.version_tag}`,
      visibility: effectiveVisibility(ruleset),
    });
    const isPublic = !isRaw || ruleset.allow_data_download === 1;
    response.headers.set('Cache-Control', isPublic ? CACHE_VERSION : CACHE_PRIVATE);
    return response;
  })

  .get('/events/:eventId', async (c) => {
    const eventId = c.req.param('eventId');
    const now = c.var.deps.now();
    const event = await findEphemeralEvent(c.env.DB, eventId);
    if (!event || event.moderation_status === 'hidden') {
      throw notFound('Event');
    }
    if (now >= event.purge_at) {
      throw new ApiError(
        410,
        'event_expired',
        'This temporary event has expired and is no longer available',
      );
    }
    const compiled = await loadEphemeralCompiled(c.env.STORAGE, event);
    const visibility = effectiveEphemeralVisibility(event);
    const body = {
      event: ephemeralEventJson(event, now),
      projection: projectEphemeral(compiled, visibility),
    };
    c.header('Cache-Control', CACHE_LIVE);
    return c.json(body);
  })

  .get('/events/:eventId/export', async (c) => {
    const eventId = c.req.param('eventId');
    const now = c.var.deps.now();
    const query = readExportQuery(c);
    const event = await findEphemeralEvent(c.env.DB, eventId);
    if (!event || event.moderation_status === 'hidden') {
      throw notFound('Event');
    }
    if (now >= event.purge_at) {
      throw new ApiError(
        410,
        'event_expired',
        'This temporary event has expired and is no longer available',
      );
    }
    const isRaw = query.format === 'json' || query.format === 'zip';
    if (isRaw) {
      const user = event.allow_data_download === 1 ? null : await currentUser(c);
      const allowed = event.allow_data_download === 1 || user?.id === event.owner_user_id;
      if (!allowed) {
        throw new ApiError(403, 'download_disabled', 'This event does not share raw data');
      }
    }
    const response = await exportEphemeralResponse(c, {
      ...query,
      event,
      filename: `event-${event.id}-rev-${event.revision}`,
      visibility: effectiveEphemeralVisibility(event),
    });
    const isPublic = !isRaw || event.allow_data_download === 1;
    // Event export URLs do not include a revision, so keep the shorter live cache lifetime.
    response.headers.set('Cache-Control', isPublic ? CACHE_LIVE : CACHE_PRIVATE);
    return response;
  })

  // Also for embeds on other sites, so it neither needs nor reads a session. Never cached: a withdrawal
  // counts at once. Like every public read, it writes nothing: Cloudflare's edge limits floods.
  .get('/galleries/:galleryId', async (c) => {
    const gallery = await findPublicGallery(c, c.req.param('galleryId'));
    if (!gallery) throw notFound('Gallery');
    return c.json(gallery);
  })

  // The only anonymous write here, so the only route that needs the human check.
  .post('/reports', requireHumanSession, rateLimit('public-report', 5, 60 * 60_000), async (c) => {
    const input = await readJson(
      c,
      z.object({
        targetType: z.enum(['ephemeral_ruleset', 'ruleset', 'build_gallery']),
        targetId: z.string().trim().min(1).max(128),
        reasonCategory: z.enum(['spam', 'impersonation', 'inappropriate', 'other']),
        details: z.string().trim().max(2000).default(''),
      }),
    );
    const now = c.var.deps.now();
    const user = await currentUser(c);
    const ipHash = await sha256Hex(`report:${clientIp(c) ?? 'unknown'}`);

    let targetLabel = input.targetId;
    if (input.targetType === 'ephemeral_ruleset') {
      const ev = await findEphemeralEvent(c.env.DB, input.targetId);
      if (!ev || now >= ev.purge_at) throw notFound('Event');
      targetLabel = `/e/${ev.id}`;
    } else if (input.targetType === 'build_gallery') {
      if (!(await findPublicGallery(c, input.targetId))) throw notFound('Gallery');
      targetLabel = galleryPath(input.targetId);
    } else {
      const rs = await c.env.DB.prepare(
        `SELECT r.slug AS ruleset_slug, o.slug AS org_slug
         FROM rulesets r JOIN organizations o ON o.id = r.org_id WHERE r.id = ?`,
      )
        .bind(input.targetId)
        .first<{ ruleset_slug: string; org_slug: string }>();
      if (!rs) throw notFound('Ruleset');
      targetLabel = `${rs.org_slug}/${rs.ruleset_slug}`;
    }

    const duplicate = await c.env.DB.prepare(
      `SELECT 1 FROM abuse_reports
       WHERE target_type = ? AND target_id = ? AND reporter_ip_hash = ? AND status = 'open'`,
    )
      .bind(input.targetType, input.targetId, ipHash)
      .first();
    if (duplicate) {
      throw new ApiError(409, 'already_reported', 'You have already reported this item');
    }

    const id = crypto.randomUUID();
    await c.env.DB.prepare(
      `INSERT INTO abuse_reports (
         id, target_type, target_id, target_label, reporter_user_id, reporter_ip_hash,
         reason_category, details, status, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)`,
    )
      .bind(
        id,
        input.targetType,
        input.targetId,
        targetLabel,
        user?.id ?? null,
        ipHash,
        input.reasonCategory,
        input.details,
        now,
      )
      .run();

    return c.json({ ok: true, reportId: id }, 201);
  });
