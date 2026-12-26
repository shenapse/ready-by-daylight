# Build Watch — Design Intent & Constraints

## Problem & Target Experience

Whenever a balancing ruleset or temporary event is updated (including emergency hotfixes), existing builds held by players or services can silently become invalid and previously required manual re-verification.

**North star UX:** once a user or service registers what to track, they should need **zero manual action**—notifications arrive automatically only when something breaks (or changes, if opted in).

## Audiences & External World Assumptions

1. **Players & tournament teams**
   - Competitive *Dead by Daylight* teams typically operate as 4 Survivors + 1 Killer. Players need to share a watchlist across teammates without applying for a reviewed Organizer `organization`, while solo (1-person) watchlists must remain effortless.
   - Any teammate should be able to fix a broken build directly from a notification, with attribution history so the team knows who updated what and concurrent edits do not silently clobber each other.
2. **Always-on custom-match services (e.g., DbD Ranked, DbD Arena)**
   - These services maintain their canonical recommended builds externally (on their own Discord channels or websites) and have technical staff.
   - `rbd` should not babysit their workflow; providing clean engineer-facing integration surfaces is sufficient:
     - **Sync API** (bearer-token bulk sync with `externalId` / `externalUrl`) when they want `rbd` to run re-validation and push regression alerts.
     - **Ruleset-update webhook + CLI (`rbd check-builds`)** when they keep builds strictly external and run validation in their own pipeline/CI.

## Scope Boundaries (Deliberate Non-Goals)

- **Not a public build directory or social platform:** Watchlists are private verification tools (no public browsing, search, likes, or curation), keeping moderation and meta-management out of scope.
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
