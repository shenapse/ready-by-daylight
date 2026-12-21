import type { D1Database, R2Bucket } from '@cloudflare/workers-types';
import {
  type CompiledRuleset,
  compileRuleset,
  exportRulesetText,
  packBundleZip,
  projectPublicRuleset,
  type PublicRulesetProjection,
  type ValidationDiagnostic,
  type VisibilityPolicy,
  type BalancingFileMap,
} from '@rbd/core';
import { randomToken, sha256Hex } from './crypto.js';
import { auditStatement, effectiveVisibility } from './db.js';
import { ApiError } from './http.js';
import type { AppContext, Env, EphemeralRulesetRow } from './types.js';

export const DAY_MS = 24 * 60 * 60_000;
/** Compiled IR expands every killer against the full catalog (~3-5 MB even for starter bundles). */
const MAX_COMPILED_IR_BYTES = 10 * 1024 * 1024;

export interface EphemeralLimits {
  maxActivePerUser: number;
  maxDurationDays: number;
  defaultDurationDays: number;
  graceDays: number;
  maxBytes: number;
  maxUpdates: number;
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (!value) return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function ephemeralLimits(env: Env): EphemeralLimits {
  const maxDurationDays = parsePositiveInt(env.EPHEMERAL_MAX_DURATION_DAYS, 30);
  const defaultDurationDays = Math.min(
    parsePositiveInt(env.EPHEMERAL_DEFAULT_DURATION_DAYS, 14),
    maxDurationDays,
  );
  return {
    maxActivePerUser: parsePositiveInt(env.EPHEMERAL_MAX_ACTIVE_PER_USER, 3),
    maxDurationDays,
    defaultDurationDays,
    graceDays: parsePositiveInt(env.EPHEMERAL_GRACE_DAYS, 14),
    maxBytes: parsePositiveInt(env.EPHEMERAL_MAX_BYTES, 2 * 1024 * 1024),
    maxUpdates: parsePositiveInt(env.EPHEMERAL_MAX_UPDATES, 10),
  };
}

/** 16-char URL-safe random event identifier (96 bits of entropy). */
export function generateEventId(): string {
  return randomToken(12);
}

export function findEphemeralEvent(
  db: D1Database,
  eventId: string,
): Promise<EphemeralRulesetRow | null> {
  return db
    .prepare('SELECT * FROM ephemeral_rulesets WHERE id = ?')
    .bind(eventId)
    .first<EphemeralRulesetRow>();
}

export async function loadEphemeralCompiled(
  storage: R2Bucket,
  event: EphemeralRulesetRow,
): Promise<CompiledRuleset> {
  const object = await storage.get(event.compiled_ir_r2_key);
  if (!object) throw new ApiError(500, 'storage_error', 'The stored event data is missing');
  return object.json<CompiledRuleset>();
}

export async function loadEphemeralSourceZip(
  storage: R2Bucket,
  event: EphemeralRulesetRow,
): Promise<Uint8Array<ArrayBuffer>> {
  const object = await storage.get(event.source_bundle_r2_key);
  if (!object) throw new ApiError(500, 'storage_error', 'The stored event bundle is missing');
  return new Uint8Array(await object.arrayBuffer());
}

export function projectEphemeral(
  compiled: CompiledRuleset,
  visibility: VisibilityPolicy,
): PublicRulesetProjection {
  return projectPublicRuleset(compiled, visibility);
}

export async function compileAndPackEphemeral(
  files: BalancingFileMap,
  eventId: string,
  revision: number,
  maxBytes: number,
): Promise<{
  compiled: CompiledRuleset;
  compiledJson: string;
  source: Uint8Array<ArrayBuffer>;
  contentHash: string;
  diagnostics: ValidationDiagnostic[];
}> {
  const { ruleset: compiled, diagnostics } = compileRuleset(files);
  if (!compiled) {
    throw new ApiError(400, 'invalid_ruleset', 'The ruleset has errors', {
      ok: false,
      diagnostics,
    });
  }
  const versionTag = `rev-${revision}`;
  const next: CompiledRuleset = { ...compiled, slug: eventId, version: versionTag };
  const source = packBundleZip(files) as Uint8Array<ArrayBuffer>;
  if (source.byteLength > maxBytes) {
    throw new ApiError(
      413,
      'event_too_large',
      `The source bundle exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB limit`,
    );
  }
  const compiledJson = JSON.stringify(next);
  if (new TextEncoder().encode(compiledJson).byteLength > MAX_COMPILED_IR_BYTES) {
    throw new ApiError(
      413,
      'event_too_large',
      'The compiled event ruleset exceeds the maximum allowed size',
    );
  }
  const contentHash = await sha256Hex(source);
  return { compiled: next, compiledJson, source, contentHash, diagnostics };
}

export async function deleteEphemeralEvent(
  env: Pick<Env, 'DB' | 'STORAGE'>,
  event: EphemeralRulesetRow,
  actorUserId: string | null,
  now: number,
  action: 'ephemeral_event.delete' | 'ephemeral_event.admin_delete' | 'ephemeral_event.purge',
): Promise<void> {
  await env.STORAGE.delete([event.source_bundle_r2_key, event.compiled_ir_r2_key]);
  await env.DB.batch([
    env.DB.prepare('DELETE FROM ephemeral_rulesets WHERE id = ?').bind(event.id),
    auditStatement(env.DB, {
      actorUserId,
      action,
      targetType: 'ephemeral_ruleset',
      targetId: event.id,
      metadata: { ownerUserId: event.owner_user_id, revision: event.revision },
      now,
    }),
  ]);
}

/**
 * Deletes expired temporary events (where `purge_at <= now`): R2 objects first, then D1 row.
 * Failures on individual events leave the D1 row intact so the next scheduled run retries safely.
 */
export async function purgeExpiredEphemeralRulesets(
  env: Pick<Env, 'DB' | 'STORAGE'>,
  now: number,
  batchSize = 100,
): Promise<{ scanned: number; purged: number; failed: number }> {
  const { results } = await env.DB.prepare(
    'SELECT * FROM ephemeral_rulesets WHERE purge_at <= ? ORDER BY purge_at ASC LIMIT ?',
  )
    .bind(now, batchSize)
    .all<EphemeralRulesetRow>();

  let purged = 0;
  let failed = 0;
  for (const event of results) {
    try {
      await deleteEphemeralEvent(env, event, null, now, 'ephemeral_event.purge');
      purged += 1;
    } catch (error) {
      failed += 1;
      console.error(`Failed to purge ephemeral ruleset ${event.id}:`, error);
    }
  }
  return { scanned: results.length, purged, failed };
}

export async function exportEphemeralResponse(
  c: AppContext,
  {
    format,
    locale,
    event,
    filename,
    visibility,
  }: {
    format: 'markdown' | 'text' | 'json' | 'zip';
    locale: string;
    event: EphemeralRulesetRow;
    filename: string;
    visibility?: VisibilityPolicy;
  },
): Promise<Response> {
  const send = (body: string | Uint8Array<ArrayBuffer>, type: string, extension: string) =>
    c.body(body, 200, {
      'Content-Type': type,
      'Content-Disposition': `attachment; filename="${filename}.${extension}"`,
    });

  if (format === 'zip') {
    return send(await loadEphemeralSourceZip(c.env.STORAGE, event), 'application/zip', 'zip');
  }
  const compiled = await loadEphemeralCompiled(c.env.STORAGE, event);
  if (format === 'json') {
    return send(JSON.stringify(compiled), 'application/json; charset=utf-8', 'json');
  }
  const ruleset = visibility ? projectEphemeral(compiled, visibility) : compiled;
  return format === 'markdown'
    ? send(
        exportRulesetText(ruleset, { format: 'discord_markdown', locale }),
        'text/markdown; charset=utf-8',
        'md',
      )
    : send(
        exportRulesetText(ruleset, { format: 'plain_text', locale }),
        'text/plain; charset=utf-8',
        'txt',
      );
}

export const defaultEphemeralVisibility = (
  compiled: CompiledRuleset,
  override?: Partial<VisibilityPolicy>,
  allowDataDownload?: boolean,
): VisibilityPolicy => {
  const merged: VisibilityPolicy = {
    ...compiled.visibility,
    ...override,
  };
  if (allowDataDownload !== undefined) {
    merged.allowDataDownload = allowDataDownload;
  }
  return merged;
};

export const effectiveEphemeralVisibility = (event: EphemeralRulesetRow): VisibilityPolicy =>
  effectiveVisibility(event);
