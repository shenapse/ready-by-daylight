/**
 * A minimal GitHub REST client for a read-only GitHub App.
 *
 * - The App authenticates with a 9-minute RS256 JWT signed with its private key.
 * - Repository content is read with an installation token that is minted per sync run, scoped to the
 *   single linked repository and to `contents: read` + `metadata: read`, used in memory and never
 *   stored. GitHub expires it after an hour at most.
 * - A user's own (user-to-server) token is used once, to list the installations and repositories the
 *   user can access, and is then revoked and forgotten.
 */
import { decodeBase64, toBase64Url } from '../crypto.js';
import type { AppDeps, Env } from '../types.js';

export const GITHUB_API = 'https://api.github.com';
export const GITHUB_WEB = 'https://github.com';
const API_VERSION = '2022-11-28';
/** A generic client name: no deployment or user details go to GitHub in headers. */
const USER_AGENT = 'ready-by-daylight-sync';

export class GitHubError extends Error {
  override readonly name = 'GitHubError';

  constructor(
    readonly status: number,
    /** Stable code stored with a failed run. */
    readonly code: string,
    message: string,
    /** Transient (network, 5xx, rate limit): the run is retried later. */
    readonly retryable: boolean,
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

export interface GitHubConfig {
  appId: string;
  privateKey: string;
  clientId: string;
  clientSecret: string;
  webhookSecret: string;
  appSlug: string | null;
}

/** The GitHub App configuration, or `null` while any required secret is missing. */
export function githubConfig(env: Env): GitHubConfig | null {
  const {
    GITHUB_APP_ID: appId,
    GITHUB_APP_PRIVATE_KEY: privateKey,
    GITHUB_APP_CLIENT_ID: clientId,
    GITHUB_APP_CLIENT_SECRET: clientSecret,
    GITHUB_WEBHOOK_SECRET: webhookSecret,
  } = env;
  if (!appId || !privateKey || !clientId || !clientSecret || !webhookSecret) return null;
  return {
    appId,
    privateKey,
    clientId,
    clientSecret,
    webhookSecret,
    appSlug: env.GITHUB_APP_SLUG || null,
  };
}

// ---------------------------------------------------------------------------
// App JWT
// ---------------------------------------------------------------------------

/** DER length bytes. */
function derLength(length: number): number[] {
  if (length < 0x80) return [length];
  const bytes: number[] = [];
  for (let rest = length; rest > 0; rest >>= 8) bytes.unshift(rest & 0xff);
  return [0x80 | bytes.length, ...bytes];
}

const der = (tag: number, content: Uint8Array): Uint8Array =>
  new Uint8Array([tag, ...derLength(content.length), ...content]);

/** `AlgorithmIdentifier { rsaEncryption, NULL }` and `INTEGER 0`, the fixed parts of PKCS#8 for RSA. */
const RSA_ALGORITHM = new Uint8Array([
  0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
]);
const VERSION_ZERO = new Uint8Array([0x02, 0x01, 0x00]);

/**
 * PKCS#8 DER bytes from a PEM private key. GitHub hands out PKCS#1 (`BEGIN RSA PRIVATE KEY`), which
 * WebCrypto cannot import, so it is wrapped into PKCS#8 here.
 */
export function pemToPkcs8(pem: string): Uint8Array<ArrayBuffer> {
  const normalized = pem.replaceAll('\\n', '\n').trim();
  const match = /-----BEGIN (RSA )?PRIVATE KEY-----([\s\S]+?)-----END (?:RSA )?PRIVATE KEY-----/.exec(
    normalized,
  );
  const body = match && decodeBase64(match[2]!.replace(/\s+/g, ''));
  if (!match || !body) throw new GitHubError(500, 'misconfigured', 'GITHUB_APP_PRIVATE_KEY is not a PEM private key', false);
  if (!match[1]) return body;
  const inner = new Uint8Array([...VERSION_ZERO, ...RSA_ALGORITHM, ...der(0x04, body)]);
  return new Uint8Array(der(0x30, inner));
}

type SigningKey = Awaited<ReturnType<typeof crypto.subtle.importKey>>;
const keyCache = new Map<string, Promise<SigningKey>>();

function signingKey(privateKey: string): Promise<SigningKey> {
  let key = keyCache.get(privateKey);
  if (!key) {
    key = crypto.subtle.importKey(
      'pkcs8',
      pemToPkcs8(privateKey),
      { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    key.catch(() => keyCache.delete(privateKey));
    keyCache.set(privateKey, key);
  }
  return key;
}

const encodeJson = (value: unknown): string =>
  toBase64Url(new TextEncoder().encode(JSON.stringify(value)));

/** The App's own JWT: valid for nine minutes, backdated a minute for clock drift. */
export async function appJwt(config: GitHubConfig, nowMs: number): Promise<string> {
  const iat = Math.floor(nowMs / 1000) - 60;
  const body = `${encodeJson({ alg: 'RS256', typ: 'JWT' })}.${encodeJson({ iat, exp: iat + 600, iss: config.appId })}`;
  const signature = await crypto.subtle.sign(
    'RSASSA-PKCS1-v1_5',
    await signingKey(config.privateKey),
    new TextEncoder().encode(body),
  );
  return `${body}.${toBase64Url(new Uint8Array(signature))}`;
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

export interface GitHubRequest {
  method?: string;
  /** `Bearer` token: App JWT, installation token or user token. */
  token?: string;
  /** Basic credentials (OAuth app endpoints). */
  basic?: { user: string; password: string };
  body?: unknown;
  /** Defaults to the API host; OAuth token exchange goes to github.com. */
  base?: string;
}

function errorFor(response: Response, what: string): GitHubError {
  const { status } = response;
  const retryAfter = Number(response.headers.get('Retry-After'));
  const rateLimited =
    status === 429 ||
    (status === 403 &&
      (response.headers.get('X-RateLimit-Remaining') === '0' || Number.isFinite(retryAfter) && retryAfter > 0));
  if (rateLimited) {
    const reset = Number(response.headers.get('X-RateLimit-Reset'));
    const waitSeconds = Number.isFinite(retryAfter) && retryAfter > 0
      ? retryAfter
      : Number.isFinite(reset) && reset > 0
        ? Math.max(60, reset - Math.floor(Date.now() / 1000))
        : 60;
    return new GitHubError(status, 'github_rate_limited', `GitHub rate limit reached (${what})`, true, waitSeconds);
  }
  if (status >= 500) return new GitHubError(status, 'github_unavailable', `GitHub answered ${status} (${what})`, true);
  if (status === 404) return new GitHubError(status, 'github_not_found', `Not found on GitHub (${what})`, false);
  if (status === 401 || status === 403) {
    return new GitHubError(status, 'github_access_denied', `GitHub refused access (${what})`, false);
  }
  if (status === 409) return new GitHubError(status, 'github_conflict', `GitHub reported a conflict (${what}), such as an empty repository`, false);
  return new GitHubError(status, 'github_error', `GitHub answered ${status} (${what})`, false);
}

/** One JSON request. Network failures and transient statuses become retryable `GitHubError`s. */
export async function githubRequest<T>(
  deps: Pick<AppDeps, 'fetch'>,
  path: string,
  { method = 'GET', token, basic, body, base = GITHUB_API }: GitHubRequest = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: base === GITHUB_API ? 'application/vnd.github+json' : 'application/json',
    'User-Agent': USER_AGENT,
    ...(base === GITHUB_API && { 'X-GitHub-Api-Version': API_VERSION }),
    ...(token && { Authorization: `Bearer ${token}` }),
    ...(basic && { Authorization: `Basic ${btoa(`${basic.user}:${basic.password}`)}` }),
    ...(body !== undefined && { 'Content-Type': 'application/json' }),
  };
  let response: Response;
  try {
    response = await deps.fetch(`${base}${path}`, {
      method,
      headers,
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  } catch (error) {
    throw new GitHubError(0, 'github_unreachable', `Could not reach GitHub: ${(error as Error).message}`, true);
  }
  const what = `${method} ${path.split('?')[0]}`;
  if (!response.ok) throw errorFor(response, what);
  if (response.status === 204) return undefined as T;
  try {
    return (await response.json()) as T;
  } catch {
    throw new GitHubError(response.status, 'github_error', `GitHub sent an unreadable answer (${what})`, true);
  }
}

// ---------------------------------------------------------------------------
// Installation tokens
// ---------------------------------------------------------------------------

/**
 * A short-lived installation token that can only read the one repository. Never stored or logged.
 */
export async function installationToken(
  deps: Pick<AppDeps, 'fetch' | 'now'>,
  config: GitHubConfig,
  installationId: number,
  repositoryId: number,
): Promise<string> {
  const { token } = await githubRequest<{ token: string }>(
    deps,
    `/app/installations/${installationId}/access_tokens`,
    {
      method: 'POST',
      token: await appJwt(config, deps.now()),
      body: { repository_ids: [repositoryId], permissions: { contents: 'read', metadata: 'read' } },
    },
  );
  if (typeof token !== 'string' || token === '') {
    throw new GitHubError(502, 'github_error', 'GitHub did not issue an installation token', true);
  }
  return token;
}

// ---------------------------------------------------------------------------
// User authorization (GitHub App user-to-server OAuth)
// ---------------------------------------------------------------------------

export const authorizeUrl = (config: GitHubConfig, redirectUri: string, state: string): string =>
  `${GITHUB_WEB}/login/oauth/authorize?${new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: redirectUri,
    state,
    allow_signup: 'false',
  })}`;

export const installUrl = (config: GitHubConfig, state: string): string | null =>
  config.appSlug
    ? `${GITHUB_WEB}/apps/${encodeURIComponent(config.appSlug)}/installations/new?${new URLSearchParams({ state })}`
    : null;

export async function exchangeUserCode(
  deps: Pick<AppDeps, 'fetch'>,
  config: GitHubConfig,
  code: string,
  redirectUri: string,
): Promise<string> {
  const result = await githubRequest<{ access_token?: string; error?: string }>(
    deps,
    '/login/oauth/access_token',
    {
      method: 'POST',
      base: GITHUB_WEB,
      body: {
        client_id: config.clientId,
        client_secret: config.clientSecret,
        code,
        redirect_uri: redirectUri,
      },
    },
  );
  if (!result.access_token) {
    throw new GitHubError(400, 'github_oauth_failed', `GitHub authorization failed: ${result.error ?? 'no token'}`, false);
  }
  return result.access_token;
}

/** Best effort: the user's token is not needed after the repository list is read. */
export async function revokeUserToken(
  deps: Pick<AppDeps, 'fetch'>,
  config: GitHubConfig,
  accessToken: string,
): Promise<void> {
  try {
    await githubRequest(deps, `/applications/${encodeURIComponent(config.clientId)}/token`, {
      method: 'DELETE',
      basic: { user: config.clientId, password: config.clientSecret },
      body: { access_token: accessToken },
    });
  } catch {
    // GitHub expires the token anyway.
  }
}

// ---------------------------------------------------------------------------
// Response shapes (only the fields used)
// ---------------------------------------------------------------------------

export interface GitHubAccount {
  login: string;
  id: number;
  type?: string;
}

export interface GitHubInstallation {
  id: number;
  app_id?: number;
  account: GitHubAccount | null;
  suspended_at?: string | null;
}

export interface GitHubRepository {
  id: number;
  full_name: string;
  default_branch?: string;
  private?: boolean;
  archived?: boolean;
}

export interface GitHubTreeEntry {
  path: string;
  mode: string;
  type: 'blob' | 'tree' | 'commit';
  sha: string;
  size?: number;
}

export interface GitHubTree {
  sha: string;
  tree: GitHubTreeEntry[];
  truncated: boolean;
}

export interface GitHubRelease {
  tag_name: string;
  draft: boolean;
  prerelease: boolean;
  published_at: string | null;
  target_commitish?: string;
}

/** Path segments for URLs: each one encoded, slashes kept. */
export const encodePath = (path: string): string =>
  path.split('/').map(encodeURIComponent).join('/');
