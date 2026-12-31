# Changesets

One Markdown file here per change that users notice. `pnpm changeset` writes it. The next Release PR moves the text into [CHANGELOG.md](../CHANGELOG.md).

```markdown
---
"ready-by-daylight": minor
"@ready-by-daylight/cli": minor
---

Add `rbd version`, which shows the versions of the catalog and the ruleset format as well.
```

- Always name `ready-by-daylight`. Every release has it.
- Also name `@ready-by-daylight/cli`, with the same bump, if the change reaches people through npm: the `rbd` command, its MCP server, how rules are read or builds are judged, the catalog, or the Review Studio. If no changeset in a release names it, npm gets no new version, unless npm still lacks an earlier one.
- Before 1.0.0, use `minor` for features and breaking changes, `patch` for fixes. Start the text of a breaking change with `**Breaking:**`.

`pnpm release:check` checks all of this. The policy is in [docs/releasing.md](../docs/releasing.md).
