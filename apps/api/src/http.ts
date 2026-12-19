import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { z } from 'zod';
import type { AppContext } from './types.js';

/** Rendered as `{ error: code, message, ...details }`. */
export class ApiError extends Error {
  override readonly name = 'ApiError';

  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

export const notFound = (what: string): ApiError =>
  new ApiError(404, 'not_found', `${what} not found`);

export const rateLimited = (retryAfterSeconds: number): ApiError =>
  new ApiError(
    429,
    'rate_limited',
    `Too many requests; retry in ${retryAfterSeconds} seconds`,
    { retryAfterSeconds },
    { 'Retry-After': String(retryAfterSeconds) },
  );

export function parseWith<S extends z.ZodTypeAny>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  const issues = result.error.issues.map(({ path, message }) => ({
    path: path.join('.'),
    message,
  }));
  const [first] = issues;
  throw new ApiError(
    400,
    'invalid_request',
    first ? `${first.path || 'request'}: ${first.message}` : 'Invalid request',
    { issues },
  );
}

export async function readJson<S extends z.ZodTypeAny>(
  c: AppContext,
  schema: S,
): Promise<z.output<S>> {
  let body: unknown;
  try {
    body = await c.req.json();
  } catch {
    throw new ApiError(400, 'invalid_json', 'Request body must be valid JSON');
  }
  return parseWith(schema, body);
}
