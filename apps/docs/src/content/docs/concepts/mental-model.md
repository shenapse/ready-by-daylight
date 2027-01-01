---
title: Rule Evaluation & Mental Model
description: How Ready by Daylight evaluates catalog lock, pool, general, group, per-killer, and hotfix rules using strict AND semantics and explicit exceptions.
---

Ready by Daylight resolves every perk, item, add-on, offering, map, combination, and team limit with one core principle:

> **Every applicable restriction must pass. A single active ban is enough to prohibit an entry.**

![Two entries go through five gates in order: catalog, pool, general, groups, killer. One passes every gate and is allowed. The other is stopped at a single closed gate and is banned. Behind the gates is a separate hotfix layer, which has no ruling for either entry, so both results stay as they are.](../../../assets/mental-model/01-overview.svg)

A missing rule or a later whitelist never lifts an earlier ban. To lift a restriction for a specific killer or group, record an exception (`except`) directly on that restriction.

## Evaluation pipeline

For any matchup involving killer $K$ (belonging to groups $G_1, \dots, G_n$, if any), an entity passes through five stages. Temporary rulings (hotfixes), if there are any, then act on the result:

```text
Locked Catalog -> Pool -> General -> Every Group of K -> Killer K -> Hotfix
```

| Stage | Source | What it decides |
| --- | --- | --- |
| **Locked catalog** | `manifest.yaml` (`catalog_version`) | Defines every entity that exists for the event. Anything absent from this catalog version is unknown (validation error). |
| **Pool** | `pool.yaml` | Defines which catalog content the event has adopted. Anything outside the pool has status `out_of_pool`; no balance rule or exception can allow it. |
| **General** | `general.yaml` | Restrictions, combination bans, and team limits that apply to every match unless an exception is recorded on the restriction. |
| **Group** | `groups/<group>.yaml` (for every group of $K$) | Additional restrictions for every killer in that group, subject to exceptions on the group's restrictions. Killers with no group skip this stage. |
| **Killer** | `killers/<killer>.yaml` | Additional restrictions, maps, power add-ons, and match flags for killer $K$ alone. Takes no exceptions. |
| **Hotfix** | Temporary rulings on the published version | Not a rule file: once everything above is evaluated, a ruling replaces the result for the entry it names, whether to ban or to allow it. |

The locked catalog and the pool are boundaries rather than rules. The catalog holds every entry and every killer; the pool is the part of it that the event adopted. Only entries inside the pool go on to the stages that follow.

![The pool is a box inside the catalog box. Entries and killers inside the pool go on to the general, groups and killer gates. Entries and killers that are in the catalog but outside the pool do not reach them.](../../../assets/mental-model/02-catalog-pool.svg)

### Which killer applies?

The entry is what goes through the stages; the killer of the match decides which stages there are. `general.yaml` applies in every match, each group adds one stage that its killers share, and each killer adds a stage of its own. The same entry can therefore be allowed against one killer and banned against another.

![The same entry is checked against three killers. Killer X is in s-tier; killers Y and Z are in a-tier. All three matches share the general gate, Y and Z share the a-tier gate, and each killer has a gate of its own. The entry is stopped by the s-tier gate against X, is allowed against Y, and is stopped by the gate of killer Z against Z.](../../../assets/mental-model/03-killer-gates.svg)

- **Survivor equipment** (perks, items, item add-ons, survivor offerings, survivor combos, team limits) is evaluated against the **killer the survivors face**. Builds checked without a chosen killer use `general.yaml` only.
- **Killer equipment** (killer perks, power add-ons, killer offerings, killer combos) is evaluated for the **killer being played**.
- Only equipment compatible with that killer or item type is eligible.

## Blacklist vs. whitelist vs. no list

Each restriction block in a file answers one question for **its own scope and category**:

| Rule in this scope | Listed entry | Unlisted entry |
| --- | --- | --- |
| `blacklist` | Banned here | Passes this check |
| `whitelist` | Passes this check | Banned here |
| No list | — | Passes this check |

![Three gates, each met by the same two entries. A blacklist that names the second entry stops it and lets the first pass. A whitelist that names the second entry lets it pass and stops the first. A gate with no list lets both pass.](../../../assets/mental-model/04-lists.svg)

- Use a **blacklist** when only a few entries need to be banned. An empty `blacklist: []` restricts nothing.
- Use a **whitelist** when you want to approve each legal entry explicitly. An empty `whitelist: []` prohibits the entire category and emits an `empty_whitelist` warning.
- **Whitelists do not override bans.** If `general.yaml` blacklists `adrenaline` and `groups/s-tier.yaml` includes `adrenaline` in a whitelist, `adrenaline` is still banned against S-Tier killers (and the compiler emits a `whitelist_entry_banned` warning). Listing an entry on a whitelist only satisfies *that* whitelist's check.
- **Rarity bans (`ban_rarities`)** follow the same AND rule. Including an add-on in another scope's whitelist cannot lift a rarity ban; record the exception on the `ban_rarities` entry itself.

## Exceptions (`except`)

**Record an exception on the restriction it changes.** A reviewer reading a ban can immediately see everyone it affects and every exception to it.

![The general gate is closed for an entry but carries exceptions for killers X and Z. Against X the entry goes through its exception and every later gate, and is allowed. Against Y there is no exception and the entry is stopped at the general gate. Against Z the entry goes through its exception but is stopped by the gate of killer Z.](../../../assets/mental-model/05-exceptions.svg)

| File where the restriction lives | Allowed `except` targets | Notes |
| --- | --- | --- |
| `general.yaml` | `killer`, `group` | Lifts the general restriction for one killer or every member of one group. |
| `groups/<group>.yaml` | `killer`, another `group` | Lifts the group restriction for one killer, or for killers shared with another group. Naming its own group is an `invalid_exception` error. |
| `killers/<killer>.yaml` | None | Edit the killer's own rule directly instead. |
| Hotfix | None | Withdraw the temporary ruling. |

Key rules for exceptions:

- **One exception lifts one restriction.** If two independent restrictions prohibit the same perk (for example, `general.yaml` and `groups/s-tier.yaml`), both must be addressed before the perk is allowed. An exception that still leaves another ban in force emits an `ineffective_exception` warning.
- **Whitelist exceptions** live on the whitelist block itself (`except: [{ slug: ..., killer|group: ... }]`), permitting an unlisted entry for the named target without adding it for everyone else.
- **Group exceptions follow group membership.** A `group: c-tier` exception applies to every killer in `c-tier`, regardless of what other groups that killer belongs to. Therefore, **adding a killer to a group can allow something** if another restriction has an exception for that group. To keep an entry banned for a stricter group, add the ban in that stricter group's file as well.

## Hotfixes

A hotfix is a set of temporary rulings on the published ruleset. It comes **after** the evaluation above instead of being one more check: the result of the files is kept, and each ruling replaces it for the one entry it names. So a ruling can ban an entry that passes every check, and it can allow one that is banned, as in the picture, or outside the pool.

A ruling applies against every killer or against a single one, and the more specific ruling goes first: single killer, then all killers, then the files. It takes no `except`, never affects other entries, and relaxes no limit, banned combination, or requirement. Withdraw it, and the next level decides again. See [Temporary Rulings](/guides/workflows/#temporary-rulings-hotfix) for how to manage them.

![Two entries are checked against killer X. The first passes the general gate, the group gate and the gate of killer X, so its normal result is allowed; a ruling in the hotfix layer replaces it with banned. The second is stopped at the general gate, so its normal result is banned; another ruling replaces it with allowed.](../../../assets/mental-model/06-hotfix.svg)

## Killer groups

A group is any set of killers that share rules—a tier (`s-tier`), a playstyle (`high-mobility`), or a test pool.

- **Overlapping membership:** A killer can belong to up to **20 groups** (`too_many_groups` error above 20). The killer must pass the restrictions of **every** group it belongs to.
- **No precedence:** Group order in `groups/assignment.yaml` is for display only. No group overrides or includes another.
- **Exclusive sets (`exclusive`):** For mutually exclusive groups such as tiers, declare an `exclusive` set in `groups/assignment.yaml`. Leaving a killer in two groups of the same exclusive set is an `exclusive_group_conflict` error.
- **Overlapping whitelists:** If two groups both define whitelists for the same category, only entries present in **both** whitelists pass. If the intersection leaves nothing usable, the compiler emits a `category_fully_banned` warning. Prefer blacklists for groups that overlap.

## Combination bans and team limits

### Combination bans accumulate

Each applicable scope (`general.yaml`, every group of the killer, `killers/<killer>.yaml`) can declare:

- `survivor.combo_perks_ban` — perks illegal together on one survivor.
- `survivor.team_combo_perks_ban` — perks illegal together anywhere across the four survivors.
- `killer.combo_perks_ban` — perks illegal together in the killer's build.

All applicable combination bans are unioned together. To lift a combination ban for a killer or group, record `except` on that combination ban. Lifting a combination ban only removes that combination restriction; each perk still has to pass its own rules.

### Team limits only tighten

`general.yaml`, group files, and killer files can each set `team_constraints`:

- `max_perk_repetition` (1–4)
- `perk_repetition_overrides` (`<perk>: 0–4`)
- `item_type_caps` (`<item_type>: 0–4`)

Resolution works in two steps:

1. **Within each scope**, a perk's cap is its `perk_repetition_overrides` value if present, otherwise that scope's `max_perk_repetition`. An override can therefore be looser than its *own* scope's `max_perk_repetition` (for example, `general.yaml` sets `max_perk_repetition: 1` and `borrowed_time: 2`).
2. **Across all applicable scopes** (`general.yaml`, every group of the killer, `killers/<killer>.yaml`), the **strictest (lowest)** value wins for `max_perk_repetition`, for each per-perk cap, and for each `item_type_caps` key. A scope that omits a key adds no limit for it.

An `item_type_caps` limit of `0` bans every item of that type. Item add-ons follow their items: when no item of a type is allowed in a matchup, whatever the reason, its add-ons are banned too.

For example, if `general.yaml` sets `max_perk_repetition: 1` with `borrowed_time: 2`, and `groups/s-tier.yaml` also sets `max_perk_repetition: 1` with no override for `borrowed_time`, then S-Tier killers cap `borrowed_time` at `1`. A group or killer limit looser than an already-applicable broader scope has no effect and emits an `overruled_team_limit` warning.

## Maps

Maps are configured in **two places only**: [`pool.yaml`](/schema/pool/#maps) and [`killers/<killer>.yaml`](/schema/killers/#maps). `general.yaml` and group files cannot restrict maps.

- **Pool comes first.** A map outside the pool is `out_of_pool` for every killer, even if a killer file lists it.
- **No exceptions.** Neither `pool.yaml` nor `killers/<killer>.yaml` takes `except` on maps; edit the map list directly.
- **Hotfix applies on top.** A temporary ruling bans or allows a map regardless of pool or killer lists.

## Worked example: The Nurse in S-Tier

Suppose all five survivor perks below are in the locked catalog and adopted in `pool.yaml`, with no active hotfix:

- **`general.yaml`** blacklists `adrenaline` and `unbreakable`, with `except: [{ killer: the_nurse }]` on `unbreakable`.
- **`groups/s-tier.yaml`** whitelists `adrenaline`, `unbreakable`, `bond`, and `kindred`.
- **`killers/the_nurse.yaml`** blacklists `bond`.

| Survivor perk | `general.yaml` | `groups/s-tier.yaml` | `killers/the_nurse.yaml` | Effective ruling vs. The Nurse |
| --- | --- | --- | --- | --- |
| `adrenaline` | Banned | Listed | Pass | **Banned** (by `general.yaml`) |
| `unbreakable` | Exempt (`the_nurse`) | Listed | Pass | **Allowed** |
| `bond` | Pass | Listed | Banned | **Banned** (by `killers/the_nurse.yaml`) |
| `kindred` | Pass | Listed | Pass | **Allowed** |
| `lithe` | Pass | Omitted | Pass | **Banned** (by `groups/s-tier.yaml` whitelist) |

Against another S-Tier killer (such as `the_blight`), `unbreakable` remains banned by `general.yaml`. If `unbreakable` is later removed from `groups/s-tier.yaml`, it becomes banned against `the_nurse` too—the exception on `general.yaml` does not lift the `groups/s-tier.yaml` whitelist.

## Provenance and inspection

Every compiled ruling (`allowed`, `banned`, or `out_of_pool`) stores full provenance:

- The deciding layer, source file, and `reason` (from inline `# YAML comments`).
- `checks`: the complete list of every applicable restriction and its outcome (`banned`, `exempt` with the matching exception, or `listed` on a whitelist).

In the Studio, use the rulings listed under **Rules by killer** or the **Where rules come from**. You can also use `rbd explain` or the MCP `explain_killer_rules` tool to inspect `checks` and settle any disputed ruling. Inline YAML comments are shown publicly only when `visibility.allow_data_download` is `true`; hotfix reasons are always public.

## Next steps

- See the [Author Tutorial](/guides/author-tutorial/) to try these rules hands-on in the Web Editor.
- See [Adjustment Matrix & Scope Map](/concepts/adjustment-matrix/) for which file controls each setting.
- See [Files, Slugs & Common Syntax](/schema/overview/) to start authoring YAML.
- See [Errors & Warnings Reference](/reference/diagnostics/) for every validation diagnostic mentioned above.
