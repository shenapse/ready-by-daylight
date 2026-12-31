---
title: What a Build Check Covers
description: How team size, the opposing Killer and the selected ruleset version affect a build’s validation result.
---

In the <a href="/">Build Crafter</a>, **Compliant** means the check found no violations for the loadout and rules you selected. Before a match, confirm the tournament ruleset, version, opposing Killer and team size.

## Which rules apply?

Killer and Survivor builds are independent. On the Survivor side, the opposing Killer selects the rules for the matchup. You do not need the opponent’s loadout.

| Build | Scope of the check |
| --- | --- |
| Killer | Restrictions and equipment combinations for the selected Killer |
| Survivors facing a specified Killer | Survivor restrictions for that matchup |
| Survivors without an opposing Killer | Only common rules available under the [visibility settings](/guides/visibility/). Hidden common rules and Killer-specific bans and exceptions are unchecked. |

For example, a perk allowed under the common rules can become a violation when you select a Killer who bans it. In the <a href="/rules">Balancing Rules</a>, check the final rules for that Killer as group restrictions alone may tell only part of the story. See [how rules are evaluated](/concepts/mental-model/).

## Survivor team size

Set **Survivors** to **1** to check your own loadout. For a new build, the check allows other teammates to meet team requirements within the ruleset’s player limit. With 2–4 Survivors, the players you entered count as the entire team. Exceeding the ruleset’s player limit causes a violation without changing your selection.

Suppose the rules allow four Survivors and require someone to equip perk A.

- With **1** Survivor, you can leave A to a teammate. Its absence alone causes no violation.
- With **2** Survivors, at least one of them must equip A. The check does not count two more teammates just because the rules allow four.

Some banned combinations apply to one player. Others apply even when different teammates equip the perks. Check everyone together for team combinations and duplicate limits, even if each player passed separately.

:::note[If an imported build says it is a full team of one]
That Survivor must meet every team requirement alone. In the regular Build Crafter, **Check as my build only** switches to the same check as a new build of size 1. The check stays fixed when correcting a watched build.
:::

## Rules and saved builds

**Unrestricted** means no rules were selected. **Rules not loaded** means the rules needed to check the build are unavailable or still loading. Neither confirms compliance.

| Where the build is saved | Which rules apply on the next check |
| --- | --- |
| Browser draft | Work stays in the same browser. If the draft is pinned to an older version, switching to the latest may change the result. |
| Build Sheet PNG | The file carries the loadout and a reference to the rules. The Crafter requests the recorded version of a published ruleset when available. If loading fails and the build becomes unrestricted, select the rules again. |
| [Build Watch](/guides/build-watch/) | Changes to the watched rules trigger a new check. Importing a PNG during a fix keeps the watchlist’s rules and the build’s name. |
| [Build Gallery](/guides/build-gallery/) | The published copy is checked against the latest rules. Editing the source alone leaves the published loadout unchanged. |

Reopening a PNG requires its embedded build data. Screenshots and images that lost this data during compression cannot restore the loadout.

:::caution[Sharing a PNG anonymously]
Hiding player names in the Build Crafter export changes the image, but the embedded build data still contains the names. Clear the name fields before exporting if you want to keep them private.
:::
