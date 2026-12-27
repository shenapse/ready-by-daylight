---
title: general.yaml
description: Complete Schema v3 reference for general.yaml, defining tournament-wide notes, team constraints, survivor rules, and killer rules.
---

`general.yaml` is **required** at the root of every ruleset. It defines baseline restrictions, combination bans, team constraints, and notes that apply to **every match** unless a specific restriction records an exception (`except`).

JSON Schema: <a href="/docs/schemas/general.schema.json">general.schema.json</a>

## Complete example

```yaml
notes:
  en: "No duplicate perks across survivors unless explicitly noted."
  ja: "明記のない限り、サバイバー間でのパーク重複は禁止です。"

team_constraints:
  max_perk_repetition: 1         # Copies of any single perk across the 4 survivors
  perk_repetition_overrides:
    borrowed_time: 2             # Allowed up to 2 copies in General
  item_type_caps:                # Max items of each type across the team (0 = banned)
    med_kit: 2
    toolbox: 1
    flashlight: 1
    firecracker: 1
    key: 0
    map: 0

survivor:
  perks:
    blacklist:
      - adrenaline               # Decides endgames on its own
      - slug: deliverance
        except:
          - killer: the_nurse    # Compensates for early double downs
  combo_perks_ban:               # Illegal together on the same survivor
    - [will_to_live, dead_hard]
  team_combo_perks_ban:          # Illegal together anywhere across the 4 survivors
    - [prove_thyself, hyperfocus]
  items:
    whitelist:
      - ranger_med_kit
      - commodious_toolbox
      - sport_flashlight
  item_addons:
    ban_rarities:
      - uncommon
      - rare
      - very_rare
      - rarity: ultra_rare
        except:
          - slug: gel_dressings
    blacklist:
      - rubber_gloves
  offerings:
    whitelist:
      - annotated_blueprint
      - bloodied_blueprint

killer:
  perks:
    blacklist:
      - hex_no_one_escapes_death
      - slug: corrupt_intervention
        except:
          - group: c-tier
  combo_perks_ban:
    - [scourge_hook_pain_resonance, grim_embrace]
  offerings:
    whitelist:
      - sacrificial_ward
```

## Top-level fields

| Field | Type | Required | Description |
| --- | --- | :---: | --- |
| `notes` | `LocalizedText` | No | Tournament-wide notes shown to players (max 10,000 chars per locale). |
| `team_constraints` | `TeamConstraints` | No | Team-wide survivor perk repetition and item type limits. |
| `survivor` | `SurvivorRules` | No | Survivor perk, combo, item, item add-on, and offering restrictions. |
| `killer` | `KillerRules` (without `power_addons`) | No | Killer perk, combo, and offering restrictions. |

An empty `general.yaml` (`{}`) is valid and imposes no tournament-wide restrictions.

## `team_constraints`

| Key | Type | Range | Description |
| --- | --- | --- | --- |
| `max_survivors` | `integer` | `1`–`4` | Maximum Survivors on the team (`4` = standard 4-Survivor team). |
| `max_perks_per_survivor` | `integer` | `0`–`4` | Maximum perks each individual Survivor may equip (`0` = perkless, `4` = unrestricted). |
| `max_total_perks` | `integer` | `0`–`16` | Maximum total perks equipped across the entire Survivor team (`16` = unrestricted). |
| `max_perk_repetition` | `integer` | `1`–`4` | Maximum copies of any single perk across all Survivors (`4` = unrestricted). |
| `perk_repetition_overrides` | `Record<perk, integer \| { limit?, except? }>` | `0`–`4` | Per-perk copy limit across the team, or `{ limit?: 0..4, except?: [{ killer \| group, limit?: 0..4 }] }` to relax this file's repetition limit for specific killers or groups (omitting `limit` inside `except` defaults to `4` = unrestricted). |
| `item_type_caps` | `Record<itemType, integer>` | `0`–`4` | Maximum items of each type across the team. Valid keys: `med_kit`, `toolbox`, `flashlight`, `key`, `map`, `firecracker`. `0` bans the item type. |

Remember: group files and killer files can only **tighten** `team_constraints`. To relax `general.yaml`'s repetition cap on a specific perk for one killer or group, use `perk_repetition_overrides.<perk>.except`. See [Rule Evaluation & Mental Model](/concepts/mental-model/#team-limits-only-tighten).

## `survivor`

| Key | Block type | Description |
| --- | --- | --- |
| `perks` | Restriction block (`blacklist` or `whitelist` + `except`, plus `require`) | Survivor perk restrictions and required perks. Accepts slugs or English perk names. |
| `combo_perks_ban` | Combo ban list | Perk combinations illegal on a **single** survivor. |
| `team_combo_perks_ban` | Combo ban list | Perk combinations illegal **anywhere** across the survivor team. |
| `items` | Restriction block (+ `require`) | Survivor item restrictions and required items. |
| `item_addons` | Add-on restriction block (`blacklist` or `whitelist` + `except`, `ban_rarities`, `require`) | Survivor item add-on restrictions and required add-ons. |
| `offerings` | Restriction block (+ `require`) | Survivor offering restrictions and required offerings (accepts survivor and shared offerings). |

## `killer`

| Key | Block type | Description |
| --- | --- | --- |
| `max_perks` | `integer` (`0`–`4`) | Maximum perks the Killer may equip (`0` = perkless, `4` = unrestricted). Only tightens across scopes. |
| `max_power_addons` | `integer` (`0`–`2`) | Maximum power add-ons the Killer may equip (`0` = no add-ons, `2` = unrestricted). Only tightens across scopes. |
| `perks` | Restriction block (+ `require`) | Killer perk restrictions and required perks. Accepts slugs or English perk names. |
| `combo_perks_ban` | Combo ban list | Perk combinations illegal in a killer's build. |
| `offerings` | Restriction block (+ `require`) | Killer offering restrictions and required offerings (accepts killer and shared offerings). |

## Equipment requirements (`require`)

Every restriction block (`survivor.*` and `killer.*`) supports an optional `require` list alongside `blacklist`, `whitelist`, and `ban_rarities`. Requirements **accumulate** across scopes:

```yaml
survivor:
  perks:
    require:
      - borrowed_time                      # Shorthand: at least 1 Survivor must equip it
      - slug: kindred
        count: 2                           # At least 2 Survivors must equip Kindred
        except:
          - killer: the_nurse
      - any_of: [sprint_burst, lithe]      # Candidate list: at least 2 Survivors must equip one of these
        count: 2
```

- For `survivor.*` categories, `count` (`1`–`4`, default `1`) is the minimum number of Survivors on the team who must equip the entity (or at least one candidate from `any_of`).
- For `killer.*` categories, `count` (default `1`) is the minimum number of equipped slots from `any_of` (`1` for single-entity requirements and offerings).

### Why `killer.power_addons` is rejected in `general.yaml`

Power add-ons belong to individual killers rather than sharing a common pool across all killers. Placing `power_addons` under `killer` in `general.yaml` is rejected with a `misplaced_key` error. To restrict power add-ons (including `ban_rarities`), place `killer.power_addons` in [`groups/<group>.yaml`](/schema/groups/) or `power_addons` in [`killers/<killer>.yaml`](/schema/killers/).

## Exceptions in `general.yaml`

Every restriction block (`blacklist` entries, `whitelist` `except`, `ban_rarities` entries, and `combo_perks_ban` / `team_combo_perks_ban` entries) in `general.yaml` may target either:

- `killer: <killer_slug>` — lifts the restriction for one killer.
- `group: <group_slug>` — lifts the restriction for every killer assigned to that group in `groups/assignment.yaml`.

An exception must name **exactly one** of `killer` or `group` (except `ban_rarities`, which may name `slug` alone, `killer`/`group` alone, or both `slug` and one of `killer`/`group`).
