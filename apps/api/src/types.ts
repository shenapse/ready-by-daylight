// Workers types are imported rather than ambient: their globals conflict with the Node types that the
// shared packages and tests are written against.
import type { D1Database, R2Bucket } from '@cloudflare/workers-types';
import type { Context } from 'hono';

/** Bindings from `wrangler.jsonc`, plus secrets from `.dev.vars` or `wrangler secret put`. */
export interface Env {
  DB: D1Database;
  STORAGE: R2Bucket;
  /** The static assets `Fetcher`, reduced to the one call used here. */
  ASSETS?: { fetch: (request: Request) => Promise<Response> };
  APP_ENV?: string;
  PUBLIC_BASE_URL?: string;
  SESSION_SECRET?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
  DISCORD_CLIENT_ID?: string;
  DISCORD_CLIENT_SECRET?: string;
  DISCORD_REDIRECT_URI?: string;
  /** Comma-separated Discord user IDs that become platform admins when they log in. */
  INITIAL_ADMIN_DISCORD_IDS?: string;
  DEV_AUTH_BYPASS?: string;
}

export type TurnstileVerifier = (
  token: string,
  context: { env: Env; ip: string | undefined },
) => Promise<boolean>;

/** Everything that reaches outside the Worker's bindings, so that tests can replace it. */
export interface AppDeps {
  turnstileVerifier: TurnstileVerifier;
  /** Used for Discord OAuth2. */
  fetch: (url: string, init?: RequestInit) => Promise<Response>;
  /** Current time in epoch milliseconds, the unit of every stored and returned timestamp. */
  now: () => number;
}

export interface AppEnv {
  Bindings: Env;
  Variables: { deps: AppDeps };
}

export type AppContext = Context<AppEnv>;

export type PlatformRole = 'user' | 'reviewer' | 'admin';
export type OrgRole = 'owner' | 'admin' | 'editor';
export type RequestStatus = 'pending' | 'approved' | 'rejected';
export type PublishedVia = 'web_upload' | 'hotfix' | 'api_key' | 'seed';
export type RulesetModerationStatus = 'active' | 'unlisted' | 'hidden';

// ---------------------------------------------------------------------------
// D1 rows
// ---------------------------------------------------------------------------

export interface UserRow {
  id: string;
  discord_id: string;
  discord_username: string;
  discord_display_name: string | null;
  discord_avatar: string | null;
  platform_role: PlatformRole;
  created_at: number;
  updated_at: number;
}

export interface OrgRow {
  id: string;
  slug: string;
  name: string;
  description: string;
  contact_url: string;
  avatar_url: string | null;
  owner_user_id: string;
  suspended_at: number | null;
  suspended_reason: string | null;
  suspended_by_user_id: string | null;
  created_at: number;
  updated_at: number;
}

export interface OrgRequestRow {
  id: string;
  applicant_user_id: string;
  proposed_slug: string;
  proposed_name: string;
  description: string;
  contact_url: string;
  applicant_notes: string;
  status: RequestStatus;
  reviewer_user_id: string | null;
  review_feedback: string | null;
  approved_org_id: string | null;
  created_at: number;
  updated_at: number;
  reviewed_at: number | null;
}

export interface InviteRow {
  id: string;
  org_id: string;
  token_hash: string;
  role: 'admin' | 'editor';
  created_by_user_id: string;
  expires_at: number;
  max_uses: number;
  use_count: number;
  revoked_at: number | null;
  created_at: number;
}

export interface RulesetRow {
  id: string;
  org_id: string;
  slug: string;
  name_json: string;
  description_json: string;
  latest_version_id: string | null;
  is_listed: number;
  visibility_config_json: string;
  allow_data_download: number;
  moderation_status: RulesetModerationStatus;
  moderation_reason: string | null;
  moderated_by_user_id: string | null;
  moderated_at: number | null;
  created_at: number;
  updated_at: number;
}

export interface VersionRow {
  id: string;
  ruleset_id: string;
  version_tag: string;
  version_number: number;
  content_hash: string;
  /** Plain Markdown: the whole changelog, or its default language when `changelog_json` is set. */
  changelog_md: string;
  /** Markdown per locale, or `null` when the changelog has only one text. */
  changelog_json: string | null;
  source_bundle_r2_key: string;
  compiled_ir_r2_key: string;
  hotfix_json: string | null;
  published_by_user_id: string | null;
  published_via: PublishedVia;
  hidden_at: number | null;
  hidden_reason: string | null;
  hidden_by_user_id: string | null;
  created_at: number;
}

export interface ApiKeyRow {
  id: string;
  org_id: string;
  ruleset_id: string | null;
  name: string;
  key_prefix: string;
  key_hash: string;
  created_by_user_id: string;
  expires_at: number;
  min_interval_seconds: number;
  last_used_at: number | null;
  revoked_at: number | null;
  created_at: number;
}
