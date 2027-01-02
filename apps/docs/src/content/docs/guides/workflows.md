---
title: "Editing Workflows & Publishing"
description: "Compare the four ways to author a ruleset, understand project snapshots and previews, and walk through publication review and hotfixes."
---

Ready by Daylight separates **authoring** from **publishing**. You edit and preview inside a **Project** (or locally), review every effective change—starting with newly allowed content—and then publish to players.

New to this? We recommend [Remote MCP](/guides/llm-authoring/) first, where you tell an AI assistant what to change. To work by hand in the browser instead, start with the [Author Tutorial](/guides/author-tutorial/).

## Choosing an Authoring Path

| Path | Best for | Requires account? | Edits raw YAML? | Can publish? |
| --- | --- | --- | --- | --- |
| **Web Editor** (<a href="/editor">/editor</a> & Project Edit Mode) | Visual editing without installing tools; quick rule & group adjustments | Optional (`/editor` works without login; Projects require Discord) | No (uses structured mutators; preserves comments) | Yes, via Project Review & Publish |
| **Remote MCP** (OAuth 2.1 / project token) | Editing a hosted project with Claude, ChatGPT, Codex, Gemini, or other LLM agents | Yes (project + OAuth or token) | No (structured `mutate_*` tools; preserves comments) | **Never** — a human publishes on the web |
| **GitHub App Sync** | Leagues managing YAML in Git with PR reviews and release tags | Yes (with Discord MFA) | Yes (in your Git repository) | Manual on web, or automatic on `push` / `release` (orgs only; pauses for approval on unlocks) |
| **Local CLI & Studio** (`rbd`) | Offline editing, CI validation, scripting, local stdio MCP | No | Yes (in your local folder) | **Never** — export `.zip` to upload or push to GitHub |

---

## 1. Web Editor (<a href="/editor">/editor</a> & Project Edit Mode)

### Editing without an account (<a href="/editor">/editor</a>)

The <a href="/editor">Web Editor</a> opens on the Sample League; you can also start a new ruleset or open a `.zip`, and edit rules directly in the browser. Nothing is sent to the server—drafts persist in `localStorage` across reloads. You can **Save to device** (`.zip`) at any time, or click **Save as a project** to sign in with Discord and create a personal project.

### Project Edit Mode

Inside any Ready by Daylight–managed project on <a href="/workspace">Projects</a>, click **Edit rules** to open Edit Mode (`/workspace/<project>/preview?edit=1`).

- **Four tabs:** *Overview* (general rules, catalog lock, pool), *Groups* (create/delete groups, exclusive sets, members, group rules), *Killers* (per-killer availability, groups, perks, power add-ons, maps, team limits), and *Equipment* (cross-file view of one perk, item, add-on, or offering).
- **Browser draft with Undo/Redo:** Changes accumulate in a local draft, marked inline with before/after values and **Take back** controls. Wide-impact actions (deleting a group, banning a killer, replacing a whole list) ask for confirmation first.
- **Saving:** Saving stores the entire draft as one immutable project snapshot (never publishing directly). If someone else saved while you were editing (`409 project_changed`), your draft is preserved and can be replayed edit-by-edit onto the newest revision.
- **Manifest & changelogs:** Edit Mode covers the same rule mutations as Remote MCP. To change `manifest.yaml` metadata (name, description, visibility) or `changelog/*.md` files, upload a `.zip` or manage the project via GitHub.

---

## 2. Remote MCP

Connect an MCP client directly to `https://ready-by-daylight.shena47.workers.dev/api/mcp` using **OAuth 2.1** (recommended) or a **project token** created on the project's **Remote MCP** tab. Each `mutate_*` call saves a new snapshot immediately, preserves YAML comments, and returns compiler diagnostics.

See [Authoring with LLMs & MCP](/guides/llm-authoring/) for connection commands, the full tool list, and recommended agent workflows.

---

## 3. GitHub App Sync

For teams that keep their ruleset in Git, connect a repository through Ready by Daylight's **read-only GitHub App**: choose **GitHub repository** when you create a project, or use an existing project's **GitHub** tab.

- **One-way source of truth:** While GitHub manages a project, the repository is the only way to modify files. Web uploads and Edit Mode are disabled (`409 project_github_managed`), and Remote MCP becomes read-only.
- **Two-step switch:** Connecting (or changing repository, branch, or directory) first **prepares** and validates the branch, shows the diff, and refuses branches with errors; you then **confirm** that exact version.
- **Sync modes:** `push` (syncs on every push to the tracked branch) or `manual` (only when you click **Sync now**). **Sync now** updates the project draft and never publishes.
- **Publish modes:**
  - `manual` (default, and the only mode for personal projects): syncs update the draft; a human publishes on the web.
  - `push` (organizations only, requires sync mode `push`): automatically publishes each synced push. Changes without any effect on the rules or on what players see, such as plain YAML comments, are synced but not published.
  - `release` (organizations only): publishes each non-draft, non-prerelease GitHub Release from its own commit without touching newer draft commits.
- **Safety gate:** Automatic publications that **newly allow** content or **relax** a restriction pause as `awaiting_approval` until an organization owner or manager reviews and approves them on the GitHub tab. A live hotfix does not hold up a sync: it stays in force on the new version. If the rulings change while an approval waits, the review is renewed and you look at it once more; edited reasons alone do not matter.
- **Returning to Ready by Daylight:** Pausing or deleting a link does not unlock web editing. Use **Return to Ready by Daylight** explicitly to switch management back; files remain at the last synced state.

> **Important:** Switching a project to GitHub, changing its repository/branch/directory, or returning it to Ready by Daylight **immediately revokes its preview link and all MCP tokens and OAuth connections** (including read-only ones). Issue a new preview link and re-authorize agents afterward.

---

## 4. Local CLI & Studio (`rbd`)

The local tools need no account, and rule files stay on your computer.

### Installing the CLI

You need [Node.js](https://nodejs.org/) 22 or later.

```bash
npm install -g @ready-by-daylight/cli
rbd --help
```

This installs the `rbd` command with the MCP server and the review Studio. Run the same command again to update the tools and the game data.

`rbd --version` prints the version of the tools, and `rbd version` also the build, the catalog and the ruleset format. What changed in each version is on [GitHub](https://github.com/shenapse/ready-by-daylight/releases).

To use the newest state of the repository instead, clone it (this also needs [Git](https://git-scm.com/) and [pnpm](https://pnpm.io/installation)) and run `pnpm rbd <command>` in that folder wherever these docs say `rbd <command>`:

```bash
git clone https://github.com/shenapse/ready-by-daylight.git
cd ready-by-daylight
pnpm install
pnpm rbd --help
```

### Commands

```bash
# Create or migrate a workspace
rbd init ./my-ruleset --slug my-cup --name "My Cup"
rbd import-bbd ./legacy.json --out ./my-ruleset

# Validate, inspect, compare, and review locally
rbd validate ./my-ruleset [--json]               # Exits 1 on errors
rbd explain ./my-ruleset --killer the_nurse [--entity dead_hard] [--locale en] [--json]
rbd diff ./old-ruleset ./new-ruleset [--locale en] [--json]
rbd review ./live-ruleset ./new-ruleset          # Same review as web publishing

# Export a bundle or a Discord-ready rulebook for players
rbd export ./my-ruleset --format zip --out my-cup.zip
rbd export ./my-ruleset --format markdown --locale en

# Export what every killer allows, for scripts or a spreadsheet
rbd export ./my-ruleset --format effective-json --out rules.json
rbd export ./my-ruleset --format effective-csv --out rules.csv

# Run the local review Studio (with HTTP MCP at /mcp) or stdio MCP server
rbd serve ./my-ruleset --port 4321
rbd mcp ./my-ruleset
```

### Game icons in the local Studio

The package contains no *Dead by Daylight* images and never downloads any. Without them, the Studio and its Build Sheets show emblems with an abbreviation of each name; the full names stay where they always are, beside the icon or in its tooltip. Everything else works the same.

There are two ways to see the game's icons:

**In the Web Editor, without setting anything up.** Run `rbd export ./my-ruleset`, open the <a href="/editor">Web Editor</a> and choose **Open .zip**. The site has the icons. The file is read in your browser and is not uploaded, and nothing is published.

**In the local Studio, from your own files.** Import an icon pack you already have, as a folder or a single PNG or WebP image:

```bash
rbd assets import ./my-icons --dry-run   # what would be added, overwritten and left out
rbd assets import ./my-icons
rbd assets import ./iconPerks_DeadHard.png
rbd assets status     # the folder in use, how many icons it has, and which are missing
rbd assets remove     # deletes the imported copies
```

Files are recognized by their names. Both ways can be mixed in one pack, and upper and lower case do not matter:

| Names | Examples | Folders |
| --- | --- | --- |
| The game's own | `iconPerks_DeadHard.png`, `iconAddon_coldDirt.png`, `iconItems_toolbox.png`, `iconFavors_petrifiedOak.png`, `K22_charSelect_portrait.png` | Any, or none |
| Category and slug | `perks/dead_hard.png`, `killers/trapper.png`, `killers/portrait/trapper.png`, `item_addons/gauze_roll.webp`, `power_addons/plaid_flannel.png`, `offerings/petrified_oak.png` | The category |

- **Nothing is guessed.** The game's internal names, such as `coldDirt` for BFFs, are looked up in a list. Files with other names, and files for which the catalog has no entry, such as powers and status effects, are reported and left out.
- **A few names mean two things.** The game uses `iconAddon_mirrorShards`, `iconAddon_jumpRope`, `iconAddon_iridescentSeal` and `iconAddon_pocketWatch` for two add-ons each. They are only imported from the game's chapter folders, such as `ItemAddons/Yerkes`. Otherwise use the category and slug: `power_addons/the_good_guy/jump_rope.png`.
- **Portraits also serve as Killer icons.** The game has no square Killer icons, so a portrait is used for both. An icon of your own in `killers/` takes precedence.
- **Pictures are not edited.** PNG files become lossless WebP files and WebP files are copied.

Imports add up: icons imported earlier stay unless the new pack has them too. `--replace` drops all earlier ones. If a pack has different pictures for the same icon, the import lists them and stops before it changes anything. `--format game` or `--format rbd` looks for one kind of names only, and `--json` prints the complete result.

The icons are copied to your user data folder (`~/.local/share/ready-by-daylight` or `$XDG_DATA_HOME` on Linux, `~/Library/Application Support/ready-by-daylight` on macOS, `%LOCALAPPDATA%\ready-by-daylight` on Windows). Your files are not changed, and you can delete them afterwards. `remove` only deletes files that an import created. Restart `rbd serve` after an import.

If you used an early version that only imported checkouts of `dbd-assets`: they still work, and are detected on their own or with `--format dbd-assets`. Icons you imported then stay. An import now adds to them, so use `--replace` for a clean start.

`rbd serve` takes icons from exactly one folder, the first of these that is set:

1. `--assets-dir <dir>`
2. The environment variable `RBD_ASSETS_DIR`
3. The imported icons

The first two expect the layout that the import creates, such as `perks/killer/<slug>.webp`, not an icon pack. If such a folder does not exist or has no usable icon, `rbd serve` stops and says why. Icons that the chosen folder lacks are shown as emblems and are never taken from another folder. The Studio only serves WebP images it knows by name and does not follow links in the folder.

### Export formats

| `--format` | Contents |
| --- | --- |
| `zip` (default) | The YAML files, ready to upload |
| `markdown`, `text` | A rulebook for players. Like the website, it leaves out what [`visibility`](/guides/visibility/) in `manifest.yaml` hides, such as groups. `--author` includes everything; do not share that version if you hide any rules |
| `effective-json` | For each playable killer, the allowed slugs per category and in `maps`, plus team and killer limits, required equipment and banned combinations. `excluded` names the other killers |
| `effective-csv` | The same verdicts as a table: one row per entry (`allowed`, `banned` or `out_of_pool`), one column per killer, then one row per limit. Banned combinations and required equipment do not fit in it |
| `json` | The complete compiled ruleset, with the origin of every rule. It can take many megabytes and includes everything `visibility` hides |

`rbd explain --json` covers one killer in detail: every entity with its `status` and the `provenance` that decided it. It exits with 1 if an `--entity` matches nothing.

`rbd validate --json` and `rbd check-builds --format json` name the software that produced the result in `environment`: `version`, `commit`, `catalogVersion` and `rulesetSchemaVersion`. Keep it with the result to repeat the check later with `npx @ready-by-daylight/cli@<version>`. It says nothing about the rules, whose own version is in the result.

The CLI never publishes directly. To publish, upload the exported `.zip` to a project on <a href="/workspace">Projects</a> or push to a GitHub-synced repository.

---

## Projects Lifecycle & Snapshots

Projects live on <a href="/workspace">Projects</a> and hold your working files separately from anything published to players. Editing or deleting a project never alters already-published rulesets or events.

| | Personal Project | Organization Project |
| --- | --- | --- |
| **Owner** | One user (private) | An approved organization (visible to all members) |
| **Publishes to** | Any number of **temporary events** (up to 3 active at once; 14 days default, 30 max, then 14 days read-only) | One permanent ruleset matching the project's slug |
| **Limits** | Up to 5 projects, 2 MiB each | Published rulesets + up to 10 unpublished projects, 8 MiB each |
| **Inactivity** | Marked inactive after **180 days** without owner/MCP use (automatic GitHub syncs do not count); deleted 30 days later unless reactivated | Never expires |
| **Eligibility** | Discord account ≥ 180 days, verified e-mail, confirmed within 6 months (MFA required for GitHub) | Role-based: Owner ≥ 360 days + MFA; Manager (`admin`) ≥ 90 days + MFA; Editor (`editor`) ≥ 7 days (MFA required to publish, hotfix, or issue preview links) |

A personal project can be **copied** to an organization where you have write access (only the newest files are copied—never events, links, or tokens). See the <a href="/organizer">Organizer Guide</a> for full eligibility and organization application steps.

### Snapshots and History

Every edit, upload, or sync that changes the files creates an immutable snapshot. Four of them have a role:

| Snapshot | Role |
| --- | --- |
| `source` | Newest saved files. May contain errors. |
| `good` | Newest version with zero errors. Used by Previews and Preview Links. |
| `previousGood` | The valid version immediately before `good`, for quick comparison or rollback. |
| `baseline` | Optional user-chosen reference (a valid snapshot, the live published version, or an event) used by diffs and *Changes*. |

Publishing always requires `source` (the newest files) to be valid (`409 source_invalid`). An older `good` snapshot is never silently published in its place.

Earlier versions without errors stay in the **History** on the project page: the newest 20 of a personal project, 40 of an organization project. You can view, compare, export, and restore each of them, or use it as the baseline. In *Changes*, pick one under **Compare with** → *Choose from the history…*.

- **MCP edits are thinned out.** Of a series of edits by the same person less than 30 minutes apart, only the last stays once it is no longer among the 10 newest versions. Other versions are never thinned out. To keep a version for longer, make it the baseline.
- **Deleting** single versions is up to the project's owner, and in an organization the owner and managers. Versions with one of the roles above cannot be deleted.
- **While GitHub manages the project**, you can view, compare, and export the history, but not restore from it.

---

## Previewing & Preview Links

On the project page, **Edit rules** (**View rules** for a project you cannot edit) and **Player preview** open `/workspace/<project>/preview`, where you inspect `good` before publishing. The switch at the top changes between the two views:

- **Author view:** A menu arranged by purpose. *Overview* comes first; the rules are under *General rules*, *Rules by killer*, *Groups*, *Find a perk or item* and *Pool*; the checks are under *Errors and warnings* (which can leave out severities and single kinds of findings), *Changes* (diff against `previousGood`, `baseline`, or live), *Try a build* and *Compare killers and groups* (side-by-side killers or hypothetical group combinations). Reveals every rule layer and hidden groups. *Groups* shows a group as written, by its changes from the General rules, or as General + group; while editing, the *Result* section does so for the draft.
- **Player preview:** Renders the exact public projection players will see under your `manifest.yaml` `visibility` settings.
- **Try a build:** Available in both views. Building a loadout under the unpublished rules is a good way to find mistakes in them.
- **Note on live hotfixes:** Previews never include an active hotfix—they show what the files say. The temporary rulings stay in force on top of whatever you publish.

### 7-Day Preview Links

To share a draft with staff or captains who do not have an account, issue a **Preview Link** (`/preview/<token>`) on the **Publish** tab. It is for feedback before the release. To tell players about published rules, use **Copy rules link** at the top of the project page instead.

- Valid for **7 days** (non-extendable; issuing a new link invalidates the previous one; revocable anytime).
- Always follows `good`, displays a banner indicating it is an unpublished preview, and respects your public `visibility` settings (no raw files, downloads, or edit history are exposed).
- Anyone with the link can **try a build** under the draft rules. The build stays on that page: it cannot be saved, watched or exported, and it does not affect the visitor's own build or ruleset in the Build Crafter.
- Issuing or replacing a preview link requires publishing-level eligibility (including MFA for organization editors).

---

## Publication Review

Whenever you publish from a project (or an automatic GitHub sync runs), the server compares your candidate version against the currently live version **including any active hotfix**:

1. **Newly allowed content (shown first):** Every entity transitioning from `banned` or `out_of_pool` to `allowed`, per matchup, along with the exception, pool inclusion, or temporary ruling that unlocks it.
2. **Usual rules relaxed under a temporary ruling:** What the files newly allow while a ruling still decides the outcome. It stays allowed once the ruling is withdrawn, so it is approved now.
3. **Relaxed restrictions:** Combination bans lifted for some matchups and team limits loosened (`max_perk_repetition`, per-perk overrides, item type caps).
4. **Other changes & warnings:** Newly prohibited content, added/removed exceptions, group membership changes, pool/catalog changes, and compiler warnings.

If anything becomes newly allowed or any restriction is relaxed, publishing requires **one explicit acknowledgement token** (`acknowledgeNewlyAllowed`) covering all of these lists. If either the draft or the live target changes before you confirm, the token is invalidated and you must review again.

**Why MCP and CLI never publish:** Keeping publication on the web with a human-confirmed review token ensures that neither a misconfigured script nor an LLM steered by untrusted text inside workspace files can silently unlock banned content in a live tournament.

---

## Temporary Rulings (Hotfix)

A **hotfix** is a set of temporary rulings on a published version, for example to stop a bugged perk mid-tournament, or to try out one that the rules ban.

- **Effect:** Each ruling **allows** or **bans** one perk, item, add-on, offering, or map. The YAML files are evaluated as usual, then the ruling replaces the result for that entry. A permission works whatever bans the entry, even from outside the pool. Killers can only be disabled.
- **Several at once:** Withdrawals, reasons, and new rulings are collected on the page and go live together when you save. One save holds up to 1,000 rulings, counting each entry once per chosen killer. While you prepare a ruling, you see what the usual rules say, which rulings exist already, and which killers are not available.
- **Scope:** Against every killer, or against single killers. A ruling for a single killer goes before one for all killers, which goes before the files. When you rule for all killers, existing rulings for single killers on the same entry, including those you have not saved yet, are listed and withdrawn unless you tick them.
- **Unchanged:** Duplicates, limits (including `0`), banned combinations, and requirements still apply. An item whose type has a limit of `0` stays unusable even if a ruling allows it. Allowing an item does not allow its add-ons: allow banned ones separately.
- **Until withdrawn:** Rulings stay in force across new versions and GitHub syncs, even when the files come to agree with them. The publication review shows them, disabled killers included, for information; there is nothing to choose. Withdraw rulings one at a time or all at once. **Withdraw everything** takes effect as soon as you confirm it; rulings you are still preparing stay on the page, unsaved.
- **Many killers:** Rulings with the same entry, verdict, and reason are shown as one. Edit the reason or withdraw them together, or open the list to handle single killers. Reasons you are editing one by one stay until you type a reason for all of them.
- **Dormant rulings:** While its killer is not available, a ruling waits and players do not see it. It applies again when the killer returns. A killer newer than your `catalog_version` counts as out of the pool, together with its add-ons, until you update the version. If you change only dormant rulings, the new version's number and time are public, but not what changed.
- **Reasons and history:** A reason is optional, can be added, edited, or removed later for each ruling and each disabled killer, and is public while the ruling is in force. Applying the same ruling again without a reason keeps the existing one. If someone else changed a reason while you were editing it, you choose which one to keep; the page opens the entry in question. Replacement notes can be withdrawn on their own. The changelog of an organization's hotfix version is written for you, without reasons and dormant rulings. Who applied what and when is shown only to organizers.
- **Acknowledgement:** Whatever a change newly allows, including by withdrawing a ban, has to be acknowledged first, as in any publication.

Rulings change **only** what is published, never your project files or GitHub repository. Add whatever should last to the files as well.

Organizations manage them on the organizer page under **Hotfix**, and creators of temporary events on the event's card under **Temporary rulings**.
