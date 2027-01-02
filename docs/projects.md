# Projects

A **project** keeps the files of one ruleset on the server, apart from anything that is published. It is where people edit the rules, upload files, connect an agent or a GitHub repository, preview, compare and publish. Everything is on the **Projects** pages (`/workspace`, `/workspace/<id>`).

| | Personal project | Organization project |
|---|---|---|
| Owner | One person | The organization; every member can open it |
| Others | [Invited editors](#invited-editors) of this one project | The same, without becoming members |
| Publishes | Any number of [temporary events](#6-temporary-events) | Exactly one ruleset, the one with the project's slug |
| Limits | 5 projects, 2 MiB each | Published rulesets plus 10 unpublished projects, 8 MiB each |
| Unused | Inactive after 180 days, deleted 30 days later | Kept |
| Requirements | `personal_project`: Discord account of 180 days, verified e-mail, confirmation within six months; MFA for GitHub | Those of the member's role ([eligibility](organizer-eligibility.md)) |

Publishing across owners is refused (`403 cross_owner_publication`). A personal project can be **copied** to an organization where the person may write: only the newest files are copied, never events, history, connections or links.

Published rulesets and events keep their own copy of the files. Editing or deleting a project never changes them, and a project can be used again after its events end.

### Invited editors

The owner of a personal project, and an organization's owner and managers, can invite up to 10 people to one project (*Editors* on the project page).

| | Invited editor |
|---|---|
| Sees | This project: its files, versions, previews and comparisons with the published version, and the links for players to what is live: the published ruleset, or the active [temporary events](#6-temporary-events) of a personal project. It is listed under *Shared with me*. |
| Changes | The files (web edits, uploads, restoring a version) and the comparison baseline, on the website or with their own [MCP](remote-mcp.md) connection |
| Cannot | Delete versions from the [history](#history), rename, review for publication, publish, issue or revoke preview links, use or see the GitHub link, invite or remove others, copy, reactivate or delete (`403`) |
| Never reaches | The owner's other projects, the management of events (their settings, hotfixes, export, moderation and deletion date), rulesets' settings or organization pages. Of an event, they get its name, its end, its link and whether the project has changes that it lacks; ended and hidden events are left out. |
| Requirements | `project_collaborator`: Discord account of 7 days, verified e-mail, confirmation within six months. An organization must be active, with a current representative. |

- **Stronger access always counts.** Owners and members keep their own role, and an invite never changes it. Somebody who joins the organization later has the member's role and is no longer listed as invited.
- **An invite link** (`/workspace/invite/<token>`) is shown once, works for 72 hours by default (at most 168) and admits one person by default. It also ends when it is revoked, when an editor is removed, when the organization is suspended, or when the person who made it can no longer manage the project. Only a hash is stored.
- **Joining takes one step.** Somebody logged in confirms on the page. Somebody logged out chooses *Log in with Discord and join*, and [the login completes the invite](organizer-eligibility.md#logging-in-to-join).
- **Removing an editor** ends their access, MCP tokens and connections at once. Their edits stay. Removing somebody from the organization also ends such a seat in its projects.
- **While the owner of a personal project is suspended, invited editors only read,** by MCP too (`403 project_owner_suspended`; `edit` connections become read-only). They can leave, and the owner's invites admit nobody. Nothing is revoked, so everything works again once the account is restored. Editors see that the account is suspended, never why.
- **While GitHub manages the project, invited editors only read.** They never act through the GitHub App, which can only read repositories itself.

## 1. Versions

Every write stores an immutable snapshot, except an upload, a web edit or a restore whose files are those of the newest version already. A project points to at most four snapshots, which are never deleted while it does:

| Name | Meaning |
|---|---|
| Newest files (`source`) | What was uploaded, edited or synced last. It may have errors. |
| Newest version without errors (`good`) | What previews and preview links show. |
| The one before (`previousGood`) | To compare with or go back to. |
| Baseline (`baseline`) | Optional, chosen by a person: a version without errors, the published version or an event. |

The published version belongs to the ruleset or event, not to the project. The page shows whether the project has unpublished changes, or only changed files that would publish the same content (`onlyFilesChanged`, [what counts](github-app-sync.md#changes-without-effect)), and whether something else was published since the draft started. Publishing and changing the baseline answer `onlyFilesChanged: null` where that would take another compilation; the page then keeps what it knew.

### History

Besides those four, a project keeps its earlier versions without errors. They can be viewed, compared with, exported, restored and made the baseline. The rules are in [`snapshot-history.ts`](../apps/api/src/snapshot-history.ts):

- **Limit:** the newest 20 versions of a personal project, 40 of an organization's. An older one stays only while the project points to it.
- **Edits over MCP are thinned out.** An agent stores a version with each call. Beyond the 10 newest versions, an edit goes when the very next write was another MCP edit of the same person less than 30 minutes later, so that the result of each run stays. A version with errors or a deleted version in between ends the run. Web edits, uploads, syncs and restores are never thinned out.
- **Not part of it:** versions with errors, of which only the newest files are kept, and baselines taken from a publication or an event.
- **Deleting a version** is for the owner of a personal project, and an organization's owner and managers, while Ready by Daylight manages the files. A version that the project points to is refused (`409 snapshot_in_use`).
- **While GitHub manages the project** or its owner is suspended, the history can be viewed, compared and exported, but not restored from or deleted. It survives switches between GitHub and Ready by Daylight.

Files with errors are stored and shown with their diagnostics, and the last version without errors stays available. Publishing by hand is refused until the **newest** files are valid (`409 source_invalid`); an older version is never published in their place.

Rules can be [edited on the website](#5-editing-on-the-website), though not as raw YAML. Any version can be exported as a `.zip`, whoever manages the project and even while it is inactive.

## 2. Who manages the files

A project is managed either by Ready by Daylight (web editor, web upload and [Remote MCP](remote-mcp.md)) or by [GitHub](github-app-sync.md).

- **While GitHub manages it, only the repository changes the files.** Web edits, uploads and restores are refused (`409 project_github_managed`), and MCP is read-only.
- **Starting from GitHub** creates a project whose files come from a repository from the first version on, in one step ([how](github-app-sync.md#starting-a-project-from-a-repository)). Nothing is created from a repository version with errors.
- **Moving to GitHub** takes two steps. The first reads and checks the branch and shows the differences; a repository version with errors is refused. The second confirms exactly that version. A failure at any point leaves the project as it was.
- **Returning to Ready by Daylight** is always an explicit step. Pausing, removing or breaking the GitHub link never does it. The files stay as last synced.
- **A new source ends what was handed out for the old one.** Moving to GitHub, changing the GitHub repository, branch or directory, and returning to Ready by Daylight revoke the preview link and every MCP token, connection and pending code, `read` ones included. Issue a new link and authorize agents again. Ordinary edits, pushes, syncs, pauses and mode changes keep them, and so does connecting the same source again.

Every write is conditional on the `revision` and `management_epoch` that the writer read. A stale upload, or an MCP or sync request that began before a switch, writes nothing (`409 project_changed`). Of two switches at the same time only one happens, and the other changes nothing of its result; a link or token requested just before a switch is not issued after it. MCP edits that lose a race with another edit are applied again on the new revision.

## 3. Reviewing and publishing

1. **Review** (`POST /api/projects/:id/review`) compares the newest snapshot with the chosen target and returns the snapshot ID and the target's version or revision.
2. **Publish** (`POST /api/projects/:id/publish`) sends both back. If either changed meanwhile, nothing is published and a new review is needed.

Newly allowed content and relaxed restrictions need the usual acknowledgement ([architecture §5.2](architecture.md#52-publication-review)).

### Temporary rulings (Hotfix)

A hotfix is a set of temporary rulings on what is published. It sits **outside the evaluation of the YAML files**: the files are evaluated as usual, then each ruling replaces the result for the one entity it names, and nothing else.

- **What:** survivor and killer perks, items, item and power add-ons, offerings of each side, and maps. A ruling allows or bans. A permission works whatever bans the entity, also outside the pool, as long as the locked or bundled catalog has it. Killers can be disabled, never newly allowed.
- **Against whom:** every killer, or single killers. A ruling for a killer goes before one for every killer, which goes before the files. A ruling for a killer never reaches other killers, or builds without an opponent.
- **What it never relaxes:** duplicates, limits (0 included), banned combinations, requirements and the rules of the game. Builds are checked against the result after the rulings.
- **Replacing:** a new ruling for the same entity and killer replaces the old one. A new one for every killer withdraws those for single killers, unless the person keeps them. That includes those waiting for the same save.
- **Lifetime:** until somebody withdraws it, one by one or all at once. Publishing, GitHub sync and files that come to the same result never end it. The publication review lists the rulings and the disabled killers for information: whether the files agree by now, and which ones fall dormant or apply again.
- **Dormant:** while its killer (for a power add-on, its owner) is not playable, a ruling waits. That includes a killer that the locked catalog does not have yet: the files allow nothing for it, so a ban matches them and an allowance differs. Organizers see it; players, exports and public data do not. A change that only touches dormant rulings still makes a version, whose tag and time are public like those of any other, but not what it is about.
- **Reasons** are optional and can be added, edited or removed later, for each ruling and each disabled killer. They are public while the ruling is in force. The management page marks what has none. Applying the same verdict again without a reason keeps the one there is; only an explicit edit removes it. If somebody else changed a reason while it was being edited, the page asks which one to keep before it saves.
- **Replacement notes** (`globalNotesOverride`) can be withdrawn alone, and their reason edited like any other.
- **Several killers:** rulings on one entity with the same verdict and reason are shown as one entry, whose reason can be edited or which can be withdrawn as a whole or killer by killer. More than ten killers are counted, and their names unfold.
- **Saving:** the page collects withdrawals, reasons and new rulings, and saves them together as one version or revision. Withdrawing everything is the exception: it takes effect once confirmed, and leaves rulings that are still being prepared on the page, unsaved. While a ruling is prepared, it shows what the files say, which rulings exist already and which killers are away. Allowing an item does not allow its add-ons.
- **Changelog:** a hotfix version of a ruleset gets a generated English and Japanese changelog of what players notice, unless the request brings one. Reasons are left out, because the changelog stays public after the ruling ends, and so is everything dormant.
- **History:** who applied, changed or withdrew what, and when, is shown to the people who manage the target and never published. For rulesets it comes from the versions, for events from the audit log.

Projects and repositories stay as they are, so what should last has to be added there too.

| Endpoint | |
| --- | --- |
| `GET /api/orgs/:org/rulesets/:slug/hotfix`, `GET /api/events/:id/hotfix` | The rulings with their state, who applied them, what the files alone say (`normal`), and the history. Members of the organization, or the event's creator. |
| `POST` on the same paths | `{ "change": { "apply": […], "withdraw": […], "reasons": […], "disableKillers": [{ "killer": …, "reason": … }], "restoreKillers": […], "killerReasons": [{ "killer": …, "reason": … }], "withdrawNotes": true, "notesReason": … } }`, or `{ "hotfix": null }` to withdraw everything. `expectedVersionId` or `expectedRevision` refuses the request when somebody else was faster. A request holds at most 1,000 rulings, counting each entry once per named killer. |

Whatever a change newly allows needs the usual acknowledgement (`409 review_acknowledgement_required`), also when a ban is withdrawn. The same goes for files that newly allow something under a ruling: nothing changes for players yet, but it would stay allowed after the withdrawal, so it is approved when the files are published (`relaxedByFiles`). Other refusals: `409 hotfix_changed` (the ruling is gone), `hotfix_unchanged` and `no_hotfix`.

The older request `{ "hotfix": { "bannedSurvivorPerks": […], … } }` still adds bans. Overlays of that form are evaluated together with the files, as before, until the first `change` turns their bans into rulings for every killer. A reason belongs to what the same request adds: one given with new notes is not shown for killers or bans that are in force already. Its caller is not told about rulings for single killers, so it never withdraws them; only a `change` does.

A publication never withdraws a hotfix. `hotfixResolution: "discard"` is refused with `400 hotfix_discard_unsupported` wherever something is reviewed or published; withdraw the hotfix with the endpoint above. `"keep"` is accepted and changes nothing.

## 4. Previews

The page of the rules (`/workspace/<project>/preview`) shows the newest version without errors, and says so when newer files have errors. The project page leads to it by **Edit rules**, or **View rules** where the person cannot edit, and by **Player preview**. A *preview* always means unpublished content as players would see it. A switch at the top of the page changes between the two views.

- **Author view** (*Edit rules* while editing) is for everyone who may see the project. Its menu is arranged by purpose, beside the content on a wide screen and behind a button that names the open place on a narrow one. *Overview* shows what needs attention and leads to the rest. Under *The rules* (*Edit the rules* while editing), *General rules*, *Rules by killer*, *Groups*, *Find a perk or item* and *Pool* show each ruling with the rule behind it, hidden groups included. *Groups* shows a group as written, by its changes from the General rules, or as the General rules and the group together; while editing, its *Result* section shows the latter two for the draft. Under *Check*, *Errors and warnings* lists the problems, and can leave out severities and single kinds of findings (the counts elsewhere still cover all of them); *Changes* compares the version with the previous one without errors, the baseline or the published version, chosen there: first what was written differently in the rules, the group assignment, the killer files and the pool, then the effect; *Try a build* checks a loadout or a team against one killer, which also shows mistakes in the rules; *Compare killers and groups* sets killers or group combinations of this version side by side, without power add-ons and maps, which are chosen for each killer.
- **Player preview** is what the published page would show, under the same visibility settings. *Try a build* checks a build under the rules as players would get them.
- A live hotfix is never part of the preview, nor of a comparison with the published version: both show what the files say. The page lists the rulings that stay in force on top.
- Group combinations no killer has are marked *hypothetical*. Exceptions that name a killer are not applied to a combination.
- The open place, killer, group and equipment are part of the address. Refreshing loads newer files and keeps them.

### Preview links

Each project can have one preview link (`/preview/<token>`), for people without an account. It is issued on the *Publish* tab under *Pre-release preview link*, and is for feedback before the release. To tell players about published rules, use **Copy rules link** or **Copy Crafter link**: the head of the project page has them for everything that is live, and so has the message after publishing.

- Issuing or replacing one needs the same requirements as publishing: organization **editors need MFA**. Revoking does not, and neither does an editor's own preview.
- It works for 7 days and cannot be extended. A new link ends the previous one, and it can be revoked at any time. The address is shown once; only a hash is stored.
- It follows the newest version without errors, and says that it is an unpublished preview.
- It contains what players would see under the visibility settings, and no files, downloads, repository, owner, revision or edit history. It needs no human check, and is never cached (`no-store`), so revoking it takes effect at once.
- *Try a build* checks a Killer or Survivor build under these rules. The build stays on the page: it cannot be saved, watched or exported, and the visitor's own build and ruleset in the Build Crafter do not change.
- It is not listed or searchable, is marked `noindex`, and is sent with `Referrer-Policy: no-referrer`.
- It stops working when the project becomes inactive or is deleted, when the project's source changes (§2), when the person who issued it is suspended or removed from the organization (rejoining does not bring it back), and when the organization is suspended.

## 5. Editing on the website

**Edit rules** on the project page, or **Edit** on the page of the rules, opens Edit Mode (`/workspace/<project>/preview?edit=1`). It is part of the author view, so each edit is made next to the rule it concerns.

| Tab | Edits |
|---|---|
| Overview | General notes and rules; the locked catalog version; the pool: last chapter, last date, excluded chapters, single entries, the whitelist or blacklist of maps |
| Groups | Create or delete a group; notes, members, name, color, exclusive groups and rules |
| Killers | One killer: availability (ban, or take out of the pool) and notes at the top, then *Basics* (groups, anti-facecamp), *Killer side* (perks, power add-ons and their rarities, offerings, combinations), *Survivor side*, *Maps* and *Team limits* |
| Equipment | Every file's rule on one perk, item, item add-on or offering, with its exceptions; for perks, every file's combination bans. Power add-ons are on their killer's page |

The *rules* of the General file, a group or a killer are single bans, whole lists, combination bans and team limits, with the exceptions of General and group rules:

- **Whole lists:** switches a category between no list, a blacklist and a whitelist, or changes many entries at once. A new kind of list starts with the same effect as the old one. The page shows what becomes banned or allowed, and which exceptions carry over, before anything is applied. General rules have no list for power add-ons.
- **Combination bans:** for one Survivor, the whole Survivor team, or the killer.
- **Team limits:** copies of one perk, limits for single perks, and items of one type. They only tighten, so a group or killer value that is looser than a broader file's is marked as having no effect.
- **Maps:** the pool and each killer have a whitelist or a blacklist of maps, edited like any other whole list. Single maps of a killer can also be added and removed directly, except the last one on a whitelist: *Allow every map* lifts the restriction, and emptying the whole list bans every map. Switching a map off in the pool takes it off the pool’s whitelist.
- **Reasons:** each single entry can have one: an entry of a blacklist or whitelist, a rarity, a combination, a banned killer, a map on a killer's list, and everything the pool names one by one (excluded chapters, entries taken out or adopted despite the cutoffs, and its list of maps). It is the YAML comment beside the entry, at most 300 characters on one line, so a comment that is already in the file shows up as the reason. Players see it only when `allow_data_download` is on; the reason of an entry adopted into the pool is in the files only.
- **Notes** of the General rules, a group or a killer are shown to everybody who can see these rules.
- **Deleting a group** removes its members, its rules and notes, and the exceptions that other rules have for it. The dialog lists all of that first.
- **Catalog version:** any version this site knows that is not older than the one the pool was selected from. The pool keeps its selection; content that a newer catalog adds stays out until it is adopted.

- **Rarities:** the add-ons of whole rarities can be banned at once, with exceptions: item add-ons in every file, power add-ons on their killer's page. A group's bans of power add-on rarities can be lifted there but not added.

This covers what the `mutate_*` tools of [Remote MCP](remote-mcp.md) do, and the other way round, except for what has no counterpart on the website yet: `mutate_manifest` (name and description), `mutate_changelog`, `mutate_repair_file` (files with syntax or schema errors) and the reasons of exceptions and team limits in `mutate_reasons`. Without MCP these are changed by upload, as are the visibility defaults, which MCP cannot change.

- **Each category has a card of its own**, with what the file sets, how much that is, and the button that adds to it. On a killer's page the bans of other files are folded below, by file, with a list of the rulings and their reasons. The tabs of the page count the changes that are not saved yet. A group's file shows bans of power add-ons only when it has some; new ones belong to the killer.
- **Entries are shown as icons, names or both**, in the size that the person chooses. This holds for every tab and stays in the browser (`localStorage`). Dialogs that change something always show names.
- **Edits are a draft in the browser.** They use the same functions as the MCP tools, so comments and formatting stay. Every tab shows the draft at once, compared by default with the saved files. Each edit is announced with its name and an *Undo* button. *Undo* takes back one edit at a time, and *Redo* does it again until there is a new edit.
- **States, buttons and additions look different.** How something is now is plain text with an icon; what changes it is a button. “…” on a button means that a dialog comes first. Entries are added in a dialog that takes several at once and changes nothing until it is confirmed. In an editor, the name of an entry is no link, so a slip next to a button does not lead away.
- **Unsaved changes are marked where they are**, with the value before and after and a *Take back* button. The draft bar counts what differs from the saved files, not the edits: a ban that was lifted again is no change. *Take back* leaves out the edits that made the change, so comments and exceptions return as they were. It asks when other changes came from the same edit, and is refused when a later edit builds on it.
- **The draft survives a reload, a crash and a later visit.** It is kept in the browser's `localStorage` for each account and project until it is saved or discarded, also after a logout. The project page says when there is one, and the editor says when it was made. Two tabs with the same project show the same draft. When the browser refuses to keep it, the draft bar says so, and only then does leaving the page ask first. The browser keeps what each edit does and the files it led to. So edits that come back behave as before: a single change can be taken back, and all of them can be applied to newer files, also when others touched the same file. Only when an update of the site makes an edit do something else is it restored as whole files, which fit no file that was changed otherwise.
- **Saving shows all changes first**, together with input that is not applied yet.
- **Edits with a wide effect ask first** and list what they change: banning a killer, deleting a group, taking entries out of the pool, changing the pool's last chapter or date or its excluded chapters, allowing every map again for a killer, moving a killer between exclusive groups, banning a rarity of item add-ons or lifting that ban, and replacing, emptying or removing a whole list, or changing many of its entries. Discarding the draft asks as well.
- **Input that is not applied yet is not lost silently.** Notes, a new group, a prepared list or a combination that has not been added asks before the tab, the killer, the part of the killer's page or the page changes. A killer that is banned or out of the pool stays on screen and can still be selected.
- **Saving stores the whole draft as one version** and never publishes. It has the requirements, size limits and hourly limit of an upload. The version is stored as `via: upload` with the label `web_edit`, and the audit log has `project.edit` with the changed files.
- **When somebody else saved first**, nothing is written (`409 project_changed`) and the draft stays. It can be applied again, edit by edit, to the newest files and checked before saving, downloaded as a `.zip`, or discarded. Edits that no longer fit are listed; so is replacing or removing a whole list that the other person changed.
- A draft with errors can be saved like any other files. The page then shows the last state without errors, says so next to the save button on every tab, and lists the errors on the *Health* tab.
- **Edit Mode is unavailable**, and says why, while GitHub manages the project, while the project is inactive or its organization suspended, and for people who miss the requirements. It also needs one version without errors to start from.

A new project starts from one of these. All but the `.zip` open in Edit Mode.

| Start | Files |
|---|---|
| Current live version | Only for an organization project whose slug is already published, and then the default. Any other start becomes a draft that would replace the live rules, and the form says so. |
| Empty ruleset | The default otherwise: `manifest.yaml` and a `general.yaml` without rules. Edits add the other files. |
| Published ruleset | A copy of the newest version that is not hidden, archived rulesets included. |
| Sample league | The bundled example. |
| `.zip` | Files of one's own. |

**A published ruleset can be the base** when it allows downloads (`allow_data_download`), or when the person is a member of its organization. The others are listed with the reason why not: their comments and hidden groups are private. The copy keeps the rules, their comments, the catalog version and the other visibility settings. It leaves behind the name, slug, description, changelog and the permission to download, and a live hotfix, which is no part of the files. The origin is kept in the audit log and with the version (`via: copy`), and is not published. Later versions of the original do not change the copy.

The sample league is copied without its description and without the permission to download the files, which hold for the public example only.

### Without an account

The Web Editor at `/editor` (formerly `/try`, which redirects to it) is the same editor without a login. It opens on the sample league; the header switches to the starter ruleset or to a `.zip` of one's own, and asks first when edits would be lost.

- **Nothing is sent to the server** until the person creates a project. Files that were uploaded or edited are kept, with every edit, in the browser's `localStorage` (`rbd:trialDraft`), so a reload, a later visit and the login all continue where they left off. When the browser refuses to store them, the page says so and asks before it is left.
- **Save to device** downloads a `.zip`, which opens again in `/editor`, in a new project and in the local tools.
- **Save as a project** asks for the Discord login, returns to `/editor`, and creates a personal project under the usual requirements. People who miss them see why, and can still download the files. The copy in the browser is removed once the project exists.
- **The quick guide** (`/editor?guide=1`, or the button in the editor's rail) is a panel of three steps for any ruleset: edit a rule, see the effect on each killer, read through the changes. Its progress follows the draft and what is on display. It never edits, and only the address says whether it is open. It starts over when nothing is changed any more or other files are opened. MCP is the first recommendation for authors; the guide and the tutorial are for those who work in the browser without it. The author tutorial of the Docs (`guides/author-tutorial`) links to it; `apps/web/test/author-tutorial.test.ts` checks the tutorial's numbers and labels against the sample and the locales.
- Files with errors cannot be opened. There are no revisions, preview links, MCP or publishing.

## 6. Temporary events

- At most 3 at once per person, 14 days by default, 30 at most, then 14 days read-only before deletion; 2 MiB (`EPHEMERAL_*` settings).
- There is no limit on the number of updates. Formal updates of one event are at least **5 minutes** apart (`429 update_too_soon` with `nextUpdateAt`). The first update after creation does not wait.
- **Hotfixes** do not wait for that interval. They have their own limit of 60 requests per hour and person. A ruling that newly allows something takes two: the first is answered with the review to acknowledge.
- An event published from a project is updated from that project. An event uploaded directly, or whose project was deleted, can still be updated by upload.

## 7. Inactive personal projects

A project is *used* when its owner opens, previews, exports, edits or publishes it, asks for a sync, or an agent they authorized calls MCP. **Automatic GitHub syncs do not count**, and neither does the status polling of the GitHub tab.

After 180 days without use a project is inactive: writes, MCP, syncs and the preview link stop, while viewing, export and deletion still work. The owner can reactivate it within 30 days. A GitHub link then stays paused until it is resumed, and a new preview link has to be issued. After those 30 days the hourly job deletes the project; its published events stay until their own end.

## 8. API

All under `/api/projects`, for a logged-in person. Projects that the person cannot open answer `404`.

| Request | Purpose |
|---|---|
| `GET /`, `POST /` | List; create from `files`, `zipBase64`, `base` (`empty`, `live` or `{ orgSlug, rulesetSlug }`) or `github` (`{ installationId, repositoryId, branch, directory }`), by default the live version or no rules; `orgSlug` for an organization |
| `GET`, `PATCH`, `DELETE /:id` | Details (`events` to manage them, for the owner only; `liveEvents` with the links' minimum, for invited editors too); rename; delete (organizations: owner or manager) |
| `GET`, `PUT /:id/files` | The newest files with their `revision`; save web edits as one version, needs `expectedRevision` |
| `POST /:id/upload`, `/restore` | Replace the files; needs `expectedRevision`. Files that are the newest already change nothing, and the revision stays. `restore` takes `from`: `good`, `previous_good`, `baseline`, `published`, or `snapshot` with a `snapshotId` |
| `GET /:id/snapshots`, `DELETE /:id/snapshots/:snapshotId` | The [history](#history), newest first, without diagnostics; delete one version |
| `GET /:id/export`, `/preview`, `/compare` | ZIP; author and player view; differences from a reference. `snapshot` and `base` take a name or the ID of a version. Members only |
| `PUT`, `DELETE /:id/baseline` | Choose (`from` as for `restore`, or `event` with an `eventId`) or clear the baseline |
| `POST /:id/review`, `/publish` | See §3 |
| `POST /:id/copy` | Copy to an organization |
| `POST /:id/reactivate` | See §7 |
| `POST`, `DELETE /:id/share` | Issue or revoke the preview link; read at `GET /api/shared/:token` |
| `POST /:id/management/rbd` | Return from GitHub; needs `expectedEpoch` |
| `GET`, `POST /:id/mcp-tokens`, `DELETE /:id/mcp-tokens/:tokenId` | [Remote MCP](remote-mcp.md) |
| `/:id/github…` | [GitHub](github-app-sync.md) |
