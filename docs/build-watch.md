# Build Watch — Design Intent & Constraints

## Problem & Target Experience

Whenever a balancing ruleset or temporary event is updated (including temporary rulings, which can allow as well as ban), existing builds held by players or services can silently become invalid and previously required manual re-verification.

**North star UX:** once a user or service registers what to track, they should need **zero manual action**—notifications arrive automatically only when something breaks (or changes, if opted in).

## Audiences & External World Assumptions

1. **Players & tournament teams**
   - Competitive *Dead by Daylight* teams typically operate as 4 Survivors + 1 Killer. Players need to share a watchlist across teammates without applying for a reviewed Organizer `organization`, while solo (1-person) watchlists must remain effortless.
   - Any teammate should be able to fix a broken build directly from a notification, with attribution history so the team knows who updated what and concurrent edits do not silently clobber each other.
2. **Always-on custom-match services (e.g., DbD Ranked, DbD Arena)**
   - Services may keep recommended builds in RBD and link or embed a gallery on their own sites. Others maintain their canonical builds externally.
   - `rbd` should not babysit their workflow; providing clean engineer-facing integration surfaces is sufficient:
     - **Sync API** (bearer-token bulk sync with `externalId` / `externalUrl`) when they want `rbd` to run re-validation and push regression alerts.
     - **Ruleset-update webhook + CLI (`rbd check-builds`)** when they keep builds strictly external and run validation in their own pipeline/CI.

## Scope Boundaries (Deliberate Non-Goals)

- **Private watchlists, shareable galleries:** Only explicitly published snapshots are public, or those of a gallery whose manager turned on [auto-publish](#auto-publish). Discovery stays with the publisher. No global directory, cross-gallery search, likes, comments or follows.
- **Notification channels limited to Discord Webhook & generic HTTPS Webhook:**
  - Discord Bot DM requires sharing a server with the bot, adding operational burden.
  - Email conflicts with `rbd`'s policy of never storing email addresses.
  - Web Push carries delivery/opt-in friction disproportionate to its value for this audience.
- **Zero-login browsing & crafting preserved:** Only continuous monitoring (`Build Watch`) requires Discord login.

## Key Design Decisions

- **Noise-free default (`regression`):** Unrelated ruleset edits must not spam users. By default, notify only when tracked builds newly become invalid or their violations change. Resolution notices (`all_changes`) and raw ruleset-update pings (`ruleset_updates`, allowing 0 builds) are opt-in.
- **Validate against public projection only:** Re-validation always runs `validateBuild()` against `projectPublicRuleset()` output so private group names or hidden rule provenance never leak into notifications or API responses.
- **Relaxed personal eligibility:** Personal watchlists target regular players rather than tournament organizers, so account age is lowered to **30 days** (and **7 days** for invited editors of personal and organization watchlists, matching org collaborators), relying on per-account limits, SSRF guards, and auto-pause on repeated delivery failure to prevent abuse.
- **Editors of a single organization watchlist:** Organization members and roles are managed on the organizer page only, and apply to all of the organization's watchlists. An owner or admin can also invite editors to one watchlist, on its Team tab. Such a guest has a `watchlist_members` row and no `org_members` row, so every check of organization access refuses them without knowing about guests.
  - Guests read the list, edit and check builds. `watchAccess` gives them the role `editor`, so whatever asks for a manager, gallery management included, refuses them. Keep new management routes on `requireManager` or that role.
  - Organization members, notification destinations, deliveries and credentials are left out of a guest's responses, not only hidden on the page.
  - An invite works only while its creator is an active owner or admin, as API tokens do. Removing a guest revokes the list's open invites, because a link with free seats would let them return. Personal lists keep their links.
  - Membership in the organization takes precedence over a guest's seat. Removal from the organization ends both.
- **Encrypted webhook secrets & optimistic concurrency:** Discord webhook URLs and generic webhook signing secrets are encrypted at rest in D1 and masked in responses. Build edits use `expectedRevision` optimistic locking and retain per-build revision history.

## Reading a watchlist

Teams come to Build Watch to manage and fix builds, so the builds dominate the page and text opens on demand.

- The Builds and Gallery tabs keep the public gallery's order: by Killer, played or faced, then by side, with common rules last. There is no other grouping. Neither violations nor edits nor a filter change that order. The two sides stand in separate sections, never next to each other as if they were a pair.
- A Killer with one build gets no heading in both tabs: the card shows the face and the name. Such cards share a grid without a common panel, each of its own height, so that neighbours never read as a matchup. All builds decide this, so that a filter does not rearrange the page.
- Headings and cards name the Killer alone. The builds show the side: a Killer's band has its color and no item. Below a Killer with both sides, each section is titled by its side.
- Pages in the Builds tab end between Killers, so that the count in a heading is always what stands below it.
- Each card says whether the build is valid, with the number of violations. The places at fault carry a mark, and the reasons stand below the build without a click. The same reason is one line that names the players concerned, unless the rule is about the whole team.
- Cards draw a build as the Build Sheet does, and take its numbers from it, so that the pages and the PNG cannot drift apart. Each player is a band with the color of their side at its left edge. A line parts three groups: the perks, the item or power with its add-ons, and the offering. Names stand above the slots, so that a long one never makes the icons smaller.
- The ratios among the icons never change. Relative to perks, the other icons have sizes that make all look alike. An item leads and its two add-ons follow, so they are smaller than it. A power's two add-ons are peers and all there is to it, so they are larger than an item and smaller than a perk.
- Gaps say what belongs together. An item's add-ons are close to each other, and the item is always farther from them than they are from each other. A power's add-ons are about as far apart as perks, or slightly less. The room at each side of a line is wider than between perks. Perks are as far apart for a Killer as for Survivors.
- Cards stand in two columns at most, and only where a whole row keeps its perks at 72 px. Narrower pages have one column, where the icons of a row shrink together if they must. In a wider card the room goes to the gaps and to all icons alike, perks up to 82 px, until the row is that of the Build Sheet. No card is wider than that, so that no band runs on empty, and further room stays free at the right.
- On the Build Sheet, the shield at the start of a Killer's row takes room, so all gaps of that row shrink alike. With the portrait beside the row there is no shield, and the row has its full gaps.
- A filled slot has no frame, because the icon has its own and shows the rarity. A violation outlines the icon's shape in red and adds a sign. An empty slot is a dashed outline as in Build Crafter, without the plus.
- Titles are optional everywhere: when saving, on PNG import, in Crafter and in the Sync API (`""`, never `null`). Nothing makes one up. A build without a title and a player without a nickname get neither a stand-in nor an empty line. Screen readers still hear one, and so does a list where text is all that tells builds apart. A tooltip names what is in a slot, not the slot, whose place shows that already.
- Each build's icons are one stop for the Tab key, and arrow keys move between its icons.
- The date of the last change stands beside the title: relative for up to six days, then as a UTC date. The tooltip has the full local time. In a gallery it belongs to the dates that the publisher may switch off.
- The title and the Survivors' nicknames can be edited on the card, all at once: one revision, one entry in the history. No rule is about them, so the check result stays. If somebody else saved first, only what the person typed goes onto the newer build, after they have seen it. Synced builds are left out, because the next sync would overwrite the names.
- A card whose published copy differs from the build says so. The gallery itself never changes before the next publication, except by [auto-publish](#auto-publish).
- The Gallery tab shows the copy that the current choice would publish. While it differs from the current build, both results stay visible: a fixed build must not hide a violation that visitors see. Cards stand where the current build belongs, and never move or vanish because somebody ticked them.
- The Gallery tab is one column: the status with the address and auto-publish, notices, display, the publisher as a summary that opens for editing, and the builds. Filters, the number selected and bulk actions stick above the builds, and the heading of a Killer sticks below them. The bar that publishes sticks to the bottom, above the site's navigation, so that it is always in reach, also before the first publication.

Long lists render the first screens at once and the rest right after, without a button, so that the browser's own search still finds every build.

## Build Gallery — publication contract

A personal owner or organization manager can publish one gallery per watchlist. A gallery follows the latest public version of the list's ruleset, including an unlisted ruleset. Temporary events are outside this scope. Visitors with the URL can view the gallery without logging in, including through an iframe. The link can be forwarded. Removing a gallery cannot revoke downloaded PNGs.

### Independent loadouts

Publish one sheet per selected build. Killer and Survivor loadouts are chosen independently in competitive play. No build mode holds both sides. Preserve the difference between a solo Survivor and a team of one because their validation differs.

Group by Killer and then side. Nobody can choose another grouping, neither publisher nor visitor. Each combination is a section of its own, so that builds are compared only with those they could replace. Within one, larger teams come first, and builds with a different number of players never share a row. For Survivors, use the opposing Killer. Without one, label the build “common rules only” because Killer-specific restrictions have not been checked. Preserve filters in shareable links.

Visitors look for a Killer first. One bar with the side, the Killer, the search and the switch between icons and names is the only thing that sticks, on the page, in embeds and in the preview. It does not stick on low screens.

- Its Killer button names the Killer whose builds are at the top of the view and follows the scrolling. That is a position, not a filter: the button stays neutral, screen readers hear “All Killers, showing …”, and changes are not announced. Only a chosen Killer gives it the accent color and a separate button to clear it. Without results it shows “All Killers”.
- With `fixed=1` and a `killer`, the name stands there as text, without a button.
- Since the bar names the Killer, headings in the list scroll away. Only Killers with several builds have one. A single build has the face and name on its card, as in Build Watch, whose own headings still stick.
- On phones the bar is one row. The search is an icon that opens over the row, and an active search stays visible as a chip that clears it. Only the narrowest phones get a second row, while both a Killer and a search are set.
- A new filter brings the start of the list back below the bar if the visitor had scrolled past it.

The number of builds stands below the bar, only while a filter leaves some out. Results use the words of Build Watch, plus “being checked” for a result of an earlier version. Icons or names is the only display setting, and it is always in view.

### Publication lifecycle

- The first publication, and one after a withdrawal, shows the whole gallery as visitors will see it. An update shows what changes since the current public revision: settings, then added, updated and removed sheets, with the number of the others. The whole gallery opens on demand. The API compares (`changes` in the answer of `/gallery/preview`), with the public copy and not with the form.
- Warnings in the preview are about news only: an unlisted ruleset that the last publication did not already reveal (`published_unlisted`), player names that become public, content that will be deleted. There are no checkboxes to confirm them, because pressing the button does. Without any change there is nothing to publish, unless it clears a notice.
- Preview exactly the fields intended for public display. Allow anonymous publication and separate choices for the publisher's details, player labels and dates.
- What a publisher may show depends on who owns the watchlist, not on who presses the button:
  - A person, also with a team: at most a name of one line, up to 40 characters, without links, always marked as unverified. No descriptions of sheets, introduction, website or Discord invite. Otherwise a gallery is free advertising space that nobody reviews.
  - A reviewed organization: descriptions, an introduction and links. Its name is optional, and only the registered one. Never name an organization that was anonymous or used another name: that takes a manager who turns the name on and publishes.
  - Nobody: a logo.
- An organization needs a current [representative check](./organizer-eligibility.md#organization-representative) to publish or update a gallery (`403 org_representative_recheck_required`), because the page then says that it was reviewed and shows its links. Nothing else in Build Watch asks for it: a public gallery stays public when the check lapses, and previews, withdrawal, builds and notifications go on.
- `isPublisherName` in `@rbd/core` judges a person's name for both the API and the form, after NFKC and without invisible characters. It counts code points. It refuses addresses and invites, not every name with a dot: `Fog.gg` is a team.
- If an organization is renamed, a gallery under the old name becomes anonymous until a manager publishes the new one.
- Keep the publisher and the organizer of the rules apart, each with its own label, wherever a gallery is shown. They may differ, and an unverified name can be that of the organizer. Never show the publisher's name without its status. The status is a badge of its own before the name, never words behind it, because a name can hold the same words. Where there is only text, such as the title of an embed's frame, the status also comes first and the name last. The PNG names the organizer only.
- `restrictSettings` in `apps/api/src/gallery.ts` decides this for every answer, so that galleries published earlier follow at once. The keys stay in the answers as `null`. A preview or publication with something that is not allowed is refused with `400 gallery_field_not_allowed`. A logo is refused before that, for everybody, as a malformed request (`400 invalid_request`). The form hides what is not available.
- Do not delete stored content in bulk because of these rules. It stays until the next publication, and only the names of the fields (`withheld`) reach the managers, for the notices in the Gallery tab and in the preview. Both say that the next publication deletes the earlier content. Never send the content itself.
- Publish an allowlisted snapshot of the reviewed revision. Never expose private notes, sync identifiers, source URLs, actors, members or history. Remove hidden fields before creating any public payload, including embedded PNG metadata.
- Editing or syncing a build leaves the published snapshot unchanged, unless [auto-publish](#auto-publish) is on. Show pending changes and let a manager compare and publish. Only what visitors would see counts as one: not a nickname while player names are off. Deleting the source build withdraws its sheet at once, including on sync replacement (the default mode, also with an empty list).
- Never let sheets end unnoticed. Count them in the transaction that deletes the builds, and only in a gallery that is published. Sync and delete answers carry the number (`changes.endedSheets`, `endedSheets`), every webhook gets `gallery_sheets_removed` whatever the notification mode, and the Gallery tab shows the total since the last publication. Public answers never mention it.
- What a manager reviewed is what gets published. A preview belongs to the gallery revision it was opened for: any publication or withdrawal by somebody else, and any write by auto-publish, drops it and asks for another review. A manager's own withdrawal keeps their unpublished draft.
- Deleting the watchlist or its owner's account ends the public URL and every embed for good. Say so before the deletion.
- Revalidate published snapshots independently of drafts and signal regressions even if a newer draft passes. Show the checked ruleset version. Never show an obsolete pass during revalidation. Suspend public access when the target is unavailable.
- Publishers can show violations inline, collapse them by default within their Killer and side with the number in view, or hide affected sheets until they pass. Hidden sheets must also be absent from public responses and embeds.
- Lead those who may manage the gallery from the public page to its watchlist, also when they open the address directly. The page asks a signed-in endpoint (`GET /api/watch/galleries/:galleryId`) apart from the public answer, which never names the watchlist. Everybody else gets `null`, with no difference between a gallery of others and none. Editors, embeds and the preview get no link.
- Keep public pages read-only, unindexed and reportable. Only the public embed should permit framing by third-party sites.
- Viewing a gallery writes nothing to D1 and has no per-IP counter in the Worker, like every public read: tournament venues share addresses, and floods are the edge's business. See [`architecture.md`](./architecture.md).
- An embed's language comes from `?lang=` in the copied code, and its visitors can switch it there. Neither touches their settings on the site.

### Auto-publish

The one exception to the review before every publication. A manager turns it on per gallery, off by default (`PATCH /api/watch/lists/:id/gallery/auto-publish`, `{ enabled }`).

**What it publishes**

- Builds that a manager or a Sync API token adds, and their edits of builds that are **already published**. An edit publishes the whole build as it is now, with earlier changes that were not published. An edit never publishes a build that is not in the gallery.
- Nobody else triggers it: not an organization's `editor`, not an invited editor, and not a manager who lacks the account requirements. They could not publish by hand either.
- Turning it on publishes nothing that is there already. The dialog says so, with the numbers, and names the published display settings, above all whether player names are shown.
- Builds with violations are published too. `violationDisplay` decides what visitors see of them.
- New sheets go to the end, without a description. Updated ones keep their address, position, description and first date. Settings, `ended_sheets` and withheld content stay as they are: only a person's publication reviews those.
- A change that visitors cannot see (a note, a source URL, or a nickname while names are off) brings the copy up to date without a new gallery revision or date.

**How it writes**

- `writeBuilds` adds its statements (`apps/api/src/auto-publish.ts`) to the transaction that saves the builds, and never calls `publishGallery`. A rollback, such as for too many builds, takes the sheets along. An edit that lost to another one publishes nothing.
- It never makes a save fail. The answer says what happened (`gallery`, in the Sync API `changes.gallery`), with a reason if something stayed out.
- Every save can opt out with `publish: false`. The pages announce a publication before the save. They send `publish: true` only where they did, so that a page loaded before the switch was turned on publishes nothing unannounced. Editing names on a card only has the announcement, no checkbox.

**When it pauses**

A pause is derived from the current state and never stored, so that auto-publish goes on by itself once the cause is gone. In this order: `hidden`, `withdrawn`, `target_unavailable`, `representative` (the organization's check lapsed), `enabler_lost`. The last one means that whoever turned it on is no longer an active owner or admin of the organization, like the creator of an API token. Another manager takes over by turning it on again.

- On takes a public gallery, the account requirements and a current representative check. Off takes the manager's role and a gallery, whatever its state, like a withdrawal.
- Publishing a withdrawn gallery again resumes auto-publish. The preview says so.

**Two counters**

`revision` counts every change that visitors can see. `epoch` counts only what people decide: publications, withdrawals and moderation. The Gallery tab keeps both with a draft:

- Same epoch, newer revision: only auto-publish wrote. The draft takes over the new sheets and keeps what the person changed, with a notice.
- Another epoch: somebody else decided. The draft waits for the person, as ever.
- An open preview closes in both cases, and the notice names the cause.

Audit entries: `watchlist.gallery.auto_publish_setting` for the switch, `watchlist.gallery.auto_publish` for each write that visitors can see.

### Shared views and embeds

- On the public page, **Share** offers the current view to any visitor as an ordinary link or as iframe code. Neither asks for a login or a role, because both only repeat what is public. Fixing the filters is off at first. The preview opens the embed's address in a new tab, never in a frame on the page, so that the site's own policy need not allow frames.
- The address is a public contract that other sites build themselves: `killer` (a catalog slug or `none`), `kind` (`killer` or `survivor`) and `q` on `/gallery/:galleryId` and `/embed/gallery/:galleryId`, plus `lang` and `fixed` on the embed only. Do not rename them or change their meaning.
- `fixed=1` locks `killer` and `kind`, each only if the address sets it. Without either it locks nothing. A malformed `killer` stays locked and matches nothing, so that a mistake never shows every Killer's builds. An unknown `kind` is ignored. A locked Killer is shown as face and name without controls. `q` stays editable, and clearing filters keeps the locked ones. Ordinary links never carry `fixed`.
- A lock is presentation, not access control. The public answer still holds every visible sheet, and the address can be edited. Never describe it as a restriction.
- No match is a normal result. Say so and keep the locked filters instead of widening the view.
- A filtered address follows the gallery's lifecycle: later publications appear in it, and it ends with the gallery. It holds no copy and needs no record of its own.

The guide [Build Gallery](../apps/docs/src/content/docs/guides/build-gallery.md) documents the parameters, examples and Killer slugs for integrators.

## Webhook payloads about galleries

Generic webhooks get the common fields `event`, `deliveryId`, `createdAt`, `watchlist`, `target`, `totals`, `regressions` and `resolved` with every event. Two more fields are about the gallery. They have separate names because their items differ, and no event carries both.

| Field | Events | Shape |
| :--- | :--- | :--- |
| `gallery` | `build_regression`, `build_resolved`, `ruleset_updated`, if the published gallery has sheets | `{ regressions: Sheet[], resolved: Sheet[] }` |
| `removedSheets` | `gallery_sheets_removed` only, with at least one item | `RemovedSheet[]` |

- `Sheet`: `{ id, title, externalId, externalUrl, status, violationCount, violations, url }`. The published copy, checked on its own, with at most 20 `violations`.
- `RemovedSheet`: `{ id, title, externalId, externalUrl, url }`. There is no check result, because the sheet is gone.

In both, `id`, `externalId` and `externalUrl` are those of the source build, `title` is the published one, and `url` opens the Gallery tab for the team. `externalId`, `externalUrl` and `url` may be `null`. `gallery.resolved` stays empty with the notification mode `regression`.

A new version breaks a published copy whose build was already fixed:

```json
{
  "event": "build_regression",
  "regressions": [],
  "resolved": [],
  "gallery": {
    "regressions": [
      {
        "id": "4b1f…",
        "title": "Runner",
        "externalId": "runner",
        "externalUrl": "https://example.com/runner",
        "status": "invalid",
        "violationCount": 1,
        "violations": [{ "code": "…", "message": "…" }],
        "url": "https://rbd.example/watch/7c2e…?tab=gallery"
      }
    ],
    "resolved": []
  }
}
```

A sync leaves out a published build, or a person deletes it:

```json
{
  "event": "gallery_sheets_removed",
  "regressions": [],
  "resolved": [],
  "removedSheets": [
    {
      "id": "4b1f…",
      "title": "Runner",
      "externalId": "runner",
      "externalUrl": "https://example.com/runner",
      "url": "https://rbd.example/watch/7c2e…?tab=gallery"
    }
  ]
}
```

The examples leave out the other common fields, and the other fields of a violation.

Five failures in a row pause a webhook. Discord's `429` is recorded as a failed delivery and as the webhook's last result, but does not add to that count: deleting many builds one by one must not silence later violations. The message itself is not sent again.
