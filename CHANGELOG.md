# Changelog

## 0.1.0

npm: `@ready-by-daylight/cli@0.1.0`

The first numbered release. The website was in use before it, without version numbers.

- Build Crafter checks Killer and Survivor builds against tournament rules and exports them as Build Sheets.
- Build Watch rechecks saved builds when rules change, and Build Gallery shares them.
- Projects and the Web Editor are for writing, comparing and publishing rulesets, with GitHub sync and Remote MCP.
- The `rbd` command can be installed from npm. It has the same checks, an MCP server and the Review Studio, and contains no game images and no sample league.
- One version number covers the website, the API, the `rbd` command and the MCP servers. The website shows it in the footer, `rbd --version` and `GET /api/version` return it, and MCP servers report it.
- `rbd version`, `rbd validate --json`, `rbd check-builds --format json`, the MCP tool `check_build` and new Build Sheets also name the build and the catalog that produced a result, in `environment`.
- Phones show the current site icon instead of an old one they had kept. In the Build Crafter on phones, "View rules" and "Copy Crafter link" have a row of their own.
