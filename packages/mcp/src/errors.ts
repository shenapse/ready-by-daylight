import { BundleError, MutationError } from '@rbd/core';
import { z } from 'zod/v4';

/** An expected failure that the caller can act on. */
export class SandboxError extends Error {
  override readonly name = 'SandboxError';

  constructor(
    readonly status: 400 | 403 | 404 | 409 | 413 | 422,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export interface ErrorReport {
  status: 400 | 403 | 404 | 409 | 413 | 422 | 500;
  /** The same `{ error, message, ...details }` shape as the Production API. */
  body: { error: string; message: string; [detail: string]: unknown };
}

export function reportError(error: unknown): ErrorReport {
  if (error instanceof SandboxError) {
    const { status, code, message, details } = error;
    return { status, body: { ...details, error: code, message } };
  }
  if (error instanceof MutationError) {
    const { code, message, suggestions } = error;
    return {
      status: 400,
      body: { error: code, message, ...(suggestions.length > 0 && { suggestions }) },
    };
  }
  if (error instanceof BundleError) {
    return { status: 422, body: { error: error.code, message: error.message } };
  }
  return {
    status: 500,
    body: { error: 'internal_error', message: error instanceof Error ? error.message : String(error) },
  };
}

export function parseInput<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (result.success) return result.data;
  throw new SandboxError(400, 'invalid_request', z.prettifyError(result.error));
}
