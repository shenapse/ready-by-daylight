# GitHub App Sync

Organizations can publish a ruleset straight from a GitHub repository. The platform reads the repository through a **read-only GitHub App**. The synced files go through the same compiler, publication review and publication code as a Web upload (`published_via = 'github'`).

This replaces the retired machine API keys and `rbd publish`. The following stay unchanged:

- public browsing APIs
- Discord-authenticated Web upload, preview and publish
- hotfixes
- local validation with `rbd`
- the rule that MCP never publishes

## 1. Behaviour

| Topic | Behaviour |
|---|---|
| Who can link | Owners and managers (`org_owner` / `org_manager` eligibility, MFA on Discord) of an active organization. Whoever creates, edits or resumes a link becomes its **responsible manager**. |
| What is linked | One ruleset ↔ one repository ID + branch + directory. A ruleset has at most one active link. A repository can feed several rulesets from different directories. |
| Triggers | `push` to the branch, or `release` → `published` (no drafts or pre-releases; the target must be the branch or a commit SHA). Plus **manual sync**, at most once a minute per link. |
| Files read | Only `*.yaml` / `*.yml` and `changelog/*.md` inside the directory. Hidden paths, symlinks and submodules are refused. Limits: at most 150 files, plus the bundle limits (512 KiB per file, 8 MiB in total). |
| Version tag | For a release, the release tag. Otherwise the version in the newest changelog entry, if it is not published yet. Otherwise `<latest>+gh.<sha7>`. |
| Unchanged | Same directory tree SHA, or same content hash as the live version → `unchanged`, nothing is published. |
| Needs a person | A review that needs acknowledgement (anything newly allowed or loosened), or a live Web hotfix on the ruleset (`hotfix_conflict`), puts the run in `awaiting_approval`. The bundle is kept in R2 under `github-staging/…`. An owner or manager sees the diff and the review in the Organizer → GitHub tab and approves or rejects it. Approving over a hotfix needs an explicit override. The hotfix stops being live, as it does for a Web publish. |
| Races | Every publication is conditional on the live version it was reviewed against. If something else was published in between, the approval fails with `409 review_changed` and shows the new review. |
| Bursts / out of order | A run resolves the branch head when it runs. Older queued runs for the same link become `superseded`. A delivery for a commit that is already synced is a no-op. A release older than the last synced or pending release is skipped. Manual sync and recovery check the latest release only and skip it when it targets another branch. |
| Duplicates | `X-GitHub-Delivery` is recorded and a repeat is ignored (`github_webhook_deliveries`, kept 7 days). Runs are also unique per (link, delivery). |
| Retries | Rate limits, 5xx responses and lock contention are retried with backoff, up to 5 attempts per run. Queue-level retries go to the dead-letter queue. Invalid content fails the run without retrying. |
| Pausing | A link pauses (`paused_reason`) and stops syncing when any of these happens: the responsible manager is removed or demoted, or no longer passes eligibility; the organization is suspended or archived; the installation is deleted or suspended; or the repository is removed from the installation. An admin can also pause every link of an organization. Resuming re-checks the caller, who becomes responsible. |
| Missed webhooks | The existing hourly cron re-queues runs that are stuck for 30 minutes. It also checks up to 20 links that have not been checked for 50 minutes, compares their branch head (or latest release) with the last synced one, and queues a `recovery` run when they differ. It also purges expired grants, old deliveries, finished staging bundles, and quiet history older than 180 days. |
| Audit | `github.link.create/update/delete/pause`, `github.sync.approve/reject`, `org.github_sync.pause_all`, `org.api_keys.retire`. Publications carry `{source:'github', runId, linkId, commitSha, repository}` in their audit metadata. |

### Security model

- **No long-lived GitHub credentials in D1.**
  - Each run mints a one-hour installation token for exactly one repository ID, with `contents: read` and `metadata: read`, and drops it.
  - The user's OAuth token is used once to list the installations and repositories the user can reach, then revoked.
  - Only the IDs are kept: a grant lasts 30 minutes, and the link keeps its IDs.
- **Linking needs proof of access.** Creating, editing or resuming a link requires a fresh GitHub grant for its installation and repository. Pausing and removing a link remain available without a grant. Changing the branch, directory or trigger cancels pending runs and approvals.
  - The OAuth `state` is a signed, short-lived cookie bound to the Discord session and the organization.
  - The repository ID is pinned. A renamed repository keeps syncing, and a repository with a different ID behind the same name is refused (`repository_mismatch`).
- **Webhooks are authenticated** with `X-Hub-Signature-256` (HMAC-SHA-256, compared in constant time) before their body is parsed.
- **Content is pinned.** All files come from the run's pinned commit, by blob SHA.
- **Eligibility is re-checked when each run executes,** not only when the link is created. The check covers both the organization's state and the responsible manager's role and eligibility.

### Error codes shown in runs

| Group | Codes |
|---|---|
| Configuration and access | `github_not_configured`, `installation_removed`, `installation_suspended`, `repository_mismatch`, `org_missing`, `org_suspended` |
| Ref and release | `ref_not_found`, `ref_not_a_commit`, `release_not_found`, `release_not_published` |
| Content | `directory_not_found`, `tree_too_large`, `too_many_files`, `file_too_large`, `bundle_too_large`, `invalid_blob`, `invalid_encoding`, `missing_manifest`, `invalid_ruleset`, `invalid_version_tag` |
| Other | `internal_error`; GitHub HTTP errors also come through with their own code |

## 2. Registering the GitHub App (manual, once)

Create the App under the GitHub account that operates the platform (**Settings → Developer settings → GitHub Apps → New GitHub App**).

| Setting | Value |
|---|---|
| Homepage URL | `https://<your-domain>` |
| Callback URL | `https://<your-domain>/api/github/callback` |
| Request user authorization (OAuth) during installation | **On** |
| Setup URL | leave empty; *Redirect on update* off |
| Webhook | Active, URL `https://<your-domain>/api/github/webhook`, with a random secret |
| Repository permissions | **Contents: Read-only**, **Metadata: Read-only**. Nothing else. |
| Subscribe to events | **Push**, **Release**. *Installation* and *installation repositories* events are delivered automatically. |
| Where can it be installed | Any account, if organizers use their own GitHub organizations |

Then:

1. Generate a **private key**. The downloaded PKCS#1 `.pem` is accepted as is; PKCS#8 works too.
2. Note the **App ID**, **Client ID** and the App's **slug** (from its public URL).
3. Generate a **client secret**.

## 3. Cloudflare setup

```sh
cd apps/api

# Queues (Workers Paid plan; a sync can make up to ~160 subrequests)
pnpm exec wrangler queues create rbd-github-sync
pnpm exec wrangler queues create rbd-github-sync-dlq

# Secrets
pnpm exec wrangler secret put GITHUB_APP_ID
pnpm exec wrangler secret put GITHUB_APP_CLIENT_ID
pnpm exec wrangler secret put GITHUB_APP_CLIENT_SECRET
pnpm exec wrangler secret put GITHUB_APP_PRIVATE_KEY   # paste the whole PEM
pnpm exec wrangler secret put GITHUB_WEBHOOK_SECRET
pnpm exec wrangler secret put GITHUB_APP_SLUG          # optional: enables the "Install App" link
# optional: GITHUB_OAUTH_REDIRECT_URI, when the callback is not <request origin>/api/github/callback
```

`wrangler.jsonc` already declares the queue producer (`GITHUB_SYNC_QUEUE`), the consumer (batch 10, `max_retries` 20, dead-letter `rbd-github-sync-dlq`) and the hourly cron.

If any of the five required secrets is missing, the GitHub tab shows that sync is not configured. The webhook and sync endpoints then answer `503 not_configured`, and the rest of the site keeps working. If the queue binding is missing, runs stay queued and the hourly cron picks them up.

For local development, put the same variable names in `apps/api/.dev.vars`. To receive webhooks locally, forward them with a tunnel (for example `smee` or `cloudflared`).

## 4. Migrating an existing deployment

1. Back up D1: `wrangler d1 export ready-by-daylight-db --remote --output backup.sql`.
2. Apply the migrations: `pnpm exec wrangler d1 migrations apply ready-by-daylight-db --remote`. Migration `0002_github_app_sync.sql` does the following:
   - Writes one `org.api_keys.retire` audit entry per organization that had active keys, then revokes those keys. The `org_api_keys` rows stay as history; nothing reads them any more.
   - Rebuilds `ruleset_versions` so that `published_via` also accepts `'github'`. Existing versions, including those published `via 'api_key'`, are copied unchanged.
   - Creates the `github_*` tables.
3. Deploy the Worker and web build.
4. Tell organizers:
   - API keys and `rbd publish` are gone. The old endpoint answers `404`.
   - They can link a repository in Organizer → GitHub, or keep uploading the zip from `rbd`.
