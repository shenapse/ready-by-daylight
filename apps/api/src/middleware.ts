import type { D1Database } from '@cloudflare/workers-types';
import { getCookie, setCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { randomToken, sha256Hex, signJwt, type TokenClaims, verifyJwt } from './crypto.js';
import { ApiError, notFound, rateLimited } from './http.js';
import type {
  AppContext,
  AppEnv,
  Env,
  OrgRole,
  OrgRow,
  PlatformRole,
  ServiceContext,
  TurnstileVerifier,
  UserRow,
} from './types.js';

export const HUMAN_COOKIE = 'rbd_human';
export const SESSION_COOKIE = 'rbd_session';
export const OAUTH_STATE_COOKIE = 'rbd_oauth_state';
export const GITHUB_STATE_COOKIE = 'rbd_github_state';

const TOKENS = {
  human: { cookie: HUMAN_COOKIE, ttlSeconds: 4 * 60 * 60 },
  session: { cookie: SESSION_COOKIE, ttlSeconds: 7 * 24 * 60 * 60 },
  oauth: { cookie: OAUTH_STATE_COOKIE, ttlSeconds: 10 * 60 },
  github: { cookie: GITHUB_STATE_COOKIE, ttlSeconds: 10 * 60 },
} as const;

/** Where the site is reached: the public site when configured, otherwise this request's origin. */
export const publicOrigin = (c: AppContext): string =>
  c.env.PUBLIC_BASE_URL ? new URL(c.env.PUBLIC_BASE_URL).origin : new URL(c.req.url).origin;

export const isDevelopment = (env: Env): boolean => env.APP_ENV === 'development';
export const isDevAuthEnabled = (env: Env): boolean =>
  isDevelopment(env) && env.DEV_AUTH_BYPASS === 'true';

// ---------------------------------------------------------------------------
// Signed cookies
// ---------------------------------------------------------------------------

let developmentSecret: string | undefined;

const MIN_SECRET_LENGTH = 32;
/** The sample values in this public repository. Anyone could sign a login with them. */
const SAMPLE_SECRET = /dev-only|replace-me/i;

export function sessionSecret(env: Env): string {
  const secret = env.SESSION_SECRET;
  if (!isDevelopment(env)) {
    if (!secret) throw new ApiError(500, 'misconfigured', 'SESSION_SECRET is not set');
    if (secret.length < MIN_SECRET_LENGTH || SAMPLE_SECRET.test(secret)) {
      throw new ApiError(
        500,
        'misconfigured',
        `SESSION_SECRET must be a random value of at least ${MIN_SECRET_LENGTH} characters`,
      );
    }
  }
  if (secret) return secret;
  // Random rather than a constant: a deployment left in development mode must not be forgeable.
  developmentSecret ??= randomToken();
  return developmentSecret;
}

export const cookieOptions = (c: AppContext, maxAge: number) =>
  ({
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    secure: new URL(c.req.url).protocol === 'https:',
    maxAge,
  }) as const;

/** Sets a signed cookie and returns when it expires, in epoch milliseconds. */
type CookieType = keyof typeof TOKENS;

export async function issueCookie(
  c: AppContext,
  typ: CookieType,
  sub?: string,
  extra: Pick<TokenClaims, 'nonce' | 'purpose' | 'gid' | 'project' | 'scope' | 'orgId' | 'orgSlug' | 'ret' | 'join'> = {},
): Promise<number> {
  const { cookie, ttlSeconds } = TOKENS[typ];
  const iat = Math.floor(c.var.deps.now() / 1000);
  const exp = iat + ttlSeconds;
  const token = await signJwt({ ...extra, typ, sub, iat, exp }, sessionSecret(c.env));
  setCookie(c, cookie, token, cookieOptions(c, ttlSeconds));
  return exp * 1000;
}

export async function readCookie(c: AppContext, typ: CookieType): Promise<TokenClaims | null> {
  const token = getCookie(c, TOKENS[typ].cookie);
  return token ? verifyJwt(token, sessionSecret(c.env), typ, c.var.deps.now()) : null;
}

// ---------------------------------------------------------------------------
// Human gate
// ---------------------------------------------------------------------------

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';
/** Cloudflare's published "always passes" keys. */
export const TEST_SITE_KEY = '1x00000000000000000000AA';
const TEST_SECRET_KEY = /^1x0+AA$/;

export const verifyTurnstile: TurnstileVerifier = async (token, { env, ip }) => {
  const secret = env.TURNSTILE_SECRET_KEY;
  const isTestKey = secret !== undefined && TEST_SECRET_KEY.test(secret);
  if (isDevelopment(env) && (!secret || isTestKey)) return token.length > 0;
  if (!secret) throw new ApiError(500, 'misconfigured', 'TURNSTILE_SECRET_KEY is not set');
  // It accepts every answer, so outside development it would silently switch the check off.
  if (isTestKey) {
    throw new ApiError(500, 'misconfigured', 'TURNSTILE_SECRET_KEY is a Cloudflare test key');
  }
  const body = new URLSearchParams({ secret, response: token, ...(ip && { remoteip: ip }) });
  let result: { success?: boolean };
  try {
    const response = await fetch(SITEVERIFY_URL, { method: 'POST', body });
    result = (await response.json()) as { success?: boolean };
  } catch {
    throw new ApiError(503, 'turnstile_unavailable', 'Could not reach Turnstile; please try again');
  }
  return result.success === true;
};

/** A logged-in user counts as human, so organizers never see the challenge. */
export const humanAccess = async (c: AppContext): Promise<TokenClaims | null> =>
  (await readCookie(c, 'human')) ?? (await readCookie(c, 'session'));

export const requireHumanSession = createMiddleware<AppEnv>(async (c, next) => {
  if (!(await humanAccess(c))) {
    throw new ApiError(403, 'human_verification_required', 'Complete the human check first');
  }
  await next();
});

// ---------------------------------------------------------------------------
// Rate limiting
// ---------------------------------------------------------------------------

export const clientIp = (c: AppContext): string | undefined => c.req.header('CF-Connecting-IP');

/**
 * Sliding-window counter per client IP: the previous window's count is weighted by how much of it
 * still overlaps the last `windowMs`, so a burst cannot straddle a window boundary.
 */
export const rateLimit = (name: string, limit: number, windowMs = 60_000) =>
  createMiddleware<AppEnv>(async (c, next) => {
    // Keyed with the secret so that the stored hash cannot be reversed by trying every IP address.
    const ipHash = await sha256Hex(`${sessionSecret(c.env)}:${clientIp(c) ?? 'unknown'}`);
    await consumeRateLimit(c, `${name}:${ipHash}`, limit, windowMs);
    await next();
  });

/** The same counter per account, for costly work that must not scale with the number of addresses. */
export const accountRateLimit = (
  c: ServiceContext,
  name: string,
  userId: string,
  limit: number,
  windowMs = 60 * 60_000,
): Promise<void> => consumeRateLimit(c, `${name}:user:${userId}`, limit, windowMs);

async function consumeRateLimit(
  c: ServiceContext,
  key: string,
  limit: number,
  windowMs: number,
): Promise<void> {
  const db = c.env.DB;
  const now = c.var.deps.now();
  const windowStart = now - (now % windowMs);
  const bucket = (start: number) => `${key}:${start}`;

  const { request_count: current } = (await db
    .prepare(
      `INSERT INTO rate_limits (bucket_key, window_start, request_count) VALUES (?, ?, 1)
       ON CONFLICT (bucket_key) DO UPDATE SET request_count = request_count + 1
       RETURNING request_count`,
    )
    .bind(bucket(windowStart), windowStart)
    .first<{ request_count: number }>())!;
  const previous =
    (await db
      .prepare('SELECT request_count FROM rate_limits WHERE bucket_key = ?')
      .bind(bucket(windowStart - windowMs))
      .first<number>('request_count')) ?? 0;

  if (current === 1) {
    // Two hours: the previous window of an hourly limit is still needed.
    await db
      .prepare('DELETE FROM rate_limits WHERE window_start < ?')
      .bind(now - 2 * 60 * 60_000)
      .run();
  }
  const remainingMs = windowStart + windowMs - now;
  if (current + previous * (remainingMs / windowMs) > limit) {
    throw rateLimited(Math.ceil(remainingMs / 1000));
  }
}

// ---------------------------------------------------------------------------
// Authentication and authorization
// ---------------------------------------------------------------------------

/** Reads the user from D1 on every request, so that role changes apply immediately. */
export async function currentUser(c: AppContext): Promise<UserRow | null> {
  const claims = await readCookie(c, 'session');
  if (!claims?.sub) return null;
  return c.env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(claims.sub).first<UserRow>();
}

export async function requireUser(c: AppContext): Promise<UserRow> {
  const user = await currentUser(c);
  if (!user) throw new ApiError(401, 'unauthenticated', 'Log in first');
  return user;
}

export async function requirePlatformRole(
  c: AppContext,
  ...roles: PlatformRole[]
): Promise<UserRow> {
  const user = await requireUser(c);
  // A suspension ends every platform power, including the one to lift it.
  if (user.suspended_at !== null) {
    throw new ApiError(403, 'account_suspended', 'This account is suspended');
  }
  if (!roles.includes(user.platform_role)) {
    throw new ApiError(403, 'forbidden', `Requires platform role: ${roles.join(' or ')}`);
  }
  return user;
}

export const ANY_MEMBER: readonly OrgRole[] = ['owner', 'admin', 'editor'];
export const ORG_MANAGERS: readonly OrgRole[] = ['owner', 'admin'];

export interface OrgAccess {
  user: UserRow;
  org: OrgRow;
  role: OrgRole;
}

export function requireActiveOrg(org: OrgRow): void {
  if (org.suspended_at !== null) {
    throw new ApiError(403, 'org_suspended', 'This organization is suspended');
  }
}

export const findOrg = (db: D1Database, slug: string): Promise<OrgRow | null> =>
  db.prepare('SELECT * FROM organizations WHERE slug = ?').bind(slug).first<OrgRow>();

export const membershipRole = (
  db: D1Database,
  orgId: string,
  userId: string,
): Promise<OrgRole | null> =>
  db
    .prepare('SELECT role FROM org_members WHERE org_id = ? AND user_id = ?')
    .bind(orgId, userId)
    .first<OrgRole>('role');

/** Checks the caller's membership in the organization named by the route's `:orgSlug`. */
export async function requireOrgRole(
  c: AppContext,
  orgSlug: string,
  roles: readonly OrgRole[],
): Promise<OrgAccess> {
  const user = await requireUser(c);
  const org = await findOrg(c.env.DB, orgSlug);
  if (!org) throw notFound('Organization');
  const role = await membershipRole(c.env.DB, org.id, user.id);
  if (!role || !roles.includes(role)) {
    throw new ApiError(403, 'forbidden', `Requires organization role: ${roles.join(' or ')}`);
  }
  return { user, org, role };
}
