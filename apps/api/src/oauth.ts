import type { D1Database } from '@cloudflare/workers-types';
import { z } from 'zod';
import { randomToken, sha256Hex, toBase64Url } from './crypto.js';
import type { Env, ServiceContext } from './types.js';

/**
 * The OAuth 2.1 authorization server behind Remote MCP, following the MCP authorization
 * specification (2025-06-18 to 2026-07-28): Protected Resource Metadata (RFC 9728), Authorization
 * Server Metadata (RFC 8414), Client ID Metadata Documents and Dynamic Client Registration (RFC 7591)
 * for public clients, authorization codes with PKCE S256 only, resource indicators (RFC 8707),
 * `iss` in authorization responses (RFC 9207), refresh-token rotation, and revocation (RFC 7009).
 *
 * A grant is an `mcp_tokens` row with `client_id` set: one organization, one ruleset draft, `read` or
 * `edit`, an expiry chosen at consent, revocable on the Organizer page like a token. Access tokens
 * live an hour and are accepted only at `/api/mcp`; refresh tokens are single-use.
 */

export const MCP_SCOPES = { read: 'mcp:read', edit: 'mcp:edit' } as const;
export type McpScope = keyof typeof MCP_SCOPES;

export const ACCESS_TOKEN_PREFIX = 'rbd_oat_';
export const REFRESH_TOKEN_PREFIX = 'rbd_ort_';
export const ACCESS_TOKEN_TTL_MS = 60 * 60_000;
export const AUTHORIZATION_CODE_TTL_MS = 5 * 60_000;
/** How long the consent page may stay open. */
export const AUTHORIZATION_REQUEST_TTL_SECONDS = 15 * 60;
export const DCR_CLIENT_PREFIX = 'rbd_client_';
/** Registrations never used for a grant are removed after this long. */
const UNUSED_CLIENT_TTL_MS = 30 * 24 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** `mcp:edit` includes `mcp:read`. */
export const scopeString = (access: McpScope): string =>
  access === 'edit' ? `${MCP_SCOPES.read} ${MCP_SCOPES.edit}` : MCP_SCOPES.read;

/** Unknown scopes are ignored (RFC 6749 lets the server narrow a request). `null`: nothing known. */
export function parseScopes(scope: string | undefined): McpScope[] | null {
  if (scope === undefined || scope.trim() === '') return ['read', 'edit'];
  const words = new Set(scope.split(/\s+/));
  const granted: McpScope[] = [];
  if (words.has(MCP_SCOPES.read) || words.has(MCP_SCOPES.edit)) granted.push('read');
  if (words.has(MCP_SCOPES.edit)) granted.push('edit');
  return granted.length > 0 ? granted : null;
}

// ---------------------------------------------------------------------------
// URLs
// ---------------------------------------------------------------------------

export interface OAuthUrls {
  issuer: string;
  resource: string;
  resourceMetadata: string;
}

export const oauthUrls = (origin: string): OAuthUrls => ({
  issuer: origin,
  resource: `${origin}/api/mcp`,
  resourceMetadata: `${origin}/.well-known/oauth-protected-resource/api/mcp`,
});

/** RFC 8707 resource values are compared after lower-casing scheme and host and dropping a trailing "/". */
export function sameResource(value: string, canonical: string): boolean {
  try {
    const url = new URL(value);
    if (url.hash || url.search) return false;
    const normalized = `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
    return normalized === canonical;
  } catch {
    return false;
  }
}

export function protectedResourceMetadata(urls: OAuthUrls) {
  return {
    resource: urls.resource,
    authorization_servers: [urls.issuer],
    scopes_supported: [MCP_SCOPES.read, MCP_SCOPES.edit],
    bearer_methods_supported: ['header'],
    resource_name: 'Ready by Daylight Remote MCP',
  };
}

export function authorizationServerMetadata(urls: OAuthUrls) {
  const { issuer } = urls;
  return {
    issuer,
    authorization_endpoint: `${issuer}/api/oauth/authorize`,
    token_endpoint: `${issuer}/api/oauth/token`,
    registration_endpoint: `${issuer}/api/oauth/register`,
    revocation_endpoint: `${issuer}/api/oauth/revoke`,
    scopes_supported: [MCP_SCOPES.read, MCP_SCOPES.edit],
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

// ---------------------------------------------------------------------------
// Redirect URIs
// ---------------------------------------------------------------------------

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
/** Schemes that run code or read local data, never acceptable as a redirect. */
const FORBIDDEN_SCHEMES = new Set(['javascript:', 'data:', 'file:', 'vbscript:', 'blob:', 'about:', 'ftp:', 'ws:', 'wss:']);

/**
 * HTTPS, HTTP on a loopback host (a native app on the person's computer), or a native app's
 * private-use scheme such as `cursor://`. No fragments or credentials.
 */
export function isAcceptableRedirectUri(value: string): boolean {
  if (value.length > 2000) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.hash || url.username || url.password) return false;
  if (url.protocol === 'https:') return url.hostname !== '';
  if (url.protocol === 'http:') return LOOPBACK_HOSTS.has(url.hostname);
  return /^[a-z][a-z0-9+.-]*:$/.test(url.protocol) && !FORBIDDEN_SCHEMES.has(url.protocol);
}

export const isLoopbackRedirect = (value: string): boolean => {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname);
  } catch {
    return false;
  }
};

/**
 * Exact match against a registered URI, except that a loopback redirect may use any port (OAuth 2.1
 * §8.4.2, RFC 8252 §7.3): native apps get a free port from the operating system on each run.
 */
export function matchesRegisteredRedirect(requested: string, registered: readonly string[]): boolean {
  if (registered.includes(requested)) return true;
  if (!isLoopbackRedirect(requested)) return false;
  const withoutPort = (value: string) => {
    const url = new URL(value);
    url.port = '';
    return url.href;
  };
  const target = withoutPort(requested);
  return registered.some((uri) => isLoopbackRedirect(uri) && withoutPort(uri) === target);
}

// ---------------------------------------------------------------------------
// Clients
// ---------------------------------------------------------------------------

export interface OAuthClientRow {
  id: string;
  kind: 'cimd' | 'dcr';
  client_name: string;
  client_uri: string | null;
  redirect_uris_json: string;
  metadata_expires_at: number | null;
  created_at: number;
  last_used_at: number | null;
}

export class OAuthError extends Error {
  constructor(
    readonly status: 400 | 401 | 403 | 503,
    readonly code: string,
    readonly description: string,
  ) {
    super(description);
  }
}

const clientNameSchema = z.string().trim().min(1).max(100);
const httpsUrl = z
  .string()
  .max(2000)
  .refine((value) => {
    try {
      return new URL(value).protocol === 'https:';
    } catch {
      return false;
    }
  });

/** Client metadata both registration methods accept (RFC 7591 §2), reduced to what is used. */
export const clientMetadataSchema = z.object({
  redirect_uris: z.array(z.string()).min(1).max(10),
  client_name: clientNameSchema.optional(),
  client_uri: httpsUrl.optional(),
  token_endpoint_auth_method: z.string().optional(),
  grant_types: z.array(z.string()).optional(),
  response_types: z.array(z.string()).optional(),
  application_type: z.enum(['native', 'web']).optional(),
  scope: z.string().optional(),
});

export type ClientMetadata = z.infer<typeof clientMetadataSchema>;

/** Checks client metadata; throws `invalid_client_metadata` or `invalid_redirect_uri`. */
export function validateClientMetadata(metadata: ClientMetadata): void {
  const bad = metadata.redirect_uris.find((uri) => !isAcceptableRedirectUri(uri));
  if (bad !== undefined) {
    throw new OAuthError(400, 'invalid_redirect_uri', `Redirect URIs must use HTTPS, a loopback address or an app scheme: ${bad.slice(0, 200)}`);
  }
  const method = metadata.token_endpoint_auth_method ?? 'none';
  if (method !== 'none') {
    throw new OAuthError(400, 'invalid_client_metadata', 'Only public clients are supported: use token_endpoint_auth_method "none" with PKCE');
  }
  const grants = metadata.grant_types ?? ['authorization_code'];
  if (!grants.includes('authorization_code') || grants.some((grant) => !['authorization_code', 'refresh_token'].includes(grant))) {
    throw new OAuthError(400, 'invalid_client_metadata', 'Supported grant types: authorization_code and refresh_token');
  }
  const responses = metadata.response_types ?? ['code'];
  if (responses.some((type) => type !== 'code')) {
    throw new OAuthError(400, 'invalid_client_metadata', 'Only the "code" response type is supported');
  }
}

/** A Client ID Metadata Document URL: HTTPS, with a path, and a host name rather than an address. */
export function isClientIdMetadataUrl(clientId: string): boolean {
  let url: URL;
  try {
    url = new URL(clientId);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.pathname === '/' || url.hash || url.username || url.password) return false;
  if (url.port !== '' && url.port !== '443') return false;
  const host = url.hostname;
  // No IP literals or single-label names: the fetch must go to a public domain name.
  if (host.startsWith('[') || /^\d+(\.\d+){3}$/.test(host) || !host.includes('.')) return false;
  return !/(^|\.)(localhost|local|internal|localdomain)$/i.test(host);
}

const MAX_METADATA_BYTES = 10 * 1024;
const METADATA_FETCH_TIMEOUT_MS = 5_000;
const MIN_METADATA_CACHE_MS = 5 * 60_000;
const MAX_METADATA_CACHE_MS = 24 * 60 * 60_000;
const DEFAULT_METADATA_CACHE_MS = 60 * 60_000;

function cacheLifetime(header: string | null): number {
  if (header && /\b(no-store|no-cache)\b/i.test(header)) return MIN_METADATA_CACHE_MS;
  const maxAge = header ? /\bmax-age=(\d+)/i.exec(header) : null;
  const ms = maxAge ? Number(maxAge[1]) * 1000 : DEFAULT_METADATA_CACHE_MS;
  return Math.min(MAX_METADATA_CACHE_MS, Math.max(MIN_METADATA_CACHE_MS, ms));
}

/**
 * Fetches a Client ID Metadata Document. No redirects are followed, the response must be small JSON,
 * and its `client_id` must equal the URL exactly.
 */
async function fetchClientMetadata(c: ServiceContext, clientId: string): Promise<{ metadata: ClientMetadata; cacheMs: number }> {
  let response: Response;
  try {
    response = await c.var.deps.fetch(clientId, {
      headers: { Accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(METADATA_FETCH_TIMEOUT_MS),
    });
  } catch {
    throw new OAuthError(400, 'invalid_client', 'The client metadata document could not be fetched');
  }
  if (response.status !== 200) {
    throw new OAuthError(400, 'invalid_client', `The client metadata document answered HTTP ${response.status}`);
  }
  const declared = Number(response.headers.get('Content-Length') ?? '0');
  if (declared > MAX_METADATA_BYTES) throw new OAuthError(400, 'invalid_client', 'The client metadata document is too large');
  const text = await response.text();
  if (text.length > MAX_METADATA_BYTES) throw new OAuthError(400, 'invalid_client', 'The client metadata document is too large');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new OAuthError(400, 'invalid_client', 'The client metadata document is not JSON');
  }
  const parsed = clientMetadataSchema.extend({ client_id: z.string(), client_name: clientNameSchema }).safeParse(json);
  if (!parsed.success) {
    throw new OAuthError(400, 'invalid_client', 'The client metadata document lacks client_id, client_name or redirect_uris');
  }
  if (parsed.data.client_id !== clientId) {
    throw new OAuthError(400, 'invalid_client', 'The client metadata document names a different client_id');
  }
  try {
    validateClientMetadata(parsed.data);
  } catch (error) {
    if (error instanceof OAuthError) throw new OAuthError(400, 'invalid_client', error.description);
    throw error;
  }
  return { metadata: parsed.data, cacheMs: cacheLifetime(response.headers.get('Cache-Control')) };
}

/**
 * The client named by `client_id`: a registered one, or a metadata document URL, fetched when not
 * cached or when the cache expired. Throws `invalid_client` for anything else.
 */
export async function resolveClient(c: ServiceContext, clientId: string): Promise<OAuthClientRow> {
  const db = c.env.DB;
  const now = c.var.deps.now();
  const existing = await db.prepare('SELECT * FROM oauth_clients WHERE id = ?').bind(clientId).first<OAuthClientRow>();
  if (existing && (existing.kind === 'dcr' || (existing.metadata_expires_at ?? 0) > now)) return existing;
  if (!existing && !isClientIdMetadataUrl(clientId)) {
    throw new OAuthError(400, 'invalid_client', 'Unknown client_id; register the client or use a client metadata document URL');
  }
  const { metadata, cacheMs } = await fetchClientMetadata(c, clientId);
  const row = await db
    .prepare(
      `INSERT INTO oauth_clients (id, kind, client_name, client_uri, redirect_uris_json, metadata_expires_at, created_at)
       VALUES (?1, 'cimd', ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT (id) DO UPDATE SET client_name = ?2, client_uri = ?3, redirect_uris_json = ?4, metadata_expires_at = ?5
       RETURNING *`,
    )
    .bind(clientId, metadata.client_name!, metadata.client_uri ?? null, JSON.stringify(metadata.redirect_uris), now + cacheMs, now)
    .first<OAuthClientRow>();
  return row!;
}

export async function registerClient(c: ServiceContext, metadata: ClientMetadata): Promise<OAuthClientRow> {
  validateClientMetadata(metadata);
  const now = c.var.deps.now();
  return (await c.env.DB.prepare(
    `INSERT INTO oauth_clients (id, kind, client_name, client_uri, redirect_uris_json, created_at)
     VALUES (?, 'dcr', ?, ?, ?, ?) RETURNING *`,
  )
    .bind(
      `${DCR_CLIENT_PREFIX}${randomToken(16)}`,
      metadata.client_name ?? 'MCP client',
      metadata.client_uri ?? null,
      JSON.stringify(metadata.redirect_uris),
      now,
    )
    .first<OAuthClientRow>())!;
}

export const clientRedirectUris = (client: OAuthClientRow): string[] => JSON.parse(client.redirect_uris_json) as string[];

// ---------------------------------------------------------------------------
// PKCE and tokens
// ---------------------------------------------------------------------------

const CODE_VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/;
export const CODE_CHALLENGE = /^[A-Za-z0-9\-_]{43}$/;

export async function verifyPkce(verifier: string, challenge: string): Promise<boolean> {
  if (!CODE_VERIFIER.test(verifier)) return false;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  return toBase64Url(digest) === challenge;
}

export interface IssuedTokens {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

/** Statements that store a fresh access and refresh token for the grant, and the response to send. */
export async function issueTokens(
  db: D1Database,
  grant: { id: string; access: McpScope; expires_at: number },
  now: number,
) {
  const access = `${ACCESS_TOKEN_PREFIX}${randomToken()}`;
  const refresh = `${REFRESH_TOKEN_PREFIX}${randomToken()}`;
  const accessExpires = Math.min(now + ACCESS_TOKEN_TTL_MS, grant.expires_at);
  const insert = (token: string, kind: 'access' | 'refresh', expiresAt: number) =>
    sha256Hex(token).then((hash) =>
      db
        .prepare('INSERT INTO mcp_oauth_tokens (token_hash, grant_id, kind, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(hash, grant.id, kind, expiresAt, now),
    );
  const statements = await Promise.all([insert(access, 'access', accessExpires), insert(refresh, 'refresh', grant.expires_at)]);
  const response: IssuedTokens = {
    access_token: access,
    token_type: 'Bearer',
    expires_in: Math.max(1, Math.floor((accessExpires - now) / 1000)),
    refresh_token: refresh,
    scope: scopeString(grant.access),
  };
  return { statements, response };
}

/** Revokes a grant and drops its tokens, e.g. when a used code or refresh token is presented again. */
export const revokeGrantStatements = (db: D1Database, grantId: string, now: number, byUserId: string | null) => [
  db
    .prepare('UPDATE mcp_tokens SET revoked_at = ?, revoked_by_user_id = ? WHERE id = ? AND revoked_at IS NULL')
    .bind(now, byUserId, grantId),
  db.prepare('DELETE FROM mcp_oauth_tokens WHERE grant_id = ?').bind(grantId),
];

export const grantDays = (days: number) => days * DAY_MS;

/** Hourly: expired codes and tokens, and registrations that never led to a grant. */
export async function purgeExpiredOAuthState(env: Pick<Env, 'DB'>, now: number): Promise<void> {
  const db = env.DB;
  await db.batch([
    db.prepare('DELETE FROM oauth_authorization_codes WHERE expires_at < ?').bind(now - DAY_MS),
    db.prepare('DELETE FROM mcp_oauth_tokens WHERE expires_at < ?').bind(now),
    db
      .prepare(
        `DELETE FROM oauth_clients
         WHERE COALESCE(last_used_at, created_at) < ?
           AND NOT EXISTS (SELECT 1 FROM mcp_tokens t WHERE t.client_id = oauth_clients.id
                           AND t.revoked_at IS NULL AND t.expires_at > ?)`,
      )
      .bind(now - UNUSED_CLIENT_TTL_MS, now),
  ]);
}
