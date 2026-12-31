# Versions and releases

[日本語](releasing.ja.md)

Ready by Daylight has one version number for everything: the website, the API, the `rbd` command, the MCP servers and `@rbd/core`. The `version` in the root [package.json](../package.json) is the source. `pnpm release:check`, which CI runs, fails if another place differs.

| Where | How to see the version |
| --- | --- |
| Website and Studio | Footer, with a link to the release notes |
| API | `GET /api/version` |
| Command | `rbd --version`, or `rbd version [--json]` for the parts as well |
| MCP | `serverInfo.version` in the answer to `initialize` |
| Results | `environment` in `rbd validate --json`, `rbd check-builds --format json`, the MCP tool `check_build` and the data in new Build Sheets |

`environment` and `GET /api/version` have the same fields: `version`, `commit` (`null` when run from source, ending in `-dirty` if files had been changed), `catalogVersion` and `rulesetSchemaVersion`. They describe the software that made the result. They are never part of a compiled ruleset, a content hash or the identity of a violation, so a release alone does not make rules look changed or send notifications.

These have versions of their own, which a release does not change:

- the catalog of game data (`catalog_version`, such as `2026.9.30`)
- the format of ruleset files (`schema_version`) and of Build Sheets (`schemaVersion`)
- the versions that organizers give their rulesets

## What the numbers mean

The version covers what others build on: the options, exit codes and JSON output of `rbd`, the public API, the MCP tools, and how rules are read and builds are judged. Text meant for people, the look of the website and the private `@rbd/*` packages are not covered.

| Change | Before 1.0.0 | From 1.0.0 on |
| --- | --- | --- |
| Breaking: something is removed or renamed, or the same rules and build give another verdict | **minor** (0.1.4 → 0.2.0) | major |
| Feature, including new fields in JSON output | minor | minor |
| Fix | patch | patch |

Readers of JSON output must ignore fields they do not know. A corrected verdict that was plainly a bug is a fix. If organizers may have relied on it, treat it as breaking.

Start the text of a breaking change with `**Breaking:**` and say what to do about it. Before 1.0.0 the check refuses `major`. The one exception is the changeset that makes 1.0.0, whose text starts with `1.0.0:`.

## Record a change

Run `pnpm changeset` in the pull request, or write the file by hand ([format](../.changeset/README.md)). Changes that users do not notice need none.

- Every changeset names `ready-by-daylight`.
- It also names `@ready-by-daylight/cli` if the change reaches people through npm. The package bundles the core, the catalog, the MCP server and the Studio, so that is most changes outside the API, the documentation and the pages that only the website has.

If no changeset in a release names the CLI, npm skips that number. npm may go from 0.2.0 to 0.4.0, and 0.4.0 then contains the changes of 0.3.0 too.

## Release

`main` prepares versions and publishes nothing. `production` publishes them.

| Push to | What happens |
| --- | --- |
| `main` | The [Release workflow](../.github/workflows/release.yml) opens or updates the Release PR, which also targets `main`. |
| `production` | Cloudflare deploys the website and the API, as before. The Release workflow tags the commit, publishes to npm if the version is for npm, and creates the GitHub Release. If the version is already released, it does nothing. |

1. Merges to `main` with changesets make the workflow open or update a pull request from `changeset-release/main`. Its title says the version and whether npm gets it, for example "Release v0.2.0 (website only, not npm)".
2. Review it. `release.json` and `CHANGELOG.md` also say whether npm gets the version. Look for the warning "is left out" in the workflow run: files of the package changed, but no changeset names the CLI. To correct the choice, change a changeset on `main`. The PR is rebuilt from `main`, so edits made on its branch are lost.
3. Merge it into `main`. This fixes the version and the changelog there.
4. Open the pull request from `main` to `production`. Its check **Production release** says what the merge will release. Read [deployment.md](deployment.md) for what a deployment needs, such as database migrations.
5. Merge it with a merge commit, so that the two branches do not diverge. The workflow checks the commit, builds the npm package and tries it out, creates the tag, publishes to npm, and creates the GitHub Release, in this order. The tag is the merge commit on `production`.

The deployment and the release start from the same merge but do not wait for each other. A failed deployment does not stop the release, and a failed release does not undo the deployment.

The checks of the Release PR: GitHub does not run workflows unattended for pull requests that a workflow opened. The Release workflow therefore starts CI on the branch itself, and those results count for the PR. If they are missing, select **Approve workflows to run** on the PR, or run `gh workflow run ci.yml --ref changeset-release/main`.

### What production can contain

- **Changesets, and a version that is already released.** The website gets the changes, and nothing is released. The workflow run shows a warning. The changes are in the next version.
- **Changesets, and a version that is not released yet.** Something was merged into `main` after the Release PR. The check **Production release** and the workflow fail, and nothing is published, because the package would contain changes that its changelog does not mention. The website is deployed all the same. Merge the new Release PR into `main`, then `main` into `production`.
- **Several new versions.** Only the last one gets a tag and a GitHub Release, whose text includes the versions before it. They stay in `CHANGELOG.md`. If one of them was for npm and npm does not have it, the Release PR of the next version makes that one go to npm too, whatever its own changesets say.

### If a release stops halfway

Select **Re-run failed jobs**. If that is no longer possible, the next push to `production` continues it, or run the workflow by hand on the branch `production` with the same version. The workflow refuses to run by hand on `main`. A repeated run is safe:

- The tag is created before anything is published. Every later attempt uses its commit, not the newest one.
- If npm already has the version, its contents are compared. The same contents count as done. Other contents stop the release.
- Only a clear "not found" from npm counts as not published. An outage stops the release.
- The GitHub Release is created last. A release is complete when it exists and npm has the version if it should.
- A version is not tagged or published to npm any more once a newer one is.

A run that waits for the approval of the `npm` job holds up later releases, but not the Release PR or deployments. Approve or reject it.

If the commit itself cannot be released, for example because its checks fail:

- **npm does not have the version.** Merge a fix without a changeset into `main` and then into `production`. Delete the tag if there is one, and run the workflow by hand on `production` with the same version. With no changesets pending, it then releases the newest commit of `production`. Or leave the version out and release the next one.
- **npm has the version.** Let the release finish and publish the fix as the next version. `npm deprecate` warns people off the broken one.

## Set up once

These are settings on GitHub and npm. Nothing in the repository changes them.

1. GitHub → Settings → Actions → General: turn on **Allow GitHub Actions to create and approve pull requests**. The default permission can stay read-only.
2. GitHub → Settings → Environments: create `npm`. Add yourself as a required reviewer and allow only the branch `production`. Every publication to npm then waits for your approval. Without this step GitHub creates the environment without any protection.
3. Recommended: a tag ruleset for `v*` that forbids updates and deletion.

No npm token is stored anywhere. Only the `npm` job can get an identity from GitHub (`id-token: write`), and it installs no dependencies.

## First release

Merging the release tooling publishes nothing. That is true for `main` and for `production`. Until a version has a tag, 0.1.0 is released only when someone asks for it on `production`, and no Release PR is made.

npm accepts a trusted publisher only for a package that exists, so a person publishes 0.1.0. The workflow builds the archive and later confirms that npm has exactly that one.

1. Do the setup above. The `npm` environment needs its required reviewer, so that the workflow waits in step 3.
2. There must be no changesets. On `main`, put the text of any into the `0.1.0` entry of `CHANGELOG.md` and delete them. Then merge `main` into `production`. This deploys the website and publishes nothing else.
3. Actions → Release → **Run workflow**. Select the branch `production` and enter version `0.1.0`. Wait until the job `npm` asks for approval.
4. Download the artifact `npm-package` from the run, extract it, and publish the archive as a member of the npm organization `ready-by-daylight`, with two-factor authentication:

   ```bash
   npm login
   npm publish ./ready-by-daylight-cli-0.1.0.tgz --access public
   ```

5. Approve the job. It finds the same contents on npm, publishes nothing, and the GitHub Release follows.
6. On npm, open the package's settings and select **Require two-factor authentication and disallow tokens**.

0.1.0 has no provenance statement, because a person published it. Later versions get one.

### Before the first automatic publication

npm drops a new trusted publisher that has not published anything within two days. So add it when the next version for npm is ready, while the `npm` job waits for approval:

```bash
npm trust github @ready-by-daylight/cli --repo shenapse/ready-by-daylight --file release.yml --env npm --allow-publish
```

Then approve the job. The file name and the environment must match exactly. If npm answers `ENEEDAUTH`, one of them does not match or the publisher has expired: correct it and re-run the failed job.

## Try it locally

```bash
pnpm release:check                      # versions and pending changesets
pnpm release:version                    # what the Release PR will contain; asks npm what it has. Undo it with Git
pnpm cli:check                          # build, inspect, install and use the npm package
pnpm exec vitest run scripts            # releases on both branches of a test repository, and publishing to a registry on this computer
```
