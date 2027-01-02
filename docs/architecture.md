# Ready by Daylight — System Architecture

Ready by Daylight (`rbd`) is a UX-first, strictly data-driven competitive balancing and build-verification platform for *Dead by Daylight* (DbD), designed as a clean-sheet overhaul of *Balanced by Daylight*.

---

## 1. Architectural Pillars

1. **Responsive Desktop & Mobile UX:** Touch-friendly full-screen pickers on mobile (`<768px`) that make room for the on-screen keyboard and high-density keyboard-driven command grids on desktop (`>=768px`), with `<1ms` client-side build validation.
2. **Translator-Friendly Multi-Language Design:**
   - Game entity catalog (`@rbd/catalog`) ships localized names across official DbD locales (`en`, `ja`, `ko`, `fr`, `de`, `es`, `pt-BR`, `ru`, `pl`, `zh-Hans`, `zh-Hant`, etc.). It keeps names and icons only: what a perk, item or add-on does (effects, effect tags, descriptions) is out of scope and is not stored or read from synced asset data.
   - Player & Organizer UI ships English (`en`) and Japanese (`ja`) out of the box with flat, validated JSON locale files so community contributors can add a language in a single PR.
   - Organizer-authored notes and changelogs accept either a plain string or a localized map (`{ en: "...", ja: "..." }`) with deterministic fallback.
3. **Human-Readable, Git-Native Multi-File YAML Balancing:**
   - One file per semantic scope (`manifest.yaml`, `pool.yaml`, `general.yaml`, `groups/assignment.yaml`, `groups/<group>.yaml`, `killers/<killer>.yaml`, `changelog/<version>[.<locale>].md`).
   - Canonical human-readable slugs (`dead_hard`, `the_nurse`, `med_kit`) instead of opaque integer IDs.
   - Comment-preserving YAML CST mutations (`yaml` package) so LLM/MCP tools never strip human rationale comments.
4. **Sandbox-First Authoring, Deliberate Production Publishing:**
   - **Remote MCP (standard LLM path, `@rbd/mcp` on `@rbd/api`):** LLM agents (Claude Code, ChatGPT, Codex, Gemini, …) connect to `POST /api/mcp` on the production Worker — signing in with OAuth 2.1 or using a token — and edit one project on the server. Its owner or organizers review and publish it on the website; MCP never publishes. See [`projects.md`](./projects.md) and [`remote-mcp.md`](./remote-mcp.md).
   - **Local Tools (`@rbd/sandbox`, optional):** Organizers who keep rules in Git use the `rbd` CLI, the local stdio MCP server (`rbd mcp`, same tools as Remote MCP), and the review-only local studio (`rbd serve`), which serves HTTP MCP for editing next to live file watching, rule-provenance inspection, visual diffs and build testing. The Docker image was retired; the local tools run on Node.js 22+.
   - **Production Platform (`@rbd/api` + `@rbd/web`):** Organizers authenticate via Discord OAuth2, register organizations (subject to Admin/Reviewer approval), invite collaborators, keep each ruleset's files in a project (web editor, web upload, Remote MCP, or a GitHub repository through the read-only GitHub App); anyone eligible can keep personal projects and publish temporary events from them. They preview structural diffs, manage update history, control public visibility projections, and apply emergency quick hotfixes.
5. **Open Public Reads, Protected Writes & Server-Enforced Visibility:**
   - Crawler exclusion (`robots.txt`, `X-Robots-Tag: noindex, nofollow, noai`) everywhere except the documentation site at `/docs/`.
   - Public reads (rulesets, versions, exports, temporary events, preview links, Build Galleries) need no login or human check. Against scraping and floods they rely on Cloudflare's edge (WAF rate limiting rules, Bot Fight Mode), configured on the zone, and on caching; they do not write to D1.
   - Cloudflare Turnstile protects anonymous writes: `POST /api/public/reports` needs a short-lived signed `HttpOnly` human-session cookie (or a login) and is limited to 5 reports per hour per IP address.
   - `Cache-Control` of `/api/*` is `no-store` unless a route sets its own:

     | Response | `Cache-Control` |
     | :--- | :--- |
     | Ruleset list, latest version of a ruleset, temporary event | `public, max-age=30, s-maxage=60` |
     | One version by its tag; exports anyone may download | `public, max-age=300, s-maxage=3600` |
     | Raw exports (`json`, `zip`) that only members or the owner may download | `private, no-store` |
     | Preview links (`/api/shared/:token`), Build Galleries (`/api/public/galleries/:galleryId`), errors, everything else | `no-store` |

     A cached copy can outlive a change by these times: hiding a version, a stricter visibility setting, a hotfix or the end of an event reaches a cached version or export after up to an hour at the edge, plus five minutes in browsers. Purge the cache when something must disappear at once.
   - A Build Gallery is never cached, so a withdrawal, a deleted build or a moderator's decision counts at once. Its answer is the same for everybody. Whether a signed-in visitor manages it is a separate request with the session, `/api/watch/galleries/:galleryId`, which an embed never makes. The rules that explain its violations may come from a cache: the page uses them only if they are the version that the gallery was checked against, and otherwise shows the server's result as it is.
   - Pages refuse to be framed (`frame-ancestors 'none'` in `apps/web/public/_headers`), with one exception: `/embed/gallery/*` has its own policy that allows every website. An embed sends no cookies, never offers a login, and opens every link in a new tab. `?lang=` chooses the language of its texts and game names, else the browser does; it neither reads nor changes the language that a visitor chose on the site.
   - Server-side **Visibility Projection**: If an organization hides internal group structure (exposing only per-killer effective rules) and disables raw downloads, hidden group metadata is stripped server-side at publish/projection time and never sent over the wire.
6. **Stateless Player Builds & Lossless PNG Build Sheets (`@rbd/sheet`):**
   - Players require zero login. Supports a **Killer** build and a **Survivor** build (1 to 4 Survivors, optionally against a Killer), either **Unrestricted** or pinned to an exact `org/ruleset@version`.
   - The rules page and the Build Crafter share one selected ruleset, kept in the browser. One that the person chooses stays until they choose another, across pages, reloads and visits. One that a link, a watchlist or an imported sheet opens stays in that tab only and leaves the choice alone. A failed request never discards it; if the ruleset is gone, the page says so. Repairing a watched build and preview links never change it.
   - One Survivor is checked in one of two ways, which stay separate modes in stored data and APIs. `solo_survivor` is one player of a team: the unseen teammates, up to `max_survivors`, may still meet team requirements. A `survivor_squad` of one has to meet them alone. In the Build Crafter, choosing 1 Survivor always makes a `solo_survivor`, and 2 to 4 a `survivor_squad`. A team of one can still be opened from a Build Sheet or a draft; it is never converted by itself, but the page says how it is checked and offers a one-way "Check as my build only". A watched build keeps its mode, so a sheet of another mode is refused. Only the build tester for ruleset authors offers both checks ("My build only" and "Whole team of 1"), while they give different results. The sheet names which one it is.
   - Build Sheet PNGs are rendered client-side via HTML5 Canvas 2D and embed compressed build + version metadata inside a standard **PNG `iTXt` chunk (`rbd:build.v1`)**, allowing drag-and-drop re-import directly from the image file.
   - When the Killer's synced portrait (`game-icons/killers/portrait/<slug>.webp`) loads, Killer and single-Survivor sheets show the played or faced Killer's upper body in a column left of the row, and sheets of 2 to 4 Survivors show the faced Killer's whole body beside the rows. The sheet grows wider by that column so the rows keep their size.

---

## 2. Monorepo Structure (`pnpm` Workspaces)

```text
ready-by-daylight/
├── docs/
│   ├── architecture.md          # System architecture & deployment specification
│   ├── balancing-schema.md      # Multi-file YAML balancing format & resolution semantics
│   ├── organizer-eligibility.md # Discord-based organizer eligibility policy
│   ├── projects.md              # Projects: versions, previews, publishing, temporary events, limits
│   ├── remote-mcp.md            # Remote MCP: OAuth, project tokens, protocol
│   ├── github-app-sync.md       # GitHub-managed projects through the read-only GitHub App
│   └── i18n-guide.md            # Guide for translators adding or updating UI/catalog locales
├── packages/
│   ├── catalog/                 # @rbd/catalog — DbD game entities, chapters, multi-lang names, SVG icons, sync script
│   ├── core/                    # @rbd/core — YAML CST parser, Zod validation, compiler, provenance, validator, diff, BBD importer, exporters
│   ├── mcp/                     # @rbd/mcp — MCP tools, queries, mutations and JSON-RPC handler (no I/O), shared by Remote MCP and `rbd mcp`
│   └── sheet/                   # @rbd/sheet — PNG iTXt metadata codec + Canvas 2D Build Sheet infographic renderer
├── apps/
│   ├── api/                     # @rbd/api — Cloudflare Workers Hono API (D1, R2, Turnstile, Discord OAuth2, Rate Limit, Remote MCP)
│   ├── web/                     # @rbd/web — React 19 + Vite + TanStack Router + Tailwind CSS v4 frontend
│   ├── docs/                    # @rbd/docs — Astro Starlight documentation site, `llms.txt` and JSON Schemas, served at `/docs/`
│   ├── cli/                     # @ready-by-daylight/cli — npm package of the `rbd` command and the Studio, without game images
│   └── sandbox/                 # @rbd/sandbox — CLI (`rbd`), local stdio MCP server, local studio server, chokidar watcher, WebSocket preview
└── examples/
    └── sample-league/           # Reference multi-file YAML balancing ruleset
```

---

## 3. Cloudflare Production Infrastructure

| Concern | Cloudflare Primitive | Details |
| :--- | :--- | :--- |
| **Compute & Static Hosting** | **Cloudflare Workers (Static Assets)** | Single Worker deployment serving Vite SPA assets and `/api/*` Hono routes. |
| **Relational Metadata** | **Cloudflare D1 (SQLite)** | Users, platform roles (`user`, `reviewer`, `admin`), org registration requests & review feedback, organizations, memberships, invite links, rulesets, version records, hotfix overlays, audit logs, GitHub links and sync history (no GitHub tokens), and retired API keys kept as history. |
| **Object & Asset Storage** | **Cloudflare R2** | Private YAML `.zip` source bundles, immutable pre-compiled JSON projections per version, and synced WebP game iconography (`icons/...`). |
| **Human Gate** | **Cloudflare Turnstile** | `POST /api/public/human-verify` validates Turnstile token and issues a signed `HttpOnly` cookie (`rbd_human`, 4h TTL), required for anonymous writes (`POST /api/public/reports`) only. The report dialog shows the check. Automatic Turnstile test keys in local dev. |
| **Abuse & API Throttling** | **Cloudflare WAF / Bot Fight Mode + D1 counters** | Edge protection for public reads; per-IP limits in D1 on the human check, reports, event creation, OAuth and `/api/mcp`; one manual GitHub sync per link per minute; per-account limits on project writes, reviews, publications, hotfixes, MCP and GitHub syncs. |
| **Projects & Remote MCP** | **Workers + D1 + R2** | A project's files are immutable zip snapshots in R2, with optimistic concurrency (`revision`, `management_epoch`) in D1. `POST /api/mcp` (MCP Streamable HTTP, stateless JSON) edits one project. OAuth 2.1 authorization server for MCP clients (`/.well-known/*`, `/api/oauth/*`: metadata documents or dynamic registration, PKCE, consent, rotating refresh tokens) and bearer tokens, all hashed in D1. Unneeded zips are listed by D1 triggers and deleted by the hourly cron, which also deletes inactive personal projects. See [`projects.md`](./projects.md) and [`remote-mcp.md`](./remote-mcp.md). |
| **Background Sync** | **Cloudflare Queues + Cron Trigger** | Signed GitHub webhooks enqueue sync runs (`rbd-github-sync`, dead-letter `rbd-github-sync-dlq`); the hourly cron recovers missed webhooks and stuck runs. See [`github-app-sync.md`](./github-app-sync.md). |

---

## 4. Database Schema (Cloudflare D1)

The initial D1 schema in `apps/api/migrations/0001_initial.sql` includes projects, GitHub sync, Remote MCP, OAuth and R2 cleanup. `0002_build_watch.sql` adds Build Watch and `0003_build_gallery.sql` Build Gallery; see [`build-watch.md`](./build-watch.md). `0004_github_creation_grants.sql` lets a GitHub grant exist before its project. `0006_hotfix_rulings.sql` marks versions whose temporary rulings are all dormant, indexes the audit log by target and records what a waiting GitHub approval is about (`review_fingerprint`).

- **`users`**: `id`, `discord_id` (unique), `discord_username`, `discord_display_name`, `discord_avatar`, `platform_role` (`'user' | 'reviewer' | 'admin'`), `suspended_at`, `suspended_reason`, `suspended_by_user_id`, Discord verification facts (`discord_account_created_at`, `discord_email_verified`, `discord_mfa_enabled`, `discord_bot_or_system`, `discord_verified_at`), `created_at`, `updated_at`. E-mail addresses and OAuth tokens are never stored.
- **`discord_guild_verifications`**: `id`, `user_id`, `discord_id`, `guild_id`, `guild_name`, `permission_basis` (`'owner' | 'administrator' | 'manage_guild'`), `verified_at` — one row per check of one chosen server; full guild lists are never stored.
- **`org_registration_requests`**: `id`, `applicant_user_id`, `proposed_slug`, `proposed_name`, `description`, `contact_url`, `applicant_notes`, `activity_evidence`, `representative_method` (`'discord_guild' | 'manual'`), `representative_guild_id`, `representative_guild_name`, `representative_basis`, `representative_verified_at`, `representative_manual_evidence`, `applicant_eligibility_json`, `status` (`'pending' | 'approved' | 'rejected'`), `reviewer_user_id`, `review_feedback`, `approved_org_id`, `created_at`, `updated_at`, `reviewed_at`.
- **`organizations`**: `id`, `slug` (unique), `name`, `description`, `contact_url`, `avatar_url`, `owner_user_id`, `representative_*` (the current owner's representative verification, re-checked every six months and cleared by ownership transfers; the reviewer-approved Discord server, which survives transfers; a pending re-check — manual evidence or a non-approved server — with its submitting owner; reviewer feedback), `suspended_at`, `suspended_reason`, `suspended_by_user_id`, `created_at`, `updated_at`.
- **`org_members`**: `(org_id, user_id)` PK, `role` (`'owner' | 'admin' | 'editor'`), `joined_at`.
- **`project_members`**, **`project_invites`**: the editors invited to one project and the invites (`token_hash`, `expires_at`, `max_uses`, `use_count`, `revoked_at`). The owner and an organization's members have no row here.
- **`org_invites`**: `id`, `org_id`, `token_hash` (unique), `role` (`'admin' | 'editor'`), `created_by_user_id`, `expires_at`, `max_uses`, `use_count`, `revoked_at`, `created_at`.
- **`rulesets`**: `id`, `org_id`, `slug` (unique per org), `name_json`, `description_json`, `latest_version_id`, `is_listed` (boolean), `visibility_config_json`, `allow_data_download` (boolean), `lifecycle_mode` (`'permanent' | 'event'`), `ends_at`, `archived_at`, `moderation_status` (`'active' | 'unlisted' | 'hidden'`), `moderation_reason`, `moderated_by_user_id`, `moderated_at`, `created_at`, `updated_at`.
- **`ruleset_versions`**: `id`, `ruleset_id`, `version_tag` (unique per ruleset, e.g. `v1.2.0`), `version_number` (monotonic integer), `content_hash`, `changelog_json` (JSON-encoded `LocalizedText`: plain Markdown string or `{ locale: Markdown }` map), `source_bundle_r2_key`, `compiled_ir_r2_key`, `hotfix_json` (nullable metadata if created via emergency hotfix), `published_by_user_id`, `published_via` (`'web_upload' | 'hotfix' | 'github' | 'seed'`), `hidden_at`, `hidden_reason`, `hidden_by_user_id`, `created_at`.
- **`github_installations`**: `installation_id` PK, `account_login`, `account_id`, `account_type`, `suspended_at`, `deleted_at`, `created_at`, `updated_at`.
- **`projects`**: `id`, `owner_user_id` XOR `org_id`, `slug` (unique per owner; for an organization, the ruleset's slug), `name`, `management` (`'rbd' | 'github'`), `management_epoch`, `revision`, `source_snapshot_id`, `good_snapshot_id`, `previous_good_snapshot_id`, `baseline_snapshot_id`, `base_version_id` (live version the files started from), `last_used_at`, `created_by_user_id`, `created_at`, `updated_at`.
- **`project_snapshots`**: `id`, `project_id`, `revision`, `content_hash`, `source_r2_key`, `valid`, `error_count`, `warning_count`, `file_count`, `diagnostics_json`, `via`, `label`, `created_by_user_id`, `created_at`. Kept are the snapshots that the project points to and its [history](projects.md#history). `revision` is unique within a project, except for baselines taken from a publication.
- **`project_share_links`**: `project_id` PK (one per project), `token_hash`, `created_by_user_id`, `created_at`, `expires_at` (7 days). Deleted when the project's source changes or its issuer is removed from the organization.
- **`github_access_grants`**: `id`, `user_id`, `project_id` (NULL for creating projects), `org_id` (whose new projects; NULL for personal ones and with `project_id`), `github_user_id`, `github_login`, `repositories_json` (installation/repository IDs the user proved access to), `created_at`, `expires_at` (30 minutes). The user's GitHub token is never stored.
- **`github_link_candidates`**: a repository version that was read, checked and shown before a person confirms the switch to it (repository, branch, directory, commit, stored zip, and the project revision and epoch it was compared with), for 30 minutes.
- **`github_project_links`**: `id`, `project_id` (one active link per project), `installation_id`, `repository_id`, `repository_full_name`, `branch`, `directory`, `sync_mode` (`'push' | 'manual'`), `publish_mode` (`'manual' | 'push' | 'release'`), `enabled`, `paused_reason`, `paused_at`, `responsible_user_id`, `linked_github_login`, `last_synced_sha`, `last_synced_tree_sha`, `last_synced_at`, `source_error_code` (the newest repository state is unusable), `publish_pending` (a manual sync drafted a push that automatic publication still has to handle), `last_version_id`, `last_release_tag`, `last_release_published_at`, `last_checked_at`, `last_error_code`, `last_error_message`, `lock_run_id`, `lock_expires_at`, `created_by_user_id`, `created_at`, `updated_at`, `deleted_at` (soft delete keeps history).
- **`github_sync_runs`**: `id`, `link_id`, `purpose` (`'draft' | 'release'`), `source` (`'push' | 'release' | 'manual' | 'recovery'`), `delivery_id` (unique per link), `event_sha`, `commit_sha` (pinned), `tree_sha`, `release_tag`, `release_published_at`, `status` (`'queued' | 'running' | 'drafted' | 'published' | 'unchanged' | 'awaiting_approval' | 'superseded' | 'failed' | 'rejected' | 'cancelled'`), `attempts`, `started_at`, `error_code`, `error_message`, `diagnostics_json`, `version_tag`, `version_id`, `base_version_id`, `approval_reasons_json`, `review_json`, `diff_json`, `review_fingerprint` (what an approval is about, see [github-app-sync.md](github-app-sync.md)), `staging_r2_key`, `commit_message`, `requested_by_user_id`, `decided_by_user_id`, `decided_at`, `superseded_by_run_id`, `created_at`, `updated_at`, `finished_at`.
- **`github_webhook_deliveries`**: `delivery_id` PK, `event`, `received_at` (purged after 7 days).
- **`ephemeral_rulesets`**: `id`, `owner_user_id`, `name_json`, `description_json`, `project_id` (nullable), `project_revision`, `revision`, `content_hash`, `source_hash`, `hotfix_json`, `hotfix_at`, `last_formal_update_at`, `source_bundle_r2_key`, `compiled_ir_r2_key`, `visibility_config_json`, `allow_data_download`, `ends_at`, `purge_at`, `archived_at`, `moderation_status` (`'active' | 'hidden'`), `moderation_reason`, `moderated_by_user_id`, `moderated_at`, `created_at`, `updated_at`.
- **`mcp_tokens`**: `id`, `project_id`, `user_id`, `name`, `access` (`'read' | 'edit'`), `token_prefix`, `token_hash` (SHA-256, unique; `NULL` for OAuth grants), `client_id` (the OAuth client of a grant), `expires_at` (at most 90 days), `last_used_at`, `revoked_at`, `revoked_by_user_id`, `created_at`.
- **`oauth_clients`**, **`oauth_authorization_codes`**, **`mcp_oauth_tokens`**: Remote MCP OAuth — public clients (`cimd` metadata document or `dcr` registration), single-use PKCE codes, and hashed access (1 hour) and single-use refresh tokens of a grant.
- **`r2_pending_deletions`**: R2 keys to delete (`reason`, `not_before`, `attempts`, `last_error`), filled by triggers on `project_snapshots` and `github_sync_runs`, by snapshot writes and by the deletion of temporary events, drained by the hourly cron. A new revision of a temporary event deletes the objects of the one before at once: whoever reads them goes through `readCurrent` (`stored-reads.ts`), which finds the event again when it has a newer revision, and a write that builds on them answers `409 event_conflict`.
- **`watchlists`**: `id`, `owner_user_id` XOR `org_id`, `name`, the target (`target_type`, `ruleset_id` or `ephemeral_ruleset_id`, `target_name_json`), `notify_mode` (`'regression' | 'all_changes' | 'ruleset_updates'`), `notify_on_team_fix`, `status`, `status_reason`, `last_evaluated_version_key`, `last_evaluated_at`, `last_evaluation_id`, `created_by_user_id`, `created_at`, `updated_at`.
- **`watchlist_builds`**, **`watchlist_build_history`**: the builds with their `revision`, external ID and last check, and who changed what.
- **`watchlist_members`**, **`watchlist_invites`**, **`watchlist_tokens`**, **`watchlist_webhooks`**: the invited editors (of a personal watchlist, or people outside the organization that owns it; its members come from `org_members`), invite links and Sync API tokens (hashed), and notification webhooks (URLs and secrets encrypted).
- **`watchlist_deliveries`**: the last 50 webhook deliveries of a watchlist, with `event_type` (`'build_regression' | 'build_resolved' | 'ruleset_updated' | 'team_fix' | 'gallery_sheets_removed' | 'test'`), `version_key`, `status`, `http_status`, `error_message`, `created_at`.
- **`watch_galleries`**: `watchlist_id` PK (one per watchlist), `public_id` (unique, 128 random bits, the only protection of the address), `is_published`, `settings_json` (publisher profile and display settings; may hold earlier fields that are no longer shown, see [`build-watch.md`](./build-watch.md)), `revision` (optimistic locking of publications and withdrawals), `write_id`, `ended_sheets` (sheets that left since the last publication because their builds were deleted), `moderation_status` (`'active' | 'hidden'`), `moderation_reason`, `moderated_by_user_id`, `moderated_at`, `published_at`, `updated_at`. Deleted with the watchlist, which ends its address for good.
- **`watch_gallery_sheets`**: `(watchlist_id, build_id)` PK, `public_id` (unique), `position`, the published copy (`title`, `description`, `build_json`, `source_revision`), `snapshot_id`, its own last check (`last_status`, `last_violation_count`, `last_violations_json`, `last_violations_hash`, `last_checked_version_key`, `last_checked_at`), `published_at`, `updated_at`. Deleted with the build.
- **`abuse_reports`**: `id`, `target_type` (`'ephemeral_ruleset' | 'ruleset' | 'organization' | 'build_gallery'`), `target_id` (a gallery's public ID), `target_label`, `reporter_user_id`, `reporter_ip_hash`, `reason_category` (`'spam' | 'impersonation' | 'inappropriate' | 'other'`), `details`, `status` (`'open' | 'resolved' | 'dismissed'`), `resolver_user_id`, `resolution_note`, `created_at`, `resolved_at`.
- **`rate_limits`**: `bucket_key`, `window_start`, `request_count`.
- **`audit_logs`**: `id`, `actor_user_id`, `action`, `target_type`, `target_id`, `metadata_json`, `created_at`.

---

## 5. Security & Visibility Enforcement

### 5.1 Public Visibility Projection
An organization controls `VisibilityPolicy` on each ruleset:
- `showGeneralRules: boolean`
- `showGroups: boolean` (group definitions, their rules, and which killers belong to them)
- `showKillerOverrides: boolean` (whether to distinguish killer overrides from inherited group rules)
- `showNotesInCrafter: boolean` (whether the Build Crafter shows the organizer notes that apply to the chosen killer; default on. The rules page shows them either way)
- `allowTextExport: boolean` (whether the public page and the public export API offer Markdown and plain text; default on)
- `allowDataDownload: boolean` (whether end users / other orgs can download structured YAML `.zip` / full IR JSON)

The UI shows the last two as one export policy: view only (neither), text (`allowTextExport`) or source data (both). Source data without text is contradictory. `manifest.yaml` rejects it, and so do settings changes and event creation (`400 export_policy_conflict`) when a request allows source data while text stays off, which also stops clients that do not know `allowTextExport` from widening access. Withdrawing the text withdraws the source data too, and a stored contradiction is read as view only. `allowTextExport` lives in `visibility_config_json`; policies and compiled rulesets stored without it count as `true` and show no difference. View only closes every public export to everyone, members of the organization and the creator of an event included: `markdown` and `text` answer `403 text_export_disabled`, `json` and `zip` answer `403 download_disabled`. The projection stays readable. Under the text level, the public `json` and `zip` exports still work for members and for the event's creator, uncached. The management side is not limited by the policy: members export every format through `GET /api/orgs/:org/rulesets/:ruleset/dump`, and the creator of an event through `GET /api/events/:id/dump` (Organizers, or the event's card in its project). Members can also still start a project from their organization's ruleset. Public exports are cached for up to five minutes, so a stricter policy can take that long to reach everyone. A Worker rolled back to a version without the flag offers the text again.

**Saving settings:** members, event creators and platform admins get a `settingsVersion` with every ruleset and event: a hash of the settings themselves, plus a second one of the name and description. `PATCH …/settings` must quote it as `expectedSettingsVersion`. When the settings are others by now, the answer is `409 settings_changed` and nothing is written; the page reads them again, keeps the input, names what changed, and leaves saving to the person. A request without a version gets `428 settings_version_required`. Requests that only withdraw something (unlist, archive, hide a layer, withdraw an export) need no version and apply to whatever the settings are by then, because they cannot bring back what somebody else withdrew. Every save writes only while the columns it was computed from are unchanged, in the same transaction as its audit entry (`writeIfUnchanged` in `settings.ts`). Publications and temporary rulings leave the settings version alone; only a change of the name or description also conflicts with a publication that changes those. The GitHub link of a project works the same way for its modes and for resuming; pausing needs no version. The versions are derived, so there is no column for them and no migration.

When `showGroups` is `false`, `@rbd/core`'s `projectPublicRuleset(compiled, visibility)` produces a **Pre-Resolved Public Projection** containing only each killer's flattened effective allow/ban rules (plus general team rules if `showGeneralRules` is `true`), stripping all group names, group lists, and rule provenance pointers before the response leaves the Worker.

### 5.2 Publication Review
Every path that makes a version live (project publication, web upload, GitHub sync, hotfixes, temporary event creation and update) compiles the bundle and runs `reviewPublication(live, next)` from `@rbd/core` against the live version **including its hotfix** (for temporary events, the event's current revision; for a first publication, nothing, so only what exceptions and pool inclusions allow is listed). `POST …/preview` returns the same review. The review lists relaxed restrictions apart from individual unlocks: combination bans no longer in force for some matchups (individual, team and killer combinations apart, and only when no identical ban remains) and team limits that become looser. When content becomes newly allowed or a restriction is relaxed, the request must carry `acknowledgeNewlyAllowed` with the review's token (one acknowledgement for both lists); otherwise the server answers `409 review_acknowledgement_required` with the review and publishes nothing. The token is derived from both lists, so it no longer matches once either changes. The web UI shows the review with a single checkbox. GitHub sync never acknowledges by itself: such a change waits as `awaiting_approval` until an owner or manager approves it with the token. Every publication is also conditional on the live version it was reviewed against (`409 publish_conflict` otherwise), so two publications racing each other cannot skip a review. A project publication also names the exact snapshot that was reviewed. A live hotfix stays in force on the new version, for rulesets and temporary events alike, until somebody withdraws it ([projects.md](projects.md#temporary-rulings-hotfix)). The review compares both versions with it and lists its rulings for information. Each newly allowed entry names its `origin`, the files or a ruling. What the files newly allow while a ruling decides is listed apart (`relaxedByFiles`), and the same acknowledgement covers it.

### 5.3 GitHub App Read-Only Sync
Machine API keys, their management UI, `POST /api/v1/orgs/:org/rulesets/:ruleset/publish` and `rbd publish` were removed. Instead a project can be managed by one folder of one repository through a GitHub App with read-only `contents` and `metadata` permissions:
- **Binding:** the project's owner, or an owner or manager of its organization, authorizes with GitHub (user-to-server OAuth, signed state cookie bound to the session and project). The server lists the installations and repositories that user can reach through the App, stores only their IDs as a 30-minute grant, and revokes the user token. A link can only target a repository in the caller's fresh grant, and only after its files were checked, shown and confirmed.
- **Trigger:** `POST /api/github/webhook` verifies `X-Hub-Signature-256` before parsing, de-duplicates `X-GitHub-Delivery`, and enqueues a run per matching link (branch push; `release.published` without drafts/pre-releases, for organizations that publish releases).
- **Fetching:** the queue consumer mints a one-hour installation token restricted to that repository and to read access, pins the commit (branch head, or the release tag), walks to the folder's tree and downloads only balancing files by blob SHA within the bundle limits (150 files, 512 KiB each, 2 MiB in total for personal projects and 8 MiB for organizations; no symlinks, hidden paths or submodules).
- **Syncing** updates the project only; by default a person publishes it. A sync that a person asks for never publishes.
- **Changing the source** (to GitHub, to another repository, branch or folder, or back) happens in one transaction whose every side effect depends on that very operation, so a request that lost a race changes nothing. It revokes the preview link and all MCP access. Automatic publication continues only after its own explicit decision.
- **Automatic publishing** (organizations, opt-in): the same `compileFor` → `reviewPublication` → `publishVersion` code as a Web upload, `published_via = 'github'`. Relaxations wait for a person, and a live hotfix stays in force on the new version; failures are recorded with their reason; bursts, redeliveries and out-of-order webhooks collapse into the branch head; the hourly cron catches up. See [`github-app-sync.md`](./github-app-sync.md).

---

### 5.4 Remote MCP Tokens
MCP tokens and OAuth grants are the only machine credentials, and they cannot publish. An OAuth grant comes from the person's explicit consent on the site, for one client, and behaves like a token (below); its access tokens last an hour and are accepted only at `/api/mcp`. Each names one project and `read` or `edit` access, expires within 90 days, and is stored only as a SHA-256 hash. `POST /api/mcp` re-checks on every request that the token is unrevoked and unexpired and that its owner is not suspended and can still open the project. A personal project needs its owner's full eligibility even for reading; in an organization, edits need an active organization and the member's role requirements. Moving a project to or from GitHub, or to another GitHub source, revokes all of its tokens and grants, and removing a member revokes theirs. MCP is read-only while GitHub manages a project. A token reaches only its project through the shared MCP tools: no route for sessions, publishing, hotfixes, settings, invites, preview links or GitHub accepts it. Publishing is a person's action on the project page, with the review of §5.2.

### 5.5 Discord Organizer Eligibility
Protected writes (personal projects and their MCP access, temporary events, organization applications, invites and their acceptance, publishing, GitHub links and approvals — and every GitHub sync, re-checked against the link's responsible person — hotfixes, role promotion, ownership transfer) are checked server-side against Discord facts: account age from the Snowflake ID (personal projects and temporary events 180 days, organization applicants/owners 360, managers 90, collaborators 7), verified e-mail, MFA (owners, managers, collaborators who publish, and GitHub on personal projects), no bot/system account, no local suspension, and a Discord re-confirmation every six calendar months. Organizations need a verified representative (Discord server owner/Administrator/Manage Server, or manually reviewed evidence), re-checked every six months: only a fresh check of the reviewer-approved server by the current owner renews automatically, anything else needs a reviewer, and an ownership transfer requires the new owner to verify again. Login, reading and remediation (delete, archive, unlist, revoke, remove, demote) always stay available. See [`organizer-eligibility.md`](./organizer-eligibility.md).

### 5.6 Suspension and Account Deletion

- A suspended reviewer or admin keeps their role but loses every `/api/admin` route (`403 account_suspended`), so they cannot lift their own suspension. Suspended admins do not count as the last remaining admin.
- `DELETE /api/auth/me` (`{ "username": "..." }` as confirmation) deletes the caller's account in one transaction: profile, server checks, personal projects, temporary events, tokens, grants, invites and memberships. Files are listed in `r2_pending_deletions`. Content of organizations stays without the person's name, their GitHub links there pause (`responsible_removed`), and usernames are removed from the metadata of `audit_logs`.
- It is refused for organization owners (`owns_organization`), the last active admin (`last_admin`) and suspended accounts (`account_suspended`), which could otherwise return unsuspended.

### 5.7 Request Size

Bodies are limited to 64 KiB under `/api/auth`, `/api/oauth` and `/api/public`, which anyone can call, and to 12 MiB elsewhere.

## 6. MCP Surface (`@rbd/mcp`), Remote MCP and Local Tools (`@rbd/sandbox`)

The MCP tools, their queries and mutations, and the JSON-RPC handler live in `@rbd/mcp`, which does no I/O: each host supplies a workspace (`refresh()` and `applyMutation()`) and a server profile (what edits save to, what `diff_workspace` compares against, and whether `mutate_*` tools are offered).

- **Remote MCP (standard):** `POST /api/mcp` on the production Worker, backed by a project in D1 + R2, authenticated by OAuth or tokens bound to that project. See [`remote-mcp.md`](./remote-mcp.md).
- **Local stdio MCP:** `rbd mcp <dir>`, backed by a folder on the organizer's machine.
- **Local studio:** `rbd serve <dir>` (or `pnpm dev:sandbox`) serves an HTTP `/mcp` for editing a folder and the studio below for reviewing it:

```bash
pnpm rbd serve ./my-balancing
# Serves http://127.0.0.1:4321 against ./my-balancing
```

`rbd serve` binds to loopback by default; LAN access is opt-in via `--host` and `RBD_ALLOWED_HOSTS`.

The npm package `@ready-by-daylight/cli` bundles these local tools with a web build that contains no game images ([development.md](./development.md#the-npm-package)). `rbd serve` reads icons from one folder: `--assets-dir`, `RBD_ASSETS_DIR`, or what `rbd assets import` copied from local icon packs ([icon-packs.md](./icon-packs.md)). It answers `/game-icons/*` only for paths in the icon manifest whose file is a WebP image and not a link; everything else is a 404, which the web app replaces with an SVG emblem. MCP has no tools for icons.

Locally, edits come from MCP (or an editor or Git) and people review them in the studio. `/api/sandbox/*` has no endpoint that writes workspace files; `POST /api/sandbox/snapshot` only moves the in-memory diff baseline.

### Capabilities:
1. **Live Watcher & WebSocket Push:** Watches the workspace's `**/*.yaml` and `**/*.md`, recompiles on every save in `<20ms`, and broadcasts diagnostics + compiled IR to connected browser tabs.
2. **Sandbox Browser Studio (`http://localhost:4321`):**
   - **Review:** The same views as the preview of a project (`LoadedPreview` with `local`), read-only: overview, rules by killer and group, lookup, pool, errors and warnings, changes since the in-memory baseline, build check, comparison and player preview. While the files have errors, it shows the last valid version, says so in every place and lists the errors. `/api/sandbox/state` returns everything it needs.
   - **Files:** The content of each file with its findings. A finding in the review leads to its line.
   - **Where rules come from:** For a killer, trace which YAML file (`pool.yaml`, `general.yaml`, `groups/<group>.yaml`, or `killers/<killer>.yaml`) decided it, with every applicable restriction listed.
   - **Embedded Build Crafter Preview:** Full player build crafter & PNG Build Sheet generator running live against the workspace.
   - **Exports:** Localized Discord Markdown rulebook, limited to what `visibility` makes public. The `.zip` source bundle for Production comes from `rbd export`.
3. **MCP Tools (Remote `POST /api/mcp`, local `rbd mcp` on `stdio`, and `POST /mcp` of `rbd serve`):**
   - `catalog_search`: Fuzzy search killers, perks, items, addons, offerings, maps, and chapters across any supported language, by name, nickname, former name, abbreviation or reading, and by realm, power or owner. It searches the catalog version the workspace is locked to.
   - `workspace_validate`: Validate the workspace (folder or project) and return structured errors/warnings.
   - `explain_killer_rules`: Return effective rules and provenance for a specific killer, including every applicable restriction and the exceptions that lift them.
   - `check_build`: Validate a killer, survivor or survivor squad loadout against the workspace.
   - `mutate_*`: Comment-preserving YAML CST mutations: `pool` (cutoffs, exclusions, `include_*`, the whitelist or blacklist of maps; whole lists), `pool_entries` (single entries of those lists), `catalog_version`, `manifest` (name and description only), `changelog` (one language of an entry), `group` (create a group or change its name, color, notes and exclusive groups), `group_delete` (lists what would go until it is confirmed), `killer_groups` (join and leave groups), `entity_rule` (ban / withdraw a ban), `rarity_ban` (whole rarities of add-ons), `rule_list` (replace a blacklist or whitelist), `rule_exception` (record or withdraw an exception on the restriction it changes), `combo_rule` (including combination exceptions), `team_constraints`, `killer_settings`, `general_notes`, `reasons` (the YAML comment beside an entry, an exception or a team limit), `repair_file` (the whole text of a file with syntax or schema errors, never the manifest), and `batch` (up to 50 of the others, saved together or not at all).
   - `diff_workspace` & `export_rulebook`: Generate human-readable diffs (with the publication review, newly allowed first) and Discord Markdown dumps.
   - **Security boundaries:** Publishing is deliberately omitted from the MCP surface so untrusted workspace content cannot steer an LLM agent into publishing to production. Tool instructions warn agents that organizer-authored text and YAML comments are untrusted data, and free-text fields in tool outputs are wrapped inside `organizerText`.
4. **`/sandbox` without a local server:** The studio exists only next to `rbd serve`. Elsewhere, once the client knows that no local server answers, the address leads to the Web Editor with its quick guide open (`/editor?guide=1`), so links to the former public Review Demo keep working. The signed-out `/organizer` page is a guide for prospective organizers and links to the author tutorial of the Docs.
5. **Web Editor (`/editor`; `/try` redirects to it):** The web editor of a project (`LoadedPreview` with `trial`) on the sample league, the starter ruleset or an uploaded `.zip`, compiled in the browser and kept in `localStorage`, with no login until the person saves it as a project ([projects §5](projects.md#without-an-account)).
6. **CLI (`rbd`):**
   - `rbd init <dir>` / `rbd validate <dir>` / `rbd explain <dir> --killer <slug>` / `rbd diff <aDir> <bDir>` / `rbd review [<liveDir>] <dir>` / `rbd export <dir> --format zip|json|markdown|text|effective-json|effective-csv` / `rbd import-bbd <bbd.json> --out <dir>` / `rbd assets import|status|remove`. The CLI does not publish: upload the exported zip to a project or on the Organizer page, or use GitHub sync.
