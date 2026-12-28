---
title: Build Gallery
description: Publish selected Build Watch sheets, share a filtered view, and update a gallery when rules change.
---

A gallery gives your team one link to share on Discord or embed on a website. Anyone with the link can open it without signing in. RBD does not list galleries in a directory.

## Publish a selection

1. Open <a href="/watch">Build Watch</a> and select a watchlist as its owner or an organization owner or manager. Each list has one gallery. Listed and unlisted rulesets are supported. Temporary events are excluded.
2. In **Gallery**, select Killer, individual Survivor or Survivor team builds. A Survivor build without an opposing Killer is checked against common rules only. Legacy full matches cannot be published.
3. Choose the initial grouping and how to display violations. Leave the publisher profile blank to publish anonymously. Check titles, descriptions, logos and player names in the preview. Visitors will see the ruleset name and link even for an unlisted ruleset.
4. Publish and open the public page. To share only the current view, filter the sheets and select **Copy link to this view**. Filters are convenient shortcuts. Visitors can clear them to see the rest of the gallery.

For a website, copy the code under **Embed in a website** in the Gallery tab. The ordinary public page cannot be framed.

- **Language:** choose it above the code, which then ends the address with `?lang=en` or `?lang=ja`. It applies to the texts and the game's names. Visitors can switch inside the embed without changing their settings on RBD.
- **Height:** the frame is 800 pixels high, and longer galleries scroll inside it. Change `height="800"` in the code to fit your page. The frame does not grow by itself.

## Keep the sheets current

RBD checks published copies against the latest rules independently of your working builds. You can show violations, group affected sheets at the end of the list or hide affected sheets until they pass again.

Editing or syncing a build leaves its public copy unchanged. After fixing a violation, review the differences, select **Publish the current build**, preview and publish again. Deleting a source build immediately removes its sheet.

The Sync API's default mode, `replace`, deletes every synced build that the request leaves out. An empty list deletes them all, with their sheets. To notice this:

- The answer to a sync contains the number of sheets that ended, `changes.endedSheets`.
- Your Discord and HTTPS webhooks receive **Sheets removed** (`gallery_sheets_removed`), whichever notification setting you chose.
- The **Gallery** tab shows how many sheets ended since the last publication, until you publish again.

If another manager publishes or withdraws the gallery while you preview it, the preview closes. Check the current settings and preview again.

Withdrawing the gallery disables the link and embed. Republishing restores the same URL, so previous recipients regain access. Changes you have not published yet stay in the form. Deleting the watchlist, or the account that owns it, is different: the URL and every embed stop working for good, and a new gallery gets another URL. Downloaded PNGs remain with their recipients.
