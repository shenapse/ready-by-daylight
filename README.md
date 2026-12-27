# Ready by Daylight (`rbd`)

**Ready by Daylight** is a UX-first, strictly data-driven competitive balancing and build-verification platform for *Dead by Daylight* (DbD) — a clean-sheet overhaul of *Balanced by Daylight*.

---

## Highlights

- **Desktop & Mobile Comfort:** Responsive high-density desktop grids paired with thumb-friendly mobile bottom-sheet slot pickers and `<1ms` live build validation.
- **Multi-Language UI & Official DbD Locales:** Ships English (`en`) and Japanese (`ja`) UI out of the box with 14 official DbD game-entity locale overlays (`en`, `ja`, `ko`, `fr`, `de`, `es`, `pt-BR`, `ru`, `pl`, `zh-Hans`, `zh-Hant`, `it`, `tr`, `th`) and a 1-file PR surface for new translations.
- **Lossless Build Sheet PNGs (`@rbd/sheet`):** Client-side Canvas 2D infographic cards for **Killer** builds and **Survivor** builds of 1 to 4 players, carrying the service's logo and address and embedding compressed build metadata inside a standard **PNG `iTXt` chunk (`rbd:build.v1`)** so dropping any Build Sheet PNG back onto the site restores the editable build.
- **Human-Readable Multi-File YAML Balancing (`@rbd/core`):** One file per semantic scope, with killer groups that may overlap (`manifest.yaml`, `pool.yaml`, `general.yaml`, `groups/assignment.yaml`, `groups/<group>.yaml`, `killers/<killer>.yaml`, `changelog/*.md`) with comment-preserving YAML CST mutations and legacy *Balanced by Daylight* JSON import.
- **Remote MCP for LLM Editing (`@rbd/mcp` + `@rbd/api`):** The standard way to edit balancing in natural language. claude.ai, Claude Code, ChatGPT, Codex, Gemini or any MCP client connects to `https://ready-by-daylight.shena47.workers.dev/api/mcp` (Streamable HTTP) — signing in with OAuth 2.1 (the MCP authorization spec: PKCE, consent on the site) or with a token from the project page — and edits one **project** on the server with comment-preserving tools. Tokens (`read` or `edit`) are bound to one project, expire, and stop working when their owner loses access. MCP never publishes: a person reviews the project and publishes it on the website.
- **Projects:** Personal and organization workspaces that keep a ruleset's files apart from what is published. Edit rules on the website, upload, connect an agent or GitHub, preview, compare, share a seven-day preview link, and publish temporary events (personal) or the organization's ruleset. See [Projects](docs/projects.md).
- **Local CLI & stdio MCP (`@rbd/sandbox`):** For organizers who keep rules in Git: the `rbd` CLI, a local **stdio MCP server** (`rbd mcp <dir>`) with the same tools, and the local browser studio (`rbd serve`): edit through its HTTP MCP endpoint (or any editor), and review effective rules, provenance and exceptions, diagnostics, visual diffs and test builds in the browser, kept current by `chokidar` live file watching. The studio is review-only. The public site shows the same review of a sample league, before and after an example MCP edit, with no login or install.
- **Cloudflare-Native Production Platform (`@rbd/api` + `@rbd/web`):** Cloudflare Workers + Hono + D1 + R2 + public pages that need no login or check (cacheable reads, with Turnstile only on anonymous writes such as abuse reports), Discord OAuth2, Admin/Reviewer org approval workflow, collaborator invite links, server-enforced public visibility projections, emergency hotfixes, and a read-only **GitHub App sync** (a push updates the project and a person publishes it; organizations can opt into publishing pushes or releases automatically, with human approval for anything newly allowed). There are no machine publishing keys, and MCP never publishes.

---

## Documentation

- [System Architecture](docs/architecture.md)
- [Balancing Rules for Tournament Organizers](docs/balancing-rules.md)
- [Multi-File YAML Balancing Schema (`v3`)](docs/balancing-schema.md)
- [Projects: files, previews, publishing](docs/projects.md)
- [Remote MCP (LLM editing)](docs/remote-mcp.md)
- [GitHub App Sync](docs/github-app-sync.md)
- [Organizer Eligibility](docs/organizer-eligibility.md)
- [Translator & Internationalization (`i18n`) Guide](docs/i18n-guide.md)

---

## Repository Layout

```text
ready-by-daylight/
├── packages/
│   ├── catalog/         # @rbd/catalog — 700+ DbD entities, 14 game locales, fuzzy search, SVG icons
│   ├── core/            # @rbd/core — Multi-file YAML compiler, CST mutator, validator, diff, BBD importer
│   ├── mcp/             # @rbd/mcp — MCP tools & JSON-RPC handler shared by Remote MCP and `rbd mcp`
│   └── sheet/           # @rbd/sheet — PNG iTXt metadata codec & Canvas 2D Build Sheet renderer
├── apps/
│   ├── api/             # @rbd/api — Cloudflare Workers Hono API (D1, R2, Turnstile, Discord OAuth2, Remote MCP)
│   ├── web/             # @rbd/web — React 19 + Vite + TanStack Router + Tailwind CSS v4 frontend
│   ├── docs/            # @rbd/docs — Documentation site for ruleset authors (Astro Starlight), served at /docs/
│   └── sandbox/         # @rbd/sandbox — `rbd` CLI, local stdio MCP server, local studio server & watcher
└── examples/
    └── sample-league/   # Reference multi-file YAML competitive balancing workspace
```

---

## Quick Start

### 1. Install & Verify

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm i18n:check
pnpm build
```

### 2. Edit Balancing with an LLM Agent (Remote MCP — recommended)

Apps that sign in with OAuth need only the URL `https://ready-by-daylight.shena47.workers.dev/api/mcp`: add it as a custom connector in claude.ai / Claude Desktop or as a custom MCP server in ChatGPT, or run

```bash
claude mcp add --transport http ready-by-daylight https://ready-by-daylight.shena47.workers.dev/api/mcp   # then /mcp to sign in
codex mcp add ready-by-daylight --url https://ready-by-daylight.shena47.workers.dev/api/mcp            # then codex mcp login ready-by-daylight
agy mcp add ready-by-daylight https://ready-by-daylight.shena47.workers.dev/api/mcp                    # Gemini (Antigravity CLI), then /mcp to sign in
```

Create a project under **Projects** first. The site asks you to log in and approve the connection, choosing the project and `read` or `edit` access. For clients without OAuth, open the project's **Remote MCP** tab and create a token (`edit` or `read`, up to 90 days). The token is shown once together with the command for your client:

```bash
claude mcp add --transport http rbd-night-league-main https://ready-by-daylight.shena47.workers.dev/api/mcp \
  --header "Authorization: Bearer rbd_mcp_..."
```

The agent edits the project, which is never public by itself. Preview it on the project page, then review and publish it on the **Publish** tab. See [Remote MCP](docs/remote-mcp.md).

### 3. Work Locally (optional): Studio, MCP and CLI

Edit through MCP, review in the browser. Run the local studio and its HTTP MCP endpoint against a folder (Node.js 22+):
```bash
pnpm dev:sandbox                       # examples/sample-league on http://localhost:4321
pnpm rbd serve ./my-league             # or your own balancing folder
```

`rbd serve` binds to loopback (`--host 127.0.0.1`) by default, and non-loopback IP addresses in `Host` are rejected unless listed in `RBD_ALLOWED_HOSTS`. To opt in to LAN access (only on trusted networks, since the server has no authentication and its `/mcp` endpoint can edit workspace files):
```bash
RBD_ALLOWED_HOSTS=<lan-ip> pnpm rbd serve ./examples/sample-league --host 0.0.0.0
```

Connect an LLM agent, over HTTP while `rbd serve` runs or over stdio without it:
```bash
claude mcp add --transport http rbd-sandbox http://localhost:4321/mcp
claude mcp add rbd-local -- npx tsx apps/sandbox/src/cli.ts mcp ./examples/sample-league
```

The studio itself never writes workspace files: saved changes from MCP, your editor or Git appear in it automatically. To publish, create the bundle with `rbd export` (below) or use GitHub sync.

### 4. CLI (`rbd`) Commands

```bash
pnpm rbd init ./my-league --slug my-league --name "My DbD League"
pnpm rbd validate ./examples/sample-league
pnpm rbd explain ./examples/sample-league --killer the_nurse --locale en
pnpm rbd diff ./examples/sample-league ./my-league
pnpm rbd review ./examples/sample-league ./my-league   # newly allowed first, with the acknowledgement token
pnpm rbd export ./examples/sample-league --format zip --out release.zip
pnpm rbd export ./examples/sample-league --format markdown --locale ja --out rules-ja.md
pnpm rbd import-bbd ./legacy-preset.json --out ./migrated-league
```

### 5. Run Cloudflare Production Stack Locally

```bash
cp .env.example apps/api/.dev.vars
pnpm --filter @rbd/api exec wrangler d1 migrations apply ready-by-daylight-db --local
pnpm dev:api
# In a second terminal:
pnpm dev:web
```

The initial D1 schema includes projects, GitHub sync and Remote MCP. Wrangler skips `0001_initial.sql` if an earlier version is already recorded. There is no migration from the schema before projects: use a fresh local state directory (pass the same `--persist-to` directory to both `wrangler d1 migrations apply` and `wrangler dev`), or delete and recreate the development database.

### 6. Optional: Sync External WebP Game Iconography

To keep the repository MIT-clean, binary game icons are gitignored and procedural DbD SVG emblems are rendered automatically as fallbacks. To use the game's icons instead:

```bash
pnpm assets:sync                            # downloads shenapse/dbd-assets from GitHub; add --dry-run to preview
pnpm assets:sync --ref <branch-or-commit>   # a specific revision
pnpm assets:sync --from-dir ../dbd-assets   # a local checkout instead of the download
```

The catalog's names come from the same repository. `pnpm catalog:sync` downloads it and writes the entries the hand-written catalog lacks (killers, perks, power add-ons, maps and the chapters they came with, up to the catalog's date) to `packages/catalog/data/dbd-assets.generated.json`, with every translation the repository has, such as the Japanese names. Run it after changing the catalog's date or when the repository has new translations, and commit the result.

It also merges into the files kept here (`--dry-run` shows what would change):

- `packages/catalog/data/locales/<locale>.json`: a translation the repository has replaces the one here. Names it does not have are kept. Generated entries are not repeated, since they carry their own translations.
- `packages/catalog/data/aliases/<locale>.json`: new aliases are added and none is ever changed or removed. One that already means another entity, or that the repository gives to several, is skipped with a notice.
- `packages/catalog/data/readings/<locale>.json` is never written. If a changed name needs its reading replaced, the sync says so, and `pnpm i18n:check` fails until readings of names that are gone are removed.

Icons are written to `apps/web/public/game-icons/`, which the web app and the Build Sheets load them from. Sync them before `pnpm build` to include them. Survivors, maps and event-only entities are skipped. The production site uses the game's icons, so a deployment without them is refused (below).

The sync also copies each Killer's full-body portrait to `killers/portrait/`, cropping its transparent margins. Build Sheets show it left of the build: beside a Killer build, or beside a Survivor build that names the Killer faced. Without the portrait, the sheet keeps its plain layout.

---

### 7. Deploy

```bash
pnpm run deploy:production
```

This builds the web app and the documentation site (`apps/docs`, copied to `apps/web/dist/docs`), checks that the build includes both and the game icons and that `apps/api/wrangler.jsonc` names a real D1 database, and only then runs `wrangler deploy`. `pnpm --filter @rbd/api run deploy` does the same. Do not run `wrangler deploy` alone: it uploads whatever is in `apps/web/dist`.

Set the secrets once with `pnpm --filter @rbd/api exec wrangler secret put <NAME>`. `SESSION_SECRET` must be a random value of at least 32 characters, for example from `openssl rand -base64 48`, and `TURNSTILE_SECRET_KEY` must be a real key. Outside development, the API answers `500 misconfigured` for a short or sample `SESSION_SECRET` and for Cloudflare's test key.

Public reads (`GET /api/public/*`, `GET /api/shared/*`) have no human check or rate limit in the Worker. Protect them at the edge: turn on Bot Fight Mode for the zone and add a WAF rate limiting rule for these paths. The Worker marks public reads with `Cache-Control: public`; whether Cloudflare's edge stores them depends on the zone's cache settings, but browsers do.

GitHub Actions runs the type check, i18n check, tests, build and a deployment dry run for every pull request and push to `main`. It does not deploy.

The terms and the privacy policy are `apps/web/src/legal/<document>.<locale>.md`. Update them when the data the site stores changes. The contact address is in `apps/web/src/lib/site.ts`.

---

## License

[MIT](LICENSE)

Ready by Daylight is an unofficial fan project. It is not affiliated with, endorsed or sponsored by Behaviour Interactive Inc. *Dead by Daylight*, its names and its images belong to Behaviour Interactive Inc. and their respective owners, and the MIT license does not cover them.

The rules in [`examples/sample-league`](examples/sample-league) are adapted, with changes, from the public rules of DBD League S11. They are an example, not that league's official rules.
