# Ready by Daylight (`rbd`)

**Ready by Daylight** is a UX-first, strictly data-driven competitive balancing and build-verification platform for *Dead by Daylight* (DbD) — a clean-sheet overhaul of *Balanced by Daylight*.

---

## Highlights

- **Desktop & Mobile Comfort:** Responsive high-density desktop grids paired with thumb-friendly mobile bottom-sheet slot pickers and `<1ms` live build validation.
- **Multi-Language UI & Official DbD Locales:** Ships English (`en`) and Japanese (`ja`) UI out of the box with 14 official DbD game-entity locale overlays (`en`, `ja`, `ko`, `fr`, `de`, `es`, `pt-BR`, `ru`, `pl`, `zh-Hans`, `zh-Hant`, `it`, `tr`, `th`) and a 1-file PR surface for new translations.
- **Lossless Build Sheet PNGs (`@rbd/sheet`):** Client-side Canvas 2D infographic cards for **Solo Killer**, **Solo Survivor**, and **Survivor Squad** builds, embedding compressed build metadata inside a standard **PNG `iTXt` chunk (`rbd:build.v1`)** so dropping any Build Sheet PNG back onto the site restores the editable build.
- **Human-Readable Multi-File YAML Balancing (`@rbd/core`):** One file per semantic scope (`manifest.yaml`, `pool.yaml`, `general.yaml`, `tiers/assignment.yaml`, `tiers/<tier>.yaml`, `killers/<killer>.yaml`, `changelog/*.md`) with comment-preserving YAML CST mutations and legacy *Balanced by Daylight* JSON import.
- **Sandbox-First Organizer Workflow + LLM / MCP Surface (`@rbd/sandbox`):** Local Docker Sandbox with `chokidar` live file watching, WebSocket reload, Rule Provenance Inspector, Visual Diff viewer, `rbd` CLI, and an **MCP Server (`stdio` & HTTP `/mcp`)** so organizers can edit balancing in natural language with Claude Code, Claude Desktop, Cursor, or Codex. Prospective organizers can try the same studio on the public site as an in-browser demo, with no login or install.
- **Cloudflare-Native Production Platform (`@rbd/api` + `@rbd/web`):** Cloudflare Workers + Hono + D1 + R2 + Turnstile human-only public gating, Discord OAuth2, Admin/Reviewer org approval workflow, collaborator invite links, server-enforced public visibility projections, emergency hotfixes, and a read-only **GitHub App sync** (branch push or published release → the same validation, review and publication as a Web upload, with human approval for anything newly allowed). There are no machine API keys, and MCP never publishes.

---

## Documentation

- [System Architecture](docs/architecture.md)
- [Balancing Rules for Tournament Organizers](docs/balancing-rules.md)
- [Multi-File YAML Balancing Schema (`v2`)](docs/balancing-schema.md)
- [Translator & Internationalization (`i18n`) Guide](docs/i18n-guide.md)

---

## Repository Layout

```text
ready-by-daylight/
├── packages/
│   ├── catalog/         # @rbd/catalog — 700+ DbD entities, 14 game locales, fuzzy search, SVG icons
│   ├── core/            # @rbd/core — Multi-file YAML compiler, CST mutator, validator, diff, BBD importer
│   └── sheet/           # @rbd/sheet — PNG iTXt metadata codec & Canvas 2D Build Sheet renderer
├── apps/
│   ├── api/             # @rbd/api — Cloudflare Workers Hono API (D1, R2, Turnstile, Discord OAuth2)
│   ├── web/             # @rbd/web — React 19 + Vite + TanStack Router + Tailwind CSS v4 frontend
│   └── sandbox/         # @rbd/sandbox — Local Docker server, live watcher, `rbd` CLI, MCP server
├── examples/
│   └── sample-league/   # Reference multi-file YAML competitive balancing workspace
├── Dockerfile           # Local Organizer Sandbox container image
└── docker-compose.yml   # Local Sandbox launcher mounting ./examples/sample-league:/workspace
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

### 2. Run the Local Organizer Sandbox (Node or Docker)

With Node:
```bash
pnpm dev:sandbox
# Open http://localhost:4321
```

With Docker:
```bash
RBD_WORKSPACE_PATH=./examples/sample-league docker compose up --build
# Open http://localhost:4321
```

Both `rbd serve` (`--host 127.0.0.1`) and `docker compose up` (`127.0.0.1:4321`) bind to loopback by default, and non-loopback IP addresses in `Host` are rejected unless listed in `RBD_ALLOWED_HOSTS`. To opt in to LAN access (only on trusted networks, since the sandbox has no authentication and can edit workspace files):
```bash
# Docker (or set RBD_BIND_ADDRESS=<lan-ip> to bind only to a specific interface)
RBD_BIND_ADDRESS=0.0.0.0 RBD_ALLOWED_HOSTS=<lan-ip> docker compose up

# Node
RBD_ALLOWED_HOSTS=<lan-ip> pnpm rbd serve ./examples/sample-league --host 0.0.0.0
```

Connect an LLM agent (such as Claude Code or Cursor) to edit balancing in natural language:
```bash
# HTTP MCP (when Docker or `rbd serve` is running on port 4321)
claude mcp add --transport http rbd-sandbox http://localhost:4321/mcp

# Or stdio MCP directly against any local balancing directory
pnpm rbd mcp ./examples/sample-league
```

### 3. CLI (`rbd`) Commands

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

### 4. Run Cloudflare Production Stack Locally

```bash
cp .env.example apps/api/.dev.vars
pnpm --filter @rbd/api exec wrangler d1 migrations apply ready-by-daylight-db --local
pnpm dev:api
# In a second terminal:
pnpm dev:web
```

### 5. Optional: Sync External WebP Game Iconography

To keep the repository MIT-clean, binary game icons are gitignored and procedural DbD SVG emblems are rendered automatically as fallbacks. To use the game's icons instead:

```bash
git clone --depth 1 https://github.com/shenapse/dbd-assets.git ../dbd-assets
pnpm assets:sync --from-dir ../dbd-assets   # add --dry-run to preview
```

Icons are written to `apps/web/public/game-icons/`, which the web app and the Build Sheets load them from. Sync them before `pnpm build` or a Docker build to include them. Survivors, maps and event-only entities are skipped.

The sync also copies each Killer's full-body portrait to `killers/portrait/`, cropping its transparent margins. Build Sheets show it left of the build: beside a Solo Killer build, or beside a Solo Survivor or Survivor Squad build that names the Killer faced. Without the portrait, the sheet keeps its plain layout.

---

## License

[MIT](LICENSE)
