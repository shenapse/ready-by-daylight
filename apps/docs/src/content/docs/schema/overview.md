---
title: Files, Slugs & Common Syntax
description: Schema v3 directory layout, minimal 2-file ruleset, entity slugs and perk names, LocalizedText limits, inline comments, restriction blocks, bundle limits, and rejected v1/v2 keys.
---

A Ready by Daylight ruleset (schema version 3) is a folder of UTF-8 YAML files and optional Markdown changelogs. Each file represents one semantic scope so diffs stay small and easy to review in Git or in the web editor.

## Directory layout

```text
my-balancing/
├── manifest.yaml                # Required: identity, locked catalog_version, visibility
├── pool.yaml                    # Optional: adopted content cutoffs, exclusions, inclusions
├── general.yaml                 # Required: tournament-wide restrictions & team limits
├── groups/
│   ├── assignment.yaml          # Optional: group definitions, exclusive sets, memberships
│   ├── s-tier.yaml              # Optional: extra restrictions for group 's-tier'
│   └── ...
├── killers/
│   ├── the_nurse.yaml           # Optional: maps, notes, power add-ons, killer/survivor rules
│   └── ...
└── changelog/
    ├── v1.0.0.md                # Optional: single-language Markdown changelog
    ├── v1.1.0.en.md             # ...or one file per locale
    └── v1.1.0.ja.md
```

### Minimal 2-file ruleset

Only `manifest.yaml` and `general.yaml` are required. Every other file is optional:

```yaml
# manifest.yaml
schema_version: 3
slug: weekend-cup
name: "Weekend Cup"
catalog_version: "2026.9.30"
```

```yaml
# general.yaml
team_constraints:
  max_perk_repetition: 1
survivor:
  perks:
    blacklist:
      - adrenaline
```

## Entity slugs and perk names

All entities are referenced by stable, lowercase slugs (never numeric IDs). File-level slugs (`manifest.slug`, group slugs, killer file slugs) must match:

```text
^[a-z0-9]+(?:[-_][a-z0-9]+)*$
```

- **Killers, chapters, items, add-ons, offerings, and maps** must be written by their canonical `snake_case` catalog slug (for example, `the_nurse`, `scourge_hook_pain_resonance`, `coal_tower_1`, `gel_dressings`). Typos produce fuzzy "did you mean" suggestions from the compiler.
- **Perks** accept any of these English forms wherever a perk is named (pool lists, blacklists, whitelists, exceptions, combination bans, and `perk_repetition_overrides`):

| Form | Example for `will_to_live` |
| --- | --- |
| Canonical slug | `will_to_live` |
| Current English name | `Will to Live` |
| Former English name | `Decisive Strike`, `decisive_strike` |
| Alias / abbreviation | `DS` |

Case, spaces, and punctuation are ignored (`better than new` and `Better-Than-New` both match). Non-English perk names are not accepted. Your authored YAML preserves what you wrote, while the compiled ruleset normalizes to canonical slugs.

:::caution[Quoting perks with `: ` in YAML]
A perk name containing a colon followed by a space—such as `Hex: Ruin`—works unquoted as a standalone list item (`- Hex: Ruin`), but **must be quoted** after `slug:` or as a `perk_repetition_overrides` key:

```yaml
blacklist:
  - slug: "Hex: Ruin"
    except:
      - group: c-tier
```
:::

## `LocalizedText` and text length limits

Any `LocalizedText` field (`name`, `description`, `notes`, changelog `title`, hotfix `globalNotesOverride`) accepts either:

- A plain string: `"No facecamping."`
- A non-empty map of locale codes to strings: `{ en: "No facecamping.", ja: "フェイスキャンプ禁止。" }`

Locale map rules:
- At most **20** locales per `LocalizedText` object.
- Each locale key must match `/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/` and be at most **35** characters (for example, `en`, `ja`, `pt-BR`, `zh-Hans`).

| Field | Max length (characters) |
| --- | --- |
| `name` (ruleset or group) | 100 |
| `changelog` `title` | 200 |
| Inline YAML comment (`reason`) | 300 |
| `description` (`manifest.yaml`) | 2,000 |
| Hotfix `reason` | 2,000 |
| `notes` (`general`, group, killer, hotfix) | 10,000 |

## Inline YAML comments as `reason`

Standard `# YAML comments` attached to a restriction entry, combination ban, or exception are extracted by the parser as that entry's `reason` (up to **300** characters) and preserved across MCP edits via CST-based YAML updates.

```yaml
perks:
  blacklist:
    - adrenaline                  # Decides endgames on its own
    - slug: unbreakable
      except:
        - killer: the_nurse       # Counterplay to early slugging
```

**Privacy:** Inline YAML comments are treated as private organizer notes by default. They are included in public output only when `visibility.allow_data_download` is `true` in `manifest.yaml`. Hotfix reasons are always public.

## Common restriction block syntax

`general.yaml`, group files, and killer files restrict equipment categories using a **restriction block**. Every block supports at most one list (`blacklist` or `whitelist`, never both):

### Blacklist block

```yaml
perks:
  blacklist:
    - adrenaline
    - slug: unbreakable
      except:
        - group: s-tier
        - killer: the_spirit
```

### Whitelist block

```yaml
items:
  whitelist:
    - camping_aid_kit
    - flashlight
  except:                         # Unlisted entries allowed only for named targets
    - slug: emergency_med_kit
      group: s-tier
```

### Whitelist by rarity (add-ons only)

In `survivor.item_addons`, `killer.power_addons`, and killer-file `power_addons`, a whitelist can name whole rarities next to slugs:

```yaml
item_addons:
  whitelist:
    - rarity: common              # Every common add-on
    - rarity: uncommon            # Every uncommon add-on for Med-Kits
      item_type: med_kit
    - gel_dressings               # And one by name
```

- `item_type` limits a rarity to the add-ons for one type of item (`med_kit`, `toolbox`, `flashlight`, `key`, `map`, or `firecracker`). It is not available for power add-ons.
- An add-on passes the whitelist when any entry covers it. Bans in other files and `ban_rarities` still apply.
- Rarities come from the current game data. `catalog_version` locks which add-ons exist, but **not** their rarity. If a game update changes an add-on's rarity, what this list allows changes too; the next publication review shows it and asks you to acknowledge anything newly allowed. List add-ons by slug if you need a fixed set.

### Add-on block with `ban_rarities`

`survivor.item_addons`, `killer.power_addons`, and killer-file `power_addons` also accept `ban_rarities`. Valid rarity values are `common`, `uncommon`, `rare`, `very_rare`, `ultra_rare`, and `event`.

```yaml
power_addons:
  ban_rarities:
    - very_rare
    - rarity: ultra_rare
      except:
        - slug: bloody_coil       # Exempt everywhere this ban applies
        - slug: iridescent_stone
          killer: the_trapper     # Exempt only for The Trapper
        - group: c-tier           # Exempt all ultra_rare add-ons for C-Tier
```

Each `ban_rarities` exception must name at least one of `slug`, `killer`, or `group` (and at most one of `killer` or `group`).

### Combination bans (`combo_perks_ban`, `team_combo_perks_ban`)

Each entry is a list of **at least two distinct perks**, or an object with `perks` and optional `except`:

```yaml
combo_perks_ban:
  - [for_the_people, buckle_up]
  - perks: [pop_goes_the_weasel, eruption]
    except:
      - group: c-tier
```

### Valid `item_type_caps` keys

In `team_constraints.item_type_caps`, valid item types are `med_kit`, `toolbox`, `flashlight`, `key`, `map`, and `firecracker` (integer values `0`–`4`, where `0` bans the item type).

## Bundle and file size limits

When uploading or unpacking a ZIP ruleset bundle, the following limits are enforced:

| Limit | Value | Error code |
| --- | --- | --- |
| Maximum files in bundle | 500 files | `too_many_files` |
| Maximum single file size | 512 KiB (524,288 bytes) | `file_too_large` |
| Maximum total uncompressed size | 8 MiB (8,388,608 bytes) | `bundle_too_large` |
| Encoding | Valid UTF-8 text | `invalid_encoding` |
| Required root file | `manifest.yaml` (one wrapper folder is stripped automatically) | `missing_manifest` |

Archiver metadata (`__MACOSX/`, `.DS_Store`, `Thumbs.db`) is ignored automatically. Absolute paths, `..` traversal, control characters, and duplicate paths are rejected (`unsafe_path`, `duplicate_path`).

## Rejected v1 and v2 keys

Schema v3 rejects legacy keys from earlier versions with actionable migration hints:

| Legacy key | Schema v3 replacement |
| --- | --- |
| `tier` | `group` (in `groups/<group>.yaml`) |
| `tiers` | `groups` and `exclusive` (in `groups/assignment.yaml`) |
| `show_tiers`, `show_tier_assignments` | `visibility.show_groups` (in `manifest.yaml`) |
| `mode` | Use `blacklist` or `whitelist` directly |
| `ban` | `blacklist` |
| `allow` | No `allow` list; use `except` on the ban or use `whitelist` |
| `replace_combo_bans` | Combination bans always accumulate; use `except` on the combo ban |

See the [Errors & Warnings Reference](/reference/diagnostics/) for all validation diagnostics.
