# Organizer Eligibility Policy (Discord)

Every protected write is checked on the server (`apps/api/src/eligibility.ts`) against facts stored
from the user's last Discord OAuth confirmation. The web UI only mirrors the result.

## Requirements

| Capability | Who | Discord account age | 2FA (MFA) |
| :--- | :--- | :--- | :--- |
| `personal_project` | Everything that uses the server to author a personal ruleset: creating projects, upload, Remote MCP (**reading too**), GitHub, preview links, publishing | **180 days** | required for GitHub, and for a project that GitHub manages |
| `temporary_event` | Creating, updating and hotfixing temporary (unreviewed) events | **180 days** | optional |
| `org_application` | Applying for an organization | **360 days** | required |
| `org_owner` | Organization owner, incl. ownership-transfer targets | **360 days** | required |
| `org_manager` | Organization `admin` role | **90 days** | required |
| `org_collaborator` | Organization `editor` role | **7 days** | required only for direct publication (publish, hotfix, publishing settings) and for issuing preview links |
| `project_collaborator` | Joining [one project](projects.md#invited-editors) by invite, and editing its files | **7 days** | optional; invited editors never publish |

All capabilities also require:

- a **verified Discord e-mail** (the address itself is never stored),
- a non-bot, non-system account,
- no local suspension, and not owning a suspended organization,
- a Discord confirmation **within the last six calendar months** (e.g. confirmed Aug 31 → valid
  until Feb 28/29). This replaces any earlier 30/90-day refresh idea.

Account age is the exact number of whole elapsed days since the creation time encoded in the
Discord Snowflake ID (`(id >> 22) + 1420070400000`, computed with `BigInt`). `eligibleAt` is
`createdAt + N days`.

### No extra 24-hour re-login

The account facts follow the six-month reconfirmation only: applications, ownership transfers and
representative re-checks do **not** require a Discord re-login within the last 24 hours. Approval
re-validates the applicant against `org_owner` at the moment of approval (`409 applicant_ineligible`),
and a transfer checks both the current owner and the target against `org_owner`.

The 24-hour window applies only to **server checks** (`discord_guild_verifications`): a server check
linked to an application or an organization must be from the last 24 hours
(`409 guild_verification_required`), so that it reflects the management rights at that moment.

### Organization representative

An application must include:

- a **public contact URL** (Discord invite, website, social account),
- **activity evidence** (links to past events, brackets, announcements),
- representative proof, either
  - `discord_guild`: an OAuth check (scope `guilds`) of **one chosen server** where the applicant is
    the owner or has `ADMINISTRATOR` (0x8) or `MANAGE_GUILD` (0x20), done in the last 24 hours, or
  - `manual`: written evidence a reviewer checks.

A person always reviews the application; the reviewer sees the evidence, the server check and the
applicant's eligibility (at application and now). Approving a `discord_guild` application binds the
organization to that server (the **approved server**).

The representative verification belongs to the owner who proved it and is valid for six calendar
months. Without a current one (`missing`, `expired`, `owner_changed`), publishing and other important
writes in the organization stop (`403 org_representative_recheck_required`). In Build Watch that is only
the publication or update of a [Build Gallery](./build-watch.md). The owner re-verifies
with `POST /api/orgs/:slug/representative`:

| Submission | Result |
| :--- | :--- |
| Fresh check (24 h) of the **approved server**, by the current owner | Renewed immediately (`outcome: "verified"`) |
| Check of a **different** server | Waits for a reviewer (`outcome: "pending_review"`); confirming makes it the approved server |
| Any server check when the organization has **no approved server** (manually verified or legacy) | Waits for a reviewer |
| Manual evidence | Waits for a reviewer; any approved server stays bound |

While a re-check waits, the current verification (if any) stays valid until it lapses. Reviewers
work through `GET /api/admin/representative-rechecks` and
`POST /api/admin/organizations/:id/representative/review` with `{ decision, feedback, submittedAt }`.
`submittedAt` pins the decision to the submission on screen: a newer, withdrawn or reassigned one is
refused (`409 representative_review_stale`), and evidence is confirmed only while its submitter is
still the owner.

### Ownership transfer

`POST /api/orgs/:slug/transfer-ownership` changes the owner and, **in the same transaction**, clears
the old owner's representative verification and any pending re-check evidence (status becomes
`owner_changed`). The approved server stays bound, so the new owner can restore publishing with a
fresh check of that server, or submit other proof for review. The update is conditional on the
caller still being the owner (`409 ownership_changed`), and so are representative submissions; the
status also never counts a verification whose prover is not the current owner.

## What is protected, and what is not

Protected (server-side): every write to a personal project and every MCP request to one, temporary
event create/update/hotfix/non-remediation settings, organization
applications, invite creation, invite acceptance (by the invitee's role), GitHub authorization,
linking, resuming, manual sync and approval (with MFA; in organizations owners and managers, as
`org_owner`/`org_manager`), **every GitHub sync** (re-checked against the link's responsible person,
who must still qualify; otherwise the link pauses), publish, hotfix, non-remediation
ruleset settings, promotion to admin, ownership transfer, representative updates, and in organization
projects issuing or replacing preview links (with MFA for editors too: a link reaches outsiders), and
creating, uploading, restoring and Remote MCP `edit` tokens (by the member's role, without the MFA
requirement for editors, since nothing is published).

Always available: login, `/api/auth/me`, reading organizations/rulesets/versions/dumps, viewing,
exporting and deleting projects, revoking preview links, exporting and deleting temporary events, archiving / unlisting / withdrawing downloads, revoking invites, pausing
or unlinking GitHub links, rejecting GitHub changes, removing members, demoting admins to editors,
creating read-only Remote MCP tokens for organization projects, revoking Remote MCP tokens.
Removing or demoting the responsible manager pauses their GitHub links until another manager resumes
them (and becomes responsible). Removing a member also revokes, for that organization's projects only,
the invites and preview links they issued, their Remote MCP tokens, connections and pending codes, and
their GitHub grants; rejoining restores none of it.

Owning a personal project has no weaker tier: the seven days of `org_collaborator` apply only to editors that
an organization appointed, and only inside that organization, and those of `project_collaborator` only to the
one project that somebody was invited to. The local tools (`rbd`, `rbd serve`,
`rbd mcp`) need no account. Limits of projects and events are in [Projects](projects.md).

## Discord OAuth

| `purpose` | Scopes | Notes |
| :--- | :--- | :--- |
| `login` (default) | `identify email` | Creates/refreshes the user and stores the facts. |
| `reconfirm` | `identify email` | Requires a session; bound to it. |
| `guild` | `identify email guilds` | Requires a session and `guildId`; only this server is checked. |

The signed, 10-minute `rbd_oauth_state` cookie carries the `state` nonce, the purpose, the bound
user, the chosen server and the page to return to. For `reconfirm` and `guild`, the callback refuses (redirects with
`?discord=account_mismatch`) if Discord answers for a different Discord ID, and nothing is updated.
OAuth tokens are used only within the callback request and never stored; the guild list is never
stored — only one `discord_guild_verifications` row for the chosen server.

Callback results are shown via `?discord=<result>`: `reconfirmed`, `guild_verified`,
`guild_not_permitted`, `guild_not_found`, `account_mismatch`, `session_mismatch`, `cancelled`.

### Page to return to

`returnTo` names the page that the person started from, with its query, such as a Build Watch invite.
Only the pages listed in `RETURN_TO` are accepted (`apps/api/src/routes/auth.ts`, mirrored in
`apps/web/src/lib/returnTo.ts`), never another site, `/api` or `/embed`. The address travels in the
signed cookie and is checked again in the callback.

| `purpose` | Returns to | Without `returnTo` | `returnTo` not accepted |
| :--- | :--- | :--- | :--- |
| `login` | `returnTo` after a login; `/organizer?discord=cancelled` after a cancellation ([with `join`](#logging-in-to-join): see below) | `/organizer` | `400 invalid_request` |
| `reconfirm` | `returnTo` with `discord=<result>` added, also when cancelled or refused (`account_mismatch`, `session_mismatch`) | `/organizer?discord=<result>` | the same as without |
| `guild` | always `/organizer?discord=<result>`, where the input for the check is kept | — | ignored |

`returnTo` may have 3000 characters for `login` and 2800 for `reconfirm`, whose cookie also names the
user. A callback with a wrong or expired `state` (`400 invalid_state`) and a failure of Discord itself
(`502 discord_error`, except when logging in to join) redirect nowhere. A page with a re-confirm button calls
`useDiscordRedirectNotice`, which shows the result once and takes it out of the address.

### Logging in to join

The page of an invite (a project's, a watchlist's or an organization's) offers *Log in with Discord and join*: `returnTo` is that page, with `join=1`. The callback then accepts the invite on the server, right after it created the session.

| Result | Redirects to | `discord=` |
|---|---|---|
| Joined, or already in | The project, watchlist or organization | `joined`, `already_joined` |
| Invite expired, used, revoked or unknown | The invite's page, logged in | `join_gone` |
| Account does not meet the requirements | The invite's page, logged in | `join_ineligible` |
| Anything else, such as a full project | The invite's page, logged in, to try again | `join_failed` |
| Login cancelled or failed | The invite's page | `cancelled`, `login_failed` |

- The invite travels in the signed, `HttpOnly` state cookie, which works once and for 10 minutes. Discord never sees it.
- `join` counts only for a request from the site itself (`Sec-Fetch-Site: same-origin`). A link from elsewhere, or a browser without that header, only logs in, and the invite's page then asks.
- Accepting twice changes nothing: the second attempt finds the membership and does not use the invite up.

## Stored data (`apps/api/migrations/0001_initial.sql`)

- `users`: `discord_account_created_at`, `discord_email_verified`, `discord_mfa_enabled`,
  `discord_bot_or_system`, `discord_verified_at`. `NULL` means unknown → `discord_reconfirm_required`.
- `discord_guild_verifications`: user, Discord ID, guild ID/name, permission basis, timestamp.
- `org_registration_requests`: activity evidence, representative method/guild/basis/timestamp,
  manual evidence, applicant eligibility snapshot.
- `organizations`: current representative method/basis/verified-at/verified-by/reviewer, the approved
  server (`representative_guild_id`/`_name`, kept across transfers), `representative_owner_changed_at`,
  the pending re-check (`representative_pending_method`/`_evidence`/`_guild_id`/`_guild_name`/`_basis`/
  `_checked_at`/`_user_id`/`_at`) and reviewer feedback.

## API errors

`403 eligibility_unmet` / `403 target_eligibility_unmet` / `409 applicant_ineligible` include
`eligibility: { capability, eligible, unmet: [{ code, eligibleAt?, requiredDays?, currentDays? }],
requiredAccountAgeDays, accountAgeDays, mfaRequired, ageEligibleAt, verifiedAt, reconfirmBy }`.
Codes: `user_suspended`, `owns_suspended_organization`, `bot_or_system_account`,
`discord_reconfirm_required`, `discord_reconfirm_expired`,
`email_unverified`, `mfa_required`, `account_too_new`. The web UI localizes each code (en/ja).

`GET /api/auth/me` and `GET /api/auth/eligibility` return `discord` (facts, `reconfirmBy`),
`eligibility` (every capability) and recent `guildVerifications`.

## Development login

`POST /api/auth/dev-login` exists only when `APP_ENV=development` and `DEV_AUTH_BYPASS=true`. It
accepts simulated facts (`accountAgeDays` default 1095, `emailVerified`, `mfaEnabled`,
`verifiedDaysAgo`). `POST /api/auth/dev-guild-verify` records a server check without Discord, under
the same switches.

With the development login on, every page of the web app has an account switcher in the bottom left
corner. Besides the plain roles it offers the owner of a suspended organization, a suspended user, a
new account and one whose Discord check expired. **Add sample data** there (`POST /api/dev/seed`) adds
applications, reports, suspensions, a lapsed representative check, drafts, temporary events and Build
Watch watchlists to review (`apps/api/src/dev-seed.ts`). It adds only what is missing, so it can run
again.

Two galleries have fixed addresses and need no login to view: `/gallery/dev-showcase` shows every kind
of sheet with an organization's profile, `/gallery/dev-anonymous` is a person's, anonymous and with
violations collapsed. The Gallery tab of **Gallery showcase** (organizer account) also has changes
waiting to be published. That of **Fog Squad** (applicant account) has an unverified name, and content
from before it was ruled out for people.

## Rollout

1. Apply the migration: `wrangler d1 migrations apply ready-by-daylight-db --remote`.
2. In the Discord developer portal, keep the redirect URI; the app now requests `identify email`
   (plus `guilds` only for server checks). No new secrets are needed.
3. Deploy. Existing users have no facts, so protected writes answer `discord_reconfirm_required`
   until they log in again or press **Re-confirm with Discord**. Logging in and reading keep working.
4. Existing organizations have no representative verification and no approved server: their owners
   submit a server check or manual evidence, which a reviewer confirms in the admin console, before
   publishing again. After that, checks of the confirmed server renew automatically.
   Pending applications created before the migration lack evidence: reject them with feedback and
   ask applicants to reapply.
