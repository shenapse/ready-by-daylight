# Remote MCP — LLM Draft Editing

Remote MCP is the standard way to edit a ruleset with an LLM agent (Claude Code, Cursor, Codex, Claude Desktop or any MCP client). The agent connects to the production site — the same Cloudflare Worker that serves the web app and `/api/*` — and edits a **shared draft** stored on the server. Nobody installs or runs anything locally, and **MCP never publishes**: an organizer reviews the draft and publishes it on the website.

The local alternatives stay available for organizers who keep rules in Git: the `rbd` CLI and the local stdio MCP server (`rbd mcp <dir>`), which offer the same tools against a folder (see the README). The Docker image and Compose file were retired; run the local tools with Node.js 22+.

---

## 1. Connecting an agent

### With OAuth (recommended)

Apps that implement the [MCP authorization specification](https://modelcontextprotocol.io/specification/latest/basic/authorization) — claude.ai and Claude Desktop custom connectors, Claude Code, Cursor and others — need only the URL `https://<your-site>/api/mcp`:

- **claude.ai / Claude Desktop:** Settings → Connectors → *Add custom connector*, and paste the URL.
- **Claude Code:** `claude mcp add --transport http ready-by-daylight https://<your-site>/api/mcp`, then `/mcp` to sign in.
- **JSON-configured clients:** `{ "mcpServers": { "ready-by-daylight": { "type": "http", "url": "https://<your-site>/api/mcp" } } }`.

The app opens the site's consent page (`/oauth/consent`). Log in (Discord) if needed, check the app's name and the address it returns to, then choose the organization, the ruleset draft (an existing ruleset or a new slug), `edit` or `read` access and a lifetime of 1–90 days, and approve. The connection then appears under **Organizer → Remote MCP** marked *OAuth*, where you (or an owner or manager) can revoke it.

### With a token

For clients that cannot sign in with OAuth:

1. Log in and open **Organizer → Remote MCP** for your organization.
2. Enter the ruleset slug (an existing ruleset, or a new slug to draft a ruleset before its first publication).
3. Create a token: a name, `edit` (edit the draft) or `read` (read only), and a lifetime of 1–90 days (30 by default).
4. Copy the command shown once with the token, for example:

```bash
claude mcp add --transport http rbd-night-league-main https://<your-site>/api/mcp \
  --header "Authorization: Bearer rbd_mcp_..."
```

Clients configured with JSON use:

```json
{
  "mcpServers": {
    "rbd-night-league-main": {
      "type": "http",
      "url": "https://<your-site>/api/mcp",
      "headers": { "Authorization": "Bearer rbd_mcp_..." }
    }
  }
}
```

The endpoint is `<PUBLIC_BASE_URL>/api/mcp` (the request's origin when `PUBLIC_BASE_URL` is not set).

## 2. Protocol

- **Transport:** MCP Streamable HTTP, stateless. `POST /api/mcp` takes one JSON-RPC message (or a batch) and answers with `application/json`; notifications get `202 Accepted`. There are no sessions and no server-initiated streams: `GET` and `DELETE` answer `405`.
- **Protocol versions:** `2025-06-18`, `2025-03-26` and `2024-11-05` (the newest is offered when the client asks for an unknown one).
- **Tools and resources:** exactly those of the local `rbd mcp` — `catalog_search`, `workspace_status`, `workspace_validate`, `read_workspace_file`, `explain_killer_rules`, `check_build`, the `mutate_*` tools, `diff_workspace` and `export_rulebook`, plus the `rbd://workspace/*` resources. They are defined once in `@rbd/mcp` and shared by both servers.
- **Baseline:** `diff_workspace` compares the draft with the version that is live on the site, hotfix included — the same comparison that the publication review makes. Before the first publication it compares with nothing.
- **Size limits:** a draft obeys the upload limits of `@rbd/core` (`BUNDLE_LIMITS`), so a draft can always be loaded into the publish form.
- **Rate limit:** 240 requests per minute per client IP.

## 3. Drafts

- One shared draft per organization ruleset (`ruleset_drafts`, unique on organization and ruleset slug). Every member with an `edit` token for that ruleset edits the same draft, and the Organizer page shows who changed it last.
- Each organization can have up to 10 active drafts. A draft expires seven days after creation, the last change or a reset. Reads, previews and edits that leave the files unchanged do not extend its lifetime. The Organizer page shows the deadline. The hourly job removes expired rows and queues their ZIPs for deletion.
- Publishing through the web or GitHub removes the draft for that ruleset only if its source files match the published files exactly. Hotfixes leave drafts intact.
- Reading never creates a draft: until the first edit, the tools see the live version (or a starter ruleset for a new slug) at revision `0`. The first edit creates the draft from it.
- Each edit reads the latest revision, applies the comment-preserving `@rbd/core` mutator, stores a new zip in R2 and advances the revision in D1 only if nobody else did meanwhile. A losing edit is retried from the new revision (up to three times), so simultaneous edits are all kept; superseded zips are deleted.
- The Organizer page shows the revision, diagnostics, whether the draft differs from the live version, how many entries the publication review would ask about, and whether another version became live after the draft started (`behindLive`). It can:
  - **Load into publish form:** the draft's files become the staged bundle of the Publish tab, which previews, reviews (newly allowed content and relaxed restrictions need the usual acknowledgement) and publishes them like an uploaded zip.
  - **Reset to live version:** starts the draft over from the live version.
  - **Discard draft:** deletes it (always allowed).

## 4. OAuth 2.1 authorization

The Worker is both the MCP server (the OAuth *resource server*) and its *authorization server*, at the same origin. It follows the MCP authorization specification (2025-06-18 through 2026-07-28):

| Piece | Implementation |
| --- | --- |
| Discovery | `GET /.well-known/oauth-protected-resource/api/mcp` (and the root form) — RFC 9728, `resource` = `<origin>/api/mcp`, `authorization_servers` = `[<origin>]`. `GET /.well-known/oauth-authorization-server` — RFC 8414, issuer `<origin>`. A `401` from `/api/mcp` carries `WWW-Authenticate: Bearer realm="rbd-mcp", resource_metadata="…", scope="mcp:read mcp:edit"`. |
| Clients | Public clients only (`token_endpoint_auth_method: none`). **Client ID Metadata Documents** (`client_id_metadata_document_supported: true`): an HTTPS `client_id` URL with a path and a domain name (no IP addresses, `localhost` or single-label hosts) is fetched without following redirects, at most 10 KB, 5 s timeout; its `client_id` must equal the URL, it must name `client_name` and safe `redirect_uris`; cached per `Cache-Control` (5 minutes to 24 hours). **Dynamic Client Registration** (`POST /api/oauth/register`, RFC 7591, deprecated by MCP but kept for compatibility), rate-limited, unused registrations removed after 30 days. |
| Redirect URIs | HTTPS, `http` on `localhost`/`127.0.0.1`/`[::1]` (any port at authorization time, RFC 8252), or a native app's private scheme (e.g. `cursor://`); never `javascript:`, `data:`, `file:` and the like, fragments or credentials. Compared exactly otherwise. An unknown client or unregistered redirect is reported on the site, never redirected to. |
| Authorization | `GET /api/oauth/authorize`: `response_type=code`, PKCE `S256` required, `scope` of `mcp:read` / `mcp:edit` (`mcp:edit` includes reading; none means both may be offered), `resource` must be `<origin>/api/mcp` (RFC 8707). The validated request is signed (15 minutes) and handed to `/oauth/consent`. Responses carry `state` and `iss` (RFC 9207). |
| Consent | A logged-in person picks the organization (any role), ruleset draft, access (never more than requested) and lifetime (≤ 90 days). The page shows the client's name, whether its domain is verified (metadata document) or self-registered, and the redirect host, with an extra warning for loopback redirects. `edit` needs an active organization and the usual Discord eligibility, as for tokens. The page refuses to run inside a frame (`frame-ancestors 'none'` too). |
| Tokens | `POST /api/oauth/token` (form-encoded): codes are single-use (5 minutes) and bound to client, redirect URI, PKCE verifier and resource; a reused code revokes the grant it produced. Access tokens `rbd_oat_…` last 1 hour, refresh tokens `rbd_ort_…` are rotated on every use and a replayed one revokes the grant (OAuth 2.1 §4.3.1). A refresh can narrow but never widen the scope. Only SHA-256 hashes are stored. `POST /api/oauth/revoke` (RFC 7009) revokes the grant. |
| Grants | An `mcp_tokens` row with `client_id`: same checks as a token on every request (unrevoked, unexpired, owner not suspended and still a member, organization not suspended for edits) and the same limit of 10 active per person and organization. Approving the same client for the same draft again replaces its previous grant. |

The token, registration, revocation and metadata endpoints allow CORS from any origin without credentials; `/api/mcp` itself still refuses browser cross-origin requests.

## 5. Security model

- **Authentication:** OAuth access tokens (above) or `Authorization: Bearer rbd_mcp_…` tokens. Only SHA-256 hashes (and a short display prefix of manual tokens) are stored; a token is shown once. Missing or invalid tokens get `401` with the `WWW-Authenticate` challenge above.
- **Separation of privileges:** a token names one organization, one ruleset slug and `read` or `edit`. It reaches only `POST /api/mcp` — never sessions, publishing, hotfixes, settings, invites or GitHub links. `read` tokens do not list the `mutate_*` tools and calls to them are refused. Edits are also refused while the organization is suspended.
- **Live checks on every request:** the token must be unrevoked and unexpired, its owner must not be suspended and must still be a member of the organization. Removing a member or suspending an account cuts their tokens off immediately.
- **Issuing tokens:** any member can create tokens for themselves (at most 10 active per organization). `edit` tokens require an active organization and the same Discord eligibility as other organization writes (no MFA requirement, since nothing is published). Members see and revoke their own tokens; owners and managers see and revoke everyone's in the organization. Creation, revocation, draft resets and discards are written to `audit_logs`.
- **No publishing over MCP:** no tool publishes, acknowledges a review or changes visibility. Publishing stays a human action on the Organizer page, with the publication review in front of it.
- **Untrusted content:** as in the local server, the instructions tell agents that names, notes, changelogs and YAML comments are untrusted organizer data, and free text in tool output is wrapped in `organizerText`.
- **Browsers:** requests with an `Origin` header from another site are refused (`403`); there is no CORS, so web pages cannot use a token.

## 6. Operations

- Initialize a fresh D1 database with [the initial schema](../apps/api/migrations/0001_initial.sql) before deployment. It includes the draft and OAuth tables and both R2 cleanup triggers. See the [development setup](../README.md#5-run-cloudflare-production-stack-locally) for older databases.
- **Set `PUBLIC_BASE_URL`** to the public origin (e.g. `https://rbd.example.com`). It is the OAuth issuer and resource identifier: clients reject metadata whose `issuer` differs from the URL they fetched, and tokens are bound to `<PUBLIC_BASE_URL>/api/mcp`.
- `wrangler.jsonc` runs the Worker first for `/.well-known/*` (OAuth discovery) besides `/api/*`. `/oauth/consent` is a page of the web app.
- Draft zips live in the existing R2 bucket under `orgs/<orgId>/drafts/<draftId>/`.
- **R2 cleanup:** D1 triggers list a draft's zip in `r2_pending_deletions` whenever the draft row disappears — on expiry, matching publication, manual discard, or by the `ON DELETE CASCADE` when an organization row is deleted (organizations are deleted only by an operator in D1; nothing in the app deletes them) — and when a draft moves to a new revision (kept 10 minutes for readers of the old one). Each write lists its new zip before uploading and unlists it in the transaction that commits the row, so uploads whose commit fails or loses a race are cleaned up as well (after 1 hour). The hourly cron deletes due keys in batches, never one that a draft still uses, and keeps failed ones with `attempts`/`last_error` for the next run. To check: `SELECT reason, COUNT(*), MAX(attempts) FROM r2_pending_deletions GROUP BY reason`.
- The hourly cron also removes expired OAuth codes and tokens and client registrations unused for 30 days.
