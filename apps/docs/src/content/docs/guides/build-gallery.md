---
title: Build Gallery
description: What a Build Watch gallery makes public, how published copies are checked again when rules change, and what ends a sheet or the whole gallery.
---

A gallery is the public part of a [Build Watch](/guides/build-watch/) watchlist. It gives a team one link to share on Discord or embed on a website. Anyone with the link can open it without signing in and can pass the link on. RBD does not list galleries in a directory or a search, and asks search engines not to index them.

This guide covers what is published and how it behaves afterwards. The **Gallery** tab of a watchlist walks you through publishing itself.

## Scope

- **One gallery per watchlist.** Its URL belongs to the watchlist.
- **Rulesets only.** Listed and unlisted rulesets are supported. A watchlist for a temporary event has no gallery.
- **Owners and managers publish.** That is the owner of a personal watchlist, or an owner or admin of the organization. Editors can see the tab but cannot preview, publish or withdraw. See [Roles and permissions](/guides/build-watch/#roles-and-permissions).
- **One sheet per build.** You can publish Killer builds and Survivor builds. Full matches saved in the past cannot be published, and RBD does not split them into sheets.

A Survivor build without an opposing Killer is labelled **Common rules only**, because restrictions for specific Killers have not been checked. [What a Build Check Covers](/concepts/build-validation/) explains the difference, and how one Survivor is checked as a member of a team or as a whole team.

## What visitors get

A sheet is a copy of the build, made when you publish. The copy contains only the fields below. Fields you switch off are removed from the page, its data, the embed and the PNG alike.

| Published | Details |
| :--- | :--- |
| Title, loadout and opposing Killer of each build | Always, as written |
| Public description of each sheet | Optional. Written in the Gallery tab |
| Player names | Only with **Show player names** |
| Dates of publication, update and check | Only with **Show dates** |
| Check result and violations | According to [the display setting](#when-the-rules-change) |
| Team name, logo, introduction, website and Discord invite | All optional. Names written in titles and descriptions remain visible even if these fields are blank |
| Name of the ruleset, its organizer, its version and a link to it | Always, also for an unlisted ruleset |

| Never published |
| :--- |
| Notes on a build |
| IDs and source URLs from the Sync API |
| Who added or changed a build, and its history |
| Members, notification destinations and API tokens of the watchlist |

Publishing a gallery for an unlisted ruleset reveals its name and lets visitors open its rules. The preview warns you about this.

RBD does not verify who publishes a gallery, and the page says so. The publisher may have no connection to the organizer of the rules. Visitors can report a gallery.

## Copies and working builds

Editing or syncing a build never changes its published copy. The Gallery tab marks such a build as **Unpublished changes** and shows the differences. While **Show player names** is off, a changed nickname alone does not count, because visitors never see it. The copy changes only when a manager includes the current build and publishes again.

Each build in the tab looks as the current choice would publish it: the published version, or the current build once **Publish the current build** is ticked. While the two differ, the tab names the one shown and gives the check result of both. **Needs attention** lists the builds with unpublished changes or with violations in the version shown or published.

What you reviewed is what gets published. Publication is refused, and the preview closes, in these cases:

- A selected build was edited or deleted after you opened the preview.
- Another manager published or withdrew the gallery meanwhile.

Check the current state and open the preview again. Your own withdrawal keeps your unpublished changes in the form.

If a sync turns a published build into a full match, its earlier copy can stay, but the current build cannot be published.

## When the rules change

RBD checks the published copies against the latest version of the ruleset on their own, at the same time as the working builds. A fix to the working build takes effect in the gallery only after you publish it.

The page shows the version that the sheets were checked against. Until a sheet has been checked against a new version, it shows **Being checked** in place of the old result, and its PNG cannot be saved.

The publisher chooses what happens to a copy that breaks the latest rules:

| Setting | Effect on such a sheet |
| :--- | :--- |
| **Collapse builds with violations** | Moved to a collapsed group at the end of the section for its Killer and side. The number is always shown. Expanding the group shows the builds and the reasons |
| **Show as usual** | Stays in place, marked, with the reasons in view |
| **Hide the build** | Left out of the page, its data and the embed until it passes again. This includes the time while it is being checked |

A copy that breaks, or whose violations change, is reported through the watchlist's notifications like a working build, even when the working build is valid. See [When you are notified](/guides/build-watch/#when-you-are-notified).

## How sheets are arranged

Sheets are grouped by Killer, and each Killer has separate sections for the builds that play them and the Survivor builds against them. Survivor builds without an opposing Killer have a section of their own at the end, **Common rules only**. Within a section, larger teams come first, and sheets with a different number of players start a new row. The Killer's face and name stay in view while you scroll, except on low screens. Where a Killer has sheets for one side only, the heading says **Playing** or **Against** as well. Killers with a single sheet stand next to each other on wide screens.

The two sides are never combined into one sheet, because their loadouts are chosen independently.

Visitors can show one side only, choose a Killer by face or name, and search for builds, perks and items. While a search or filter is active, the page shows how many sheets match. The introduction, sheet descriptions and dates open on demand. That the publisher is not verified is always visible.

## Links and embeds

Sheets first show icons only. Hover over an icon or tap it for its name. With the keyboard, Tab reaches each sheet's icons once, and the arrow keys move between them. The switch beside the search shows all names instead. The browser remembers the choice.

**Copy link to this view** keeps the current filters in the link. Filters are shortcuts, not access control: visitors can clear them to see the rest of the gallery.

If you are signed in and may publish the gallery, its public page also has **Open in Watch**, which leads to the Gallery tab of the watchlist. Nobody else sees this link, and embeds never show it.

For a website, use the code under **Embed in a website**. The ordinary public page cannot be framed. Later publications appear in the embed by themselves.

- **Language:** chosen above the code, which then ends the address with `?lang=en` or `?lang=ja`. It applies to the texts and the game's names. Visitors can switch inside the embed without changing their settings on RBD.
- **Height:** the frame is 800 pixels high, and longer galleries scroll inside it. Change `height="800"` in the code to fit your page. The frame does not grow by itself.

## When a sheet ends

Deleting a build removes its sheet from the public gallery at once, whoever deletes it. The Sync API's default mode, `replace`, deletes every synced build that the request leaves out. An empty list deletes them all, with their sheets. Three things make this visible:

- The answer to a sync contains the number of sheets that ended, `changes.endedSheets`. See [Build Watch API and Webhooks](/reference/watch-api/).
- Every Discord and HTTPS webhook of the watchlist receives **Sheets removed** (`gallery_sheets_removed`), whichever notification setting you chose.
- The Gallery tab shows how many sheets ended since the last publication, until you publish again.

Visitors are not told that a sheet ended.

## When the gallery is not visible

| Cause | Public URL and embeds | To restore |
| :--- | :--- | :--- |
| A manager withdraws the gallery | Stop at once | Publish again. The URL is the same, so earlier recipients regain access |
| The ruleset becomes [unavailable](/guides/build-watch/#when-the-target-becomes-unavailable) | Stop while it lasts | Nothing to do. The gallery returns with the ruleset |
| The owner's account or the organization is suspended | Stop while it lasts | Nothing to do |
| A moderator hides the gallery | Stop | It cannot be published again while hidden |
| The watchlist is deleted | Stop for good | A new gallery gets another URL |
| The account that owns a personal watchlist is deleted | Stop for good | As above |

Visitors see the same “not available” page in every case, and do not learn the cause or whether the gallery ever existed.

PNG images that visitors saved stay with them. No withdrawal or deletion can recall them.
