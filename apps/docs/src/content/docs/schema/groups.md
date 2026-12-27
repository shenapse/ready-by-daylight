---
title: groups/assignment.yaml & groups/<group>.yaml
description: Complete Schema v3 reference for killer group declarations, exclusive sets, memberships, per-group restrictions, and cross-group exceptions.
---

Killer groups let you share restrictions across sets of killers—such as competitive tiers (`tier-1`…`tier-5`), playstyle buckets (`high-mobility`), or experimental pools. All files under `groups/` are **optional**.

JSON Schemas:
- <a href="/docs/schemas/group-assignment.schema.json">group-assignment.schema.json</a> (`groups/assignment.yaml`)
- <a href="/docs/schemas/group.schema.json">group.schema.json</a> (`groups/<group>.yaml`)

## `groups/assignment.yaml`

Declares group metadata, optional exclusive sets, and which killers belong to each group.

```yaml
groups:
  - slug: s-tier
    name: { en: "S Tier", ja: "Sティア" }
    color: "#ef4444"
  - slug: c-tier
    name: { en: "C Tier", ja: "Cティア" }
    color: "#22c55e"
  - slug: high-mobility
    name: { en: "High Mobility", ja: "高機動" }

# Optional: a killer can belong to at most one group per exclusive set.
exclusive:
  - [s-tier, c-tier]

# Group -> killers. A killer may appear in multiple groups (up to 20).
assignments:
  s-tier:
    - the_nurse
    - the_blight
  c-tier:
    - the_wraith
  high-mobility:
    - the_nurse
    - the_wraith
```

### Field reference (`groups/assignment.yaml`)

| Field | Type | Description |
| --- | --- | --- |
| `groups` | `Array<{ slug, name?, color? }>` | Declares groups in display order. Order has **no** rule precedence. |
| `groups[].slug` | `string` | Lowercase file-safe slug matching `^[a-z0-9]+(?:[-_][a-z0-9]+)*$`. `"assignment"` is reserved and rejected. |
| `groups[].name` | `LocalizedText` | Optional display name (max 100 chars per locale). |
| `groups[].color` | `string` | Optional hex color (`#rgb` or `#rrggbb`, case-insensitive, e.g. `"#ef4444"`). |
| `exclusive` | `string[][]` | Up to **50** sets, each containing at least **2** distinct declared group slugs. A killer listed in two groups of the same set triggers an `exclusive_group_conflict` error. |
| `assignments` | `Record<groupSlug, killerSlug[]>` | Maps each group slug to the killers in that group. |

### Membership constraints

- **Multiple groups:** A killer can belong to up to **20 groups** (`too_many_groups` error above 20) and must pass the rules of **every** group it belongs to.
- **No duplicates:** Listing the same killer twice in one group is a `duplicate_group_assignment` error.
- **Unassigned killers:** Killers not listed in any group simply skip the group stage.
- **Group exceptions follow membership:** Adding a killer to a group grants that killer any `except: [{ group: ... }]` rules targeting that group. Review newly allowed entries carefully when changing assignments.

## `groups/<group>.yaml`

Adds extra restrictions, combination bans, team constraints, and notes for every killer in `<group>`. A group file can never lift a ban from `general.yaml` or another group—record an exception on that ban instead.

```yaml
group: s-tier
notes:
  en: "Strictest killer slowdown restrictions."

team_constraints:
  item_type_caps:
    med_kit: 1

killer:
  perks:
    blacklist:
      - grim_embrace
      - slug: pop_goes_the_weasel
        except:
          - killer: the_blight       # Exempt one killer in this group
          - group: high-mobility     # Or exempt killers shared with another group
  combo_perks_ban:
    - [eruption, pop_goes_the_weasel]
  power_addons:
    ban_rarities:
      - very_rare
      - ultra_rare
  offerings:
    blacklist: []

survivor:
  perks:
    blacklist:
      - saboteur
```

### Field reference (`groups/<group>.yaml`)

| Field | Type | Description |
| --- | --- | --- |
| `group` | `string` | Optional explicit group slug. If provided, must match the filename `<group>.yaml`. |
| `notes` | `LocalizedText` | Optional group-level notes (max 10,000 chars per locale). |
| `team_constraints` | `TeamConstraints` | Tightens `max_survivors`, `max_perks_per_survivor`, `max_total_perks`, `max_perk_repetition`, `perk_repetition_overrides` (including targeted `except` for killers or overlapping groups), or `item_type_caps` for killers in this group. Looser values than `general.yaml` have no effect (`overruled_team_limit` warning). |
| `survivor` | `SurvivorRules` | Additional survivor restrictions and `require` entries (`perks`, `combo_perks_ban`, `team_combo_perks_ban`, `items`, `item_addons`, `offerings`). |
| `killer` | `KillerRules` | Additional killer restrictions, slot limits (`max_perks`, `max_power_addons`), and `require` entries (`perks`, `combo_perks_ban`, `power_addons`, `offerings`). Unlike `general.yaml`, `killer.power_addons` **is** allowed here. |

`maps` is not allowed in group files; configure maps in [`pool.yaml`](/schema/pool/#maps) and [`killers/<killer>.yaml`](/schema/killers/#maps).

## Cross-group exceptions

In `groups/<group>.yaml`, `except` on a restriction may target:

- `killer: <killer_slug>` — exempts that killer from this group's restriction.
- `group: <other_group_slug>` — exempts every killer that belongs to **both** this group and `<other_group_slug>`. For example, a ban in `groups/high-mobility.yaml` can add `except: [{ group: c-tier }]` to spare high-mobility killers that are also in `c-tier`.

Validation checks on group exceptions:
- Naming the group's **own** slug in `except` is an `invalid_exception` error.
- An exception that matches no member of the group emits an `unused_exception` warning.
- An exception that leaves another scope's ban in force emits an `ineffective_exception` warning.
