# Build Watch — Design Intent & Constraints

## Problem & Target Experience

Whenever a balancing ruleset or temporary event is updated (including emergency hotfixes), existing builds held by players or services can silently become invalid and previously required manual re-verification.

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

- **Private watchlists, shareable galleries:** Only explicitly published snapshots are public. Discovery stays with the publisher. No global directory, cross-gallery search, likes, comments or follows.
- **Notification channels limited to Discord Webhook & generic HTTPS Webhook:**
  - Discord Bot DM requires sharing a server with the bot, adding operational burden.
  - Email conflicts with `rbd`'s policy of never storing email addresses.
  - Web Push carries delivery/opt-in friction disproportionate to its value for this audience.
- **Zero-login browsing & crafting preserved:** Only continuous monitoring (`Build Watch`) requires Discord login.

## Key Design Decisions

- **Noise-free default (`regression`):** Unrelated ruleset edits must not spam users. By default, notify only when tracked builds newly become invalid or their violations change. Resolution notices (`all_changes`) and raw ruleset-update pings (`ruleset_updates`, allowing 0 builds) are opt-in.
- **Validate against public projection only:** Re-validation always runs `validateBuild()` against `projectPublicRuleset()` output so private group names or hidden rule provenance never leak into notifications or API responses.
- **Relaxed personal eligibility:** Personal watchlists target regular players rather than tournament organizers, so account age is lowered to **30 days** (and **7 days** for invited team editors, matching org collaborators), relying on per-account limits, SSRF guards, and auto-pause on repeated delivery failure to prevent abuse.
- **Encrypted webhook secrets & optimistic concurrency:** Discord webhook URLs and generic webhook signing secrets are encrypted at rest in D1 and masked in responses. Build edits use `expectedRevision` optimistic locking and retain per-build revision history.

## Build Gallery — publication contract

A personal owner or organization manager can publish one gallery per watchlist. A gallery follows the latest public version of the list's ruleset, including an unlisted ruleset. Temporary events are outside this scope. Visitors with the URL can view the gallery without logging in, including through an iframe. The link can be forwarded. Removing a gallery cannot revoke downloaded PNGs.

### Independent loadouts

Publish one sheet per selected build. Killer and Survivor loadouts are chosen independently in competitive play. Build Crafter deliberately removed full-match creation. Exclude legacy `full_squad` from the picker and reject it at publication, without splitting it or changing the source. Preserve the difference between a solo Survivor and a team of one because their validation differs.

Group by side or Killer, with a publisher-selected default and visitor overrides. For Survivors, use the opposing Killer. Without one, label the build “common rules only” because Killer-specific restrictions have not been checked. Preserve filters in shareable links.

### Publication lifecycle

- Preview exactly the fields intended for public display. Allow anonymous publication and separate choices for profile details, links, player labels and dates. The ruleset owner and gallery publisher may differ.
- Publish an allowlisted snapshot of the reviewed revision. Never expose private notes, sync identifiers, source URLs, actors, members or history. Remove hidden fields before creating any public payload, including embedded PNG metadata.
- Editing or syncing a build leaves the published snapshot unchanged. Show pending changes and let a manager compare and publish. Deleting the source build withdraws its sheet at once, including on sync replacement (the default mode, also with an empty list).
- Never let sheets end unnoticed. Count them in the transaction that deletes the builds, and only in a gallery that is published. Sync and delete answers carry the number (`changes.endedSheets`, `endedSheets`), every webhook gets `gallery_sheets_removed` whatever the notification mode, and the Gallery tab shows the total since the last publication. Public answers never mention it.
- What a manager reviewed is what gets published. A preview belongs to the gallery revision it was opened for: any publication or withdrawal by somebody else drops it and asks for another review. A manager's own withdrawal keeps their unpublished draft.
- Deleting the watchlist or its owner's account ends the public URL and every embed for good. Say so before the deletion.
- Revalidate published snapshots independently of drafts and signal regressions even if a newer draft passes. Show the checked ruleset version. Never show an obsolete pass during revalidation. Suspend public access when the target is unavailable.
- Publishers can show violations inline, collapse them by default, or hide affected sheets until they pass. Hidden sheets must also be absent from public responses and embeds.
- Keep public pages read-only, unindexed and reportable. Only the public embed should permit framing by third-party sites.
- Viewing a gallery writes nothing to D1 and has no per-IP counter in the Worker, like every public read: tournament venues share addresses, and floods are the edge's business. See [`architecture.md`](./architecture.md).
- An embed's language comes from `?lang=` in the copied code, and its visitors can switch it there. Neither touches their settings on the site.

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
