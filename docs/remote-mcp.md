# Remote MCP — LLM Editing

Remote MCP is the standard way to edit a ruleset with an LLM agent (Claude Code, ChatGPT, Codex, Gemini, Claude Desktop or any MCP client). The agent connects to the production site — the same Cloudflare Worker that serves the web app and `/api/*` — and edits one [project](projects.md), personal or of an organization, on the server. Nobody installs or runs anything locally, and **MCP never publishes**: a person reviews the project and publishes it on the website.

The local alternatives stay available for organizers who keep rules in Git: the `rbd` CLI and the local stdio MCP server (`rbd mcp <dir>`), which offer the same tools against a folder (see the README). The Docker image and Compose file were retired; run the local tools with Node.js 22+.

---

## 1. Connecting an agent

### With OAuth (recommended)

Apps that implement the [MCP authorization specification](https://modelcontextprotocol.io/specification/latest/basic/authorization) — claude.ai and Claude Desktop custom connectors, Claude Code, ChatGPT, Codex, Gemini and others — need only the URL `https://ready-by-daylight.shena47.workers.dev/api/mcp`:

- **claude.ai / Claude Desktop:** Settings → Connectors → *Add custom connector*, and paste the URL.
- **Claude Code:** `claude mcp add --transport http ready-by-daylight https://ready-by-daylight.shena47.workers.dev/api/mcp`, then `/mcp` to sign in.
- **ChatGPT (web):** on `chatgpt.com/plugins`, select + → *Add custom MCP server*, paste the URL, choose *OAuth*, then create and install the plugin.
- **Codex:** `codex mcp add ready-by-daylight --url https://ready-by-daylight.shena47.workers.dev/api/mcp`, then `codex mcp login ready-by-daylight`.
- **Gemini:** `agy mcp add ready-by-daylight https://ready-by-daylight.shena47.workers.dev/api/mcp` (Antigravity CLI), then `/mcp` to sign in.
- **JSON-configured clients:** `{ "mcpServers": { "ready-by-daylight": { "type": "http", "url": "https://ready-by-daylight.shena47.workers.dev/api/mcp" } } }`.

The app opens the site's consent page (`/oauth/consent`). Log in (Discord) if needed, check the app's name and the address it returns to, then choose the project, `edit` or `read` access and a lifetime of 1–90 days, and approve. Create the project first under **Projects** if there is none. The connection then appears on the project's **Remote MCP** tab marked *OAuth*, where you (or an owner or manager of the organization) can revoke it.

### With a token

For clients that cannot sign in with OAuth:

1. Log in, open **Projects**, and open or create the project.
2. On its **Remote MCP** tab, create a token: a name, `edit` or `read` (read only), and a lifetime of 1–90 days (30 by default).
3. Copy the command shown once with the token, for example:

```bash
claude mcp add --transport http rbd-night-league-main https://ready-by-daylight.shena47.workers.dev/api/mcp \
  --header "Authorization: Bearer rbd_mcp_..."
```

Clients configured with JSON use:

```json
{
  "mcpServers": {
    "rbd-night-league-main": {
      "type": "http",
      "url": "https://ready-by-daylight.shena47.workers.dev/api/mcp",
      "headers": { "Authorization": "Bearer rbd_mcp_..." }
    }
  }
}
```

The endpoint is `<PUBLIC_BASE_URL>/api/mcp` (the request's origin when `PUBLIC_BASE_URL` is not set).

## 2. Protocol

- **Transport:** MCP Streamable HTTP, stateless. `POST /api/mcp` takes one JSON-RPC message (or a batch) and answers with `application/json`; notifications get `202 Accepted`. There are no sessions and no server-initiated streams: `GET` and `DELETE` answer `405`.
- **Protocol versions:** `2025-06-18`, `2025-03-26` and `2024-11-05` (the newest is offered when the client asks for an unknown one).
- **Tools and resources:** exactly those of the local `rbd mcp` — `catalog_search`, `workspace_status`, `workspace_validate`, `read_workspace_file`, `explain_killer_rules`, `check_build`, the `mutate_*` tools, `diff_workspace` and `export_rulebook`, plus the `rbd://workspace/*` resources and `rbd://reference/schema`, a reference of the file format and every diagnostic code for agents. They are defined once in `@rbd/mcp` and shared by both servers.
- **Baseline:** for an organization project, `diff_workspace` compares with the files of the version that is live on the site. Its hotfix is left out, because it stays in force whatever is published; the publication review on the website covers both together. For a personal project it compares with the baseline chosen on the website, or else the event published last. Without either it compares with nothing.
- **Size limits:** those of the project (personal 2 MiB, organization 8 MiB) and the upload limits of `@rbd/core` (`BUNDLE_LIMITS`).
- **Rate limit:** 240 requests per minute, per client IP and per account.

## 3. What an edit does

- A connection reaches exactly one project. Members of an organization with `edit` access to the same project edit the same files.
- Each edit reads the newest revision, applies the comment-preserving `@rbd/core` mutator, stores a new snapshot and advances the revision only if nobody else did meanwhile. A losing edit is retried from the new revision (up to three times), so simultaneous edits are all kept.
- `mutate_group_delete` answers with what would go and saves nothing until it is called again with `confirm: true`, so that the agent can ask the user first.
- `mutate_batch` applies 1–50 edits (`{ type, input }`, as the single tools take them) in order and stores one snapshot. If one fails, nothing is stored and the error names its `operationIndex`. `group_delete` (which needs the user's consent), `repair_file` and another `batch` are refused inside it.
- `mutate_repair_file` replaces the text of one existing file that has a `yaml_syntax_error`, `schema_violation`, `unknown_key` or `misplaced_key` error. The other tools refuse a file with a syntax error; one with another of these errors they still edit, but cannot always correct. §5 lists its limits.
- There is no limit on the number of edits, and organization projects do not expire. Each call counts as use of a personal project ([inactivity](projects.md#7-inactive-personal-projects)).
- Edits may leave errors. The project page shows them and keeps the last version without errors for previews; publishing waits until the newest files are valid.
- **While GitHub manages the project, MCP is read-only**, whatever the token says. Moving a project to GitHub, changing its GitHub repository, branch or directory, and returning it to Ready by Daylight revoke **every** token, connection and pending authorization code, `read` included: authorize agents again. Pushes and syncs keep them.

## 4. OAuth 2.1 authorization

The Worker is both the MCP server (the OAuth *resource server*) and its *authorization server*, at the same origin. It follows the MCP authorization specification (2025-06-18 through 2026-07-28):

| Piece | Implementation |
| --- | --- |
| Discovery | `GET /.well-known/oauth-protected-resource/api/mcp` (and the root form) — RFC 9728, `resource` = `<origin>/api/mcp`, `authorization_servers` = `[<origin>]`. `GET /.well-known/oauth-authorization-server` — RFC 8414, issuer `<origin>`. A `401` from `/api/mcp` carries `WWW-Authenticate: Bearer realm="rbd-mcp", resource_metadata="…", scope="mcp:read mcp:edit"`. |
| Clients | Public clients only (`token_endpoint_auth_method: none`). **Client ID Metadata Documents** (`client_id_metadata_document_supported: true`): an HTTPS `client_id` URL with a path and a domain name (no IP addresses, `localhost` or single-label hosts) is fetched without following redirects, at most 10 KB, 5 s timeout; its `client_id` must equal the URL, it must name `client_name` and safe `redirect_uris`; cached per `Cache-Control` (5 minutes to 24 hours). **Dynamic Client Registration** (`POST /api/oauth/register`, RFC 7591, deprecated by MCP but kept for compatibility), rate-limited, unused registrations removed after 30 days. |
| Redirect URIs | HTTPS, `http` on `localhost`/`127.0.0.1`/`[::1]` (any port at authorization time, RFC 8252), or a native app's private scheme (e.g. `cursor://`); never `javascript:`, `data:`, `file:` and the like, fragments or credentials. Compared exactly otherwise. An unknown client or unregistered redirect is reported on the site, never redirected to. |
| Authorization | `GET /api/oauth/authorize`: `response_type=code`, PKCE `S256` required, `scope` of `mcp:read` / `mcp:edit` (`mcp:edit` includes reading; none means both may be offered), `resource` must be `<origin>/api/mcp` (RFC 8707). The validated request is signed (15 minutes) and handed to `/oauth/consent`. Responses carry `state` and `iss` (RFC 9207). |
| Consent | A logged-in person picks one of their projects, access (never more than requested; only `read` while GitHub manages the project) and lifetime (≤ 90 days). The page shows the client's name, whether its domain is verified (metadata document) or self-registered, and the redirect host, with an extra warning for loopback redirects. The requirements are those for creating a token (§5). The page refuses to run inside a frame (`frame-ancestors 'none'` too). |
| Tokens | `POST /api/oauth/token` (form-encoded): codes are single-use (5 minutes) and bound to client, redirect URI, PKCE verifier and resource; a reused code revokes the grant it produced. Access tokens `rbd_oat_…` last 1 hour, refresh tokens `rbd_ort_…` are rotated on every use and a replayed one revokes the grant (OAuth 2.1 §4.3.1). A refresh can narrow but never widen the scope. Only SHA-256 hashes are stored. `POST /api/oauth/revoke` (RFC 7009) revokes the grant. |
| Grants | An `mcp_tokens` row with `client_id`: same checks as a token on every request (§5) and the same limit of 10 active per person and project. Approving the same client for the same project again replaces its previous grant. |

The token, registration, revocation and metadata endpoints allow CORS from any origin without credentials; `/api/mcp` itself still refuses browser cross-origin requests.

## 5. Security model

- **Authentication:** OAuth access tokens (above) or `Authorization: Bearer rbd_mcp_…` tokens. Only SHA-256 hashes (and a short display prefix of manual tokens) are stored; a token is shown once. Missing or invalid tokens get `401` with the `WWW-Authenticate` challenge above.
- **Separation of privileges:** a token names one project and `read` or `edit`. It reaches only `POST /api/mcp` — never sessions, publishing, hotfixes, settings, invites, preview links or GitHub. `read` tokens do not list the `mutate_*` tools and calls to them are refused.
- **Live checks on every request:** the token must be unrevoked and unexpired, and its owner must not be suspended and must still have access to the project.
  - *Personal projects:* the owner must meet the full `personal_project` requirements on every request, **for reading too**: Discord account of 180 days, verified e-mail, confirmation within six months. An inactive project is refused.
  - *Invited editors of a personal project:* while its owner's account is suspended, an `edit` token can only read. It edits again once the account is restored.
  - *Organization projects:* edits need an active organization and the member's role requirements. When these are no longer met, an `edit` token can only read. Removing a member or suspending an account cuts their tokens off immediately. A removed member's tokens, connections and pending codes for the organization's projects are revoked for good, so rejoining does not bring them back.
- **Issuing tokens:** at most 10 active per person and project. Personal tokens need `personal_project` for `read` and `edit`. In an organization any member can create `read` tokens, and `edit` tokens need the role requirements (no MFA for editors, since nothing is published). Members see and revoke their own tokens; owners and managers see and revoke everyone's in the organization. Creation and revocation are written to `audit_logs`.
- **No publishing over MCP:** no tool publishes, acknowledges a review or changes visibility (`allow_text_export` and `allow_data_download` included). `mutate_manifest` takes only the name and description: the slug stays with the project, whose organization publishes the ruleset under it. `mutate_changelog` writes the draft's `changelog/` files, which become public only when somebody publishes. Publishing stays a human action on the project page, with the publication review in front of it.
- **Repairing files is not free writing:** `mutate_repair_file` is checked against the newest files inside the same transaction that stores the edit. It refuses files that have no structural error, files that do not exist or are not part of the layout, and new text that is over the size limits or still has a structural error, so a repaired file cannot be written that way again. It **never writes `manifest.yaml`**, in whatever state: while the manifest is broken, nothing says reliably which slug and visibility it had, so comparing them could not protect them. A person corrects a broken manifest on the website (or in the local folder). Within a file that is broken, the agent decides the whole text; `diff_workspace` and the publication review show what that changes.
- **Batches add no privileges:** every operation passes the schema and checks of its own tool, and `read` tokens see neither tool.
- **Untrusted content:** as in the local server, the instructions tell agents that names, notes, changelogs and YAML comments are untrusted organizer data, and free text in tool output is wrapped in `organizerText`.
- **Browsers:** requests with an `Origin` header from another site are refused (`403`); there is no CORS, so web pages cannot use a token.

## 6. Operations

- Initialize a fresh D1 database with [the initial schema](../apps/api/migrations/0001_initial.sql) before deployment. It includes the project and OAuth tables and the R2 cleanup triggers. See the [development setup](../README.md#5-run-cloudflare-production-stack-locally) for older databases.
- **Set `PUBLIC_BASE_URL`** to the public origin (e.g. `https://ready-by-daylight.shena47.workers.dev`). It is the OAuth issuer and resource identifier: clients reject metadata whose `issuer` differs from the URL they fetched, and tokens are bound to `<PUBLIC_BASE_URL>/api/mcp`.
- `wrangler.jsonc` runs the Worker first for `/.well-known/*` (OAuth discovery) besides `/api/*`. `/oauth/consent` is a page of the web app.
- Project snapshots live in the existing R2 bucket under `projects/<projectId>/`.
- **R2 cleanup:** a D1 trigger lists a snapshot's zip in `r2_pending_deletions` whenever its row disappears: when it leaves the project's [history](projects.md#history) (kept 10 minutes for readers of the old one), or when its project, organization or owner is deleted. Each write lists its new zip before uploading and unlists it in the transaction that commits the row, so uploads whose commit fails or loses a race are cleaned up as well (after 1 hour). The hourly cron deletes due keys in batches, never one that a snapshot still uses, and keeps failed ones with `attempts`/`last_error` for the next run. To check: `SELECT reason, COUNT(*), MAX(attempts) FROM r2_pending_deletions GROUP BY reason`.
- The hourly cron also removes expired OAuth codes and tokens and client registrations unused for 30 days.
