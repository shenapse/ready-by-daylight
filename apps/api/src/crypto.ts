const encoder = new TextEncoder();

export interface TokenClaims {
  /** What the token is for. A human-check token must never be accepted as a login, or vice versa. */
  typ: 'session' | 'human' | 'oauth';
  /** User ID for session tokens; for OAuth state, the user that a re-confirmation is bound to. */
  sub?: string;
  /** OAuth state: the random `state` parameter sent to Discord. */
  nonce?: string;
  /** OAuth state: what the authorization is for. */
  purpose?: 'login' | 'reconfirm' | 'guild';
  /** OAuth state: the Discord server to check, for `purpose: 'guild'`. */
  gid?: string;
  /** Epoch seconds. */
  iat: number;
  /** Epoch seconds. */
  exp: number;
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

export async function sha256Hex(input: string | Uint8Array<ArrayBuffer>): Promise<string> {
  const bytes = typeof input === 'string' ? encoder.encode(input) : input;
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** A URL-safe random token with `byteLength` bytes of entropy. */
export const randomToken = (byteLength = 32): string =>
  toBase64Url(crypto.getRandomValues(new Uint8Array(byteLength)));
