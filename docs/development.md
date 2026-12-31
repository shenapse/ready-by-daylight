# Development

Use Node.js 24 to match CI and the pnpm version pinned in [package.json](../package.json). Run `pnpm install` at the repository root.

## Review Studio and local MCP

Edit through MCP, review in the browser. The local studio and its HTTP MCP endpoint work against a folder and require Node.js 22 or later.

```bash
pnpm dev:sandbox                       # examples/sample-league on http://localhost:4321
pnpm rbd serve ./my-league             # or your own balancing folder
```

`rbd serve` binds to loopback (`--host 127.0.0.1`) by default, and non-loopback IP addresses in `Host` are rejected unless listed in `RBD_ALLOWED_HOSTS`. Only enable LAN access on a trusted network. Anyone who can reach the server can edit workspace files through its unauthenticated `/mcp` endpoint.

```bash
RBD_ALLOWED_HOSTS=<lan-ip> pnpm rbd serve ./examples/sample-league --host 0.0.0.0
```

Connect an LLM agent over HTTP while `rbd serve` runs, or start a separate stdio MCP server.

```bash
claude mcp add --transport http rbd-sandbox http://localhost:4321/mcp
claude mcp add rbd-local -- npx tsx apps/sandbox/src/cli.ts mcp ./examples/sample-league
```

The studio is read-only and picks up saved changes from MCP, your editor, or Git. To publish, run `rbd export` and upload the bundle to a project, or use [GitHub sync](github-app-sync.md).

## CLI examples

```bash
pnpm rbd init ./my-league --slug my-league --name "My DbD League"
pnpm rbd validate ./examples/sample-league
pnpm rbd explain ./examples/sample-league --killer the_nurse --locale en
pnpm rbd diff ./examples/sample-league ./my-league
pnpm rbd review ./examples/sample-league ./my-league   # newly allowed first, with the acknowledgement token
pnpm rbd export ./examples/sample-league --format zip --out release.zip
pnpm rbd export ./examples/sample-league --format markdown --locale ja --out rules-ja.md   # for players; --author adds what visibility hides
pnpm rbd export ./examples/sample-league --format effective-csv --out rules.csv   # or effective-json
pnpm rbd import-bbd ./legacy-preset.json --out ./migrated-league
```

## The npm package

[apps/cli](../apps/cli) is `@ready-by-daylight/cli`: the `rbd` command of `apps/sandbox` and the web app as its Studio, for `npm install -g`. It has no source of its own.

```bash
pnpm cli:check                                                        # pack, inspect, install and try it
pnpm --filter @ready-by-daylight/cli check:package --keep /tmp/rbd    # the same, and keep the .tgz
```

The package must never contain the game's images, and is built so that synced icons in a developer's checkout cannot get in:

- [build.ts](../apps/cli/scripts/build.ts) makes its own web build in `apps/cli/dist/studio`. It ignores `apps/web/public` except for the four brand marks, and neither reads nor changes `apps/web/dist`, which production uses. It also ignores `.env` files and `VITE_*` variables. It runs before every `npm pack` and `npm publish`.
- `files` in its `package.json` lists what may be packed. To add a kind of file, change it and [audit.ts](../apps/cli/scripts/audit.ts), which checks names and contents.
- CI plants a fake icon, packs, checks the files inside the archive, installs it and uses the command, the MCP server and the Studio.

JavaScript dependencies are bundled, with their licenses in `THIRD_PARTY_NOTICES.txt`. Only `sharp`, which `rbd assets import` needs for PNG files, is installed by npm, as an optional dependency. Keep its version range equal to the one in `packages/catalog`.

Do not change `version` by hand or run `npm publish` in `apps/cli`. The Release PR on `main` changes the version, and the merge into `production` publishes it ([releasing.md](releasing.md)). The same merge deploys the website, so do the first release of the package before announcing the documentation that tells people to install it.

Add a changeset with `pnpm changeset` to every pull request whose effect users notice.

## Run the Cloudflare stack locally

```bash
cp .env.example apps/api/.dev.vars
pnpm --filter @rbd/api exec wrangler d1 migrations apply ready-by-daylight-db --local
pnpm dev:api
# In a second terminal:
pnpm dev:web
```

The initial D1 schema includes projects, GitHub sync and Remote MCP. Wrangler skips `0001_initial.sql` if an earlier version is already recorded. For a local database created before projects were introduced, use a fresh state directory. Pass the same `--persist-to` directory to both `wrangler d1 migrations apply` and `wrangler dev`. If the old local data is disposable, you can also recreate the development database.

## Sync game icons and catalog data

Binary game icons are gitignored. The web app uses generated SVG emblems when game icons are unavailable. To load the game icons locally, run one of the following commands.

```bash
pnpm assets:sync                            # downloads shenapse/dbd-assets from GitHub; add --dry-run to preview
pnpm assets:sync --ref <branch-or-commit>   # a specific revision
pnpm assets:sync --from-dir ../dbd-assets   # a local checkout instead of the download
```

`rbd assets import <folder>` is for people who run the Studio on their own computer. It takes any icon pack that uses the game's file names or this project's slugs ([icon-packs.md](./icon-packs.md)). It writes to their user data folder and not to `apps/web/public`. `rbd serve` uses the icons of `apps/web/dist` only when no other folder is chosen.

The catalog's names come from the same repository. `pnpm catalog:sync` downloads it and writes the entries the hand-written catalog lacks (killers, perks, power add-ons, maps and the chapters they came with, up to the catalog's date) to `packages/catalog/data/dbd-assets.generated.json`, with every translation the repository has, such as the Japanese names. Run it after changing the catalog's date or when the repository has new translations, and commit the result.

Use `--dry-run` to preview changes to these files.

- `packages/catalog/data/locales/<locale>.json`: a translation the repository has replaces the one here. Names it does not have are kept. Generated entries are not repeated, since they carry their own translations.
- `packages/catalog/data/aliases/<locale>.json`: new aliases are added and none is ever changed or removed. One that already means another entity, or that the repository gives to several, is skipped with a notice.
- `packages/catalog/data/readings/<locale>.json` is never written. If a changed name needs its reading replaced, the sync says so, and `pnpm i18n:check` fails until readings of names that are gone are removed.

Icons are written to `apps/web/public/game-icons/`, which the web app and the Build Sheets load them from. Sync them before `pnpm build` to include them. Survivors, maps and event-only entities are skipped. The [production deployment check](deployment.md) requires the game icons.

The sync also copies each Killer's full-body portrait to `killers/portrait/`, cropping its transparent margins. Build Sheets show it beside a Killer build or a Survivor build that names the opposing Killer. Without the portrait, the sheet keeps its plain layout.

## Repository layout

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
│   ├── docs/            # @rbd/docs — Build and ruleset documentation (Astro Starlight), served at /docs/
│   ├── cli/             # @ready-by-daylight/cli — npm package of the `rbd` command and the Studio, without game images
│   └── sandbox/         # @rbd/sandbox — `rbd` CLI, local stdio MCP server, local studio server & watcher
└── examples/
    └── sample-league/   # Reference multi-file YAML competitive balancing workspace
```
