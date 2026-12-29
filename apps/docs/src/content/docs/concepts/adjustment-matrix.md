---
title: Adjustment Matrix & Scope Map
description: Scope-by-axis reference showing which YAML file controls each balancing setting and how interacting keys combine.
---

Use this page to find **where** a balancing rule belongs and **how** related keys interact across files.

## Scope × adjustment axis matrix

| Axis / Setting | [`manifest.yaml`](/schema/manifest/) | [`pool.yaml`](/schema/pool/) | [`general.yaml`](/schema/general/) | [`groups/assignment.yaml`](/schema/groups/) | [`groups/<group>.yaml`](/schema/groups/) | [`killers/<killer>.yaml`](/schema/killers/) | Hotfix overlay |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| Ruleset identity (`schema_version`, `slug`, `name`, `description`) | **Yes** | — | — | — | — | — | — |
| Locked game data (`catalog_version`) | **Yes** | — | — | — | — | — | — |
| Public presentation (`visibility.*`) | **Yes** | — | — | — | — | — | — |
| Content cutoffs (`selected_from_catalog`, `until_chapter`, `until_date`, `exclude_chapters`) | — | **Yes** | — | — | — | — | — |
| Pool exclusions (`disabled_*`) & pool exceptions (`include_*`) | — | **Yes** | — | — | — | — | — |
| Group declarations, exclusive sets & memberships | — | — | — | **Yes** | — | — | — |
| Notes (`notes`) | — | — | **Yes** | — | **Yes** | **Yes** | Override (`globalNotesOverride`) |
| Team constraints (`max_perk_repetition`, `perk_repetition_overrides`, `item_type_caps`) | — | — | **Yes** | — | **Yes** (tightens) | **Yes** (tightens) | — |
| Survivor perks (`survivor.perks`) | — | Pool only | **Yes** | — | **Yes** | **Yes** | Ban (`bannedSurvivorPerks`) |
| Survivor combos (`combo_perks_ban`, `team_combo_perks_ban`) | — | — | **Yes** | — | **Yes** | **Yes** | — |
| Survivor items (`survivor.items`) | — | Pool only | **Yes** | — | **Yes** | **Yes** | Ban (`bannedItems`) |
| Survivor item add-ons (`survivor.item_addons`, incl. `ban_rarities`) | — | Pool only | **Yes** | — | **Yes** | **Yes** | Ban (`bannedAddons`) |
| Survivor offerings (`survivor.offerings`) | — | Pool only | **Yes** | — | **Yes** | **Yes** | Ban (`bannedOfferings`) |
| Killer perks (`killer.perks` / `killer_perks`) | — | Pool only | **Yes** | — | **Yes** | **Yes** | Ban (`bannedKillerPerks`) |
| Killer combos (`killer.combo_perks_ban` / `killer_combo_perks_ban`) | — | — | **Yes** | — | **Yes** | **Yes** | — |
| Killer power add-ons (`killer.power_addons` / `power_addons`, incl. `ban_rarities`) | — | Pool only | **No** (`misplaced_key`) | — | **Yes** | **Yes** | Ban (`bannedAddons`) |
| Killer offerings (`killer.offerings` / `killer_offerings`) | — | Pool only | **Yes** | — | **Yes** | **Yes** | Ban (`bannedOfferings`) |
| Maps (`maps`) | — | **Yes** (`whitelist` / `blacklist` or `disabled_maps`) | — | — | — | **Yes** (`whitelist` / `blacklist` / plain list) | Ban (`bannedMaps`) |
| Killer disabled / match flags (`disabled`, `anti_facecamp_permitted`) | — | `disabled_killers` | — | — | — | **Yes** | `disabledKillers` |
| Exceptions (`except`) on restrictions | — | — | `killer` or `group` | — | `killer` or *other* `group` | **No** | **No** |

### Why certain keys are restricted to specific files

- **`killer.power_addons` is rejected in `general.yaml` (`misplaced_key`).** Power add-ons belong to individual killers; restrict them in `groups/<group>.yaml` (for example, `ban_rarities: [very_rare, ultra_rare]` for a tier) or in `killers/<killer>.yaml`.
- **`maps` is only allowed in `pool.yaml` and `killers/<killer>.yaml`.** `pool.yaml` defines the tournament map pool; each killer file narrows which maps from that pool can be played with that killer.
- **`disabled` and `anti_facecamp_permitted` belong in `killers/<killer>.yaml`.** You can also exclude a killer from the pool entirely with `disabled_killers` in `pool.yaml` (which gives status `out_of_pool`) or temporarily via a hotfix (`disabledKillers`).
- **`except` is not allowed in `killers/<killer>.yaml`.** Because a killer file already targets a single killer, edit its rule directly instead of adding an exception.

## Key relationships and interactions

### 1. `catalog_version` vs. `pool.yaml` selection

| Setting | Role | Interaction |
| --- | --- | --- |
| `manifest.yaml` → `catalog_version` | Locks which game entities exist at all. | Entities added in later catalog versions do not exist for this ruleset (`unknown_slug` error if referenced). |
| `pool.yaml` → `selected_from_catalog` | Records which catalog version the pool cutoffs were chosen against. | Automatically written when `catalog_version` is upgraded. Entities added after `selected_from_catalog` stay `out_of_pool` until explicitly adopted via `include_*` or by advancing `selected_from_catalog`. |
| `pool.yaml` → `until_chapter` & `until_date` | Inclusive release cutoffs. | When both are set, an entity must pass **both** (the earlier cutoff decides). |
| `pool.yaml` → `exclude_chapters` | Excludes every entity from listed chapters. | Overridden per-entry by `include_*`, unless also listed in `disabled_*`. |
| `pool.yaml` → `include_*` | Admits an individual entity despite cutoffs or `exclude_chapters`. | Only brings the entity into the pool for rule evaluation; it does **not** override `disabled_*` or any balance ban. |
| `pool.yaml` → `disabled_*` | Excludes specific entities (`out_of_pool`). | Wins over everything in `pool.yaml`. Listing the same slug in both `include_*` and `disabled_*` is a `conflicting_rule` error. |

### 2. `ban_rarities` vs. `blacklist` / `whitelist`

In `item_addons` and `power_addons` blocks, `ban_rarities` can be combined with either `blacklist` or `whitelist` in the same block:

- Both checks must pass (AND semantics).
- Putting an ultra-rare add-on in `whitelist` does **not** lift `ban_rarities: [ultra_rare]`; record an exception on the `ban_rarities` entry (`{ rarity: ultra_rare, except: [{ slug: gel_dressings }] }`).
- A whitelist entry such as `{ rarity: common }` allows every add-on of that rarity, but does not lift a ban of it either. Listing a rarity in both `whitelist` and `ban_rarities` (without exceptions) of one block is a `conflicting_rule` error.
- A rarity exception can target a `slug` alone (exempt everywhere the ban applies), a `killer`/`group` alone (exempts all add-ons of that rarity for that target), or both `slug` and `killer`/`group`.

### 3. `perk_repetition_overrides` vs. `max_perk_repetition`

- **Same scope:** `perk_repetition_overrides` replaces `max_perk_repetition` for that specific perk in that scope. It may be either stricter (`0`) or looser (`2` when `max_perk_repetition: 1`).
- **Across scopes:** Every applicable scope's resolved cap for a perk is compared, and the **lowest** cap wins. A group or killer file that sets `max_perk_repetition: 1` without repeating `borrowed_time: 2` tightens `borrowed_time` down to `1` for its killers.
- Setting a looser limit in a group or killer file than in a broader scope (`general.yaml` for groups; `general.yaml` and groups for killers) has no effect and triggers an `overruled_team_limit` warning.

### 4. `groups/assignment.yaml` `exclusive` vs. group exceptions

- `exclusive` only checks membership: a killer cannot appear in two groups of the same exclusive set (`exclusive_group_conflict` error).
- Group exceptions (`except: [{ group: c-tier }]`) follow membership dynamically. Moving a killer into `c-tier` grants every `group: c-tier` exception across `general.yaml` and other group files, even if the killer also belongs to another non-exclusive group (such as `high-mobility`).
- Group files may also name **another** group in `except` to spare killers that belong to both groups (for example, a `high-mobility` ban with `except: [{ group: c-tier }]`).

### 5. `pool.yaml` `maps` vs. `killers/<killer>.yaml` `maps`

- `pool.yaml` `maps` (or `disabled_maps`) determines which maps are in the pool. A `pool.yaml` `maps.whitelist` only narrows the pool—it does **not** adopt maps excluded by `until_chapter` / `until_date` (add them to `include_maps` as well).
- `killers/<killer>.yaml` `maps` narrows the pool further for that killer. Referencing a map outside the pool emits an `out_of_pool_reference` warning and leaves the map `out_of_pool`.
- In `killers/<killer>.yaml`, an empty plain list `maps: []` allows every map in the pool, whereas `maps: { whitelist: [] }` bans every map (`empty_whitelist` warning).
