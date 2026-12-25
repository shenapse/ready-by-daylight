---
title: pool.yaml
description: Complete Schema v3 reference for pool.yaml, defining adopted content cutoffs, exclusions, pool exceptions, map pool lists, and catalog update behavior.
---

`pool.yaml` is **optional**. When omitted, every entity in the locked catalog (`manifest.yaml` → `catalog_version`) is in the pool. When present, `pool.yaml` selects which content the event has adopted. Any entity outside the pool has status `out_of_pool`, and no restriction or exception in `general.yaml`, group files, or killer files can allow it.

JSON Schema: <a href="/docs/schemas/pool.schema.json">pool.schema.json</a>

## Complete example

```yaml
# Catalog version these cutoffs were chosen against
selected_from_catalog: "2026.9.30"

# Inclusive release cutoffs
until_chapter: chorus_of_sin
until_date: "2026-10-01"

# Chapter-level and per-entity exclusions
exclude_chapters: []
disabled_killers:
  - the_skull_merchant
disabled_perks: []
disabled_items:
  - rainbow_map                  # Event item; not everyone owns it
  - winter_party_starter
disabled_addons:
  - refined_serum                # Event add-on
  - broken_bulb
disabled_offerings: []
disabled_maps: []

# Pool exceptions: adopt specific entries despite cutoffs or exclude_chapters
include_killers: []
include_perks:
  - wicked
include_items: []
include_addons: []
include_offerings: []
include_maps: []

# Optional alternative to disabled_maps (choose either whitelist or blacklist)
# maps:
#   whitelist:
#     - coal_tower_1
#     - dead_dawg_saloon
```

## Field reference

| Field | Type | Description |
| --- | --- | --- |
| `selected_from_catalog` | `string` | Catalog version the cutoffs were chosen against. Entities added to the catalog in later versions stay `out_of_pool` until explicitly adopted via `include_*` or by updating this field. |
| `until_chapter` | `string` (chapter slug) | Inclusive chapter release-order cutoff. Entities from later chapters are `out_of_pool`. |
| `until_date` | `string` (`YYYY-MM-DD`) | Inclusive ISO-8601 calendar date cutoff. Entities with a later release date are `out_of_pool`. |
| `exclude_chapters` | `string[]` | Chapter slugs whose entities are excluded from the pool. |
| `disabled_killers` | `string[]` | Killer slugs excluded from the pool (`out_of_pool`). |
| `disabled_perks` | `string[]` | Perk slugs or English perk names excluded from the pool. |
| `disabled_items` | `string[]` | Survivor item slugs excluded from the pool. |
| `disabled_addons` | `string[]` | Survivor item add-on or killer power add-on slugs excluded from the pool. |
| `disabled_offerings` | `string[]` | Survivor or killer offering slugs excluded from the pool. |
| `disabled_maps` | `string[]` | Map slugs excluded from the pool. Cannot be non-empty alongside `maps`. |
| `maps` | `{ whitelist?: string[], blacklist?: string[] }` | Pool-level map list (either `whitelist` or `blacklist`, never both). |
| `include_killers` | `string[]` | Pool exceptions adopting specific killers despite cutoffs or `exclude_chapters`. |
| `include_perks` | `string[]` | Pool exceptions adopting specific perks (slugs or English perk names). |
| `include_items` | `string[]` | Pool exceptions adopting specific items. |
| `include_addons` | `string[]` | Pool exceptions adopting specific item or power add-ons. |
| `include_offerings` | `string[]` | Pool exceptions adopting specific offerings. |
| `include_maps` | `string[]` | Pool exceptions adopting specific maps despite cutoffs or `exclude_chapters`. |

Unknown top-level keys are rejected (`schema_violation`).

## Precedence rules

1. **Cutoffs (`selected_from_catalog`, `until_chapter`, `until_date`) and `exclude_chapters`:**
   - When both `until_chapter` and `until_date` are set, an entity must pass **both** (the earlier cutoff decides).
   - Changing or clearing a cutoff leaves `include_*`, `disabled_*`, `exclude_chapters`, and `manifest.yaml`'s `catalog_version` untouched.
2. **Pool exceptions (`include_*`):**
   - Admits an entity into the pool even if a cutoff, `selected_from_catalog`, or `exclude_chapters` excluded it.
   - `include_*` only makes the entity eligible for balance evaluation—it does **not** bypass bans in `general.yaml`, group files, killer files, or hotfixes.
3. **Exclusions (`disabled_*`):**
   - `disabled_*` always wins. Listing the same entity in both `include_*` and `disabled_*` is a `conflicting_rule` error.

## `maps`

`maps` holds at most one list: `whitelist` or `blacklist`.

| `maps` value | Effect |
| --- | --- |
| `blacklist: [...]` | Listed maps are `out_of_pool` (same effect as `disabled_maps`). An empty `blacklist: []` restricts nothing. |
| `whitelist: [...]` | Every map **not** listed is `out_of_pool`. An empty `whitelist: []` leaves no maps in the pool and emits an `empty_whitelist` warning. |
| Omitted or `{}` | Only cutoffs, `exclude_chapters`, `disabled_maps`, and `include_maps` decide. |

- **A `maps.whitelist` only narrows the pool.** A map listed in `maps.whitelist` must still pass `until_chapter`, `until_date`, `selected_from_catalog`, and `exclude_chapters`. If a cutoff excludes it, the entry emits an `out_of_pool_reference` warning—add the map to `include_maps` as well to adopt it.
- Neither `maps.whitelist` nor `maps.blacklist` accepts `except`.
- An empty `disabled_maps: []` may remain alongside `maps`.

### Map conflict table

| Combination in `pool.yaml` | Diagnostic |
| --- | --- |
| Both `maps.whitelist` and `maps.blacklist` | `conflicting_rule` (error) |
| Non-empty `disabled_maps` and `maps.blacklist` | `duplicate_definition` (error) |
| Non-empty `disabled_maps` and `maps.whitelist` | `conflicting_rule` (error) |
| Same map in `include_maps` and `maps.blacklist` | `conflicting_rule` (error) |
| Map in `include_maps` missing from `maps.whitelist` | `conflicting_rule` (error) |
| Map in `maps.whitelist` excluded by a cutoff (and not in `include_maps`) | `out_of_pool_reference` (warning) |

## Catalog update workflow

When a new Dead by Daylight chapter releases and you bump `catalog_version` in [`manifest.yaml`](/schema/manifest/):

1. `selected_from_catalog` is automatically recorded (or kept at the previous catalog version) so newly introduced entities stay `out_of_pool` instead of silently entering your tournament.
2. Adopt individual new perks, killers, or maps using `include_*`, or advance `selected_from_catalog` (and `until_chapter` / `until_date` if used) when ready to adopt the full release.
3. Review the publication diff for changes to existing entities (such as add-on rarity changes), which can affect `ban_rarities` rules even when pool membership did not change.
