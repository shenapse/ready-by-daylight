Last updated: 31 December 2026

This Privacy Policy ("Policy") explains how {{operator}} ("the Operator") collects, uses, stores, and deletes information about users of **Ready by Daylight** ("the Service").

## 1. Core Principles and Data We Do Not Store

The Service collects only the minimum data strictly necessary to provide its features and prevent abuse. **There is no advertising, no web analytics, and we never sell your data.**

In particular, the Service's servers **do not store**:
- Your Discord e-mail address itself (only the boolean flag indicating whether it is verified is used)
- Discord or GitHub OAuth access tokens
- Raw IP addresses (only keyed hashes are stored temporarily for rate limiting and duplicate-report prevention)
- Builds you only craft or validate in your browser (they are not sent to the server unless you save them to a watchlist)

## 2. Information We Collect and Why

### 2.1 Browsing, Build Crafting, and Reporting (No Account Required)
- **Human verification (Cloudflare Turnstile):** To block automated spam when you submit an abuse report without an account, the Service uses Cloudflare Turnstile. Cloudflare processes your IP address and technical browser information. Once verified, a cookie remembers that check for four hours.
- **Abuse prevention (rate limiting):** To limit excessive requests, the Service temporarily stores a keyed hash of your IP address along with request counts.
- **Abuse reports:** When you report content, the Service stores the selected category, your free-text details, a keyed IP hash (to prevent duplicates), and—if you are signed in—your account ID. Reports are used for moderation and record-keeping.
- **Build Sheet PNGs:** Exported PNGs embed the build configuration as metadata (`iTXt` chunk) so the build can be re-imported. Generation happens entirely in your browser, but anyone you share the image with can read that metadata. The same applies to images saved from a Build Gallery: withdrawing the gallery cannot erase images that people have already saved.

### 2.2 Discord Login and Eligibility Checks
- **Profile data:** The Service stores your Discord ID, username, display name, and avatar reference (hash) to identify your account and display you in collaborative spaces such as organization member lists.
- **Eligibility facts:** The Service stores your Discord account creation timestamp, e-mail verification flag, two-factor authentication (2FA) flag, bot/system account flag, and the time of your last confirmation. These are used to prevent spam and verify eligibility for protected features (including six-month re-confirmations).
- **Organization representative checks (optional):** When you verify a Discord server to register or maintain an organization, the Service stores only the **ID, name, and permission level of that single chosen server**—never your full server list.

### 2.3 Creating and Publishing Content & Organizations
- The Service stores projects, rulesets, temporary events, organization profiles, organization registration applications (including submitted evidence), and hashed invite links in order to provide, review, and publish the Service. Published content is visible to all visitors.
- **Build Watch:** The Service stores the builds you save to a watchlist (including titles, loadouts, opponents, player names you enter, notes, and external IDs and URLs), their change history and who made each change, members, notification webhook URLs (encrypted) and delivery results, and hashes of API tokens. These are used to check builds automatically when rules change and to notify you, and are visible only to the watchlist's members (or the organization's members). If you set up a webhook, build titles, violations and sheets that leave the gallery are sent to that destination.
- **Build Gallery:** When a watchlist's owner or an organization's manager publishes a gallery, the Service stores and publishes copies of the selected builds together with an optional publisher name. Galleries of organizations can also include an introduction, a website, a Discord invite link, and public descriptions. Anyone who has the link can view it without signing in:
  - Player names and dates are published only if you choose to show them. Change history, who made changes, members, notes, and external IDs and URLs are never published.
  - The publisher name, build titles, and an organization's texts are published exactly as written, so please do not include personal information in them.
  - Items that galleries can no longer show (such as logos, and descriptions or links in personal galleries) are not published. Any that you entered earlier remain stored until you publish the gallery again or delete the watchlist.
  - If the gallery uses an unlisted ruleset, visitors also see that ruleset's name and URL.
  - A gallery embedded in another website does not use your signed-in session. That website's own handling of data is governed by its policies.

### 2.4 GitHub App Sync
- When you link a repository, the Service stores your GitHub username, installation ID, repository ID and name, branch/directory settings, synced files, commit SHAs and commit messages, and sync history.
- The list of accessible repositories and your GitHub user ID fetched during repository selection are kept for **30 minutes only**, then deleted.

### 2.5 Remote MCP (OAuth 2.1 & Access Tokens)
- The Service stores the connection name, access scope (`read` or `edit`), expiration time, last-used timestamp, and only cryptographic hashes of tokens and authorization codes (never plaintext tokens).
- For OAuth 2.1 clients registered dynamically or via Client ID Metadata Documents, the Service stores client metadata such as client name and redirect URIs.
- Connected external apps or AI agents can read and edit the project you authorize. Their handling of that data is governed by each provider's own privacy policy.

### 2.6 Audit Logs
- Important actions—such as publishing, membership changes, GitHub link changes, moderation actions, and account deletion—are logged with the acting account and action details for security investigation, troubleshooting, and accountability.

## 3. Cookies and Browser Storage (`localStorage` and `sessionStorage`)

The Service uses only strictly necessary cookies. No tracking, advertising, or analytics cookies are used.

| Cookie | Purpose | Lifetime |
|---|---|---|
| `rbd_human` | Remembers human verification (Turnstile) for submitting abuse reports | 4 hours |
| `rbd_session` | Keeps you signed in | 7 days |
| `rbd_oauth_state` | CSRF protection for Discord login | 10 minutes |
| `rbd_github_state` | CSRF protection for GitHub linking | 10 minutes |

For convenience, your UI language, display preferences, in-progress build draft, and recently opened rulesets are stored in your browser's `localStorage`. This data is never sent to our servers and can be cleared anytime via your browser settings. The ruleset files you edit in the trial editor without an account are kept there too, and are sent to our servers only when you choose to save them as a project.

When you leave the Organizer page for a check with Discord, what you typed into the organization registration or representative check forms (including the server ID), the open tab, and your internal account ID are kept temporarily in your browser's `sessionStorage`, so that you can continue when you return. This data is used only within the same browser tab and is erased once the page has loaded it again or the tab is closed. What you typed is sent to our servers only when you run a check or submit a form, and only as far as that action needs it.

## 4. Service Providers, Third Parties, and International Transfers

The Service relies on the following third-party providers, which may process and store data outside your country of residence (including in the United States and across global networks):

- **Cloudflare, Inc.:** Infrastructure provider for hosting, database (D1), object storage (R2), queues, and Turnstile bot protection
- **Discord Inc.:** Authentication, eligibility and server-permission checks, and avatar delivery (when avatars are displayed, the viewer's browser requests them directly from Discord, transmitting the viewer's IP address to Discord)
- **GitHub, Inc.:** Repository syncing and webhook delivery when you use GitHub App sync

Except for these providers and where disclosure is required by law, we do not share your personal information with third parties.

## 5. Data Retention

| Data Category | Retention Period / Deletion Timing |
|---|---|
| Rate-limit counters (IP hash) | Automatically deleted on subsequent requests after ~2 hours |
| GitHub repository list & link candidates | Automatically expire and are deleted after 30 minutes |
| Preview share links | Expire 7 days after creation |
| GitHub webhook delivery records | Automatically deleted after 7 days |
| MCP tokens / OAuth grants | Kept until expiration (up to 90 days) or revocation |
| Temporary events | Automatically deleted after end date + grace period (default 14 days; shown on the event page) |
| Personal projects | Become inactive after 180 days of non-use and are automatically deleted 30 days later |
| Account profile & eligibility data | Kept until you delete your account |
| Watchlists (builds, history, webhooks, etc.) | Kept until the watchlist is deleted. Personal watchlists are also deleted with your account (the oldest history and delivery results are deleted beyond a set number) |
| Build galleries | No longer public as soon as you withdraw them. Copies and settings are kept for republishing until the watchlist is deleted; deleting a source build also deletes its copy |
| Audit logs & abuse reports | Retained as needed for security and moderation records (unlinked from your Discord account upon account deletion) |

## 6. Security Measures

To protect stored data against unauthorized access, loss, or alteration, the Operator implements the following technical safeguards:
- Cryptographically signed session cookies with `HttpOnly`, `SameSite=Lax`, and `Secure` (over HTTPS) attributes
- Hash-only storage for MCP tokens, invite tokens, share-link tokens, and rate-limiting IP keys
- Mandatory PKCE and refresh-token reuse detection for OAuth 2.1
- Scheduled automatic deletion of unreferenced R2 storage objects

## 7. Deleting Your Account

While signed in, you can delete your account at any time from **Organizers** → **Account and data**.

- **Deleted data:** Your profile, Discord server checks, personal projects, temporary events, personal watchlists and build galleries, MCP connections/tokens, and organization memberships are deleted. Associated files in R2 storage are typically purged within a few hours.
- **Retained data:** Rulesets, projects, and files belonging to an organization remain in that organization's space, unlinked from your account. Audit logs and abuse reports also remain, unlinked from your Discord account (free-text notes written by people remain as written).
- **Restrictions:** Organization owners must transfer ownership to another member first. Suspended accounts cannot self-delete (to prevent evading suspensions); contact the Operator instead.
- **Backups:** Copies contained in database backups disappear automatically when those backups expire.

## 8. Your Rights and Contact

Depending on applicable law (including Japan's Act on the Protection of Personal Information and, where applicable, GDPR or other local data-protection laws), you may have the right to request access to, correction of, deletion of, or restriction of processing of your personal data.

To submit a privacy inquiry or request, please join [our Discord community]({{contact}}) and either send a direct message to a member with the staff or administrator role, or contact us privately through Ticket Tool. We may ask you to verify your identity via your Discord account before fulfilling a request. Please do **not** post personal information in public Discord channels or on [GitHub Issues]({{issues}}).

## 9. Changes to This Policy

This Policy may be updated to reflect legal changes or updates to the data the Service stores. For material changes, we will provide advance notice on the site and publish the updated Policy on this page.
