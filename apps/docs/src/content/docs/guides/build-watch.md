---
title: Build Watch
description: When Build Watch checks builds and notifies you, who can do what on a watchlist, and what happens when deliveries fail, edits collide or something is deleted.
---

<a href="/watch">Build Watch</a> stores builds in a watchlist and checks them again whenever the rules change. The page in the app shows how to get started. This guide is the specification behind it, for teams and services that rely on the notifications.

Building and browsing never need a login. A watchlist needs a Discord login.

## What a watchlist is

A watchlist follows one ruleset or one temporary event, always at its latest public version. The target is chosen when the list is created and cannot be changed later. An unlisted ruleset can be followed like a listed one.

Builds are checked against what the public sees of the rules, so results and notifications never contain private group names. [What a Build Check Covers](/concepts/build-validation/) explains how a build is judged.

Killer and Survivor builds are separate entries. A Survivor build holds one to four players and may name the opposing Killer. Without one, it is checked against the common rules only. One build cannot hold both sides.

A watchlist is either personal or owned by an organization.

| | Personal | Organization |
| :--- | :--- | :--- |
| Watchlists | 10 per account | 30 per organization |
| Builds in one watchlist | 50 | 300 |
| Builds in all watchlists | 200 per owner | No limit |
| Notification destinations | 2 | 5 |
| Active API tokens | 5 | 10 |
| Members | 12, including the owner | The organization's members, and up to 20 invited editors per watchlist |

Watchlists that others share with you do not count towards your own limits.

## When builds are checked

- **On saving.** A new build, or one whose loadout changed, is checked at once and shows its result. Changing only the title, the note or the names of players keeps the previous result.
- **When the target changes.** Every publication, hotfix, settings change and moderation decision on the ruleset or event queues a check of all its watchlists.
- **Every hour.** A sweep catches what no request triggers, such as an event that reached its end date.
- **On request.** Any member can select **Check again now**.

A check compares each build with its previous result. Two results differ when a violation appears, disappears, moves to another slot, concerns another perk or item, or has another limit. A violation whose wording alone changed, for example after a perk was renamed, is the same violation.

## When you are notified

The watchlist's **When to notify** setting decides which changes are sent. The default is **When a build breaks**.

| What a check finds | When a build breaks | Breaks and fixes | Every ruleset update |
| :--- | :--- | :--- | :--- |
| A valid or unchecked build has violations | **Build broke** | **Build broke** | **Ruleset updated** on a new version, otherwise **Build broke** |
| An invalid build has other violations | **Build broke** | **Build broke** | Same as above |
| An invalid build is valid again | Nothing | **Build valid again**. If other builds broke in the same check, it is listed in their **Build broke** message | Listed in **Ruleset updated** on a new version, otherwise nothing |
| A new version leaves every result as it was | Nothing | Nothing | **Ruleset updated** |
| The same version is checked again without changes | Nothing | Nothing | Nothing |

**Every ruleset update** also works for a watchlist without builds. It is meant for services that keep their builds elsewhere and run their own check when the ping arrives.

One check sends one message per destination, which lists every build concerned. These events do not depend on the setting:

| Event | Sent when | Destinations |
| :--- | :--- | :--- |
| **Sheets removed** | A build with a published sheet is deleted, by a person or by a sync. See [Build Gallery](/guides/build-gallery/) | All |
| **Teammate's fix** | A person edits an invalid build on the site and it becomes valid. Off by default | Discord only |
| **Test** | A manager selects **Send test** | The chosen one, even while paused |

Some cases produce no message:

- **Violations at the time of saving.** Whoever saves a build sees its result at once, and that result is the baseline for later checks. This also holds for builds sent through the Sync API, whose answer contains the result.
- **A fix made by editing.** “Breaks and fixes” covers changes caused by the rules. A fix made by a person is reported only by **Teammate's fix**, and a fix made through the Sync API is not reported.
- **A target that becomes unavailable.** See [below](#when-the-target-becomes-unavailable).
- **A build edited while a check runs.** The edit has checked it already.

Published gallery sheets are checked on their own and reported in the same message. On Discord, such an entry is marked “published sheet” or “also published”.

A Discord message lists up to three violations per build and stops when it reaches Discord's size limit, with a count of what was left out. HTTPS webhooks receive up to 20 violations per build. The payloads, headers and signature are in [Build Watch API and Webhooks](/reference/watch-api/).

## Roles and permissions

| Role | Who |
| :--- | :--- |
| **Owner** | The person who created a personal watchlist |
| **Manager** | An owner or admin of the organization that owns the watchlist |
| **Editor** | A teammate who joined a personal watchlist through an invite link, or any other member of the organization |
| **Invited editor** | Somebody outside the organization who joined one of its watchlists through an invite link |

| Action | Owner or manager | Editor |
| :--- | :--- | :--- |
| See builds, results and history | Yes | Yes |
| See destinations and recent deliveries | Yes | Yes, except invited editors of an organization's watchlist |
| Add, edit and delete builds | Yes | Yes |
| Check again now | Yes | Yes |
| Rename the watchlist, change what is notified | Yes | No |
| Add, resume, test or remove a destination | Yes | No |
| See, create or revoke API tokens and invite links | Yes | No |
| Preview, publish or withdraw the gallery, turn [auto-publish](/guides/build-gallery/#auto-publish) on or off | Yes | No |
| Remove a member of a personal watchlist, or an invited editor | Yes | Only themselves, by leaving |
| Delete the watchlist | Yes | No |

Webhook URLs are stored encrypted and shown masked to everyone who can see them. A signing secret, an API token and an invite link are each shown once, when they are created.

**Account requirements.** Owning a personal watchlist needs a Discord account with a verified email address that is at least 30 days old. Joining one as an editor needs 7 days. In an organization's watchlist, the requirements of your role in the organization apply, and invited editors need the same 7 days. If an account stops meeting them, it can no longer add or change anything. Deleting the watchlist, removing a destination, revoking a token or an invite, withdrawing the gallery and turning auto-publish off remain possible.

**Personal teams.** The owner creates an invite link, which expires after 72 hours and admits as many people as there are free seats. The owner cannot leave, only delete the watchlist. Builds added by a member who leaves or is removed stay.

**Organization watchlists.** Every member of the organization has access to all of its watchlists. Members and their roles are managed on the <a href="/organizer">Organizers</a> page, for the whole organization.

To let somebody else help with one watchlist, an owner or admin of the organization creates an invite link on its **Team** tab. The link expires after 72 hours. Whoever joins:

- can open this watchlist, edit its builds and check them again,
- does not become a member of the organization, and gets no access to its other watchlists, rulesets, events or projects,
- does not see the organization's members, notification destinations or API tokens, and
- cannot preview, publish or withdraw the gallery. Their changes are not published by [auto-publish](/guides/build-gallery/#auto-publish) either.

An owner or admin can remove an invited editor on the same tab at any time. This also revokes all open invite links of the watchlist, so that nobody returns with an old one. A link stops working when the person who created it can no longer manage the watchlist. Nobody can join or edit while the organization is suspended. An invited editor who later becomes a member has access as a member, and loses it entirely when removed from the organization.

**API tokens.** A token works for one watchlist, for at most 90 days, and can either read or also sync builds. It depends on the person who created it. It stops working when that person can no longer manage the watchlist or is suspended, and it is deleted with their account.

## When notifications stop

Each delivery is tried once and waits 8 seconds for an answer. Redirects are not followed. A failed message is not sent again.

| Cause | Effect |
| :--- | :--- |
| Five failed deliveries in a row | The destination is paused |
| Discord answers that the webhook no longer exists (`404` or `410`) | Paused at once |
| The stored URL or secret can no longer be read | Paused at once. Remove the destination and add it again |
| Discord asks to slow down (`429`) | That message is lost. It does not count towards the five, so deleting many builds one by one cannot silence later violations |
| A successful delivery | The count starts again from zero |

A paused destination receives nothing, and the watchlist shows **Notifications are paused**. Build checks continue, so the results on the site stay current. A manager can select **Send test** to try a paused destination and **Resume** to enable it again. Notifications missed during the pause are not sent afterwards.

The **Notifications** tab lists the 20 most recent deliveries with their result. A watchlist without any destination is checked as usual and sends nothing.

Nothing is checked or sent while the owner's account, or the owning organization, is suspended.

## When the target becomes unavailable

A watchlist stops checking when its ruleset or event:

- was deleted,
- was hidden by a moderator,
- is archived,
- has ended,
- belongs to an organization that is suspended, or
- has no published version any more.

The watchlist shows **Target unavailable** with the reason, and the builds keep their last results. No notification is sent for this, so open the watchlist when an event is about to end. Checks resume by themselves if the target returns, for example when a moderator restores it. A watchlist cannot be moved to another target. To follow other rules, create a new watchlist and add the builds there.

## When two people edit the same build

Every build has a revision number that grows with each change. An edit or a deletion names the revision it started from. If somebody else saved first, nothing is written, and you choose between three options:

- **Keep editing** leaves both versions as they are.
- **Load their version** discards your changes.
- **Save mine over theirs** stores your version as the next revision.

The title and the Survivors' nicknames can be changed on the build's card, without opening the Crafter. Select the pencil, or the name itself. Enter saves all of them as one revision, and Escape cancels. An empty field removes the name. If somebody else saved first, the card shows their version with what you typed, and saving again changes only those names. If the build is in the gallery, visitors keep seeing the earlier version until a manager publishes again, unless [auto-publish](/guides/build-gallery/#auto-publish) is on.

**History** keeps the last 20 revisions of each build with who made them: a member, or an API token by its name. The history of a deleted build is kept as well.

A build that came through the Sync API is managed at its source. The site does not let you edit it, because the next sync would overwrite the change. A sync writes only the builds that differ, so repeating it adds no history. In its default mode it deletes synced builds that the request leaves out. Builds added on the site are never touched by a sync.

The site keeps the type of a watched build. To replace a Killer build with a Survivor build, add a new build.

## What deleting removes

| Deleted | What goes with it | What stays |
| :--- | :--- | :--- |
| A build | Its checks, and its published sheet at once | Its history |
| A destination | Its future deliveries. To use it again, add the URL again | The list of past deliveries |
| A member | Their access | The builds they added, and their name in the history |
| The watchlist | Builds, history, destinations, API tokens, invite links and the gallery with its URL, for every member | Nothing |
| The owner's account | Every personal watchlist they own, as above | Nothing |
| A member's account | Their membership, and the API tokens and invite links they created | Their builds. The history shows “a deleted account” |

None of these can be undone. Deleting a build or a watchlist asks for confirmation and says what ends with it.
