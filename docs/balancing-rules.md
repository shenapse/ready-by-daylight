# Balancing rules for tournament organizers

> **Status** — Implemented by [schema version 3](balancing-schema.md), which describes the YAML syntax for each rule below.

## Can a player use this perk?

**A perk must be in the tournament pool and pass every applicable restriction. A single active ban is enough to prohibit it.** Listing a perk on a whitelist clears only that whitelist’s requirement.

For example, suppose the tournament bans Adrenaline and the S-Tier group’s whitelist includes it. A survivor facing an S-Tier killer still cannot use Adrenaline. To permit it against The Nurse, the organizer must add an exception for The Nurse to the tournament-wide ban. All other restrictions still apply.

The same principle governs individual perks, items, add-ons and offerings. For survivor equipment, use the killer the survivors face. For killer equipment, use the killer being played. Only equipment compatible with that killer or item is eligible. A build must also satisfy any separate combination bans, repetition limits and team restrictions.

## What each rule decides

| Scope | Question for the organizer | Effect |
| --- | --- | --- |
| Locked catalog | Which version of the game data does the event use? | Defines everything the event can reference. |
| Pool | Which content has the event adopted? | Excludes everything outside the selection, including content added to the catalog later unless expressly adopted. |
| General | What restrictions apply throughout the event? | Applies to every killer unless the restriction names an exception. |
| Group | What additional restrictions apply to these killers? | Applies to each killer in the group, subject to any exceptions. A killer can be in several groups. |
| Per-killer | What additional restrictions apply to this matchup? | Applies only to the named killer. |
| Hotfix | What has to be ruled differently for now? | Comes after everything above: a temporary ruling allows or bans one entry, against every killer or a single one, until it is withdrawn. |

A killer in several groups must pass the check of every one of them. A killer without a group skips the Group check. If a scope has no rule for a category, it adds no restriction to that category. A missing rule never clears an earlier ban. Only a [temporary ruling](projects.md#temporary-rulings-hotfix) replaces the outcome of these checks, and it relaxes no limit, banned combination or requirement.

## Grouping killers

A group is any set of killers that shares restrictions: a tier, a play style such as high mobility, or a set of killers under trial. Groups can overlap, and a killer follows the restrictions of **all** of its groups.

**No group overrides another.** Their order is only for display, so S-Tier rules do not take precedence over A-Tier rules, and neither includes the other. If two groups disagree, the ban stands unless an exception is recorded on it.

Some groups are meant to be alternatives. A killer moved from S-Tier to A-Tier should not stay in both. List such groups as an **exclusive set**, and a killer left in two of them is an error. Without that, a forgotten entry goes unnoticed, because being in two groups is normal.

Whitelists of several groups combine strictly: only content on every list passes. Two short lists can leave nothing to choose from, which is reported as a warning. Prefer blacklists for groups that overlap with others.

## Choosing a blacklist or whitelist

Choose the list that makes the organizer’s intent easiest to review. Each list answers one question for **its own scope and category**.

| Rule | Listed content | Unlisted content |
| --- | --- | --- |
| Blacklist | Banned here | Passes this check |
| Whitelist | Passes this check | Banned here |
| No rule | — | Passes this check |

Use a **blacklist** when only a few entries need to be excluded. Use a **whitelist** when the organizer wants to approve each entry individually. An empty blacklist restricts nothing. An empty whitelist prohibits the entire category.

For example, if General blacklists only Adrenaline and Unbreakable, Bond passes the General check without an explicit approval. A Group whitelist that omits Bond will still prohibit it. Conversely, a per-killer blacklist that names only Bond leaves both General bans in force.

The same reasoning applies to a group restriction such as a ban on a rarity of add-ons. To permit one add-on covered by that ban, record the exception on the rarity ban itself. Including the add-on on another list cannot lift the ban.

### Maps

Maps follow the same choice of list, in two places only: the Pool and each killer. General and Group rules do not restrict maps.

| List | In the Pool | For one killer |
| --- | --- | --- |
| Blacklist | The listed maps are out of the pool | The listed maps are banned |
| Whitelist | Only the listed maps can be in the pool | Only the listed maps are allowed |
| Empty blacklist, or no list | Restricts nothing | Restricts nothing |
| Empty whitelist | No map is in the pool (warning) | Every map is banned (warning) |

- **The Pool comes first.** A map outside the pool cannot be played with any killer, even if that killer’s whitelist names it or its blacklist does not.
- **A Pool whitelist does not adopt newer maps.** A listed map that a cutoff leaves out also needs a Pool exception.
- A temporary ruling (hotfix) on a map overrides both lists.
- Neither list takes exceptions. Change the list itself.

For example, the Pool whitelists Coal Tower, Blood Lodge and Family Residence, and The Nurse blacklists Blood Lodge. The Nurse is played on Coal Tower or Family Residence, and every other killer on any of the three.

An older killer file may write its whitelist as a plain list. An *empty* plain list allows every map, so use an empty whitelist block to ban them all.

## Managing exceptions

**Record an exception on the restriction it changes.** A reviewer reading that restriction should be able to see everyone it affects and every exception to it.

- To lift a General ban for one killer, name the killer on that General ban. To cover a whole group, name the group instead.
- To lift a Group ban for one killer, name the killer on that Group ban. To lift it for the killers it shares with another group, name the other group. For example, a ban for high-mobility killers can spare those that are also in C-Tier.
- If a whitelist excludes a perk, record the exception on that whitelist. Adding the perk to the main list would admit it for everyone covered by the list.
- To remove a per-killer ban, change the individual killer’s rule. To lift a temporary ban, withdraw that ruling.

An exception removes **one reason for prohibition**. If two independent rules prohibit the same perk, both must be addressed before it can be used. Withdrawing a temporary ruling likewise leaves all ordinary restrictions in place.

A group exception follows the group’s membership: it covers every member, whatever other groups that killer is in. A named killer exception applies to that killer. Use the narrower exception when only one matchup has been reviewed.

**Joining a group can therefore allow something.** Suppose General bans Corrupt Intervention except for C-Tier. A killer added to C-Tier gains that exception, even if it is also in a stricter group. To keep the perk banned for the stricter group, record the ban in that group as well: the exception on the General ban does not lift it. The publication review lists everything a new membership allows.

### Worked example — The Nurse in S-Tier

Suppose the event has adopted all five perks below and no hotfix is active.

- **General** bans Adrenaline and Unbreakable. The Unbreakable ban has one exception for The Nurse.
- **S-Tier** whitelists Adrenaline, Unbreakable, Bond and Kindred.
- **The Nurse** blacklists Bond.

| Survivor perk | General | S-Tier | The Nurse | Final ruling against The Nurse |
| --- | --- | --- | --- | --- |
| Adrenaline | Banned | Listed | Pass | **Banned** by General |
| Unbreakable | Exempt | Listed | Pass | **Allowed** |
| Bond | Pass | Listed | Banned | **Banned** by the killer rule |
| Kindred | Pass | Listed | Pass | **Allowed** |
| Lithe | Pass | Omitted | Pass | **Banned** by the group whitelist |

Against another S-Tier killer, Unbreakable remains banned by General. If the organizer later removes Unbreakable from the S-Tier whitelist, it becomes prohibited against The Nurse too. The General exception still exists, but it has no effect on the S-Tier restriction.

## Combination bans, equipment requirements and team limits

**Combination bans accumulate.** Each applicable scope can ban perks that are illegal together: on one survivor, anywhere in the survivor team, or in the killer’s build. To lift a combination ban for one killer or group, record the exception on that combination ban, as with any other restriction. If another scope bans the same combination, it stays banned.

**Equipment requirements accumulate.** Any scope can require that the Killer or at least $N$ Survivors on the team equip a specific perk, item, add-on or offering—or choose from a candidate list (`any_of`). Exceptions recorded on a requirement lift it for the named killer or group. If bans or slot limits leave no legal build that can satisfy a requirement, the compiler emits an `unsatisfiable_requirement` warning.

**Team and slot limits can only tighten.** General, Group and Per-killer rules can each limit the number of Survivors on the team (`max_survivors`), perks per Survivor (`max_perks_per_survivor`), total perks across the Survivor team (`max_total_perks`), copies of a perk (`max_perk_repetition` / `perk_repetition_overrides`), items of one type (`item_type_caps`), Killer perks (`killer.max_perks`), and Killer power add-ons (`killer.max_power_addons`). The strictest applicable limit holds, including across all groups of a killer. Within one scope, a per-perk allowance (or a targeted `except` entry under `perk_repetition_overrides` for a killer or group) can exceed that scope’s own repetition limit. It can never exceed a stricter limit set by another scope.

For example, General allows one copy of each perk but two copies of Borrowed Time. If the S-Tier file also allows one copy of each perk, S-Tier killers face a limit of one Borrowed Time. A Group or Per-killer limit looser than the General one has no effect and is reported as a warning.

## Catalog updates and pool exceptions

Lock the catalog to the game data used for the event. Keep that version with the tournament rules so organizers can reconstruct a ruling later.

Suppose the catalog covers content through Chapter 40 and the event normally accepts content through Chapter 38.

| Requested perk | Ruling | How to adopt it |
| --- | --- | --- |
| Introduced in Chapter 37 and already in the pool | Eligible for balancing checks | No pool change needed |
| Introduced in Chapter 39 and outside the pool | Out of pool | Add the individual perk as a Pool exception |
| Introduced in Chapter 41 and absent from the locked catalog | Unknown to this event | Update the catalog first, then add the perk to the pool |

A Pool exception admits content for evaluation under the event’s rules. It does not grant permission for a particular matchup. **No exception can admit content absent from the locked catalog.**

Updating the catalog preserves the existing pool selection. Review new content separately and adopt only what the event intends to use. Also check changes to existing entries, such as rarity, because it can change which restrictions apply even when the pool membership stays the same.

## Reviewing changes before publication

Start with **newly allowed content**. For each affected matchup, compare the previous and proposed rulings. Verify that the organizer intended each change from banned or out of pool to allowed.

1. Review **relaxed restrictions**: combination bans lifted and team limits loosened. Lifting a combination ban only removes that restriction. Each perk must still pass its own rules.
2. Check new exceptions and confirm that each covers exactly the intended perks, killers or groups.
3. Review group changes for both restrictions and exceptions gained or lost.
4. Check pool additions, catalog changes and withdrawn hotfixes for newly available choices.
5. Review newly prohibited content and any intended exceptions that still leave a ban in force.
6. For disputed rulings, identify every active restriction and any exceptions that apply. A single remaining ban settles the ruling.

### Errors and warnings

| Situation | How to handle it |
| --- | --- |
| A rule references content absent from the locked catalog | **Error.** Correct the reference or update the catalog before publication. |
| The same rule explicitly allows and bans the same entry | **Error.** Resolve the contradiction before publication. Record an intended exemption on the restriction. |
| A whitelist includes content outside the pool | **Warning.** The content remains out of pool. Review the Pool selection. |
| A whitelist includes content banned at another scope | **Warning.** The ban remains in force. Check whether an exception was intended. |
| An exception leaves another prohibition in force | **Warning.** The entry remains prohibited. Review the other restrictions. |
| A whitelist is empty | **Warning.** Confirm that the organizer intends to prohibit the entire category. |
| One file has both a whitelist and a blacklist of maps | **Error.** Keep the list that states the intent more clearly. |
| The Pool whitelists a map that a cutoff leaves out | **Warning.** The map remains out of pool. Add a Pool exception to adopt it. |
| Lists of several scopes leave nothing to choose from | **Warning.** Each list is reasonable alone, but together they prohibit the category. Align the lists or record exceptions. |
| A killer is in two groups of an exclusive set | **Error.** Remove the killer from one of them. |
| A Group or Per-killer team limit is looser than a limit that also applies | **Warning.** The stricter limit holds. Remove the looser value or change the stricter one. |

A warning calls for review. It never grants permission.
