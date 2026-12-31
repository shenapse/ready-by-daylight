import type { D1Database, R2Bucket, R2ObjectBody } from '@cloudflare/workers-types';
import type { LocalizedText } from '@rbd/catalog';
import {
  type BalancingFileMap,
  type CompiledRuleset,
  compileFor,
  diffCompiledRulesets,
  exportRulesetText,
  hotfixChangelog,
  diffHotfix,
  type HotfixOverlay,
  LOCALE_CODE_REGEX,
  MAX_LOCALE_CODE_LENGTH,
  normalizeFileMap,
  packBundleZip,
  projectPublicRuleset,
  type PublicationReview,
  type PublicRulesetProjection,
  reviewPublication,
  type RulesetDiff,
  SAFE_SLUG,
  unpackBundleZip,
  type ValidationDiagnostic,
  type VisibilityPolicy,
  withCurrentPerks,
  withoutDormantRulings,
} from '@rbd/core';
import { z } from 'zod';
import { decodeBase64, sha256Hex } from './crypto.js';
import { auditStatement, effectiveVisibility, isUniqueViolation, versionChangelog, versionJson } from './db.js';
import { hotfixToJson, parseHotfix } from './hotfixes.js';
import { ApiError, notFound, parseWith, readJson } from './http.js';
import type {
  AppContext,
  OrgRow,
  PublishedVia,
  RulesetRow,
  ServiceContext,
  VersionRow,
} from './types.js';
import { findOrg, membershipRole } from './middleware.js';
import { watchTargetChanged } from './watch.js';

// ---------------------------------------------------------------------------
// Uploads
// ---------------------------------------------------------------------------

/** Part of URLs and R2 keys, so no slashes or other special characters. */
export const versionTagSchema = z
  .string()
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/,
    'Use up to 64 letters, digits, ".", "_", "+" or "-", such as "v1.2.0"',
  );
const localeSchema = z
  .string()
  .max(MAX_LOCALE_CODE_LENGTH)
  .regex(LOCALE_CODE_REGEX, 'Expected a locale such as "en" or "pt-BR"');

const changelogTextSchema = z.string().max(50_000);
const MAX_CHANGELOG_LOCALES = 20;
/** Keeps the row well below D1's 2 MB limit at 3 bytes a character. */
const MAX_CHANGELOG_JSON_LENGTH = 300_000;
const MAX_COMPILED_IR_BYTES = 10 * 1024 * 1024;

/** Markdown, or Markdown per locale. Blank languages are dropped. */
export const changelogSchema = z
  .union([
    changelogTextSchema,
    z
      .record(localeSchema, changelogTextSchema)
      .refine((texts) => Object.keys(texts).length <= MAX_CHANGELOG_LOCALES, {
        message: `Use at most ${MAX_CHANGELOG_LOCALES} languages`,
      }),
  ])
  .transform((changelog): LocalizedText => {
    if (typeof changelog === 'string') return changelog;
    const written = Object.entries(changelog).filter(([, text]) => text.trim() !== '');
    return written.length > 0 ? Object.fromEntries(written) : '';
  });

/** Form fields and query parameters can only carry a single text. */
/** The token of the publication review whose newly allowed list the organizer acknowledged. */
export const acknowledgementSchema = z.string().max(64);
/**
 * From before a live hotfix stayed in force across publications. `keep` is what happens anyway. `discard`
 * is refused, see `refuseHotfixDiscard`: ignoring it would publish something else than the caller asked for.
 */
export const hotfixResolutionSchema = z.enum(['discard', 'keep']);

/** A publication never withdraws rulings, about which its caller may not even know. Hotfix requests do. */
export function refuseHotfixDiscard(resolution: z.infer<typeof hotfixResolutionSchema> | undefined): void {
  if (resolution !== 'discard') return;
  throw new ApiError(
    400,
    'hotfix_discard_unsupported',
    'Publishing no longer withdraws a hotfix. Withdraw it with POST …/hotfix, as a "change" with "withdraw" or as "hotfix": null, and publish without hotfixResolution',
  );
}

const uploadMetaSchema = z.object({
  versionTag: versionTagSchema.optional(),
  changelogMd: changelogTextSchema.optional(),
  acknowledgeNewlyAllowed: acknowledgementSchema.optional(),
  hotfixResolution: hotfixResolutionSchema.optional(),
  /** Project uploads: the revision that the files were edited from. A number, or a query parameter. */
  expectedRevision: z.coerce.number().int().positive().optional(),
});

const uploadJsonSchema = uploadMetaSchema
  .extend({
    changelogMd: changelogSchema.optional(),
    files: z.record(z.string(), z.string()).optional(),
    zipBase64: z.string().optional(),
  })
  .refine(({ files, zipBase64 }) => (files === undefined) !== (zipBase64 === undefined), {
    message: 'Provide either "files" or "zipBase64"',
  });

export interface BundleUpload {
  files: BalancingFileMap;
  versionTag?: string;
  changelogMd?: LocalizedText;
  acknowledgeNewlyAllowed?: string;
  expectedRevision?: number;
}

/**
 * Reads a bundle in any of the supported forms:
 * - JSON `{ files, versionTag?, changelogMd?, acknowledgeNewlyAllowed? }` or the same with `zipBase64`,
 *   where `changelogMd` may be a map of locale to Markdown
 * - `multipart/form-data` with a `file` field holding the zip, plus the same optional fields
 * - a raw zip body, with `versionTag`, `changelogMd` and `acknowledgeNewlyAllowed` as query parameters
 */
export async function readBundleUpload(c: AppContext): Promise<BundleUpload> {
  const { hotfixResolution, ...upload } = await readUploadedFields(c);
  refuseHotfixDiscard(hotfixResolution);
  return upload;
}

async function readUploadedFields(c: AppContext): Promise<BundleUpload & Pick<z.infer<typeof uploadMetaSchema>, 'hotfixResolution'>> {
  const contentType = c.req.header('Content-Type')?.split(';')[0]?.trim().toLowerCase();

  if (contentType === 'application/zip' || contentType === 'application/octet-stream') {
    const files = unpackBundleZip(new Uint8Array(await c.req.arrayBuffer()));
    return { files, ...parseWith(uploadMetaSchema, c.req.query()) };
  }
  if (contentType === 'multipart/form-data') {
    const { file, ...fields } = await c.req.parseBody();
    if (!(file instanceof File)) {
      throw new ApiError(400, 'invalid_request', 'Form field "file" must contain the zip');
    }
    const files = unpackBundleZip(new Uint8Array(await file.arrayBuffer()));
    return { files, ...parseWith(uploadMetaSchema, fields) };
  }

  const { files, zipBase64, ...meta } = await readJson(c, uploadJsonSchema);
  if (zipBase64 !== undefined) {
    const bytes = decodeBase64(zipBase64);
    if (!bytes) throw new ApiError(400, 'invalid_request', 'zipBase64 is not valid base64');
    return { files: unpackBundleZip(bytes), ...meta };
  }
  try {
    return { files: normalizeFileMap(files!), ...meta };
  } catch (error) {
    throw new ApiError(400, 'invalid_bundle', (error as Error).message, { reason: 'unsafe_path' });
  }
}

// ---------------------------------------------------------------------------
// Lookup and storage
// ---------------------------------------------------------------------------

export const findRuleset = (
  db: D1Database,
  orgId: string,
  slug: string,
): Promise<RulesetRow | null> =>
  db
    .prepare('SELECT * FROM rulesets WHERE org_id = ? AND slug = ?')
    .bind(orgId, slug)
    .first<RulesetRow>();

export async function listVersions(db: D1Database, rulesetId: string): Promise<VersionRow[]> {
  const { results } = await db
    .prepare('SELECT * FROM ruleset_versions WHERE ruleset_id = ? ORDER BY version_number DESC')
    .bind(rulesetId)
    .all<VersionRow>();
  return results;
}

export const latestVersion = async (
  db: D1Database,
  ruleset: RulesetRow,
): Promise<VersionRow | null> =>
  db
    .prepare('SELECT * FROM ruleset_versions WHERE id = ?')
    .bind(ruleset.latest_version_id)
    .first<VersionRow>();

/** The newest version that is not hidden, as the public list and page show it. */
export async function latestVisibleVersion(db: D1Database, ruleset: RulesetRow): Promise<VersionRow> {
  const version = await db
    .prepare(
      `SELECT * FROM ruleset_versions WHERE ruleset_id = ? AND hidden_at IS NULL
       ORDER BY version_number DESC LIMIT 1`,
    )
    .bind(ruleset.id)
    .first<VersionRow>();
  if (!version) throw notFound('Ruleset');
  return version;
}

/** The version with the given tag, or the latest one. */
export async function getVersion(
  db: D1Database,
  ruleset: RulesetRow,
  versionTag?: string,
): Promise<VersionRow> {
  const version =
    versionTag === undefined
      ? await latestVersion(db, ruleset)
      : await db
          .prepare('SELECT * FROM ruleset_versions WHERE ruleset_id = ? AND version_tag = ?')
          .bind(ruleset.id, versionTag)
          .first<VersionRow>();
  if (!version) throw notFound('Version');
  return version;
}

/**
 * A published ruleset that anyone with its link may see. Unlisted rulesets are left out of the list
 * but can still be opened by direct link.
 */
export async function findPublished(c: ServiceContext, orgSlug: string, rulesetSlug: string) {
  const org = await findOrg(c.env.DB, orgSlug);
  const ruleset = org && (await findRuleset(c.env.DB, org.id, rulesetSlug));
  if (
    !org ||
    org.suspended_at !== null ||
    !ruleset?.latest_version_id ||
    ruleset.moderation_status === 'hidden'
  ) {
    throw notFound('Ruleset');
  }
  return { org, ruleset };
}

/** The source files are for everyone when the organization shares them, and otherwise for its members. */
export async function requireSourceAccess(
  c: ServiceContext,
  { org, ruleset }: { org: OrgRow; ruleset: RulesetRow },
  userId: string | null,
): Promise<void> {
  if (effectiveVisibility(ruleset).allowDataDownload) return;
  if (userId === null || (await membershipRole(c.env.DB, org.id, userId)) === null) {
    throw new ApiError(403, 'download_disabled', 'This organization does not share raw data');
  }
}

async function readObject(storage: R2Bucket, key: string): Promise<R2ObjectBody> {
  const object = await storage.get(key);
  if (!object) throw new ApiError(500, 'storage_error', 'The stored version data is missing');
  return object;
}

export const loadCompiled = async (
  storage: R2Bucket,
  version: VersionRow,
): Promise<CompiledRuleset> =>
  withCurrentPerks(await (await readObject(storage, version.compiled_ir_r2_key)).json<CompiledRuleset>());

export const loadSourceZip = async (
  storage: R2Bucket,
  version: VersionRow,
): Promise<Uint8Array<ArrayBuffer>> =>
  new Uint8Array(await (await readObject(storage, version.source_bundle_r2_key)).arrayBuffer());

// ---------------------------------------------------------------------------
// Compile and publish
// ---------------------------------------------------------------------------

export interface PublishRequest extends BundleUpload {
  org: OrgRow;
  rulesetSlug: string;
  actorUserId: string;
  via: PublishedVia;
  /** The overlay after a hotfix publication (`via: 'hotfix'`); none when everything was withdrawn. */
  hotfix?: HotfixOverlay;
  /** For a hotfix publication in the older form: the changelog, unless players would notice nothing. */
  hotfixReason?: string;
  /**
   * The live version that the caller checked (GitHub sync: the one its review and hotfix check saw).
   * Publishing fails with `409 publish_conflict` when another version became live meanwhile. Without
   * it, the live version read here is the expectation.
   */
  expectedLiveVersionId?: string | null;
  /**
   * An extra SQL condition checked in the publication's transaction, with `?` parameters: that the
   * project is still the reviewed one, or that a GitHub sync was not cancelled meanwhile.
   */
  guard?: PublishGuard;
  /** Extra audit metadata, such as the GitHub repository and commit. */
  auditMetadata?: Record<string, unknown>;
}

export interface PublishGuard {
  sql: string;
  params: unknown[];
}

export const publishConflict = (): ApiError =>
  new ApiError(
    409,
    'publish_conflict',
    'Another version became live meanwhile; review the changes again and retry',
  );

export interface PublishResult {
  ok: true;
  version: ReturnType<typeof versionJson>;
  diagnostics: ValidationDiagnostic[];
  /** `null` for the first version of a ruleset. */
  diff: RulesetDiff | null;
  review: PublicationReview;
}

/**
 * Compares a proposed version with the live one, hotfix included. Newly allowed content must be
 * acknowledged with the review's token, which changes whenever that list does.
 */
export function requireReviewAcknowledged(
  live: CompiledRuleset | null | undefined,
  next: CompiledRuleset,
  diagnostics: readonly ValidationDiagnostic[],
  acknowledgement: string | undefined,
): PublicationReview {
  const review = reviewPublication(live, next, { diagnostics });
  const { required, token } = review.acknowledgement;
  if (required && acknowledgement !== token) {
    throw new ApiError(
      409,
      'review_acknowledgement_required',
      `${review.newlyAllowed.length} entries become allowed, the files newly allow ${review.relaxedByFiles?.length ?? 0} more under a temporary ruling, ${review.relaxedCombos.length} combination bans are lifted and ${review.relaxedLimits.length} team limits are loosened. Review them, then publish again with acknowledgeNewlyAllowed set to the review token.`,
      { review },
    );
  }
  return review;
}

/** Compiles a bundle, stores it, and makes it the ruleset's live version. */
export async function publishVersion(
  c: ServiceContext,
  request: PublishRequest,
): Promise<PublishResult> {
  const { org, rulesetSlug, actorUserId, via, files } = request;
  const { DB: db, STORAGE: storage } = c.env;
  const now = c.var.deps.now();

  if (rulesetSlug.length > 64 || !SAFE_SLUG.test(rulesetSlug)) {
    throw new ApiError(400, 'invalid_slug', 'Use lowercase words joined by "-" as the ruleset slug');
  }
  const existing = await findRuleset(db, org.id, rulesetSlug);
  const liveRow = existing && (await latestVersion(db, existing));
  const liveId = liveRow?.id ?? null;
  if (request.expectedLiveVersionId !== undefined && request.expectedLiveVersionId !== liveId) {
    throw publishConflict();
  }
  const liveHotfix = parseHotfix(liveRow?.hotfix_json);
  // Whatever is published, the rulings in force stay until someone withdraws them.
  const hotfix = via === 'hotfix' ? request.hotfix : (liveHotfix ?? undefined);
  const { ruleset: compiled, diagnostics } = compileFor(rulesetSlug, files, hotfix);
  if (!compiled) {
    throw new ApiError(400, 'invalid_ruleset', 'The ruleset has errors', {
      ok: false,
      diagnostics,
    });
  }

  const newestEntry = compiled.changelog[0];
  const versionTag = request.versionTag ?? compiled.version;
  if (versionTag === undefined) {
    throw new ApiError(400, 'version_tag_required', 'Provide versionTag or add a changelog file');
  }
  parseWith(z.object({ versionTag: versionTagSchema }), { versionTag });
  const versionExists = new ApiError(409, 'version_exists', `${versionTag} is already published`);
  if (existing && (await listVersions(db, existing.id)).some((v) => v.version_tag === versionTag)) {
    throw versionExists;
  }
  const live = liveRow && (await loadCompiled(storage, liveRow));

  const next: CompiledRuleset = { ...compiled, version: versionTag };
  const changelogMd =
    request.changelogMd ??
    (via === 'hotfix' ? generatedChangelog(live, next, request.hotfixReason) : newestEntry?.version === versionTag ? newestEntry.body : '');
  const changelogJson = JSON.stringify(changelogMd);
  if (changelogJson.length > MAX_CHANGELOG_JSON_LENGTH) {
    throw new ApiError(400, 'invalid_request', 'changelogMd: The languages are too long in total');
  }
  const review = requireReviewAcknowledged(live, next, diagnostics, request.acknowledgeNewlyAllowed);
  const compiledJson = JSON.stringify(next);
  if (new TextEncoder().encode(compiledJson).byteLength > MAX_COMPILED_IR_BYTES) {
    throw new ApiError(
      400,
      'compiled_ruleset_too_large',
      'The compiled ruleset exceeds the maximum allowed size',
    );
  }
  const source = packBundleZip(files) as Uint8Array<ArrayBuffer>;
  const sourceHash = await sha256Hex(source);
  const hotfixJson = hotfixToJson(hotfix);
  const hotfixChanges = diffHotfix(liveHotfix, hotfix);

  const rulesetId = existing?.id ?? crypto.randomUUID();
  const versionId = crypto.randomUUID();
  // The version ID keeps two simultaneous uploads of one tag from overwriting each other's files.
  const prefix = `orgs/${org.id}/rulesets/${rulesetId}/versions/${versionTag}/${versionId}`;
  const sourceKey = `${prefix}/source.zip`;
  const compiledKey = `${prefix}/compiled.json`;

  // Once a ruleset exists, its D1 settings decide what is public: re-uploading an old manifest must
  // not reveal groups again. The name and description follow the manifest when it changes them.
  const nameChanged = !live || !sameJson(live.name, next.name);
  const descriptionChanged = !live || !sameJson(live.description, next.description);
  // Checked by both the metadata and the version write: what the caller relied on may have changed
  // while the files were being compiled and uploaded.
  const guardSql = request.guard ? ` AND (${request.guard.sql})` : '';
  const guardParams = request.guard?.params ?? [];
  const rulesetStatement = existing
    ? db
        .prepare(
          `UPDATE rulesets SET name_json = COALESCE(?, name_json),
             description_json = COALESCE(?, description_json), updated_at = ?
           WHERE id = ? AND COALESCE(latest_version_id, '') = ?${guardSql}`,
        )
        .bind(
          nameChanged ? JSON.stringify(next.name) : null,
          descriptionChanged ? JSON.stringify(next.description ?? '') : null,
          now,
          rulesetId,
          liveId ?? '',
          ...guardParams,
        )
    : db
        .prepare(
          `INSERT INTO rulesets (id, org_id, slug, name_json, description_json, is_listed,
             visibility_config_json, allow_data_download, created_at, updated_at)
           SELECT ?, ?, ?, ?, ?, 1, ?, ?, ?, ? WHERE 1${guardSql}`,
        )
        .bind(
          rulesetId,
          org.id,
          rulesetSlug,
          JSON.stringify(next.name),
          JSON.stringify(next.description ?? ''),
          JSON.stringify(next.visibility),
          Number(next.visibility.allowDataDownload),
          now,
          now,
          ...guardParams,
        );

  await Promise.all([
    storage.put(sourceKey, source, { httpMetadata: { contentType: 'application/zip' } }),
    storage.put(compiledKey, compiledJson, {
      httpMetadata: { contentType: 'application/json' },
    }),
  ]);

  let version: VersionRow;
  try {
    const [, inserted] = await db.batch<VersionRow>([
      rulesetStatement,
      db
        .prepare(
          // Inserted only while the live version is still the one reviewed above, so two publications
          // racing each other cannot skip a review.
          `INSERT INTO ruleset_versions (id, ruleset_id, version_tag, version_number, content_hash,
             source_hash, changelog_json, source_bundle_r2_key, compiled_ir_r2_key, hotfix_json,
             published_by_user_id, published_via, created_at, hotfix_dormant)
           SELECT ?1, ?2, ?3,
             (SELECT COALESCE(MAX(version_number), 0) + 1 FROM ruleset_versions WHERE ruleset_id = ?2),
             ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?14
           WHERE COALESCE((SELECT latest_version_id FROM rulesets WHERE id = ?2), '') = ?13${guardSql}
           RETURNING *`,
        )
        .bind(
          versionId,
          rulesetId,
          versionTag,
          hotfixJson ? await sha256Hex(`${sourceHash}:${hotfixJson}`) : sourceHash,
          sourceHash,
          changelogJson,
          sourceKey,
          compiledKey,
          hotfixJson,
          actorUserId,
          via,
          now,
          liveId ?? '',
          Number(hotfixJson !== null && !withoutDormantRulings(compiled).hotfix),
          ...guardParams,
        ),
      db
        .prepare(
          `UPDATE rulesets SET latest_version_id = ?1
           WHERE id = ?2 AND EXISTS (SELECT 1 FROM ruleset_versions WHERE id = ?1)`,
        )
        .bind(versionId, rulesetId),
      auditStatement(
        db,
        {
          actorUserId,
          action: via === 'hotfix' ? 'ruleset.hotfix' : 'ruleset.publish',
          targetType: 'ruleset',
          targetId: rulesetId,
          metadata: { orgSlug: org.slug, rulesetSlug, versionTag, via, ...(hotfixChanges.length > 0 && { hotfixChanges }), ...request.auditMetadata },
          now,
        },
        { sql: 'SELECT 1 FROM ruleset_versions WHERE id = ?8', params: [versionId] },
      ),
      // The project's draft now builds on this version: it was published as it is, or (for a hotfix)
      // it was based on the version that this one amends.
      db
        .prepare(
          `UPDATE projects SET base_version_id = ?1
           WHERE org_id = ?2 AND slug = ?3 AND EXISTS (SELECT 1 FROM ruleset_versions WHERE id = ?1)
             AND ((?4 = 1 AND base_version_id = ?5) OR source_snapshot_id IN
               (SELECT s.id FROM project_snapshots s WHERE s.project_id = projects.id AND s.content_hash = ?6))`,
        )
        .bind(versionId, org.id, rulesetSlug, Number(via === 'hotfix'), liveId, sourceHash),
    ]);
    const row = inserted!.results[0];
    if (!row) throw publishConflict();
    version = row;
  } catch (error) {
    await storage.delete([sourceKey, compiledKey]);
    if (isUniqueViolation(error)) {
      // A first publication racing another one for the same new ruleset also ends here.
      throw (await findRuleset(db, org.id, rulesetSlug)) && !existing ? publishConflict() : versionExists;
    }
    throw error;
  }

  await watchTargetChanged(c, 'ruleset', rulesetId);
  return {
    ok: true,
    version: versionJson(version),
    diagnostics,
    diff: live && diffCompiledRulesets(live, next),
    review,
  };
}

/** What a hotfix changes for players, in the languages of the rulebook. */
function generatedChangelog(live: CompiledRuleset | null, next: CompiledRuleset, reason: string | undefined): LocalizedText {
  const [en, ja] = ['en', 'ja'].map((locale) => hotfixChangelog(live, next, locale));
  if (!en || !ja) return '';
  return reason ?? { en, ja };
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/** `v1.0.0` becomes `v1.0.0-hotfix.1`, then `v1.0.0-hotfix.2`, and so on. */
export function nextHotfixTag(latestTag: string, existingTags: readonly string[]): string {
  const base = latestTag.replace(/-hotfix\.\d+$/, '');
  const numbers = existingTags
    .filter((tag) => tag.startsWith(`${base}-hotfix.`))
    .map((tag) => Number(tag.slice(`${base}-hotfix.`.length)))
    .filter(Number.isInteger);
  return `${base}-hotfix.${Math.max(0, ...numbers) + 1}`;
}

// ---------------------------------------------------------------------------
// Public projection and exports
// ---------------------------------------------------------------------------

/** Projects a version for the public, redacting its changelog the same way as the ruleset's. */
export function projectVersion(
  compiled: CompiledRuleset,
  version: VersionRow,
  visibility: VisibilityPolicy,
): { projection: PublicRulesetProjection; changelogMd: LocalizedText } {
  const entry = { version: version.version_tag, body: versionChangelog(version), file: '' };
  const { changelog, ...projection } = projectPublicRuleset(
    { ...compiled, changelog: [entry, ...compiled.changelog] },
    visibility,
  );
  const [redacted, ...rest] = changelog;
  return { projection: { ...projection, changelog: rest }, changelogMd: redacted!.body };
}

const exportQuerySchema = z.object({
  format: z.enum(['markdown', 'text', 'json', 'zip']).default('markdown'),
  locale: localeSchema.default('en'),
});

export const readExportQuery = (c: AppContext): z.infer<typeof exportQuerySchema> =>
  parseWith(exportQuerySchema, c.req.query());

/** Whom the text of a dump is for. It is made for sharing, so hidden rules are in it only on request. */
export const readDumpAudience = (c: AppContext): 'public' | 'author' =>
  parseWith(z.enum(['public', 'author']).default('public'), c.req.query('audience'));

export async function exportResponse(
  c: AppContext,
  {
    format,
    locale,
    version,
    filename,
    visibility,
  }: z.infer<typeof exportQuerySchema> & {
    version: VersionRow;
    /** Without extension. */
    filename: string;
    /** Text formats contain only what this policy makes public. Without one, they hold everything. */
    visibility?: VisibilityPolicy;
  },
): Promise<Response> {
  const send = (body: string | Uint8Array<ArrayBuffer>, type: string, extension: string) =>
    c.body(body, 200, {
      'Content-Type': type,
      'Content-Disposition': `attachment; filename="${filename}.${extension}"`,
    });

  if (format === 'zip') {
    return send(await loadSourceZip(c.env.STORAGE, version), 'application/zip', 'zip');
  }
  const compiled = await loadCompiled(c.env.STORAGE, version);
  if (format === 'json') {
    // Players are not told about rulings that wait for a killer to return.
    return send(JSON.stringify(visibility ? withoutDormantRulings(compiled) : compiled), 'application/json; charset=utf-8', 'json');
  }
  const ruleset = visibility ? projectVersion(compiled, version, visibility).projection : compiled;
  const audience = visibility ? 'public' : 'author';
  return format === 'markdown'
    ? send(
        exportRulesetText(ruleset, { audience, format: 'discord_markdown', locale }),
        'text/markdown; charset=utf-8',
        'md',
      )
    : send(
        exportRulesetText(ruleset, { audience, format: 'plain_text', locale }),
        'text/plain; charset=utf-8',
        'txt',
      );
}
