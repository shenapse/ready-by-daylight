# GitHub App Sync

GitHub can manage the files of a [project](projects.md), personal or of an organization. The platform reads one folder of one branch through a **read-only GitHub App**. Syncing and publishing are separate: by default a push only updates the project, and a person reviews and publishes it.

While GitHub manages a project, the repository is the only way to change its files. Web upload is refused and MCP is read-only. Hotfixes still work, because they only affect the published version.

## 1. Behaviour

| Topic | Behaviour |
|---|---|
| Who can connect | The owner of a personal project (`personal_project` **with MFA**), or an owner or manager of an active organization (`org_owner` / `org_manager`). Whoever connects, changes or resumes a link becomes its **responsible person**. |
| What is connected | One project ↔ one repository ID + branch + directory. A repository can feed several projects. |
| Connecting | Authorize with GitHub, then **prepare**: the branch is read and checked, and the differences are shown. A version with errors is refused and the project stays as it was. **Confirm** switches to exactly that version within 30 minutes, if the project did not change meanwhile. Changing the repository, branch or directory uses the same two steps. Either way the preview link and **all** MCP access, `read` included, are revoked ([details](projects.md#2-who-manages-the-files)). |
| Automatic publication and a new source | It never carries over silently. If the current link publishes automatically, a **separate step** after the usual confirmation asks whether to continue it or to return to publishing by hand; nothing is preselected, and cancelling changes nothing. The API refuses a confirmation without that decision, or with one about a setting that is no longer in force (`409 auto_publish_confirmation_required`). New connections publish by hand unless somebody chooses otherwise. |
| Sync mode | `push` (default): every push to the branch. `manual`: only when somebody asks. |
| Sync now | Brings the project to the branch head and **never publishes**, whatever the publish mode. At most once a minute per link. It does not take the place of a waiting automatic run: with publish mode `push`, the push's own run still publishes, or the hourly check does if its webhook was lost. |
| Publish mode | `manual` (default, and the only one for personal projects): a person publishes. Organizations can choose `push` (every synced push [with an effect](#changes-without-effect); needs sync mode `push`) or `release` (each GitHub Release). |
| Releases | A release is published **from its own commit** and never touches the project's files, which may be newer. Drafts, pre-releases and releases of another branch are ignored, as are releases from before release publishing was turned on. **Publish latest release** (`POST …/github/publish-release` with `confirm: true`) publishes the latest one after an explicit confirmation; approvals apply as usual, and a live hotfix stays in force. |
| Errors | Files that do not compile are stored with their diagnostics. A state that cannot be read at all (for example without `manifest.yaml`) leaves the project at the older commit. Either way the last version without errors stays available for previews, and publishing by hand is refused until the newest state is valid. |
| Files read | Only `*.yaml` / `*.yml` and `changelog/*.md` inside the directory. Hidden paths, symlinks and submodules are skipped. At most 150 files of 512 KiB, and 2 MiB (personal) or 8 MiB (organization) in total. |
| Version tag (automatic) | For a release, the release tag. Otherwise the version in the newest changelog entry, if it is not published yet. Otherwise `<latest>+gh.<sha7>`. |
| Needs a person | An automatic publication that newly allows or loosens something waits as `awaiting_approval` with its files under `github-staging/…`. An owner or manager reviews and approves or rejects it on the project's GitHub tab. A live hotfix is no reason to wait: it stays in force on the new version, and the review covers both together. Files that newly allow something under a temporary ruling wait as well. Approving compares the stored review with the one that holds now. If the files, the live files, the rulings or the review differ, the new review is stored and the approval is refused once (`409 review_changed`), so that the person looks again. Of two approvals at the same time, the later one never puts its review back over a newer one: it is refused with the newer review. Edited reasons of rulings alone need no second look. Older runs may still name `hotfix_conflict`: their review assumed that the hotfix would go, so it is renewed in the same way, and approving keeps the hotfix. |
| Outdated approvals | An approval of a push ends (`superseded`) as soon as a sync of any kind finds a newer state, also one with errors or one that cannot be read. Approving checks again that the reviewed files are still the project's newest, valid files from its current source, up to the moment of publication (`409 approval_outdated`). Releases have their own commit, so changes of the draft do not end their approvals. |
| Races | Every write to the project and every publication is conditional on the state it was computed from, and on the link still being active. If something else was published in between, an approval fails with `409 review_changed` and shows the new review. |
| Bursts / out of order | A webhook waits 20 seconds, and a run reads the branch head at the time it runs. Older queued runs of the same kind become `superseded`; pushes never supersede releases, and manual syncs never supersede automatic runs. A release older than the last synced or pending one is skipped. |
| Duplicates | `X-GitHub-Delivery` is recorded and a repeat is ignored (kept 7 days). Runs are also unique per (link, delivery). |
| Limits | 60 sync runs per hour for each responsible person, across all their links. Further runs wait and later pushes are folded into them. |
| Retries | Rate limits, 5xx responses and lock contention are retried with backoff, up to 5 attempts per run. Queue-level retries go to the dead-letter queue. Invalid content fails the run without retrying. |
| Pausing | A link pauses (`paused_reason`) when the responsible person loses their role or eligibility (checked before **every** sync), the organization is suspended, a personal project becomes inactive, the installation is deleted or suspended, or access to the repository is lost. An admin can pause every link of an organization. It never resumes by itself: resuming checks the caller, who becomes responsible. |
| Two people at once | `PATCH` of the modes, and resuming, must name the link's `settingsVersion` as `expectedSettingsVersion` (`409 settings_changed`, `428 settings_version_required`), so that an old page cannot turn automatic publication or a paused link on again. Pausing (`{ "enabled": false }`) needs none, and changes nothing else. |
| Stopping | Pausing or removing a link keeps the project GitHub-managed and read-only here. **Return to Ready by Daylight** is a separate step that ends the link, enables uploads and MCP edits, and revokes the preview link and all MCP access; both have to be issued again. |
| Missed webhooks | The hourly cron re-queues runs that are stuck for 30 minutes. It also compares up to 20 links with GitHub (branch head for sync mode `push`, latest release for publish mode `release`) and queues a `recovery` run when they differ, or when a manual sync brought in a push that is still to be published automatically. Recovery runs publish as the publish mode says. It purges expired grants and candidates, old deliveries, finished staging bundles, and quiet history older than 180 days. |
| Inactivity | Automatic syncs do not count as use of a personal project ([rules](projects.md#7-inactive-personal-projects)). |
| Audit | `project.management.github/rbd`, `github.link.update/pause/resume/delete`, `github.sync.request/await_approval/approve/reject`, `github.release.publish_request`, `org.github_sync.pause_all`. Automatic publications carry the run, link, repository and commit in their audit metadata. |

### Starting a project from a repository

**Create project → GitHub repository** on the Projects page creates a project that GitHub manages from the start, without an empty project first. The same people may do it as may connect a repository.

1. **Authorize.** `GET /api/github/connect?new=1` (`&org=<slug>` for an organization, `&install=1` to install the App) returns to `/workspace` with a grant for new projects of exactly that owner. It works for 30 minutes and is not used up, so several projects can start from one repository or from several. The page restores the forms that were open: unsaved input is [kept in the browser](#unsaved-input). `GET /api/github/grant` (`?org=<slug>`) returns the grant.
2. **Create.** `POST /api/projects` with `github: { installationId, repositoryId, branch, directory }` reads and checks the branch head, then creates the project, its first version and the link in one transaction.

There is no separate confirmation, because no files are replaced. If the repository version has errors or cannot be read, nothing is created (`422` with the diagnostics, or `502`). A taken slug, a full limit and a missing grant are refused before GitHub is asked. If the access ends or the slug is taken while the repository is read, the answer is `409`.

The link starts with sync mode `push` and publish mode `manual`, which can be changed afterwards with a grant for the project. A push that arrives before the project exists is found by the next hourly check.

### Unsaved input

Authorizing leaves the site and may come back in another tab; installing the App may not come back at all. The project forms therefore keep unsaved input in the browser (`localStorage`, `apps/web/src/lib/formDraft.ts`), separately for each account and each owner or project, for 24 hours after the last change:

- **New project:** name, slug, starting point, published base, repository, branch and folder. A chosen ZIP file is not kept.
- **Project settings:** a new name, and the destination of a copy.
- **GitHub tab:** the source to connect or change to, and the sync and publish modes.

Restored input is marked and can be discarded. Saving, cancelling and deleting the project remove it. What GitHub and the server say is never kept: grants, repository lists, checked versions and confirmations are always read or asked for again. Input for a link that has changed since is dropped, and a repository that is no longer listed is replaced with a warning.

### Changes without effect

An automatic publication, of a push or a release, is skipped when it would make no difference. The project's files are still updated, the run ends as `unchanged` with the code `content_unchanged`, and a live hotfix stays. The files go live with the next change that has an effect, or when a person publishes them.

- **No effect:** YAML comments, formatting, and a new version tag by itself.
- **An effect:** effective rules, groups, visibility, the catalog version, names, descriptions, notes and the changelog. So does everything else on the players' page, such as the order of the rules listed there.
- **Comments used as reasons** count when players can see those reasons, which depends on the published visibility settings.

The files on both sides are compiled again for this comparison (`hasSamePublicContent`). If the published ones no longer compile, the change counts as one with an effect.

### Security model

- **No long-lived GitHub credentials in D1.**
  - Each run mints a one-hour installation token for exactly one repository ID, with `contents: read` and `metadata: read`, and drops it.
  - The user's OAuth token is used once to list the installations and repositories the user can reach, then revoked.
  - Only the IDs are kept: a grant lasts 30 minutes, and the link keeps its IDs.
- **Linking needs proof of access.** Connecting, changing or resuming a link requires a fresh GitHub grant for its installation and repository. Pausing, removing and returning to Ready by Daylight remain available without a grant. Changing the source or the publish mode cancels pending runs and approvals. Removing a member deletes their grants and checked versions for the organization's projects, and their grant for creating new ones. A grant for one project, for personal projects or for an organization never works for another.
  - The OAuth `state` is a signed, short-lived cookie bound to the Discord session and to the project, or to the owner of the new projects.
  - The repository ID is pinned. A renamed repository keeps syncing, and a repository with a different ID behind the same name is refused (`repository_mismatch`).
- **Webhooks are authenticated** with `X-Hub-Signature-256` (HMAC-SHA-256, compared in constant time) before their body is parsed.
- **Content is pinned.** All files come from the run's pinned commit, by blob SHA.
- **Eligibility is re-checked when each run executes,** not only when the link is created. The check covers the responsible person's eligibility with MFA, and in an organization also their role and the organization's state.

### Error codes shown in runs

| Group | Codes |
|---|---|
| Configuration and access | `github_not_configured`, `installation_removed`, `installation_suspended`, `repository_mismatch`, `repository_access_lost`, `project_not_github_managed`, `project_inactive`, `responsible_not_manager`, `responsible_ineligible`, `org_suspended`, `org_representative_recheck_required` |
| Ref and release | `ref_not_found`, `ref_not_a_commit`, `release_not_found`, `release_not_published`, `release_branch_mismatch`, `older_release` |
| Content | `directory_not_found`, `tree_too_large`, `too_many_files`, `file_too_large`, `bundle_too_large`, `invalid_blob`, `invalid_encoding`, `missing_manifest`, `invalid_ruleset`, `invalid_version_tag` |
| Other | `project_changed`, `source_changed`, `link_paused`, `link_deleted`, `internal_error`; GitHub HTTP errors also come through with their own code |

## 2. Registering the GitHub App (manual, once)

Create the App under the GitHub account that operates the platform (**Settings → Developer settings → GitHub Apps → New GitHub App**).

| Setting | Value |
|---|---|
| Homepage URL | `https://ready-by-daylight.shena47.workers.dev` |
| Callback URL | `https://ready-by-daylight.shena47.workers.dev/api/github/callback` |
| Request user authorization (OAuth) during installation | **On** |
| Setup URL | leave empty; *Redirect on update* off |
| Webhook | Active, URL `https://ready-by-daylight.shena47.workers.dev/api/github/webhook`, with a random secret |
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

## 4. Database setup

The [initial D1 schema](../apps/api/migrations/0001_initial.sql) includes the GitHub sync tables and the `github` publication source, and [`0004_github_creation_grants.sql`](../apps/api/migrations/0004_github_creation_grants.sql) adds grants for creating projects. Apply all [migrations](deployment.md#apply-d1-migrations) before deploying the Worker. See the [development setup](../README.md#5-run-cloudflare-production-stack-locally) for older databases.
