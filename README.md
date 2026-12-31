# Ready by Daylight

Ready by Daylight helps *Dead by Daylight* players check Killer or Survivor builds against tournament rules and gives organizers a place to write, review, and publish those rules.

**[Open Build Crafter](https://ready-by-daylight.shena47.workers.dev/)** · [Author Tutorial](https://ready-by-daylight.shena47.workers.dev/docs/guides/author-tutorial/) · [Japanese guide](https://ready-by-daylight.shena47.workers.dev/docs/ja/)

## Play and organize

- **Build and check a loadout.** Use Build Crafter without signing in. Build for a Killer or for one to four Survivors, and see which choices violate the selected ruleset. Export a Build Sheet as a PNG and drop it back into the app to resume editing.
- **Track builds as rules change.** Build Watch rechecks saved builds after ruleset updates and can send Discord notifications when a build breaks. Sign in with Discord to set up a watchlist. [Build Watch](https://ready-by-daylight.shena47.workers.dev/watch)
- **Write and publish tournament rules.** Try editing and validating a ruleset in the browser without an account. Use Projects to compare changes, share previews, and publish rules for players. The Author Tutorial walks through a first change on a sample league in 10 to 15 minutes. [Web Editor](https://ready-by-daylight.shena47.workers.dev/editor) · [Organizer Guide](https://ready-by-daylight.shena47.workers.dev/organizer)
- **Work with GitHub or an AI assistant.** Sync rules from a GitHub repository, or use Remote MCP to give an assistant access to a project draft. Publishing from an MCP-edited draft goes through review on the website. [GitHub App Sync](docs/github-app-sync.md) · [Remote MCP](docs/remote-mcp.md)
- **Work on your own computer.** The `rbd` command validates, compares and exports rules, serves them to an AI assistant over MCP, and opens the Review Studio. Install it with `npm install -g @ready-by-daylight/cli`. [Local tools](https://ready-by-daylight.shena47.workers.dev/docs/guides/workflows/)

## Develop locally

Use Node.js 24 and the pnpm version pinned in [package.json](package.json).

```bash
pnpm install
pnpm dev:sandbox
```

Open the local Review Studio at [localhost:4321](http://localhost:4321) to inspect the sample league. Run these checks from the repository root.

```bash
pnpm typecheck
pnpm test
pnpm i18n:check
pnpm build
```

- [Development](docs/development.md) covers the repository layout, local Cloudflare stack, CLI, and asset and catalog sync.
- [Production deployment](docs/deployment.md) covers build checks, deployment, and Cloudflare configuration.
- [Releasing](docs/releasing.md) ([日本語](docs/releasing.ja.md)) covers version numbers, the Release PR and npm. Changes are listed in the [changelog](CHANGELOG.md).
- [Architecture](docs/architecture.md) and the [i18n guide](docs/i18n-guide.md) cover the system design and translations.
- [Documentation](https://ready-by-daylight.shena47.workers.dev/docs/) covers build validation, Build Watch, Build Gallery, ruleset authoring, and publishing workflows. See also the [project reference](docs/projects.md).

## Contact

Use [Discord](https://discord.gg/C6WepHbntZ) for questions and [GitHub Issues](https://github.com/shenapse/ready-by-daylight/issues) for bugs and feature requests.

## License

The source code is licensed under the [MIT License](LICENSE).

Ready by Daylight is an unofficial fan project. It is not affiliated with, endorsed or sponsored by Behaviour Interactive Inc. *Dead by Daylight*, its names and its images belong to Behaviour Interactive Inc. and their respective owners, and the MIT license does not cover them.

The [sample league](examples/sample-league) adapts the public DBD League S11 rules for demonstration purposes. Consult DBD League for its official rules.
