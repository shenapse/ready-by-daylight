# Ready by Daylight — System Architecture

Ready by Daylight (`rbd`) is a UX-first, strictly data-driven competitive balancing and build-verification platform for *Dead by Daylight* (DbD), designed as a clean-sheet overhaul of *Balanced by Daylight*.

---

## 1. Architectural Pillars

1. **Responsive Desktop & Mobile UX:** Touch-friendly bottom-sheet pickers on mobile (`<768px`) and high-density keyboard-driven command grids on desktop (`>=768px`), with `<1ms` client-side build validation.
2. **Translator-Friendly Multi-Language Design:**
   - Game entity catalog (`@rbd/catalog`) ships localized names across official DbD locales (`en`, `ja`, `ko`, `fr`, `de`, `es`, `pt-BR`, `ru`, `pl`, `zh-Hans`, `zh-Hant`, etc.). It keeps names and icons only: what a perk, item or add-on does (effects, effect tags, descriptions) is out of scope and is not stored or read from synced asset data.
   - Player & Organizer UI ships English (`en`) and Japanese (`ja`) out of the box with flat, validated JSON locale files so community contributors can add a language in a single PR.
   - Organizer-authored notes and changelogs accept either a plain string or a localized map (`{ en: "...", ja: "..." }`) with deterministic fallback.
3. **Human-Readable, Git-Native Multi-File YAML Balancing:**
   - One file per semantic scope (`manifest.yaml`, `pool.yaml`, `general.yaml`, `tiers/assignment.yaml`, `tiers/<tier>.yaml`, `killers/<killer>.yaml`, `changelog/<version>[.<locale>].md`).
   - Canonical human-readable slugs (`dead_hard`, `the_nurse`, `med_kit`) instead of opaque integer IDs.
   - Comment-preserving YAML CST mutations (`yaml` package) so LLM/MCP tools never strip human rationale comments.
4. **Sandbox-First Authoring, Deliberate Production Publishing:**
   - **Remote MCP (standard LLM path, `@rbd/mcp` on `@rbd/api`):** LLM agents (Claude Code, Cursor, Codex, …) connect to `POST /api/mcp` on the production Worker — signing in with OAuth 2.1 or using a draft-only token — and edit a persistent server-side draft of one ruleset. Organizers review and publish the draft on the website; MCP never publishes. See [`remote-mcp.md`](./remote-mcp.md).
   - **Local Tools (`@rbd/sandbox`, optional):** Organizers who keep rules in Git use the `rbd` CLI, the local stdio MCP server (`rbd mcp`, same tools as Remote MCP), and the review-only local studio (`rbd serve`), which serves HTTP MCP for editing next to live file watching, rule-provenance inspection, visual diffs and build testing. The Docker image was retired; the local tools run on Node.js 22+.
   - **Production Platform (`@rbd/api` + `@rbd/web`):** Organizers authenticate via Discord OAuth2, register organizations (subject to Admin/Reviewer approval), invite collaborators, upload tested balancing bundles (or link a GitHub repository through the read-only GitHub App), preview structural diffs, manage update history, control public visibility projections, and apply emergency quick hotfixes.
5. **Human-Only Public Surface & Server-Enforced Visibility:**
   - Crawler exclusion (`robots.txt`, `X-Robots-Tag: noindex, nofollow, noai`).
   - Cloudflare Turnstile verification mints a short-lived signed `HttpOnly` human-session cookie required by `/api/public/*` data routes, paired with edge sliding-window rate limiting.
   - Server-side **Visibility Projection**: If an organization hides internal tier structure (exposing only per-killer effective rules) and disables raw downloads, hidden tier metadata is stripped server-side at publish/projection time and never sent over the wire.
6. **Stateless Player Builds & Lossless PNG Build Sheets (`@rbd/sheet`):**
   - Players require zero login. Supports **Solo Build** (1 Killer or 1 Survivor) and **Survivor Squad** (up to 4 Survivors, optionally against a Killer), either **Unrestricted** or pinned to an exact `org/ruleset@version`.
   - Build Sheet PNGs are rendered client-side via HTML5 Canvas 2D and embed compressed build + version metadata inside a standard **PNG `iTXt` chunk (`rbd:build.v1`)**, allowing drag-and-drop re-import directly from the image file.
   - When the Killer's synced portrait (`game-icons/killers/portrait/<slug>.webp`) loads, Solo Killer and Solo Survivor sheets show the played or faced Killer's upper body in a column left of the row, and Survivor Squad sheets show the faced Killer's whole body beside the four rows. The sheet grows wider by that column so the rows keep their size; Full Squad sheets keep the shield portrait in the Killer row.

---

## 2. Monorepo Structure (`pnpm` Workspaces)

```text
ready-by-daylight/
├── docs/
│   ├── architecture.md          # System architecture & deployment specification
│   ├── balancing-schema.md      # Multi-file YAML balancing format & resolution semantics
│   ├── organizer-eligibility.md # Discord-based organizer eligibility policy
│   ├── remote-mcp.md            # Remote MCP: OAuth, draft-only tokens, persistent drafts, protocol
│   └── i18n-guide.md            # Guide for translators adding or updating UI/catalog locales
├── packages/
│   ├── catalog/                 # @rbd/catalog — DbD game entities, chapters, multi-lang names, SVG icons, sync script
│   ├── core/                    # @rbd/core — YAML CST parser, Zod validation, compiler, provenance, validator, diff, BBD importer, exporters
│   ├── mcp/                     # @rbd/mcp — MCP tools, queries, mutations and JSON-RPC handler (no I/O), shared by Remote MCP and `rbd mcp`
│   └── sheet/                   # @rbd/sheet — PNG iTXt metadata codec + Canvas 2D Build Sheet infographic renderer
├── apps/
│   ├── api/                     # @rbd/api — Cloudflare Workers Hono API (D1, R2, Turnstile, Discord OAuth2, Rate Limit, Remote MCP)
│   ├── web/                     # @rbd/web — React 19 + Vite + TanStack Router + Tailwind CSS v4 frontend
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
| **Human Gate** | **Cloudflare Turnstile** | `POST /api/public/human-verify` validates Turnstile token and issues a signed `HttpOnly` cookie (`rbd_human`, 4h TTL). Automatic Turnstile test keys in local dev. |
| **Abuse & API Throttling** | **Workers Rate Limiting + D1 Timestamps** | Edge rate limits on public endpoints and `/api/mcp`; one manual GitHub sync per link per minute. |
| **Remote MCP** | **Workers + D1 + R2** | `POST /api/mcp` (MCP Streamable HTTP, stateless JSON). OAuth 2.1 authorization server for MCP clients (`/.well-known/*`, `/api/oauth/*`: metadata documents or dynamic registration, PKCE, consent, rotating refresh tokens) and draft-only bearer tokens, all hashed in D1; one persistent draft per ruleset, its files as a zip per revision in R2 with optimistic concurrency in D1. Unneeded draft zips — including those of a deleted organization — are listed by D1 triggers and deleted by the hourly cron. See [`remote-mcp.md`](./remote-mcp.md). |
| **Background Sync** | **Cloudflare Queues + Cron Trigger** | Signed GitHub webhooks enqueue sync runs (`rbd-github-sync`, dead-letter `rbd-github-sync-dlq`); the hourly cron recovers missed webhooks and stuck runs. See [`github-app-sync.md`](./github-app-sync.md). |

---

## 4. Database Schema (Cloudflare D1)

The initial D1 schema in `apps/api/migrations/0001_initial.sql` includes GitHub sync, Remote MCP, OAuth and R2 cleanup.

- **`users`**: `id`, `discord_id` (unique), `discord_username`, `discord_display_name`, `discord_avatar`, `platform_role` (`'user' | 'reviewer' | 'admin'`), `suspended_at`, `suspended_reason`, `suspended_by_user_id`, Discord verification facts (`discord_account_created_at`, `discord_email_verified`, `discord_mfa_enabled`, `discord_bot_or_system`, `discord_verified_at`), `created_at`, `updated_at`. E-mail addresses and OAuth tokens are never stored.
- **`discord_guild_verifications`**: `id`, `user_id`, `discord_id`, `guild_id`, `guild_name`, `permission_basis` (`'owner' | 'administrator' | 'manage_guild'`), `verified_at` — one row per check of one chosen server; full guild lists are never stored.
- **`org_registration_requests`**: `id`, `applicant_user_id`, `proposed_slug`, `proposed_name`, `description`, `contact_url`, `applicant_notes`, `activity_evidence`, `representative_method` (`'discord_guild' | 'manual'`), `representative_guild_id`, `representative_guild_name`, `representative_basis`, `representative_verified_at`, `representative_manual_evidence`, `applicant_eligibility_json`, `status` (`'pending' | 'approved' | 'rejected'`), `reviewer_user_id`, `review_feedback`, `approved_org_id`, `created_at`, `updated_at`, `reviewed_at`.
- **`organizations`**: `id`, `slug` (unique), `name`, `description`, `contact_url`, `avatar_url`, `owner_user_id`, `representative_*` (the current owner's representative verification, re-checked every six months and cleared by ownership transfers; the reviewer-approved Discord server, which survives transfers; a pending re-check — manual evidence or a non-approved server — with its submitting owner; reviewer feedback), `suspended_at`, `suspended_reason`, `suspended_by_user_id`, `created_at`, `updated_at`.
- **`org_members`**: `(org_id, user_id)` PK, `role` (`'owner' | 'admin' | 'editor'`), `joined_at`.
- **`org_invites`**: `id`, `org_id`, `token_hash` (unique), `role` (`'admin' | 'editor'`), `created_by_user_id`, `expires_at`, `max_uses`, `use_count`, `revoked_at`, `created_at`.
- **`rulesets`**: `id`, `org_id`, `slug` (unique per org), `name_json`, `description_json`, `latest_version_id`, `is_listed` (boolean), `visibility_config_json`, `allow_data_download` (boolean), `lifecycle_mode` (`'permanent' | 'event'`), `ends_at`, `archived_at`, `moderation_status` (`'active' | 'unlisted' | 'hidden'`), `moderation_reason`, `moderated_by_user_id`, `moderated_at`, `created_at`, `updated_at`.
- **`ruleset_versions`**: `id`, `ruleset_id`, `version_tag` (unique per ruleset, e.g. `v1.2.0`), `version_number` (monotonic integer), `content_hash`, `changelog_json` (JSON-encoded `LocalizedText`: plain Markdown string or `{ locale: Markdown }` map), `source_bundle_r2_key`, `compiled_ir_r2_key`, `hotfix_json` (nullable metadata if created via emergency hotfix), `published_by_user_id`, `published_via` (`'web_upload' | 'hotfix' | 'github' | 'seed'`), `hidden_at`, `hidden_reason`, `hidden_by_user_id`, `created_at`.
- **`github_installations`**: `installation_id` PK, `account_login`, `account_id`, `account_type`, `suspended_at`, `deleted_at`, `created_at`, `updated_at`.
- **`github_access_grants`**: `id`, `user_id`, `org_id`, `github_user_id`, `github_login`, `repositories_json` (installation/repository IDs the user proved access to), `created_at`, `expires_at` (30 minutes). The user's GitHub token is never stored.
- **`github_ruleset_links`**: `id`, `org_id`, `ruleset_slug` (one active link per ruleset), `installation_id`, `repository_id`, `repository_full_name`, `branch`, `directory`, `trigger_event` (`'push' | 'release'`), `enabled`, `paused_reason`, `paused_at`, `responsible_user_id`, `linked_github_login`, `last_synced_sha`, `last_synced_tree_sha`, `last_synced_at`, `last_version_id`, `last_release_tag`, `last_release_published_at`, `last_checked_at`, `last_error_code`, `last_error_message`, `lock_run_id`, `lock_expires_at`, `created_by_user_id`, `created_at`, `updated_at`, `deleted_at` (soft delete keeps history).
- **`github_sync_runs`**: `id`, `link_id`, `org_id`, `source` (`'push' | 'release' | 'manual' | 'recovery'`), `delivery_id` (unique per link), `event_sha`, `commit_sha` (pinned), `tree_sha`, `release_tag`, `release_published_at`, `status` (`'queued' | 'running' | 'published' | 'unchanged' | 'awaiting_approval' | 'superseded' | 'failed' | 'rejected' | 'cancelled'`), `attempts`, `error_code`, `error_message`, `diagnostics_json`, `version_tag`, `version_id`, `base_version_id`, `approval_reasons_json`, `review_json`, `diff_json`, `staging_r2_key`, `commit_message`, `requested_by_user_id`, `decided_by_user_id`, `decided_at`, `superseded_by_run_id`, `created_at`, `updated_at`, `finished_at`.
- **`github_webhook_deliveries`**: `delivery_id` PK, `event`, `received_at` (purged after 7 days).
- **`ephemeral_rulesets`**: `id`, `owner_user_id`, `name_json`, `description_json`, `revision`, `content_hash`, `source_bundle_r2_key`, `compiled_ir_r2_key`, `visibility_config_json`, `allow_data_download`, `ends_at`, `purge_at`, `archived_at`, `moderation_status` (`'active' | 'hidden'`), `moderation_reason`, `moderated_by_user_id`, `moderated_at`, `created_at`, `updated_at`.
- **`ruleset_drafts`**: `id`, `org_id`, `ruleset_slug` (unique per org; a ruleset may be drafted before its first publication), `revision`, `content_hash`, `files_r2_key` (zip of the current revision), `base_version_id` (live version the draft started from), `created_by_user_id`, `updated_by_user_id`, `updated_via` (`'create' | 'mcp' | 'reset'`), `created_at`, `updated_at`.
- **`mcp_tokens`**: `id`, `org_id`, `ruleset_slug`, `user_id`, `name`, `access` (`'read' | 'edit'`), `token_prefix`, `token_hash` (SHA-256, unique; `NULL` for OAuth grants), `client_id` (the OAuth client of a grant), `expires_at` (at most 90 days), `last_used_at`, `revoked_at`, `revoked_by_user_id`, `created_at`.
- **`oauth_clients`**, **`oauth_authorization_codes`**, **`mcp_oauth_tokens`**: Remote MCP OAuth — public clients (`cimd` metadata document or `dcr` registration), single-use PKCE codes, and hashed access (1 hour) and single-use refresh tokens of a grant.
- **`r2_pending_deletions`**: R2 keys to delete (`reason`, `not_before`, `attempts`, `last_error`), filled by triggers on `ruleset_drafts` and by draft writes, drained by the hourly cron.
- **`abuse_reports`**: `id`, `target_type` (`'ephemeral_ruleset' | 'ruleset' | 'organization'`), `target_id`, `target_label`, `reporter_user_id`, `reporter_ip_hash`, `reason_category` (`'spam' | 'impersonation' | 'inappropriate' | 'other'`), `details`, `status` (`'open' | 'resolved' | 'dismissed'`), `resolver_user_id`, `resolution_note`, `created_at`, `resolved_at`.
- **`rate_limits`**: `bucket_key`, `window_start`, `request_count`.
- **`audit_logs`**: `id`, `actor_user_id`, `action`, `target_type`, `target_id`, `metadata_json`, `created_at`.

---

## 5. Security & Visibility Enforcement

### 5.1 Public Visibility Projection
An organization controls `VisibilityPolicy` on each ruleset:
- `showGeneralRules: boolean`
- `showTiers: boolean` (tier definitions and per-tier rule deltas)
- `showTierAssignments: boolean` (which tier each killer belongs to)
- `showKillerOverrides: boolean` (whether to distinguish killer overrides from inherited tier rules)
- `allowDataDownload: boolean` (whether end users / other orgs can download structured YAML `.zip` / full IR JSON)

When `showTiers` or `showTierAssignments` is `false`, `@rbd/core`'s `projectPublicRuleset(compiled, visibility)` produces a **Pre-Resolved Public Projection** containing only each killer's flattened effective allow/ban rules (plus general team rules if `showGeneralRules` is `true`), stripping all tier names, tier lists, and rule provenance pointers before the response leaves the Worker.

### 5.2 Publication Review
Every path that makes a version live (web upload, GitHub sync, hotfix, temporary event creation and update) compiles the bundle and runs `reviewPublication(live, next)` from `@rbd/core` against the live version **including its hotfix** (for temporary events, the event's current revision; for a first publication, nothing, so only what exceptions and pool inclusions allow is listed). `POST …/preview` returns the same review. The review lists relaxed restrictions apart from individual unlocks: combination bans no longer in force for some matchups (individual, team and killer combinations apart, and only when no identical ban remains) and team limits that become looser. When content becomes newly allowed or a restriction is relaxed, the request must carry `acknowledgeNewlyAllowed` with the review's token (one acknowledgement for both lists); otherwise the server answers `409 review_acknowledgement_required` with the review and publishes nothing. The token is derived from both lists, so it no longer matches once either changes. The web UI shows the review with a single checkbox. GitHub sync never acknowledges by itself: such a change waits as `awaiting_approval` until an owner or manager approves it with the token. Every publication is also conditional on the live version it was reviewed against (`409 publish_conflict` otherwise), so two publications racing each other cannot skip a review.

### 5.3 GitHub App Read-Only Sync
Machine API keys, their management UI, `POST /api/v1/orgs/:org/rulesets/:ruleset/publish` and `rbd publish` were removed. Instead an owner or manager links a ruleset to one folder of one repository through a GitHub App with read-only `contents` and `metadata` permissions:
- **Binding:** the manager authorizes with GitHub (user-to-server OAuth, signed state cookie bound to the session and organization). The server lists the installations and repositories that user can reach through the App, stores only their IDs as a 30-minute grant, and revokes the user token. A link can only target a repository in the caller's fresh grant.
- **Trigger:** `POST /api/github/webhook` verifies `X-Hub-Signature-256` before parsing, de-duplicates `X-GitHub-Delivery`, and enqueues a run per matching link (branch push, or `release.published` without drafts/pre-releases).
- **Fetching:** the queue consumer mints a one-hour installation token restricted to that repository and to read access, pins the commit (branch head, or the release tag), walks to the folder's tree and downloads only balancing files by blob SHA within the bundle limits (150 files, 512 KiB each, 8 MiB total; no symlinks, hidden paths or submodules).
- **Publishing:** the same `compileFor` → `reviewPublication` → `publishVersion` code as a Web upload, `published_via = 'github'`. Relaxations and live Web hotfixes wait for a person; failures are recorded with their reason; bursts, redeliveries and out-of-order webhooks collapse into the branch head; the hourly cron catches up. See [`github-app-sync.md`](./github-app-sync.md).

---

### 5.4 Remote MCP Draft Tokens
MCP tokens and OAuth grants are the only machine credentials, and they cannot publish. An OAuth grant comes from the person's explicit consent on the site, for one client, and behaves like a token (below); its access tokens last an hour and are accepted only at `/api/mcp`. Each names one organization, one ruleset slug and `read` or `edit` access, expires within 90 days, and is stored only as a SHA-256 hash. `POST /api/mcp` re-checks on every request that the token is unrevoked and unexpired, that its owner is not suspended and is still a member, and (for edits) that the organization is not suspended. A token reaches only the draft of its ruleset through the shared MCP tools: no route for sessions, publishing, hotfixes, settings, invites or GitHub accepts it. Creating an `edit` token requires the same Discord eligibility as other organization writes. Publishing a draft is a person loading it into the publish form, where the publication review of §5.2 applies as to any upload.

### 5.5 Discord Organizer Eligibility
Protected writes (temporary events, organization applications, invites and their acceptance, publishing, GitHub links and approvals — and every automatic GitHub publication, re-checked against the link's responsible manager — hotfixes, role promotion, ownership transfer) are checked server-side against Discord facts: account age from the Snowflake ID (temporary events 180 days, organization applicants/owners 360, managers 90, collaborators 7), verified e-mail, MFA (owners, managers, and collaborators who publish), no bot/system account, no local suspension, and a Discord re-confirmation every six calendar months. Organizations need a verified representative (Discord server owner/Administrator/Manage Server, or manually reviewed evidence), re-checked every six months: only a fresh check of the reviewer-approved server by the current owner renews automatically, anything else needs a reviewer, and an ownership transfer requires the new owner to verify again. Login, reading and remediation (delete, archive, unlist, revoke, remove, demote) always stay available. See [`organizer-eligibility.md`](./organizer-eligibility.md).

## 6. MCP Surface (`@rbd/mcp`), Remote MCP and Local Tools (`@rbd/sandbox`)

The MCP tools, their queries and mutations, and the JSON-RPC handler live in `@rbd/mcp`, which does no I/O: each host supplies a workspace (`refresh()` and `applyMutation()`) and a server profile (what edits save to, what `diff_workspace` compares against, and whether `mutate_*` tools are offered).

- **Remote MCP (standard):** `POST /api/mcp` on the production Worker, backed by a persistent draft per ruleset in D1 + R2, authenticated by draft-only tokens. See [`remote-mcp.md`](./remote-mcp.md).
- **Local stdio MCP:** `rbd mcp <dir>`, backed by a folder on the organizer's machine.
- **Local studio:** `rbd serve <dir>` (or `pnpm dev:sandbox`) serves an HTTP `/mcp` for editing a folder and the studio below for reviewing it:

```bash
pnpm rbd serve ./my-balancing
# Serves http://127.0.0.1:4321 against ./my-balancing
```

`rbd serve` binds to loopback by default; LAN access is opt-in via `--host` and `RBD_ALLOWED_HOSTS`.

Locally, edits come from MCP (or an editor or Git) and people review them in the studio. `/api/sandbox/*` has no endpoint that writes workspace files; `POST /api/sandbox/snapshot` only moves the in-memory diff baseline.

### Capabilities:
1. **Live Watcher & WebSocket Push:** Watches the workspace's `**/*.yaml` and `**/*.md`, recompiles on every save in `<20ms`, and broadcasts diagnostics + compiled IR to connected browser tabs.
2. **Sandbox Browser Studio (`http://localhost:4321`):**
   - Live YAML validation diagnostics with file path, line/column, and fuzzy slug suggestions.
   - **Rules & Exceptions (review-only):** For a killer's matchup, every restriction on each entity and the exceptions that lift it, every combination ban with its exceptions, and the locked catalog, pool cutoffs, inclusions and removals. It has no editing controls.
   - **Rule Manager (browser demo only):** The same view with editing, in three sections. *Entities*: pick a killer and category to see every restriction that applies to each entity (`banned`, `exempt` through an exception, or `listed` on a whitelist); ban, withdraw a ban, lift a General or Tier ban for the killer or its tier, remove an exception, or include out-of-pool content. *Combination bans*: every General, Tier and Killer combination ban that concerns the killer's matchup, individual and team combinations apart; lift one for the killer or its tier (an exception on that ban), withdraw an exception, or withdraw a killer file's own ban. A form adds a new individual, team or killer combination ban to General, any declared tier, or the selected killer's file, with localized perk search; it refuses fewer than two distinct perks, perks of the other side, more than four perks outside team combinations, and a combination the scope already bans in any order, and notes when another scope already bans it for the matchup. *Catalog & pool*: lock the workspace to another catalog version (the pool keeps its selection; new catalog content stays out until included), set, change or clear `until_chapter` and `until_date` (only the changed keys are written), and add or withdraw pool inclusions and removals. Each action changes the restriction it concerns, and is previewed first: the remaining bans, whether the combination stays banned, new warnings, and the publication review of the change (newly allowed content and relaxed restrictions across every killer). The demo applies the `@rbd/core` mutators, the same ones MCP uses, to its in-memory files and can add `killers/<slug>.yaml` for a catalog killer, within its file-size limits, but no other new file.
   - **Rule Provenance Inspector:** Click any Killer and entity to trace which YAML file (`pool.yaml`, `general.yaml`, `tiers/<tier>.yaml`, or `killers/<killer>.yaml`) decided it, with every applicable restriction listed.
   - **Visual Structural Diff:** Compare the workspace against a baseline snapshot or uploaded JSON/zip, with the publication review (newly allowed first) of that change.
   - **Embedded Build Crafter Preview:** Full player build crafter & PNG Build Sheet generator running live against the workspace.
   - **Exports:** Localized Discord Markdown rulebook. The `.zip` source bundle for Production comes from `rbd export` (or, for the browser demo, its export button).
3. **MCP Tools (Remote `POST /api/mcp`, local `rbd mcp` on `stdio`, and `POST /mcp` of `rbd serve`):**
   - `catalog_search`: Fuzzy search killers, perks, items, addons, offerings, maps, and chapters across any supported language.
   - `workspace_validate`: Validate the workspace (folder or draft) and return structured errors/warnings.
   - `explain_killer_rules`: Return effective rules and provenance for a specific killer, including every applicable restriction and the exceptions that lift them.
   - `check_build`: Validate a solo, survivor squad or 4-survivor + killer match loadout against the workspace.
   - `mutate_*`: Comment-preserving YAML CST mutations: `pool` (cutoffs, exclusions, `include_*`), `catalog_version`, `killer_tier`, `entity_rule` (ban / withdraw a ban), `rule_list` (replace a blacklist or whitelist), `rule_exception` (record or withdraw an exception on the restriction it changes), `combo_rule` (including combination exceptions), `team_constraints`, and `killer_settings`.
   - `diff_workspace` & `export_rulebook`: Generate human-readable diffs (with the publication review, newly allowed first) and Discord Markdown dumps.
   - **Security boundaries:** Publishing is deliberately omitted from the MCP surface so untrusted workspace content cannot steer an LLM agent into publishing to production. Tool instructions warn agents that organizer-authored text and YAML comments are untrusted data, and free-text fields in tool outputs are wrapped inside `organizerText`.
4. **Browser Demo Sandbox (`/sandbox` without a local server):** The public site runs the studio in the browser, with editing and `.zip` export, against a bundled copy of `examples/sample-league`, compiled by `@rbd/core` in memory. Anyone can edit its YAML without logging in; edits are validated when the user presses *Validate & Apply* or Ctrl/⌘+S (unapplied drafts stay in memory), applied edits are stored only in `localStorage`, and never published. Exports happen client-side; the file watcher needs the local sandbox, and LLM editing uses Remote MCP. The signed-out `/organizer` page is a guide for prospective organizers that links to it.
5. **CLI (`rbd`):**
   - `rbd init <dir>` / `rbd validate <dir>` / `rbd explain <dir> --killer <slug>` / `rbd diff <aDir> <bDir>` / `rbd review [<liveDir>] <dir>` / `rbd export <dir> --format zip|json|markdown` / `rbd import-bbd <bbd.json> --out <dir>`. The CLI does not publish: upload the exported zip on the Organizer page or use GitHub sync.
