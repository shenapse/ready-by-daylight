import { handleMcpJsonRpc, type McpServerProfile, MCP_SERVER_INFO, mcpParseError } from '@rbd/mcp';
import { Hono } from 'hono';
import { z } from 'zod';
import { randomToken, sha256Hex } from '../crypto.js';
import { auditStatement } from '../db.js';
import {
  deleteDraft,
  draftStatusJson,
  DraftWorkspace,
  findDraft,
  loadDraftFiles,
  requireDraftSlug,
  resetDraft,
} from '../drafts.js';
import { requireOrgWriteEligible } from '../eligibility.js';
import { ApiError, notFound, readJson } from '../http.js';
import { ANY_MEMBER, membershipRole, ORG_MANAGERS, publicOrigin, rateLimit, requireOrgRole } from '../middleware.js';
import { ACCESS_TOKEN_PREFIX, MCP_SCOPES, oauthUrls, revokeGrantStatements } from '../oauth.js';
import type { AppContext, AppEnv, OrgRole, OrgRow, UserRow } from '../types.js';

/**
 * Remote MCP: the standard way to let an LLM agent edit a ruleset. `POST /api/mcp` speaks MCP's
 * Streamable HTTP transport (stateless, JSON responses) with the same tools as the local `rbd mcp`,
 * against a persistent draft stored on the server. A bearer token decides which draft and whether it
 * may be edited; no token can publish, change settings or call any other route. The bearer is either
 * a token created on the Organizer page or an OAuth access token (see `../oauth.ts`); both resolve to
 * an `mcp_tokens` row, and both are checked the same way on every request.
 */

export type McpAccess = 'read' | 'edit';

export interface McpTokenRow {
  id: string;
  org_id: string;
  ruleset_slug: string;
  user_id: string;
  name: string;
  access: McpAccess;
  /** `null` for OAuth grants. */
  token_prefix: string | null;
  token_hash: string | null;
  /** The OAuth client the grant was given to; `null` for a token created on the Organizer page. */
  client_id: string | null;
  expires_at: number;
  last_used_at: number | null;
  revoked_at: number | null;
  revoked_by_user_id: string | null;
  created_at: number;
}

const TOKEN_PREFIX = 'rbd_mcp_';
const DAY_MS = 24 * 60 * 60_000;
export const MCP_TOKEN_MAX_DAYS = 90;
/** Active tokens one person may hold in one organization. */
export const MAX_ACTIVE_TOKENS_PER_USER = 10;
/** `last_used_at` is written at most this often per token. */
const LAST_USED_RESOLUTION_MS = 5 * 60_000;
/** Requests per minute per client, across every token. */
const MCP_RATE_LIMIT = 240;

const mcpTokenJson = (row: McpTokenRow & { username?: string | null }) => ({
  id: row.id,
  name: row.name,
  rulesetSlug: row.ruleset_slug,
  access: row.access,
  tokenPrefix: row.token_prefix,
  kind: row.client_id === null ? ('token' as const) : ('oauth' as const),
  userId: row.user_id,
  username: row.username ?? null,
  createdAt: row.created_at,
  expiresAt: row.expires_at,
  lastUsedAt: row.last_used_at,
  revokedAt: row.revoked_at,
});

/** Where agents connect: the public site when configured, otherwise this request's origin. */
export const mcpEndpoint = (c: AppContext): string => oauthUrls(publicOrigin(c)).resource;

// ---------------------------------------------------------------------------
// The MCP endpoint
// ---------------------------------------------------------------------------

interface McpCaller {
  token: McpTokenRow;
  user: UserRow;
  org: OrgRow;
  role: OrgRole;
}

/**
 * RFC 6750 challenge with the RFC 9728 metadata URL, which is how OAuth clients find the
 * authorization server, and the scopes to ask for.
 */
const challenge = (c: AppContext, error?: string) =>
  [
    'Bearer realm="rbd-mcp"',
    `resource_metadata="${oauthUrls(publicOrigin(c)).resourceMetadata}"`,
    `scope="${MCP_SCOPES.read} ${MCP_SCOPES.edit}"`,
    ...(error ? [`error="${error}"`] : []),
  ].join(', ');

const unauthorized = (c: AppContext, message: string) =>
  new ApiError(401, 'invalid_token', message, {}, { 'WWW-Authenticate': challenge(c, 'invalid_token') });

/** Finds the grant behind a bearer: a token from the Organizer page, or an OAuth access token. */
async function findGrant(c: AppContext, secret: string): Promise<McpTokenRow> {
  const db = c.env.DB;
  const hash = await sha256Hex(secret);
  if (secret.startsWith(TOKEN_PREFIX)) {
    const token = await db.prepare('SELECT * FROM mcp_tokens WHERE token_hash = ?').bind(hash).first<McpTokenRow>();
    if (!token) throw unauthorized(c, 'The token is unknown or revoked');
    return token;
  }
  if (secret.startsWith(ACCESS_TOKEN_PREFIX)) {
    const grant = await db
      .prepare(
        `SELECT g.* FROM mcp_oauth_tokens t JOIN mcp_tokens g ON g.id = t.grant_id
         WHERE t.token_hash = ? AND t.kind = 'access' AND t.expires_at > ?`,
      )
      .bind(hash, c.var.deps.now())
      .first<McpTokenRow>();
    if (!grant) throw unauthorized(c, 'The access token is unknown or expired');
    return grant;
  }
  throw unauthorized(c, 'This is not a Ready by Daylight MCP token');
}

/**
 * Checks the token and everything it depends on, on every request: the token itself, the person
 * (not suspended, still a member) and the organization. Removing someone from the organization or
 * suspending them cuts off their tokens at once.
 */
async function authenticate(c: AppContext): Promise<McpCaller> {
  const header = c.req.header('Authorization') ?? '';
  const match = /^Bearer\s+(\S+)$/i.exec(header);
  if (!match) {
    throw new ApiError(401, 'unauthenticated', 'Connect with OAuth, or send an MCP token as "Authorization: Bearer <token>"', {}, {
      'WWW-Authenticate': challenge(c),
    });
  }
  const now = c.var.deps.now();
  const db = c.env.DB;
  const token = await findGrant(c, match[1]!);
  if (token.revoked_at !== null) throw unauthorized(c, 'The token is unknown or revoked');
  if (token.expires_at <= now) throw unauthorized(c, 'The token has expired; create a new one on the Organizer page');

  const [user, org, role] = await Promise.all([
    db.prepare('SELECT * FROM users WHERE id = ?').bind(token.user_id).first<UserRow>(),
    db.prepare('SELECT * FROM organizations WHERE id = ?').bind(token.org_id).first<OrgRow>(),
    membershipRole(db, token.org_id, token.user_id),
  ]);
  if (!user || !org || !role || !ANY_MEMBER.includes(role)) {
    throw unauthorized(c, 'The token owner is no longer a member of this organization');
  }
  if (user.suspended_at !== null) throw new ApiError(403, 'account_suspended', 'This account is suspended');

  if (token.last_used_at === null || now - token.last_used_at > LAST_USED_RESOLUTION_MS) {
    await db.prepare('UPDATE mcp_tokens SET last_used_at = ? WHERE id = ?').bind(now, token.id).run();
  }
  return { token, user, org, role };
}

/** Browsers send `Origin`; agents do not. A page on another site must not reach this endpoint. */
function requireSameOrigin(c: AppContext): void {
  const origin = c.req.header('Origin');
  if (origin === undefined) return;
  const allowed = new Set([new URL(c.req.url).origin]);
  if (c.env.PUBLIC_BASE_URL) allowed.add(new URL(c.env.PUBLIC_BASE_URL).origin);
  if (!allowed.has(origin)) throw new ApiError(403, 'forbidden_origin', 'Cross-origin requests are not allowed');
}

function remoteProfile({ token, org }: McpCaller): McpServerProfile {
  const canEdit = token.access === 'edit' && org.suspended_at === null;
  const draft = `${org.slug}/${token.ruleset_slug}`;
  return {
    serverInfo: { ...MCP_SERVER_INFO, name: 'rbd-remote', title: 'Ready by Daylight Remote MCP' },
    saves: `to the shared server-side draft ${draft} at once (a draft is never public)`,
    baseline: 'the version that is live on the site, hotfix included (nothing, before the first publication)',
    allowMutations: canEdit,
    context: `This connection works on the draft of ruleset "${token.ruleset_slug}" of organization "${org.slug}". Other organizers may edit the same draft. An organizer publishes it on the website after reviewing it; diff_workspace shows what that publication would change.`,
  };
}

export const mcpRoutes = new Hono<AppEnv>()
  .post('/', rateLimit('mcp', MCP_RATE_LIMIT), async (c) => {
    requireSameOrigin(c);
    const caller = await authenticate(c);
    let request: unknown;
    try {
      request = await c.req.json();
    } catch {
      return c.json(mcpParseError(), 400);
    }
    const workspace = new DraftWorkspace(c, caller.org, caller.token.ruleset_slug, caller.user.id);
    const response = await handleMcpJsonRpc(request, workspace, remoteProfile(caller));
    // Notifications and responses get no reply.
    if (response === null) return c.body(null, 202);
    return c.json(response);
  })
  // Stateless: no server-initiated stream and no session to end.
  .on(['GET', 'DELETE'], '/', (c) =>
    c.json({ error: 'method_not_allowed', message: 'Use POST for MCP requests' }, 405, { Allow: 'POST' }),
  );

// ---------------------------------------------------------------------------
// Token and draft management (Organizer page, logged-in session)
// ---------------------------------------------------------------------------

const createTokenSchema = z.object({
  rulesetSlug: z.string().min(1).max(64),
  access: z.enum(['read', 'edit']),
  name: z.string().trim().min(1).max(80),
  expiresInDays: z.number().int().min(1).max(MCP_TOKEN_MAX_DAYS).default(30),
});

export function requireActiveOrg(org: OrgRow): void {
  if (org.suspended_at !== null) {
    throw new ApiError(403, 'org_suspended', 'This organization is suspended');
  }
}

/** Mounted at `/api/orgs`. */
export const mcpOrgRoutes = new Hono<AppEnv>()
  /** Members see their own tokens; owners and managers see everyone's, to revoke them. */
  .get('/:orgSlug/mcp-tokens', async (c) => {
    const { org, user, role } = await requireOrgRole(c, c.req.param('orgSlug'), ANY_MEMBER);
    const canManage = ORG_MANAGERS.includes(role);
    const { results } = await c.env.DB.prepare(
      `SELECT t.*, u.discord_username AS username FROM mcp_tokens t
       LEFT JOIN users u ON u.id = t.user_id
       WHERE t.org_id = ? AND t.revoked_at IS NULL AND t.expires_at > ?
         AND (? = 1 OR t.user_id = ?)
       ORDER BY t.created_at DESC`,
    )
      .bind(org.id, c.var.deps.now(), Number(canManage), user.id)
      .all<McpTokenRow & { username: string | null }>();
    return c.json({ endpoint: mcpEndpoint(c), oauth: true, canManage, tokens: results.map(mcpTokenJson) });
  })

  /** The token is shown once, in this response; only its hash is kept. */
  .post('/:orgSlug/mcp-tokens', async (c) => {
    const access = await requireOrgRole(c, c.req.param('orgSlug'), ANY_MEMBER);
    const { org, user } = access;
    const input = await readJson(c, createTokenSchema);
    requireDraftSlug(input.rulesetSlug);
    if (input.access === 'edit') {
      requireActiveOrg(org);
      // Editing a draft is an organization write, though not a publication: no MFA requirement.
      await requireOrgWriteEligible(c, access);
    }
    const now = c.var.deps.now();
    const db = c.env.DB;
    const active = await db
      .prepare(
        `SELECT COUNT(*) AS n FROM mcp_tokens
         WHERE org_id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ?`,
      )
      .bind(org.id, user.id, now)
      .first<number>('n');
    if ((active ?? 0) >= MAX_ACTIVE_TOKENS_PER_USER) {
      throw new ApiError(
        409,
        'too_many_tokens',
        `You already have ${MAX_ACTIVE_TOKENS_PER_USER} active MCP tokens here; revoke one first`,
      );
    }

    const secret = `${TOKEN_PREFIX}${randomToken()}`;
    const id = crypto.randomUUID();
    const [inserted] = await db.batch<McpTokenRow>([
      db
        .prepare(
          `INSERT INTO mcp_tokens (id, org_id, ruleset_slug, user_id, name, access, token_prefix,
             token_hash, expires_at, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        )
        .bind(
          id,
          org.id,
          input.rulesetSlug,
          user.id,
          input.name,
          input.access,
          secret.slice(0, TOKEN_PREFIX.length + 6),
          await sha256Hex(secret),
          now + input.expiresInDays * DAY_MS,
          now,
        ),
      auditStatement(db, {
        actorUserId: user.id,
        action: 'org.mcp_token.create',
        targetType: 'organization',
        targetId: org.id,
        metadata: { tokenId: id, rulesetSlug: input.rulesetSlug, access: input.access, expiresInDays: input.expiresInDays },
        now,
      }),
    ]);
    return c.json(
      {
        token: secret,
        endpoint: mcpEndpoint(c),
        mcpToken: mcpTokenJson({ ...inserted!.results[0]!, username: user.discord_username }),
      },
      201,
    );
  })

  /** Revoking is always allowed: for your own tokens, and for managers, anyone's in the organization. */
  .delete('/:orgSlug/mcp-tokens/:tokenId', async (c) => {
    const { org, user, role } = await requireOrgRole(c, c.req.param('orgSlug'), ANY_MEMBER);
    const db = c.env.DB;
    const token = await db
      .prepare('SELECT * FROM mcp_tokens WHERE id = ? AND org_id = ?')
      .bind(c.req.param('tokenId'), org.id)
      .first<McpTokenRow>();
    if (!token) throw notFound('Token');
    if (token.user_id !== user.id && !ORG_MANAGERS.includes(role)) {
      throw new ApiError(403, 'forbidden', "Only owners and managers can revoke other members' tokens");
    }
    if (token.revoked_at === null) {
      const now = c.var.deps.now();
      await db.batch([
        // Also drops the access and refresh tokens of an OAuth grant.
        ...revokeGrantStatements(db, token.id, now, user.id),
        auditStatement(db, {
          actorUserId: user.id,
          action: 'org.mcp_token.revoke',
          targetType: 'organization',
          targetId: org.id,
          metadata: { tokenId: token.id, rulesetSlug: token.ruleset_slug, ownerUserId: token.user_id, clientId: token.client_id },
          now,
        }),
      ]);
    }
    return c.json({ ok: true });
  })

  .get('/:orgSlug/rulesets/:rulesetSlug/draft', async (c) => {
    const { orgSlug, rulesetSlug } = c.req.param();
    const { org } = await requireOrgRole(c, orgSlug, ANY_MEMBER);
    const draft = await findDraft(c, org.id, rulesetSlug);
    return c.json({ draft: draft && (await draftStatusJson(c, org, draft)) });
  })

  /** The draft's files, to load into the publish form (which previews and reviews them as usual). */
  .get('/:orgSlug/rulesets/:rulesetSlug/draft/files', async (c) => {
    const { orgSlug, rulesetSlug } = c.req.param();
    const { org } = await requireOrgRole(c, orgSlug, ANY_MEMBER);
    const draft = await findDraft(c, org.id, rulesetSlug);
    if (!draft) throw notFound('Draft');
    return c.json({ revision: draft.revision, files: await loadDraftFiles(c, draft) });
  })

  .post('/:orgSlug/rulesets/:rulesetSlug/draft/reset', async (c) => {
    const { orgSlug, rulesetSlug } = c.req.param();
    const access = await requireOrgRole(c, orgSlug, ANY_MEMBER);
    const { org, user } = access;
    requireActiveOrg(org);
    await requireOrgWriteEligible(c, access);
    const draft = await resetDraft(c, org, rulesetSlug, user.id);
    await auditStatement(c.env.DB, {
      actorUserId: user.id,
      action: 'ruleset.draft.reset',
      targetType: 'organization',
      targetId: org.id,
      metadata: { rulesetSlug, revision: draft.revision },
      now: c.var.deps.now(),
    }).run();
    return c.json({ draft: await draftStatusJson(c, org, draft) });
  })

  /** Discarding is remediation, so it stays available whatever the eligibility. */
  .delete('/:orgSlug/rulesets/:rulesetSlug/draft', async (c) => {
    const { orgSlug, rulesetSlug } = c.req.param();
    const { org, user } = await requireOrgRole(c, orgSlug, ANY_MEMBER);
    const draft = await findDraft(c, org.id, rulesetSlug);
    if (!draft) throw notFound('Draft');
    await deleteDraft(c, draft);
    await auditStatement(c.env.DB, {
      actorUserId: user.id,
      action: 'ruleset.draft.discard',
      targetType: 'organization',
      targetId: org.id,
      metadata: { rulesetSlug, revision: draft.revision },
      now: c.var.deps.now(),
    }).run();
    return c.json({ ok: true });
  });
