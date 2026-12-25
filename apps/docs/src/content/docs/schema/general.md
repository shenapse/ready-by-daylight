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
| `max_perk_repetition` | `integer` | `1`–`4` | Maximum copies of any single perk across all 4 survivors (`4` = unrestricted). |
| `perk_repetition_overrides` | `Record<perk, integer>` | `0`–`4` | Per-perk copy limit across the team. May be looser or stricter than `general.yaml`'s own `max_perk_repetition`. |
| `item_type_caps` | `Record<itemType, integer>` | `0`–`4` | Maximum items of each type across the team. Valid keys: `med_kit`, `toolbox`, `flashlight`, `key`, `map`, `firecracker`. `0` bans the item type. |

Remember: group files and killer files can only **tighten** `team_constraints`. See [Rule Evaluation & Mental Model](/concepts/mental-model/#team-limits-only-tighten).

## `survivor`

| Key | Block type | Description |
| --- | --- | --- |
| `perks` | Restriction block (`blacklist` or `whitelist` + `except`) | Survivor perk restrictions. Accepts slugs or English perk names. |
| `combo_perks_ban` | Combo ban list | Perk combinations illegal on a **single** survivor. |
| `team_combo_perks_ban` | Combo ban list | Perk combinations illegal **anywhere** across the survivor team. |
| `items` | Restriction block | Survivor item restrictions. |
| `item_addons` | Add-on restriction block (`blacklist` or `whitelist` + `except`, plus `ban_rarities`) | Survivor item add-on restrictions. |
| `offerings` | Restriction block | Survivor offering restrictions (accepts survivor and shared offerings). |

## `killer`

| Key | Block type | Description |
| --- | --- | --- |
| `perks` | Restriction block | Killer perk restrictions. Accepts slugs or English perk names. |
| `combo_perks_ban` | Combo ban list | Perk combinations illegal in a killer's build. |
| `offerings` | Restriction block | Killer offering restrictions (accepts killer and shared offerings). |

### Why `killer.power_addons` is rejected in `general.yaml`

Power add-ons belong to individual killers rather than sharing a common pool across all killers. Placing `power_addons` under `killer` in `general.yaml` is rejected with a `misplaced_key` error. To restrict power add-ons (including `ban_rarities`), place `killer.power_addons` in [`groups/<group>.yaml`](/schema/groups/) or `power_addons` in [`killers/<killer>.yaml`](/schema/killers/).

## Exceptions in `general.yaml`

Every restriction block (`blacklist` entries, `whitelist` `except`, `ban_rarities` entries, and `combo_perks_ban` / `team_combo_perks_ban` entries) in `general.yaml` may target either:

- `killer: <killer_slug>` — lifts the restriction for one killer.
- `group: <group_slug>` — lifts the restriction for every killer assigned to that group in `groups/assignment.yaml`.

An exception must name **exactly one** of `killer` or `group` (except `ban_rarities`, which may name `slug` alone, `killer`/`group` alone, or both `slug` and one of `killer`/`group`).
