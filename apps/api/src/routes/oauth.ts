import { Hono } from 'hono';
import { cors } from 'hono/cors';
import { z } from 'zod';
import { randomToken, sha256Hex, signJwt, verifyJwt, type McpAuthorizationRequest } from '../crypto.js';
import { auditStatement } from '../db.js';
import { DRAFT_TTL_MS, requireDraftSlug } from '../drafts.js';
import { requireOrgWriteEligible } from '../eligibility.js';
import { ApiError, readJson } from '../http.js';
import {
  ANY_MEMBER,
  membershipRole,
  publicOrigin,
  rateLimit,
  requireOrgRole,
  requireUser,
  sessionSecret,
} from '../middleware.js';
import {
  AUTHORIZATION_CODE_TTL_MS,
  AUTHORIZATION_REQUEST_TTL_SECONDS,
  authorizationServerMetadata,
  CODE_CHALLENGE,
  clientMetadataSchema,
  clientRedirectUris,
  grantDays,
  isLoopbackRedirect,
  issueTokens,
  matchesRegisteredRedirect,
  type McpScope,
  OAuthError,
  oauthUrls,
  parseScopes,
  protectedResourceMetadata,
  registerClient,
  resolveClient,
  revokeGrantStatements,
  sameResource,
  scopeString,
  verifyPkce,
} from '../oauth.js';
import type { AppContext, AppEnv, OrgRole, UserRow } from '../types.js';
import { MAX_ACTIVE_TOKENS_PER_USER, MCP_TOKEN_MAX_DAYS, type McpTokenRow, requireActiveOrg } from './mcp.js';

/** Metadata and the endpoints that clients call directly: readable from any origin, without cookies. */
const publicCors = cors({
  origin: '*',
  allowMethods: ['GET', 'POST', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization', 'MCP-Protocol-Version'],
  maxAge: 86400,
});

const urls = (c: AppContext) => oauthUrls(publicOrigin(c));

/** Mounted at `/.well-known`. */
export const wellKnownRoutes = new Hono<AppEnv>()
  .use(publicCors)
  .use(async (c, next) => {
    await next();
    c.header('Cache-Control', 'public, max-age=3600');
  })
  // RFC 9728: the path form for `/api/mcp` first, the root form as a fallback.
  .get('/oauth-protected-resource/api/mcp', (c) => c.json(protectedResourceMetadata(urls(c))))
  .get('/oauth-protected-resource', (c) => c.json(protectedResourceMetadata(urls(c))))
  .get('/oauth-authorization-server', (c) => c.json(authorizationServerMetadata(urls(c))));

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function oauthErrorResponse(c: AppContext, error: unknown): Response {
  if (error instanceof OAuthError) {
    return c.json({ error: error.code, error_description: error.description }, error.status, {
      ...(error.status === 401 && { 'WWW-Authenticate': 'Basic realm="rbd-oauth"' }),
    });
  }
  throw error;
}

/** The redirect back to the client, with `iss` (RFC 9207) and the client's `state`. */
function clientRedirect(c: AppContext, redirectUri: string, params: Record<string, string>, state?: string): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  if (state !== undefined) url.searchParams.set('state', state);
  url.searchParams.set('iss', urls(c).issuer);
  return url.href;
}

/** Errors that must not be sent to an unverified redirect URI are shown on the consent page instead. */
const consentPageError = (c: AppContext, code: string) =>
  c.redirect(`/oauth/consent?error=${encodeURIComponent(code)}`);

async function readRequest(c: AppContext, token: string): Promise<McpAuthorizationRequest> {
  const claims = await verifyJwt(token, sessionSecret(c.env), 'mcp_authorize', c.var.deps.now());
  if (!claims?.req) {
    throw new ApiError(400, 'authorization_request_expired', 'This authorization request has expired; start the connection again from your app');
  }
  return claims.req;
}

const requestSchema = z.object({ request: z.string().min(1).max(8000) });
const approveSchema = requestSchema.extend({
  orgSlug: z.string().min(1).max(64),
  rulesetSlug: z.string().min(1).max(64),
  access: z.enum(['read', 'edit']),
  expiresInDays: z.number().int().min(1).max(MCP_TOKEN_MAX_DAYS).default(30),
});

/** The person must still be able to use the grant: not suspended, still a member. */
async function grantHolderActive(c: AppContext, userId: string, orgId: string): Promise<boolean> {
  const db = c.env.DB;
  const [user, role] = await Promise.all([
    db.prepare('SELECT * FROM users WHERE id = ?').bind(userId).first<UserRow>(),
    membershipRole(db, orgId, userId),
  ]);
  return user !== null && user.suspended_at === null && role !== null && ANY_MEMBER.includes(role);
}

const formSchema = z.record(z.string());

async function readForm(c: AppContext): Promise<Record<string, string>> {
  const type = c.req.header('Content-Type') ?? '';
  if (!type.toLowerCase().startsWith('application/x-www-form-urlencoded')) {
    throw new OAuthError(400, 'invalid_request', 'Send the request as application/x-www-form-urlencoded');
  }
  const body = await c.req.parseBody();
  const parsed = formSchema.safeParse(Object.fromEntries(Object.entries(body).filter(([, value]) => typeof value === 'string')));
  if (!parsed.success) throw new OAuthError(400, 'invalid_request', 'Malformed form body');
  return parsed.data;
}

const required = (form: Record<string, string>, name: string): string => {
  const value = form[name];
  if (!value) throw new OAuthError(400, 'invalid_request', `Missing ${name}`);
  return value;
};

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

/** Mounted at `/api/oauth`. */
export const oauthRoutes = new Hono<AppEnv>()
  .use('/register', publicCors)
  .use('/token', publicCors)
  .use('/revoke', publicCors)

  /** Dynamic Client Registration (RFC 7591): public clients only. Deprecated by MCP in favour of metadata documents. */
  .post('/register', rateLimit('oauth-register', 20), async (c) => {
    try {
      let body: unknown;
      try {
        body = await c.req.json();
      } catch {
        throw new OAuthError(400, 'invalid_client_metadata', 'The request body must be JSON');
      }
      const parsed = clientMetadataSchema.safeParse(body);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new OAuthError(400, 'invalid_client_metadata', issue ? `${issue.path.join('.')}: ${issue.message}` : 'Invalid metadata');
      }
      const client = await registerClient(c, parsed.data);
      return c.json(
        {
          client_id: client.id,
          client_id_issued_at: Math.floor(client.created_at / 1000),
          client_name: client.client_name,
          ...(client.client_uri && { client_uri: client.client_uri }),
          redirect_uris: clientRedirectUris(client),
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          token_endpoint_auth_method: 'none',
          scope: `${scopeString('edit')}`,
        },
        201,
      );
    } catch (error) {
      return oauthErrorResponse(c, error);
    }
  })

  /**
   * The authorization endpoint. Checks the client and the redirect URI before anything is sent
   * there, then hands a signed copy of the request to the consent page, which needs a logged-in
   * person to choose an organization, a ruleset and the access to grant.
   */
  .get('/authorize', rateLimit('oauth-authorize', 60), async (c) => {
    const query = c.req.query();
    const clientId = query.client_id;
    if (!clientId) return consentPageError(c, 'invalid_client');
    let client;
    try {
      client = await resolveClient(c, clientId);
    } catch (error) {
      if (error instanceof OAuthError) return consentPageError(c, 'invalid_client');
      throw error;
    }
    const registered = clientRedirectUris(client);
    const redirectUri = query.redirect_uri ?? (registered.length === 1 ? registered[0] : undefined);
    if (!redirectUri || !matchesRegisteredRedirect(redirectUri, registered)) {
      return consentPageError(c, 'invalid_redirect_uri');
    }

    // From here on, errors go back to the client.
    const state = query.state;
    const fail = (error: string, description: string) =>
      c.redirect(clientRedirect(c, redirectUri, { error, error_description: description }, state));
    if (query.response_type !== 'code') return fail('unsupported_response_type', 'Only response_type=code is supported');
    if (query.code_challenge_method !== 'S256' || !CODE_CHALLENGE.test(query.code_challenge ?? '')) {
      return fail('invalid_request', 'PKCE with code_challenge_method=S256 is required');
    }
    if (state !== undefined && state.length > 1024) return fail('invalid_request', 'state is too long');
    const scopes = parseScopes(query.scope);
    if (!scopes) return fail('invalid_scope', 'Request mcp:read or mcp:edit');
    const { resource } = urls(c);
    const resources = c.req.queries('resource') ?? [];
    if (resources.some((value) => !sameResource(value, resource))) {
      return fail('invalid_target', `This server issues tokens only for ${resource}`);
    }

    const iat = Math.floor(c.var.deps.now() / 1000);
    const request = await signJwt(
      {
        typ: 'mcp_authorize',
        iat,
        exp: iat + AUTHORIZATION_REQUEST_TTL_SECONDS,
        req: {
          clientId: client.id,
          redirectUri,
          ...(state !== undefined && { state }),
          codeChallenge: query.code_challenge!,
          scopes,
          resource,
        },
      },
      sessionSecret(c.env),
    );
    return c.redirect(`/oauth/consent?request=${encodeURIComponent(request)}`);
  })

  /** What the consent page shows: the client, where it sends the person back, and what can be granted. */
  .get('/requests', async (c) => {
    const user = await requireUser(c);
    const request = await readRequest(c, c.req.query('request') ?? '');
    const client = await resolveClient(c, request.clientId).catch(() => {
      throw new ApiError(400, 'invalid_client', 'The client is no longer registered');
    });
    const db = c.env.DB;
    const { results: orgs } = await db
      .prepare(
        `SELECT o.id, o.slug, o.name, o.suspended_at, m.role FROM org_members m
         JOIN organizations o ON o.id = m.org_id WHERE m.user_id = ? ORDER BY o.name`,
      )
      .bind(user.id)
      .all<{ id: string; slug: string; name: string; suspended_at: number | null; role: OrgRole }>();
    const { results: slugs } = await db
      .prepare(
        `SELECT org_id, slug FROM rulesets WHERE org_id IN (SELECT org_id FROM org_members WHERE user_id = ?1)
         UNION SELECT org_id, ruleset_slug FROM ruleset_drafts WHERE org_id IN (SELECT org_id FROM org_members WHERE user_id = ?1)
           AND updated_at > ?2
         ORDER BY 2`,
      )
      .bind(user.id, c.var.deps.now() - DRAFT_TTL_MS)
      .all<{ org_id: string; slug: string }>();
    const redirect = new URL(request.redirectUri);
    return c.json({
      client: {
        id: client.id,
        name: client.client_name,
        uri: client.client_uri,
        /** Metadata documents prove control of the client's domain; registrations prove nothing. */
        verifiedDomain: client.kind === 'cimd' ? new URL(client.id).hostname : null,
      },
      redirect: {
        uri: request.redirectUri,
        host: redirect.protocol === 'http:' || redirect.protocol === 'https:' ? redirect.host : redirect.protocol,
        loopback: isLoopbackRedirect(request.redirectUri),
      },
      scopes: request.scopes,
      resource: request.resource,
      maxDays: MCP_TOKEN_MAX_DAYS,
      suspended: user.suspended_at !== null,
      organizations: orgs.map((org) => ({
        slug: org.slug,
        name: org.name,
        role: org.role,
        suspended: org.suspended_at !== null,
        rulesetSlugs: slugs.filter((row) => row.org_id === org.id).map((row) => row.slug),
      })),
    });
  })

  .post('/requests/approve', async (c) => {
    const input = await readJson(c, approveSchema);
    const request = await readRequest(c, input.request);
    const access = await requireOrgRole(c, input.orgSlug, ANY_MEMBER);
    const { user, org } = access;
    if (user.suspended_at !== null) throw new ApiError(403, 'account_suspended', 'This account is suspended');
    if (!request.scopes.includes(input.access)) {
      throw new ApiError(400, 'access_not_requested', 'The app did not ask for this access');
    }
    requireDraftSlug(input.rulesetSlug);
    if (input.access === 'edit') {
      requireActiveOrg(org);
      await requireOrgWriteEligible(c, access);
    }
    const client = await resolveClient(c, request.clientId).catch(() => {
      throw new ApiError(400, 'invalid_client', 'The client is no longer registered');
    });
    const db = c.env.DB;
    const now = c.var.deps.now();
    // A new grant replaces this client's previous one for the same draft, so it does not count.
    const active = await db
      .prepare(
        `SELECT COUNT(*) AS n FROM mcp_tokens
         WHERE org_id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ?
           AND NOT (client_id IS ? AND ruleset_slug = ?)`,
      )
      .bind(org.id, user.id, now, client.id, input.rulesetSlug)
      .first<number>('n');
    if ((active ?? 0) >= MAX_ACTIVE_TOKENS_PER_USER) {
      throw new ApiError(409, 'too_many_tokens', `You already have ${MAX_ACTIVE_TOKENS_PER_USER} active MCP connections here; revoke one first`);
    }
    const code = randomToken();
    await db.batch([
      db
        .prepare(
          `INSERT INTO oauth_authorization_codes (code_hash, client_id, user_id, org_id, ruleset_slug, access,
             grant_days, redirect_uri, code_challenge, resource, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          await sha256Hex(code),
          client.id,
          user.id,
          org.id,
          input.rulesetSlug,
          input.access,
          input.expiresInDays,
          request.redirectUri,
          request.codeChallenge,
          request.resource,
          now + AUTHORIZATION_CODE_TTL_MS,
          now,
        ),
      auditStatement(db, {
        actorUserId: user.id,
        action: 'org.mcp_oauth.authorize',
        targetType: 'organization',
        targetId: org.id,
        metadata: {
          clientId: client.id,
          clientName: client.client_name,
          rulesetSlug: input.rulesetSlug,
          access: input.access,
          expiresInDays: input.expiresInDays,
        },
        now,
      }),
    ]);
    return c.json({ redirectTo: clientRedirect(c, request.redirectUri, { code }, request.state) });
  })

  .post('/requests/deny', async (c) => {
    const { request: token } = await readJson(c, requestSchema);
    const request = await readRequest(c, token);
    return c.json({
      redirectTo: clientRedirect(
        c,
        request.redirectUri,
        { error: 'access_denied', error_description: 'The person declined the request' },
        request.state,
      ),
    });
  })

  .post('/token', rateLimit('oauth-token', 120), async (c) => {
    try {
      const form = await readForm(c);
      c.header('Pragma', 'no-cache');
      switch (form.grant_type) {
        case 'authorization_code':
          return c.json(await exchangeCode(c, form));
        case 'refresh_token':
          return c.json(await refresh(c, form));
        default:
          throw new OAuthError(400, 'unsupported_grant_type', 'Use authorization_code or refresh_token');
      }
    } catch (error) {
      return oauthErrorResponse(c, error);
    }
  })

  /** RFC 7009. Revoking either token revokes the whole grant. Unknown tokens get 200 too. */
  .post('/revoke', rateLimit('oauth-token', 120), async (c) => {
    try {
      const form = await readForm(c);
      const token = required(form, 'token');
      const db = c.env.DB;
      const grant = await db
        .prepare(
          `SELECT g.* FROM mcp_oauth_tokens t JOIN mcp_tokens g ON g.id = t.grant_id WHERE t.token_hash = ?`,
        )
        .bind(await sha256Hex(token))
        .first<McpTokenRow>();
      if (grant && grant.client_id === form.client_id) {
        const now = c.var.deps.now();
        await db.batch([
          ...revokeGrantStatements(db, grant.id, now, null),
          auditStatement(db, {
            actorUserId: null,
            action: 'org.mcp_oauth.client_revoke',
            targetType: 'organization',
            targetId: grant.org_id,
            metadata: { tokenId: grant.id, clientId: grant.client_id, ownerUserId: grant.user_id },
            now,
          }),
        ]);
      }
      return c.json({});
    } catch (error) {
      return oauthErrorResponse(c, error);
    }
  });

// ---------------------------------------------------------------------------
// Token endpoint grants
// ---------------------------------------------------------------------------

interface CodeRow {
  code_hash: string;
  client_id: string;
  user_id: string;
  org_id: string;
  ruleset_slug: string;
  access: McpScope;
  grant_days: number;
  redirect_uri: string;
  code_challenge: string;
  resource: string;
  expires_at: number;
  used_at: number | null;
  grant_id: string | null;
}

const invalidGrant = (description: string) => new OAuthError(400, 'invalid_grant', description);

async function exchangeCode(c: AppContext, form: Record<string, string>) {
  const code = required(form, 'code');
  const clientId = required(form, 'client_id');
  const verifier = required(form, 'code_verifier');
  const db = c.env.DB;
  const now = c.var.deps.now();
  const codeHash = await sha256Hex(code);
  // Marked used before anything else, so that a code works at most once even under a race.
  const row = await db
    .prepare('UPDATE oauth_authorization_codes SET used_at = ? WHERE code_hash = ? AND used_at IS NULL RETURNING *')
    .bind(now, codeHash)
    .first<CodeRow>();
  if (!row) {
    // A code presented twice may have been stolen: revoke what it was exchanged for (RFC 6749 §4.1.2).
    const used = await db.prepare('SELECT * FROM oauth_authorization_codes WHERE code_hash = ?').bind(codeHash).first<CodeRow>();
    if (used?.grant_id) await db.batch(revokeGrantStatements(db, used.grant_id, now, null));
    throw invalidGrant('The authorization code is invalid or was already used');
  }
  if (row.expires_at <= now) throw invalidGrant('The authorization code has expired');
  if (row.client_id !== clientId) throw invalidGrant('The authorization code was issued to another client');
  // OAuth 2.1 binds the code to the client with PKCE; a redirect_uri that is sent must still match.
  if (form.redirect_uri !== undefined && form.redirect_uri !== row.redirect_uri) {
    throw invalidGrant('redirect_uri does not match the authorization request');
  }
  if (!(await verifyPkce(verifier, row.code_challenge))) throw invalidGrant('PKCE verification failed');
  if (form.resource !== undefined && !sameResource(form.resource, row.resource)) {
    throw new OAuthError(400, 'invalid_target', 'resource does not match the authorization request');
  }
  if (!(await grantHolderActive(c, row.user_id, row.org_id))) {
    throw invalidGrant('The person who approved this is no longer a member of the organization');
  }
  const client = await db.prepare('SELECT client_name FROM oauth_clients WHERE id = ?').bind(row.client_id).first<string>('client_name');
  if (client === null) throw new OAuthError(401, 'invalid_client', 'Unknown client');

  const grant = {
    id: crypto.randomUUID(),
    access: row.access,
    expires_at: now + grantDays(row.grant_days),
  };
  const sameDraft = `client_id = ? AND user_id = ? AND org_id = ? AND ruleset_slug = ? AND revoked_at IS NULL`;
  const sameDraftArgs = [row.client_id, row.user_id, row.org_id, row.ruleset_slug] as const;
  const tokens = await issueTokens(db, grant, now);
  await db.batch([
    // The client's previous grant for this draft is replaced.
    db.prepare(`DELETE FROM mcp_oauth_tokens WHERE grant_id IN (SELECT id FROM mcp_tokens WHERE ${sameDraft})`).bind(...sameDraftArgs),
    db.prepare(`UPDATE mcp_tokens SET revoked_at = ?, revoked_by_user_id = ? WHERE ${sameDraft}`).bind(now, row.user_id, ...sameDraftArgs),
    db
      .prepare(
        `INSERT INTO mcp_tokens (id, org_id, ruleset_slug, user_id, name, access, client_id, expires_at, last_used_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(grant.id, row.org_id, row.ruleset_slug, row.user_id, client, row.access, row.client_id, grant.expires_at, now, now),
    db.prepare('UPDATE oauth_authorization_codes SET grant_id = ? WHERE code_hash = ?').bind(grant.id, codeHash),
    db.prepare('UPDATE oauth_clients SET last_used_at = ? WHERE id = ?').bind(now, row.client_id),
    ...tokens.statements,
    auditStatement(db, {
      actorUserId: row.user_id,
      action: 'org.mcp_oauth.grant',
      targetType: 'organization',
      targetId: row.org_id,
      metadata: { tokenId: grant.id, clientId: row.client_id, rulesetSlug: row.ruleset_slug, access: row.access },
      now,
    }),
  ]);
  return tokens.response;
}

async function refresh(c: AppContext, form: Record<string, string>) {
  const token = required(form, 'refresh_token');
  const clientId = required(form, 'client_id');
  const db = c.env.DB;
  const now = c.var.deps.now();
  const hash = await sha256Hex(token);
  const stored = await db
    .prepare(
      `SELECT t.used_at, t.expires_at AS token_expires_at, g.* FROM mcp_oauth_tokens t
       JOIN mcp_tokens g ON g.id = t.grant_id WHERE t.token_hash = ? AND t.kind = 'refresh'`,
    )
    .bind(hash)
    .first<McpTokenRow & { used_at: number | null; token_expires_at: number }>();
  if (!stored || stored.client_id !== clientId) throw invalidGrant('The refresh token is invalid');
  if (stored.used_at !== null) {
    // Rotation: a refresh token used twice means one copy leaked. End the grant (OAuth 2.1 §4.3.1).
    await db.batch(revokeGrantStatements(db, stored.id, now, null));
    throw invalidGrant('The refresh token was already used; the connection has been revoked');
  }
  if (stored.revoked_at !== null || stored.expires_at <= now || stored.token_expires_at <= now) {
    throw invalidGrant('The connection was revoked or has expired; connect again');
  }
  if (form.scope !== undefined) {
    const asked = parseScopes(form.scope);
    if (!asked || (asked.includes('edit') && stored.access !== 'edit')) {
      throw new OAuthError(400, 'invalid_scope', 'A refresh cannot add access');
    }
  }
  if (form.resource !== undefined && !sameResource(form.resource, urls(c).resource)) {
    throw new OAuthError(400, 'invalid_target', `This server issues tokens only for ${urls(c).resource}`);
  }
  if (!(await grantHolderActive(c, stored.user_id, stored.org_id))) {
    throw invalidGrant('The person who approved this is no longer a member of the organization');
  }
  const consumed = await db
    .prepare('UPDATE mcp_oauth_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL RETURNING token_hash')
    .bind(now, hash)
    .first();
  if (!consumed) throw invalidGrant('The refresh token was already used');
  const tokens = await issueTokens(db, { id: stored.id, access: stored.access, expires_at: stored.expires_at }, now);
  await db.batch(tokens.statements);
  return tokens.response;
}
