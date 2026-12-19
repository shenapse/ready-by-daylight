import { Hono } from 'hono';
import { z } from 'zod';
import { effectiveVisibility, orgJson, rulesetJson, versionSummaryJson } from '../db.js';
import { ApiError, notFound, readJson } from '../http.js';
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

/** Unlisted rulesets are left out of the list but can still be opened by direct link. */
async function findPublished(c: AppContext, orgSlug: string, rulesetSlug: string) {
  const org = await findOrg(c.env.DB, orgSlug);
  const ruleset = org && (await findRuleset(c.env.DB, org.id, rulesetSlug));
  if (!org || !ruleset?.latest_version_id) throw notFound('Ruleset');
  return { org, ruleset };
}

async function rulesetResponse(
  c: AppContext,
  orgSlug: string,
  rulesetSlug: string,
  versionTag?: string,
) {
  const { org, ruleset } = await findPublished(c, orgSlug, rulesetSlug);
  const versions = await listVersions(c.env.DB, ruleset.id);
  const latest = versions.find((version) => version.id === ruleset.latest_version_id);
  const version =
    versionTag === undefined
      ? latest
      : versions.find((candidate) => candidate.version_tag === versionTag);
  if (!version || !latest) throw notFound('Version');
  const compiled = await loadCompiled(c.env.STORAGE, version);
  return c.json({
    org: orgJson(org),
    ruleset: rulesetJson(ruleset),
    versionTag: version.version_tag,
    latestVersionTag: latest.version_tag,
    isOutdated: version.id !== latest.id,
    versions: versions.map(versionSummaryJson),
    ...projectVersion(compiled, version, effectiveVisibility(ruleset)),
  });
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

  .use('/rulesets/*', requireHumanSession, rateLimit('public', 60))

  .get('/rulesets', async (c) => {
    const { results } = await c.env.DB.prepare(
      `SELECT r.*, o.slug AS org_slug, o.name AS org_name, o.avatar_url AS org_avatar_url,
              v.version_tag
       FROM rulesets r
       JOIN organizations o ON o.id = r.org_id
       JOIN ruleset_versions v ON v.id = r.latest_version_id
       WHERE r.is_listed = 1
       ORDER BY r.updated_at DESC`,
    ).all<
      RulesetRow & {
        org_slug: string;
        org_name: string;
        org_avatar_url: string | null;
        version_tag: string;
      }
    >();
    return c.json({
      rulesets: results.map((row) => ({
        ...rulesetJson(row),
        org: { slug: row.org_slug, name: row.org_name, avatarUrl: row.org_avatar_url },
        latestVersionTag: row.version_tag,
      })),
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
    if (query.format === 'json' || query.format === 'zip') {
      const user = ruleset.allow_data_download === 1 ? null : await currentUser(c);
      const allowed =
        ruleset.allow_data_download === 1 ||
        (user !== null && (await membershipRole(c.env.DB, org.id, user.id)) !== null);
      if (!allowed) {
        throw new ApiError(403, 'download_disabled', 'This organization does not share raw data');
      }
    }
    const version = await getVersion(c.env.DB, ruleset, versionTag);
    return exportResponse(c, {
      ...query,
      version,
      filename: `${org.slug}-${ruleset.slug}-${version.version_tag}`,
      visibility: effectiveVisibility(ruleset),
    });
  });
