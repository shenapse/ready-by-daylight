---
title: killers/<killer>.yaml
description: Complete Schema v3 reference for killers/<killer>.yaml, covering per-killer flags, maps, power add-ons, shorthands, team constraints, and survivor/killer restrictions.
---

Each file under `killers/<killer>.yaml` is **optional** and adds matchup-specific restrictions, maps, power add-ons, notes, and match flags for one killer.

JSON Schema: <a href="/docs/schemas/killer.schema.json">killer.schema.json</a>

## Complete example

```yaml
killer: the_nurse
disabled: false
anti_facecamp_permitted: false

notes:
  en: "Common add-ons only."

maps:
  whitelist:
    - coal_tower_1
    - dead_dawg_saloon

power_addons:
  whitelist:
    - plaid_flannel
    - wooden_horse
    - white_nit_comb
    - metal_spoon

team_constraints:
  item_type_caps:
    flashlight: 1

killer_perks:
  blacklist:
    - hex_undying
    - scourge_hook_pain_resonance

killer_combo_perks_ban: []

survivor:
  perks:
    blacklist:
      - bond
  combo_perks_ban: []
```

## Field reference

| Field | Type | Description |
| --- | --- | --- |
| `killer` | `string` or `object` | Optional. Either the killer's slug (`the_nurse`) matching the filename, or a structured `{ slug?, max_perks?, max_power_addons?, perks?, combo_perks_ban?, power_addons?, offerings? }` block. |
| `disabled` | `boolean` | When `true`, marks this killer as disabled for the event. (To exclude a killer from the pool entirely as `out_of_pool`, use `disabled_killers` in `pool.yaml`.) |
| `anti_facecamp_permitted` | `boolean` | Match flag indicating whether anti-facecamp unhook rules are permitted for this killer. |
| `notes` | `LocalizedText` | Matchup-specific notes for players (max 10,000 chars per locale). |
| `maps` | `string[]` or `{ whitelist?, blacklist? }` | Per-killer map restriction (see [`maps`](#maps) below). |
| `team_constraints` | `TeamConstraints` | Tightens `max_survivors`, `max_perks_per_survivor`, `max_total_perks`, `max_perk_repetition`, `perk_repetition_overrides`, or `item_type_caps` against this killer. Looser values than `general.yaml` or the killer's groups have no effect (`overruled_team_limit` warning). |
| `killer_max_perks` | `integer` (`0`–`4`) | Shorthand for `killer.max_perks`. Maximum perks this killer may equip. |
| `max_power_addons` | `integer` (`0`–`2`) | Shorthand for `killer.max_power_addons`. Maximum power add-ons this killer may equip. |
| `power_addons` | Add-on restriction block (+ `require`) | Shorthand for `killer.power_addons`. Scoped to this killer's power add-ons in `@rbd/catalog`. |
| `killer_perks` | Restriction block (+ `require`) | Shorthand for `killer.perks`. |
| `killer_combo_perks_ban` | Combo ban list | Shorthand for `killer.combo_perks_ban`. |
| `killer_offerings` | Restriction block (+ `require`) | Shorthand for `killer.offerings`. |
| `survivor` | `SurvivorRules` | Additional restrictions and `require` entries for survivors facing this killer (`perks`, `combo_perks_ban`, `team_combo_perks_ban`, `items`, `item_addons`, `offerings`). |

### Shorthands vs. `killer:` object block

You can write killer-side rules using top-level shorthands (`power_addons`, `killer_perks`, `killer_combo_perks_ban`, `killer_offerings`) while `killer` is a plain slug (or omitted), **or** nest them under a `killer:` object:

```yaml
killer:
  slug: the_nurse
  perks:
    blacklist: [hex_undying]
  power_addons:
    ban_rarities: [very_rare, ultra_rare]
  offerings:
    blacklist: []
  combo_perks_ban: []
```

Do not define the same category in both a top-level shorthand and the `killer:` object in the same file.

## `maps`

`maps` narrows the tournament map pool (from [`pool.yaml`](/schema/pool/#maps)) for this killer. It accepts four forms:

| Form | Effect |
| --- | --- |
| `maps: { whitelist: [...] }` | Only the listed maps are allowed for this killer. **An empty `whitelist: []` bans every map** and emits an `empty_whitelist` warning. |
| `maps: { blacklist: [...] }` | The listed maps are banned for this killer. An empty `blacklist: []` restricts nothing. |
| `maps: [...]` | Legacy short form of a whitelist, still supported. **An empty `maps: []` allows every map in the pool** (unlike `maps: { whitelist: [] }`). |
| Omitted | Every map in the pool is allowed for this killer. |

Important map rules:
- Providing both `whitelist` and `blacklist` in `maps` is a `conflicting_rule` error.
- **Pool comes first:** A map outside the pool remains `out_of_pool` even if listed here, and emits an `out_of_pool_reference` warning.
- A temporary ruling (hotfix) on a map overrides both `pool.yaml` and `killers/<killer>.yaml`.

## Why `except` is not allowed here

A killer file already applies to a single killer, so restrictions in `killers/<killer>.yaml` (including `maps`, `power_addons`, `killer_perks`, and `survivor.*`) do not accept `except`. To allow an entry again, edit or remove the entry from this killer's file directly. To lift a ban defined in `general.yaml` or `groups/<group>.yaml`, add `except: [{ killer: <this_killer> }]` on that restriction in the file where the ban is defined.
