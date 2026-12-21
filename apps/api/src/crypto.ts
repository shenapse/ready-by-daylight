const encoder = new TextEncoder();

export interface TokenClaims {
  /** What the token is for. A human-check token must never be accepted as a login, or vice versa. */
  typ: 'session' | 'human' | 'oauth' | 'github' | 'mcp_authorize';
  /** User ID for session tokens; for OAuth state, the user that a re-confirmation is bound to. */
  sub?: string;
  /** OAuth state: the random `state` parameter sent to Discord. */
  nonce?: string;
  /** OAuth state: what the authorization is for. */
  purpose?: 'login' | 'reconfirm' | 'guild';
  /** OAuth state: the Discord server to check, for `purpose: 'guild'`. */
  gid?: string;
  /** GitHub authorization state: the organization (slug) that the repository grant is for. */
  org?: string;
  /** Discord login state: the same-site path to return to afterwards. */
  ret?: string;
  /** A validated MCP authorization request, waiting for the person's consent. */
  req?: McpAuthorizationRequest;
  /** Epoch seconds. */
  iat: number;
  /** Epoch seconds. */
  exp: number;
}

export interface McpAuthorizationRequest {
  clientId: string;
  redirectUri: string;
  /** The client's `state`, returned unchanged. */
  state?: string;
  codeChallenge: string;
  /** The access the client asked for; the person may grant less. */
  scopes: Array<'read' | 'edit'>;
  resource: string;
}

const toBase64Url = (bytes: Uint8Array): string =>
  btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/, '');

/** Decodes standard or URL-safe base64. Returns `null` when the input is malformed. */
export function decodeBase64(text: string): Uint8Array<ArrayBuffer> | null {
  try {
    const binary = atob(text.replaceAll('-', '+').replaceAll('_', '/'));
    return Uint8Array.from(binary, (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
}

const hmacKey = (secret: string) =>
  crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );

const HEADER = toBase64Url(encoder.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));

/** Signs claims as a compact HS256 JWT. */
export async function signJwt(claims: TokenClaims, secret: string): Promise<string> {
  const body = `${HEADER}.${toBase64Url(encoder.encode(JSON.stringify(claims)))}`;
  const signature = await crypto.subtle.sign('HMAC', await hmacKey(secret), encoder.encode(body));
  return `${body}.${toBase64Url(new Uint8Array(signature))}`;
}

/** Returns the claims of an authentic, unexpired token of the given type, otherwise `null`. */
export async function verifyJwt(
  token: string,
  secret: string,
  typ: TokenClaims['typ'],
  nowMs: number = Date.now(),
): Promise<TokenClaims | null> {
  const [header, payload, signature, ...rest] = token.split('.');
  // Only our own header is accepted, so a token cannot choose its algorithm.
  if (header !== HEADER || !payload || !signature || rest.length > 0) return null;
  const signatureBytes = decodeBase64(signature);
  const payloadBytes = decodeBase64(payload);
  if (!signatureBytes || !payloadBytes) return null;
  const authentic = await crypto.subtle.verify(
    'HMAC',
    await hmacKey(secret),
    signatureBytes,
    encoder.encode(`${header}.${payload}`),
  );
  if (!authentic) return null;
  const claims = JSON.parse(new TextDecoder().decode(payloadBytes)) as TokenClaims;
  return claims.typ === typ && claims.exp * 1000 > nowMs ? claims : null;
}

/** Hex encoding of bytes. */
export const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');

/** Decodes lowercase or uppercase hex. Returns `null` when the input is malformed. */
export function fromHex(text: string): Uint8Array<ArrayBuffer> | null {
  if (text.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(text)) return null;
  const bytes = new Uint8Array(text.length / 2);
  for (let i = 0; i < bytes.length; i += 1) bytes[i] = Number.parseInt(text.slice(i * 2, i * 2 + 2), 16);
  return bytes;
}

/**
 * Checks an HMAC-SHA256 signature such as GitHub's `X-Hub-Signature-256: sha256=<hex>`. The
 * comparison is done by WebCrypto's `verify`, which does not leak timing.
 */
export async function verifyHmacSha256(
  secret: string,
  body: Uint8Array<ArrayBuffer>,
  signatureHex: string,
): Promise<boolean> {
  const signature = fromHex(signatureHex);
  if (!signature || signature.length !== 32) return false;
  return crypto.subtle.verify('HMAC', await hmacKey(secret), signature, body);
}

export async function sha256Hex(input: string | Uint8Array<ArrayBuffer>): Promise<string> {
  const bytes = typeof input === 'string' ? encoder.encode(input) : input;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return toHex(digest);
}

export { toBase64Url };

/** A URL-safe random token with `byteLength` bytes of entropy. */
export const randomToken = (byteLength = 32): string =>
  toBase64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
