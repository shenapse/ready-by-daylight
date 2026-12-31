---
title: "Recipes & Patterns"
description: "Copy-pasteable YAML and CLI recipes for common Dead by Daylight tournament balancing scenarios."
---

This cookbook shows complete, valid schema v3 patterns for the most common tournament balancing tasks. Every snippet follows the [Rule Evaluation & Mental Model](/concepts/mental-model/): **every applicable scope must allow an entity, and a ban is lifted only by an exception recorded on that restriction.**

---

## Recipe 1: Tier System + Overlapping Trait Group

Use **exclusive groups** for tiers so a killer can never accidentally sit in two tiers at once, and add non-exclusive **trait groups** (such as `high-mobility`) that cut across tiers.

**`groups/assignment.yaml`**
```yaml
groups:
  - slug: s-tier
    name: { en: "S Tier", ja: "Sティア" }
    color: "#ef4444"
  - slug: a-tier
    name: { en: "A Tier", ja: "Aティア" }
    color: "#f97316"
  - slug: c-tier
    name: { en: "C Tier", ja: "Cティア" }
    color: "#22c55e"
  - slug: high-mobility
    name: { en: "High Mobility", ja: "高機動" }
    color: "#38bdf8"

# A killer can hold at most one tier; leaving a killer in two tiers is an error.
exclusive:
  - [s-tier, a-tier, c-tier]

assignments:
  s-tier:
    - the_nurse
    - the_blight
  a-tier:
    - the_spirit
  c-tier:
    - the_wraith
  # Overlaps freely with any tier:
  high-mobility:
    - the_nurse
    - the_blight
    - the_wraith
```

**`groups/high-mobility.yaml`**
```yaml
group: high-mobility
notes:
  en: "Extra slowdown limits for killers with fast map traversal."

killer:
  perks:
    blacklist:
      - slug: pop_goes_the_weasel
        except:
          # Spares killers that are in BOTH high-mobility and c-tier (here: the_wraith)
          - group: c-tier
```

> **Tip:** Prefer `blacklist` in overlapping groups. Two overlapping `whitelist` blocks intersect strictly and can accidentally leave zero allowed entries ([`category_fully_banned`](/reference/diagnostics/#category_fully_banned)).

---

## Recipe 2: Ban a Perk Globally, Allow It Against One Killer or Tier

A group or killer file can never lift a ban from `general.yaml`. Instead, record the exception directly on the `general.yaml` ban so reviewers can see every exemption in one place.

**`general.yaml`**
```yaml
survivor:
  perks:
    blacklist:
      - adrenaline                      # Banned against every killer
      - slug: unbreakable               # Banned globally, with targeted exceptions
        except:
          - group: s-tier               # Allowed against every S-Tier killer
          - killer: the_spirit          # ...and against The Spirit specifically

killer:
  perks:
    blacklist:
      - slug: corrupt_intervention
        except:
          - group: c-tier               # C-Tier killers may bring Corrupt Intervention
```

Remember: an exception on `general.yaml` lifts **only** the `general.yaml` ban. If `groups/s-tier.yaml` or `killers/the_nurse.yaml` also bans `unbreakable`, it stays banned against The Nurse (and the compiler reports [`ineffective_exception`](/reference/diagnostics/#ineffective_exception)).

---

## Recipe 3: Adopt One Perk or Map from a Newer Chapter

Suppose your tournament locks the pool to `chapter_34`, but you want to adopt a single perk (or map) released in a newer chapter—without opening the whole chapter.

1. Make sure `manifest.yaml` locks `catalog_version` to a catalog that contains the newer entity.
2. Keep `until_chapter` (or `until_date`) in `pool.yaml`, and list the specific entity under `include_*`.

**`manifest.yaml`**
```yaml
schema_version: 3
slug: autumn-cup
name: "Autumn Cup"
catalog_version: "2026.9.30"
```

**`pool.yaml`**
```yaml
until_chapter: chapter_34
selected_from_catalog: "2026.9.30"

# Adopt individual entries despite the chapter_34 cutoff:
include_perks:
  - wicked
include_maps:
  - greenville_square

# If you also use maps.whitelist, every include_maps entry MUST appear on the whitelist too:
maps:
  whitelist:
    - coal_tower_1
    - wrecker_s_yard
    - greenville_square
```

- `include_*` only brings the entity into the pool so balance rules can evaluate it; it does not override a ban in `general.yaml`, a group, or a killer file.
- If `pool.yaml` uses `maps.whitelist` and omits a map listed in `include_maps`, the compiler reports [`conflicting_rule`](/reference/diagnostics/#conflicting_rule).

---

## Recipe 4: Ban High-Rarity Add-ons with Specific Exceptions

Use `ban_rarities` to ban entire rarity tiers of survivor item add-ons (in `general.yaml`, groups, or killer files) or killer power add-ons (in groups or killer files—never `general.yaml`). Add `except` entries to spare specific add-ons globally or for specific matchups.

**`general.yaml` (survivor item add-ons)**
```yaml
survivor:
  item_addons:
    ban_rarities:
      - ultra_rare
      - rarity: very_rare
        except:
          - slug: gel_dressings
            group: s-tier               # Exempt only when facing an S-Tier killer
```

**`groups/s-tier.yaml` (killer power add-ons)**
```yaml
group: s-tier

killer:
  power_addons:
    ban_rarities:
      - very_rare
      - rarity: ultra_rare
        except:
          - slug: bloody_coil           # Exempt for every killer in this group that owns it
          - slug: iridescent_stone
            killer: the_trapper         # Exempt only for one killer
```

Valid rarity values are `common`, `uncommon`, `rare`, `very_rare`, `ultra_rare`, and `event`.

---

To allow only certain rarities instead, whitelist them. This saves you from listing every add-on by name:

```yaml
survivor:
  item_addons:
    whitelist:
      - rarity: common
      - rarity: uncommon
        item_type: med_kit
```

See [Whitelist by rarity](/schema/overview/#whitelist-by-rarity-add-ons-only) for what happens when a game update changes a rarity.

## Recipe 5: Restrict Maps at Pool Level and Carve Out Per-Killer Rules

Maps are configured in two places only: **`pool.yaml`** (which maps exist in the tournament at all) and **`killers/<slug>.yaml`** (which of those maps a specific killer can play on). General and group files do not restrict maps.

**`pool.yaml`** — tournament map pool:
```yaml
maps:
  whitelist:
    - coal_tower_1
    - wrecker_s_yard
    - dead_dawg_saloon
    - family_residence
```

**`killers/the_nurse.yaml`** — blacklist one map from the pool:
```yaml
killer: the_nurse
maps:
  blacklist:
    - family_residence                  # Nurse plays on Coal Tower, Wrecker's Yard, or Dead Dawg
```

**`killers/the_trapper.yaml`** — whitelist a subset of the pool:
```yaml
killer: the_trapper
maps:
  whitelist:
    - coal_tower_1
    - dead_dawg_saloon                  # Trapper plays only on these two
```

- A map outside `pool.yaml` stays `out_of_pool` even if a killer's `maps.whitelist` names it (triggers [`out_of_pool_reference`](/reference/diagnostics/#out_of_pool_reference)).
- To ban every map for a killer, write `maps: { whitelist: [] }` (triggers [`empty_whitelist`](/reference/diagnostics/#empty_whitelist)). Do **not** use `maps: []` for that—an empty legacy plain list allows every map in the pool.

---

## Recipe 6: Team Perk Repetition & Item Caps

Set tournament-wide team limits in `general.yaml`, then tighten specific caps in group or killer files.

**`general.yaml`**
```yaml
team_constraints:
  max_perk_repetition: 1                # At most 1 copy of any perk across the 4 survivors
  perk_repetition_overrides:
    borrowed_time: 2                    # Up to 2 survivors may run Borrowed Time
  item_type_caps:
    med_kit: 2
    toolbox: 1
    flashlight: 1
    key: 0                              # 0 bans the entire item type
```

**`groups/s-tier.yaml`**
```yaml
group: s-tier

team_constraints:
  item_type_caps:
    med_kit: 1                          # Tightens med_kit from 2 -> 1 against S-Tier killers
```

**Important subtlety:** Team limits **only tighten** across scopes.
- Within `general.yaml`, `borrowed_time: 2` is allowed to exceed `general.yaml`'s own `max_perk_repetition: 1`.
- However, if `groups/s-tier.yaml` also writes `max_perk_repetition: 1` *without* its own `borrowed_time: 2` override, the group scope resolves Borrowed Time to `1`, which is stricter than General's `2`—so S-Tier matches end up capped at 1 Borrowed Time.
- Writing a looser limit in a group or killer file (such as `med_kit: 3` when General sets `2`) has no effect and emits [`overruled_team_limit`](/reference/diagnostics/#overruled_team_limit).

---

## Recipe 7: Migrate a Legacy *Balanced by Daylight* JSON Preset

If you have an existing *Balanced by Daylight* JSON export, use the `rbd` CLI (see [Installing the CLI](/guides/workflows/#installing-the-cli)) to convert it into a clean multi-file v3 workspace:

```bash
rbd import-bbd ./legacy-preset.json --out ./my-ruleset
```

Then validate and inspect the generated files before editing or uploading:

```bash
rbd validate ./my-ruleset
rbd review ./my-ruleset
```

Once `rbd validate` passes with zero errors, you can:
- Zip and upload it on <a href="/workspace">Projects</a> (`rbd export ./my-ruleset --format zip`),
- Open it in the browser with the <a href="/editor">Web Editor</a>, or
- Commit it to a GitHub repository and connect [GitHub App Sync](/guides/workflows/#3-github-app-sync).
