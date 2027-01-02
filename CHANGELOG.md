# Changelog

## 0.2.0

npm: `@ready-by-daylight/cli@0.2.0`

### Minor Changes

- d16c619: Build Gallery can publish by itself: with auto-publish on, builds that managers or the Sync API add, and their edits of published builds, appear in the gallery without a preview. Each save can opt out, in the Sync API with `"publish": false`. It is off by default.
- acf1efe: Build Gallery keeps one filter bar in view that names the Killer you are looking at, and updating a gallery reviews only what changes for visitors. In Build Watch, the Gallery tab is one column with the publish button always in reach. Cards show when a build last changed, and titles are optional everywhere, also in the Sync API.
- 14d49c2: Projects keep a history: the newest 20 versions without errors of a personal project, 40 of an organization project. Each can be viewed, compared with, exported, restored or made the baseline, also as the reference under "Changes". Of a series of edits over Remote MCP, only the last one stays once it is no longer recent. Uploading or restoring the files that a project already has no longer stores another version.
- abb753a: The project page shows what is live at its top, with the links to give to players, also to invited editors. Publishing ends with the same links, and no longer claims to have copied one when the browser refused. "Preview" now always means unpublished content as players would see it: the buttons are "Edit rules" (or "View rules") and "Player preview", and the editor has a switch between the two views. The pre-release preview link moved to the Publish tab.
- 0789c7d: Required equipment stands out by color, from what everyone needs, over what a number of Survivors need, to a choice of several. The balancing rules and the picker of the Build Crafter list it first in that order, and hold the candidates of one choice together in a frame. On a computer, the picker also shows its keyboard shortcuts, beside the window or in the room that the results of a search leave, and ⌘⌫ empties a slot on a Mac.
- d0a65fe: The Review Studio of `rbd serve` has the review tools of the Web Editor: the player preview, the overview, the search for a perk or item, the comparison of killers and groups, the build check, and the effect of changes on each matchup. They follow the files in the folder as you save them. While the files have errors, the Studio shows the last valid version and says so. Findings lead to the line in the file.

### Patch Changes

- 8703a18: When the server stops before it answers, for example while publishing or choosing a baseline, the website says so and reads the project again. It used to cover the screen with the HTML of the error page. Setting a baseline and publishing also take less work on the server.
- eeb7c38: Banned rarities and combination bans that repeat a broader file, such as a group that bans what the General rules ban already, are now reported like repeated single bans. The page of a group lists the findings about its rules.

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
