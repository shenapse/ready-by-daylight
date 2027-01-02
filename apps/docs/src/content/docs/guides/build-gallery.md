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
- **Organizations need a current representative check** to publish or update. The owner renews it every six months, and after a change of ownership, on the Organizers page. Without it, a public gallery stays visible, and previewing and withdrawing still work.
- **One sheet per build.** You can publish Killer builds and Survivor builds.

A Survivor build without an opposing Killer is labelled **Common rules only**, because restrictions for specific Killers have not been checked. [What a Build Check Covers](/concepts/build-validation/) explains the difference, and how one Survivor is checked as a member of a team or as a whole team.

## What visitors get

A sheet is a copy of the build, made when you publish or by [auto-publish](#auto-publish). The copy contains only the fields below. Fields you switch off are removed from the page, its data, the embed and the PNG alike.

| Published | Details |
| :--- | :--- |
| Title, loadout and opposing Killer of each build | Always, as written |
| Player names | Only with **Show player names** |
| Dates of publication, update and check | Only with **Show dates** |
| Check result and violations | According to [the display setting](#when-the-rules-change) |
| Publisher's name, descriptions and links | Optional, and only [what the publisher may show](#what-a-publisher-can-show). Names written in titles remain visible even if these fields are blank |
| Name of the ruleset, its organizer, its version and a link to it | Always, also for an unlisted ruleset |

| Never published |
| :--- |
| Notes on a build |
| IDs and source URLs from the Sync API |
| Who added or changed a build, and its history |
| Members, notification destinations and API tokens of the watchlist |

Publishing a gallery for an unlisted ruleset reveals its name and lets visitors open its rules. The preview warns you about this unless the last publication already revealed them.

### What a publisher can show

It depends on who owns the watchlist. Everything is optional.

| | Person or team | Organization |
| :--- | :--- | :--- |
| Examples | A personal watchlist, also one shared with a team | A watchlist of an [organization](/guides/build-watch/#roles-and-permissions) that RBD reviewed when it registered |
| Name | Any visible name of one line, up to 40 characters, without links or invites. Always marked **Unverified** | Only the name under which the organization is registered |
| Description of each sheet, introduction, website, Discord invite | Not available | Available |
| Logo | Not available | Not available |

Without a name, the publisher is shown as **Anonymous**. An organization's introduction and links can still reveal who it is.

The page and every embed name the publisher and the organizer of the rules on separate lines, because they may have no connection to each other. A badge before the publisher's name says whether it is verified. Words inside the name say nothing about that. RBD does not review the content of a gallery. Visitors can report it.

These limits also apply to galleries published before they existed. Such items are no longer shown on the page, in its data or in embeds, and nobody has to publish again. The Gallery tab lists what is affected. An anonymous organization stays anonymous, and one that used another name becomes anonymous until a manager turns on its registered name and publishes. The earlier content stays stored, without being shown to anybody, until the next publication deletes it for good. The Gallery tab and the preview say so before you publish.

## Copies and working builds

Unless [auto-publish](#auto-publish) is on, editing or syncing a build never changes its published copy. The Gallery tab marks such a build as **Unpublished changes** and shows the differences. While **Show player names** is off, a changed nickname alone does not count, because visitors never see it. The copy changes only when a manager includes the current build and publishes again.

Each build in the tab looks as the current choice would publish it: the published version, or the current build once **Publish the current build** is ticked. While the two differ, the tab names the one shown and gives the check result of both. **Needs attention** lists the builds with unpublished changes or with violations in the version shown or published.

The first preview shows the whole gallery. For an update, **Review changes** lists only what will be different for visitors: settings, and the sheets added, updated or removed. **Show the whole gallery** opens the rest.

What you reviewed is what gets published. Publication is refused, and the preview closes, in these cases:

- A selected build was edited or deleted after you opened the preview.
- Another manager published or withdrew the gallery meanwhile.
- Auto-publish updated the gallery meanwhile. What you were editing in the form stays.

Check the current state and open the preview again. Your own withdrawal keeps your unpublished changes in the form.

## Auto-publish

With **Auto-publish added and edited builds** on the Gallery tab, builds appear in the gallery as soon as they are saved, without a preview. It is off at first and can be turned on once the gallery is public. The switch takes effect at once.

| Saved by a manager or the Sync API | With auto-publish on |
| :--- | :--- |
| A new build | Published at the end of the gallery, without a description |
| A change to a published build | The published copy is replaced by the whole build as it is now, including earlier unpublished changes |
| A change to a build that is not published | Stays unpublished |

- **The published display settings apply.** If **Show player names** is on, the names in new builds are public at once.
- **Builds with violations are published too.** [The display setting](#when-the-rules-change) decides what visitors see of them.
- **Changes by editors stay out**, including invited editors. When a manager saves the same build later, all of it is published.
- **Nothing that is there already is published** when you turn it on. Publish it from the preview.
- **Each save can stay out.** Tick **Don't publish this time** when you add builds, or **Don't update the gallery this time** in the Crafter. In the Sync API, send [`"publish": false`](/reference/watch-api/#bulk-synchronization). Editing the title and nicknames on a build's card has no such choice.

Builds are always saved, even when they cannot be published. Auto-publish pauses in these cases and resumes by itself when the cause is gone:

| Paused while | To resume |
| :--- | :--- |
| The gallery is withdrawn | Publish it again |
| A moderator hides the gallery | It cannot be published while hidden |
| The ruleset is unavailable | Nothing to do |
| The organization's representative check is not current | The owner renews it |
| The manager who turned it on is no longer an owner or admin of the organization | Another manager selects **Take over** |

What was saved during a pause is not published afterwards. An owner or manager can turn auto-publish off at any time. Published builds then stay public.

## When the rules change

RBD checks the published copies against the latest version of the ruleset on their own, at the same time as the working builds. A fix to the working build takes effect in the gallery only after it is published.

The page shows the version that the sheets were checked against. Until a sheet has been checked against a new version, it shows **Being checked** in place of the old result, and its PNG cannot be saved.

The publisher chooses what happens to a copy that breaks the latest rules:

| Setting | Effect on such a sheet |
| :--- | :--- |
| **Collapse builds with violations** | Moved to a collapsed group at the end of the section for its Killer and side. The number is always shown. Expanding the group shows the builds and the reasons |
| **Show as usual** | Stays in place, marked, with the reasons in view |
| **Hide the build** | Left out of the page, its data and the embed until it passes again. This includes the time while it is being checked |

A copy that breaks, or whose violations change, is reported through the watchlist's notifications like a working build, even when the working build is valid. See [When you are notified](/guides/build-watch/#when-you-are-notified).

## How sheets are arranged

Sheets are grouped by Killer, and each Killer has separate sections for the builds that play them and the Survivor builds against them. Survivor builds without an opposing Killer have a section of their own at the end, **Common rules only**. Within a section, larger teams come first, and sheets with a different number of players start a new row. A Killer with a single sheet has no heading: the sheet itself shows the face and name.

The two sides are never combined into one sheet, because their loadouts are chosen independently.

A bar at the top stays in view while you scroll, except on low screens. There visitors can show one side only, choose a Killer by face or name, and search for builds, perks and items. Until a Killer is chosen, the bar names the one whose builds are in view. While a search or filter is active, the page shows how many sheets match. The date of the last change stands beside a sheet's title. An organization's introduction and sheet descriptions, and the other dates, open on demand. The publisher, and whether the name is verified, is always visible.

## Links and embeds

Sheets first show icons only. Hover over an icon or tap it for its name. With the keyboard, Tab reaches each sheet's icons once, and the arrow keys move between them. The switch beside the search shows all names instead. The browser remembers the choice.

On the public page, any visitor can open **Share** without an account and choose **Link** or **Embed**. Both start from the Killer, side and search that are set at that moment. An ordinary link always lets its visitors change or clear the filters.

If you are signed in and may publish the gallery, its public page also has **Open in Watch**, which leads to the Gallery tab of the watchlist. Nobody else sees this link, and embeds never show it.

For a website, copy the code under **Share** → **Embed**. You can preview the embed in a new tab first. The Gallery tab of the watchlist has embed code as well. The ordinary public page cannot be framed. Later publications appear in the embed by themselves.

- **Fixed filters:** off at first, so visitors can change the filters. When on, they lock the chosen Killer, side or both inside the embed. A locked Killer is shown with face and name. Without a Killer or side there is nothing to fix. A search is never locked: visitors can always change or clear it.
- **Language:** chosen with the code, which then has `lang=en` or `lang=ja` in the address. It applies to the texts and the game's names. Visitors can switch inside the embed without changing their settings on RBD.
- **Height:** set above the code, from 320 to 2,000 pixels. It starts at 800, or 600 with fixed filters. Longer galleries scroll inside the frame. The frame does not grow by itself.

:::caution[Filters are not access control]
Fixed filters only remove the controls. Anyone can edit the address or open the full gallery, and the embed's data contains every visible sheet. Publish only what everyone may see.
:::

### Build the address yourself

A website can fill in the address itself, for example to show a gallery on each Killer's page. Copy the gallery's ID from its URL. Replace `https://rbd.example` below with the address of RBD.

| Page | Address |
| :--- | :--- |
| Ordinary link | `https://rbd.example/gallery/GALLERY_ID` |
| Embed | `https://rbd.example/embed/gallery/GALLERY_ID` |

All parameters are optional:

| Parameter | Value | Works on |
| :--- | :--- | :--- |
| `killer` | A [Killer slug](#killer-slugs), or `none` for Survivor builds without an opposing Killer | Both |
| `kind` | `killer` or `survivor`. Leave it out for both sides | Both |
| `q` | Search text, up to 100 characters, URL-encoded | Both |
| `lang` | `en` or `ja`. Without it, the browser's language applies | Embed only |
| `fixed` | `1` locks `killer` and `kind`, each only if the address sets it. Without either, nothing is locked | Embed only |

Examples for The Wraith:

| To show | Address after the domain |
| :--- | :--- |
| Builds that play The Wraith and Survivor builds against them | `/gallery/GALLERY_ID?killer=the_wraith` |
| Survivor builds against The Wraith, both filters locked | `/embed/gallery/GALLERY_ID?killer=the_wraith&kind=survivor&lang=en&fixed=1` |
| The Wraith locked, side open, search prefilled | `/embed/gallery/GALLERY_ID?killer=the_wraith&q=lithe&lang=en&fixed=1` |

In HTML, write `&` as `&amp;` inside the attribute:

```html
<iframe src="https://rbd.example/embed/gallery/GALLERY_ID?killer=the_wraith&amp;kind=survivor&amp;lang=en&amp;fixed=1" title="Survivor builds against The Wraith" width="100%" height="800" style="border:0" loading="lazy" allow="clipboard-write"></iframe>
```

If no sheet matches, the page says so and does not fall back to other builds. This also happens when a slug is misspelled, or when every matching sheet is [hidden for violations](#when-the-rules-change). Matching sheets appear once they are published or pass again. Use slugs exactly as listed. With `fixed=1`, a malformed `killer` such as `The Wraith` stays locked and matches nothing. Otherwise it is ignored, as an unknown `kind` always is.

An address stays the same through later publications, and stops working [with the gallery](#when-the-gallery-is-not-visible).

### Killer slugs

| Killer | `killer` | Killer | `killer` |
| :--- | :--- | :--- | :--- |
| The Trapper | `the_trapper` | The Trickster | `the_trickster` |
| The Wraith | `the_wraith` | The Nemesis | `the_nemesis` |
| The Hillbilly | `the_hillbilly` | The Cenobite | `the_cenobite` |
| The Nurse | `the_nurse` | The Artist | `the_artist` |
| The Shape | `the_shape` | The Onryō | `the_onryo` |
| The Hag | `the_hag` | The Dredge | `the_dredge` |
| The Doctor | `the_doctor` | The Mastermind | `the_mastermind` |
| The Huntress | `the_huntress` | The Knight | `the_knight` |
| The Cannibal | `the_cannibal` | The Skull Merchant | `the_skull_merchant` |
| The Nightmare | `the_nightmare` | The Singularity | `the_singularity` |
| The Pig | `the_pig` | The Xenomorph | `the_xenomorph` |
| The Clown | `the_clown` | The Good Guy | `the_good_guy` |
| The Spirit | `the_spirit` | The Unknown | `the_unknown` |
| The Legion | `the_legion` | The Lich | `the_lich` |
| The Plague | `the_plague` | The Dark Lord | `the_dark_lord` |
| The Ghost Face | `the_ghost_face` | The Houndmaster | `the_houndmaster` |
| The Demogorgon | `the_demogorgon` | The Ghoul | `the_ghoul` |
| The Oni | `the_oni` | The Animatronic | `the_animatronic` |
| The Deathslinger | `the_deathslinger` | The First | `the_first` |
| The Executioner | `the_executioner` | The Judgement | `the_judgement` |
| The Blight | `the_blight` | The Krasue | `the_krasue` |
| The Twins | `the_twins` | The Slasher | `the_slasher` |

For a Killer released since, choose them in the gallery's filter and read `killer` from the copied link.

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
