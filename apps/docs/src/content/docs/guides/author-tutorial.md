---
title: "Author Tutorial: Write Your First Tournament Rules"
description: "For authors who work in the browser, without an AI assistant (MCP) or a login. In 10 to 15 minutes in the Web Editor: ban a perk for everyone, for one tier and for one killer, check the effect, correct a mistake, then save and share."
---

You are preparing rules for a small tournament. In this tutorial you change a finished sample ruleset: one ban for every match, one for a single tier and one against a single killer. You then check what the bans really do, and correct one that hits too much.

It takes about 10 to 15 minutes. You need no account, and nothing you do here is published.

:::note[If you can use an AI assistant]
This tutorial is for people who want to do everything by hand in the browser. If you have an assistant such as Claude or ChatGPT, we recommend [editing through MCP](/guides/llm-authoring/) first: you describe the rules in plain words, and it edits them.
:::

## How a ruleset is built

Rules live in three kinds of places. The place decides which matches a rule covers.

| Place | Covers |
| --- | --- |
| **General rules** | Every match |
| **Groups and tiers** | Matches against the killers in that group |
| **Rules by killer** | Matches against that one killer |

Two principles explain almost every result:

- **One ban is enough.** A perk is allowed only when none of the rules that cover the match bans it. A killer's own rules cannot lift a ban from a tier or from the General rules.
- **An exception belongs to the ban it softens.** To allow something again for one killer, add the exception to the rule that bans it. It has no effect on other rules that ban the same thing.

For groups to matter, killers have to be in one. The sample has 16 playable killers, spread over five tiers.

## Open the editor

<a href="/editor?guide=1" target="_blank" rel="noopener">Open the Web Editor with the quick guide (new tab)</a>

Keep this page open next to it. The quick guide in the editor shows three steps that fit any ruleset; you can close it at any time, and it never changes your rules.

:::caution[If you have used the editor before]
The editor opens your earlier draft again, and this tutorial's numbers will not match it. To keep that work, click **Save to device (.zip)** at the bottom first. Then click **Open sample** at the top. If the draft has edits, the editor asks before it discards them.
:::

At the bottom of the page you should now see **No edits yet**.

## 1. Ban a perk in every match

The decision: nobody may use Iron Will, whoever the killer is.

1. In the menu, open **Find a perk or item**. Search for **Iron Will** and choose it.
2. In the **General rules** row, click **Check the effect of banning it**. It answers **Killers whose verdict changes to unavailable: 16**. Nothing has changed yet.
3. Click **Ban (all killers)** in the same row.

The notice at the bottom confirms it: **This step changed the match conditions of killers: 16.** Those are all playable killers of the sample.

## 2. Ban a perk for one tier

The decision: Lithe is too strong against the Tier 3 killers. Tier 3 has five: The Artist, The Clown, The Mastermind, The Nightmare and The Oni.

**Before you look: how many of the five matchups will change?**

1. Click **Look for something else**, or go back to the search results, and choose **Lithe**.
2. In the **Tier 3** row, click **Check the effect of banning it**.

The answer is **3**, not 5. The rules of The Mastermind and The Oni already ban Lithe, so a second ban makes no difference to them. Killers outside Tier 3 are not covered at all.

3. Click **Ban (group “Tier 3”)**.

The words in brackets on the button always name the scope. Read them before you click.

## 3. Ban a perk against one killer

The decision: Balanced Landing causes trouble only against The Slasher.

1. Find **Balanced Landing** in the same way.
2. Click **Ban Balanced Landing for certain killers…** below the rows.
3. Choose **The Slasher** and click **Ban 1**.

This step changes **1** killer. Some killers in the list are marked as already banned by another rule. Adding a ban there would change nothing.

## 4. Review your own changes

Open **Changes** in the menu. It compares your draft with the rules you started from.

**Rule rewrites** lists what you wrote and what each rule does by itself. The Lithe ban shows **Newly banned: 3** and **Already banned: 2**, just as you saw in step 2.

**Effect on each matchup** shows the combined result. **Killers with changed match conditions** is **16**.

**Why 16, and not 16 + 3 + 1 = 20?** The page counts killers, not edits. Iron Will already changed all 16, and the four killers of the later steps are among them. The notice after a step speaks about that step only; **Changes** always speaks about everything since you started.

So a large number here does not mean that every edit is large. Look at **Rule rewrites** to see which rule is behind it.

## 5. Correct a ban that hits too much

After talking to the captains, you decide that Lithe may stay legal against The Clown.

1. Open **Lithe** again under **Find a perk or item**.
2. In the **Tier 3** row, open **Add exception…** and choose **The Clown**.

This step changes **1** killer. The ban stays in place for the rest of Tier 3 and now makes a difference for two: The Artist and The Nightmare.

This works because the Tier 3 rule is the only one that bans Lithe against The Clown. For The Oni, the same exception would change nothing: The Oni's own rule bans Lithe as well.

Now read through everything once more:

1. Click **Edits: 3** at the bottom. You made four changes, but the exception is part of the Lithe ban, so the list has three entries.
2. Click **Take back** next to Iron Will. Suppose the captains did not want that ban either.
3. Look at **Changes** again. **Killers with changed match conditions** drops from 16 to **3**: The Artist, The Nightmare and The Slasher.

Taking back one entry leaves the others alone.

If you clicked **Take back** by mistake, click **Redo** at the bottom before you make another edit: the Iron Will ban returns. **Undo** is not the way back. It reverts the last of the edits that are left, which here is the exception for The Clown. On a phone, both buttons show only an arrow.

To finish, test the result as a player would:

1. Open **Try a build** and switch to **Survivor**.
2. Set **Facing Killer** to The Clown and put Lithe in a perk slot. The build follows the rules.
3. Change **Facing Killer** to The Artist. The same build now breaks a rule, because Lithe is still banned there.

You have now gone through the whole cycle: decide the scope, predict, edit, check, correct.

## Keep your work

The editor keeps your draft in this browser. You can close the tab and continue later on the same device.

- **To keep a copy or move to another device,** click **Save to device (.zip)**. **Open .zip** in the editor opens it again.
- **To start your own rules,** click **New** for a small starter ruleset. Save first if you want to keep the draft you have open.
- **To publish or work with others,** click **Save as a project**. This needs a Discord login, and the account has to meet the [requirements for projects](/guides/workflows/#projects-lifecycle--snapshots). Once saved, the new project opens in its rule editor. Saving publishes nothing.

## Publish and share

These steps need a project. Use your own rules for them rather than the sample.

The tabs below are on the project's page. Right after saving, you are in the rule editor instead: click **Back to the project** at the top first. It opens the **Files & versions** tab.

1. **Ask for feedback first.** On the project's **Files & versions** tab, **Create preview link** gives you a link that works for 7 days. Your staff and captains can read the rules and try builds without an account.
2. **Review.** On the **Publish** tab, choose the destination and click **Review changes**. Newly allowed things come first, because they are the easiest to miss.
3. **Publish.** Click **Publish this version**. A personal project publishes temporary events: 14 days unless you choose otherwise, 30 at most. An approved organization publishes a permanent ruleset.
4. **Tell the players.** On the **Events** tab, **Copy rules link** copies the address of the published rules.

Editing the project later does not change what players see until you publish again. [Editing Workflows & Publishing](/guides/workflows/) covers the review, updates and emergency hotfixes in detail.

## Where to go next

- [Rule Evaluation & Mental Model](/concepts/mental-model/): the full logic of scopes, exceptions and whitelists.
- [Adjustment Matrix & Scope Map](/concepts/adjustment-matrix/): what can be set in which place, including add-ons, maps and team limits.
- [Visibility Policy & Public Output](/guides/visibility/): what players can and cannot see.

### Other ways to edit

- [Authoring with LLMs & MCP](/guides/llm-authoring/) (recommended): tell an AI assistant in plain words what to change in a project draft.
- [Recipes & Patterns](/guides/cookbook/) and the [YAML schema](/schema/overview/): write the files by hand.
- [GitHub App Sync](/guides/workflows/#3-github-app-sync): keep the rules in a Git repository.
