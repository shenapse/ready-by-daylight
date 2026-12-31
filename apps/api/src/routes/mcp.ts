import { handleMcpJsonRpc, type McpServerProfile, MCP_SERVER_INFO, mcpParseError } from '@rbd/mcp';
import { Hono } from 'hono';
import { z } from 'zod';
import { randomToken, sha256Hex } from '../crypto.js';
import { auditStatement } from '../db.js';
import { ApiError, notFound, readJson } from '../http.js';
import { accountRateLimit, publicOrigin, rateLimit } from '../middleware.js';
import { ACCESS_TOKEN_PREFIX, MCP_SCOPES, oauthUrls, revokeGrantStatements } from '../oauth.js';
import {
  findProject,
  managesProject,
  type ProjectAccess,
  projectAccess,
  projectConflict,
  projectOwnerSuspended,
  ProjectWorkspace,
  requireAuthoring,
  requireProject,
  requireRbdManaged,
  stillAccessible,
  touchProject,
} from '../projects.js';
import type { AppContext, AppEnv, UserRow } from '../types.js';

/**
 * Remote MCP: the standard way to let an LLM agent edit a ruleset. `POST /api/mcp` speaks MCP's
 * Streamable HTTP transport (stateless, JSON responses) with the same tools as the local `rbd mcp`,
 * against one project stored on the server, personal or an organization's. A bearer token decides which
 * project and whether it may be edited; no token can publish, change settings or call any other route,
 * and a project managed by GitHub is read-only. The bearer is either a token created on the website or
 * an OAuth access token (see `../oauth.ts`); both resolve to an `mcp_tokens` row, and both are checked
 * the same way on every request.
 */

export type McpAccess = 'read' | 'edit';

export interface McpTokenRow {
  id: string;
  project_id: string;
  user_id: string;
  name: string;
  access: McpAccess;
  /** `null` for OAuth grants. */
  token_prefix: string | null;
  token_hash: string | null;
  /** The OAuth client the grant was given to; `null` for a token created on the website. */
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
/** Active tokens one person may hold for one project. */
export const MAX_ACTIVE_TOKENS_PER_USER = 10;
/** `last_used_at` is written at most this often per token. */
const LAST_USED_RESOLUTION_MS = 5 * 60_000;
/** Requests per minute per client, across every token. */
const MCP_RATE_LIMIT = 240;

const mcpTokenJson = (row: McpTokenRow & { username?: string | null }) => ({
  id: row.id,
  name: row.name,
  projectId: row.project_id,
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
  access: ProjectAccess;
  /** Why an edit token may only read right now, or `null`. */
  readOnlyReason: string | null;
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

/** Finds the grant behind a bearer: a token from the website, or an OAuth access token. */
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
 * Checks the token and everything it depends on, on every request: the token itself, the person and
 * their access to the project. A personal project needs its owner's full eligibility even for reading.
 * An organization member who no longer meets their role's requirements can still read; removing or
 * suspending someone cuts off their tokens at once.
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
  if (token.expires_at <= now) throw unauthorized(c, 'The token has expired; create a new one on the website');

  const [user, project] = await Promise.all([
    db.prepare('SELECT * FROM users WHERE id = ?').bind(token.user_id).first<UserRow>(),
    findProject(db, token.project_id),
  ]);
  const access = user && (await projectAccess(c, project, user));
  if (!user || !access) throw unauthorized(c, 'The token owner can no longer open this project');
  if (user.suspended_at !== null) throw new ApiError(403, 'account_suspended', 'This account is suspended');
  await accountRateLimit(c, 'mcp', user.id, MCP_RATE_LIMIT, 60_000);

  let readOnlyReason: string | null = null;
  if (access.project.org_id === null) {
    await requireAuthoring(c, access, { readsOnly: true });
    if (access.ownerSuspended) readOnlyReason = projectOwnerSuspended().message;
  } else if (token.access === 'edit') {
    readOnlyReason = await requireAuthoring(c, access).then(
      () => null,
      (error: unknown) => {
        if (error instanceof ApiError) return error.message;
        throw error;
      },
    );
  }
  if (access.project.management === 'github') {
    readOnlyReason = 'GitHub manages this project; change the files in its repository.';
  }

  if (token.last_used_at === null || now - token.last_used_at > LAST_USED_RESOLUTION_MS) {
    await db.prepare('UPDATE mcp_tokens SET last_used_at = ? WHERE id = ?').bind(now, token.id).run();
  }
  await touchProject(c, access.project);
  return { token, access, readOnlyReason };
}

/** Browsers send `Origin`; agents do not. A page on another site must not reach this endpoint. */
function requireSameOrigin(c: AppContext): void {
  const origin = c.req.header('Origin');
  if (origin === undefined) return;
  const allowed = new Set([new URL(c.req.url).origin]);
  if (c.env.PUBLIC_BASE_URL) allowed.add(new URL(c.env.PUBLIC_BASE_URL).origin);
  if (!allowed.has(origin)) throw new ApiError(403, 'forbidden_origin', 'Cross-origin requests are not allowed');
}

function remoteProfile({ token, access, readOnlyReason }: McpCaller): McpServerProfile {
  const { project, org } = access;
  const label = org ? `ruleset "${project.slug}" of organization "${org.slug}"` : `the personal project "${project.name}"`;
  return {
    serverInfo: { ...MCP_SERVER_INFO, name: 'rbd-remote', title: 'Ready by Daylight Remote MCP' },
    saves: 'to the project on the server at once (its draft is never public by itself)',
    baseline: org
      ? 'the files of the version that is live on the site, without its Hot fix, which stays in force whatever is published (nothing, before the first publication)'
      : 'the baseline chosen on the website, or else the event published last (nothing, before that)',
    allowMutations: token.access === 'edit' && readOnlyReason === null,
    context: [
      `This connection works on the draft of ${label}.`,
      ...(token.access === 'edit' && readOnlyReason ? [`It is read-only now: ${readOnlyReason}`] : []),
      org
        ? 'Other organizers may edit the same draft. An organizer publishes it on the website after reviewing it; diff_workspace shows what that publication would change.'
        : 'Its owner publishes it as a temporary event on the website after reviewing it.',
    ].join(' '),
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
    const workspace = new ProjectWorkspace(c, caller.access, caller.token.id);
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
// Token management (project page, logged-in session)
// ---------------------------------------------------------------------------

const createTokenSchema = z.object({
  access: z.enum(['read', 'edit']),
  name: z.string().trim().min(1).max(80),
  expiresInDays: z.number().int().min(1).max(MCP_TOKEN_MAX_DAYS).default(30),
});

/** Who may connect an agent, for tokens and OAuth consent alike. */
export async function requireMcpGrant(c: AppContext, access: ProjectAccess, mode: McpAccess): Promise<void> {
  if (access.user.suspended_at !== null) throw new ApiError(403, 'account_suspended', 'This account is suspended');
  // Any member may read an organization's draft. Editing is an organization write, though not a
  // publication: no MFA requirement. Personal projects need full eligibility either way.
  if (access.project.org_id === null || mode === 'edit') await requireAuthoring(c, access, { readsOnly: mode === 'read' });
  if (mode === 'edit') requireRbdManaged(access.project);
}

/** Mounted at `/api/projects`. */
export const mcpProjectRoutes = new Hono<AppEnv>()
  /** People see their own tokens; those who manage the project see everyone's, to revoke them. */
  .get('/:projectId/mcp-tokens', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    const { project, user } = access;
    const canManage = managesProject(access);
    const { results } = await c.env.DB.prepare(
      `SELECT t.*, u.discord_username AS username FROM mcp_tokens t
       LEFT JOIN users u ON u.id = t.user_id
       WHERE t.project_id = ? AND t.revoked_at IS NULL AND t.expires_at > ?
         AND (? = 1 OR t.user_id = ?)
       ORDER BY t.created_at DESC`,
    )
      .bind(project.id, c.var.deps.now(), Number(canManage), user.id)
      .all<McpTokenRow & { username: string | null }>();
    return c.json({ endpoint: mcpEndpoint(c), oauth: true, canManage, tokens: results.map(mcpTokenJson) });
  })

  /** The token is shown once, in this response; only its hash is kept. */
  .post('/:projectId/mcp-tokens', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    const { project, user } = access;
    const input = await readJson(c, createTokenSchema);
    await requireMcpGrant(c, access, input.access);
    const now = c.var.deps.now();
    const db = c.env.DB;
    const active = await db
      .prepare(
        `SELECT COUNT(*) AS n FROM mcp_tokens
         WHERE project_id = ? AND user_id = ? AND revoked_at IS NULL AND expires_at > ?`,
      )
      .bind(project.id, user.id, now)
      .first<number>('n');
    if ((active ?? 0) >= MAX_ACTIVE_TOKENS_PER_USER) {
      throw new ApiError(
        409,
        'too_many_tokens',
        `You already have ${MAX_ACTIVE_TOKENS_PER_USER} active MCP tokens for this project; revoke one first`,
      );
    }

    const secret = `${TOKEN_PREFIX}${randomToken()}`;
    const id = crypto.randomUUID();
    const accessible = stillAccessible(access);
    const [inserted] = await db.batch<McpTokenRow>([
      db
        .prepare(
          `INSERT INTO mcp_tokens (id, project_id, user_id, name, access, token_prefix,
             token_hash, expires_at, created_at)
           SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ${accessible.sql} RETURNING *`,
        )
        .bind(
          id,
          project.id,
          user.id,
          input.name,
          input.access,
          secret.slice(0, TOKEN_PREFIX.length + 6),
          await sha256Hex(secret),
          now + input.expiresInDays * DAY_MS,
          now,
          ...accessible.params,
        ),
      auditStatement(
        db,
        {
          actorUserId: user.id,
          action: 'project.mcp_token.create',
          targetType: 'project',
          targetId: project.id,
          metadata: { tokenId: id, access: input.access, expiresInDays: input.expiresInDays },
          now,
        },
        { sql: 'SELECT 1 FROM mcp_tokens WHERE id = ?8', params: [id] },
      ),
    ]);
    const row = inserted!.results[0];
    if (!row) throw projectConflict();
    await touchProject(c, project);
    return c.json(
      { token: secret, endpoint: mcpEndpoint(c), mcpToken: mcpTokenJson({ ...row, username: user.discord_username }) },
      201,
    );
  })

  /** Revoking is always allowed: for your own tokens, and for managers, anyone's in the organization. */
  .delete('/:projectId/mcp-tokens/:tokenId', async (c) => {
    const access = await requireProject(c, c.req.param('projectId'));
    const { project, user } = access;
    const db = c.env.DB;
    const token = await db
      .prepare('SELECT * FROM mcp_tokens WHERE id = ? AND project_id = ?')
      .bind(c.req.param('tokenId'), project.id)
      .first<McpTokenRow>();
    if (!token) throw notFound('Token');
    if (token.user_id !== user.id && !managesProject(access)) {
      throw new ApiError(403, 'forbidden', "Only owners and managers can revoke other members' tokens");
    }
    if (token.revoked_at === null) {
      const now = c.var.deps.now();
      await db.batch([
        // Also drops the access and refresh tokens of an OAuth grant.
        ...revokeGrantStatements(db, token.id, now, user.id),
        auditStatement(db, {
          actorUserId: user.id,
          action: 'project.mcp_token.revoke',
          targetType: 'project',
          targetId: project.id,
          metadata: { tokenId: token.id, ownerUserId: token.user_id, clientId: token.client_id },
          now,
        }),
      ]);
    }
    return c.json({ ok: true });
  });
