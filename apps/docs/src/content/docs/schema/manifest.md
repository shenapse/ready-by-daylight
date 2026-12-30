---
title: manifest.yaml
description: Complete Schema v3 reference for manifest.yaml, covering schema_version, slug, name, description, catalog_version, and visibility settings.
---

`manifest.yaml` is **required** at the root of every ruleset. It defines the ruleset's identity, locks the game data catalog version, and sets default public presentation policies.

JSON Schema: <a href="/docs/schemas/manifest.schema.json">manifest.schema.json</a>

## Complete example

```yaml
schema_version: 3
slug: dbdl-season-12
name:
  en: "DBDLeague Season 12"
  ja: "DBDLeague シーズン12"
catalog_version: "2026.9.30"
description:
  en: "Official competitive ruleset for Season 12 Division 1."
  ja: "シーズン12 ディビジョン1 公式競技ルールセット。"

visibility:
  show_general_rules: true
  show_groups: false
  show_killer_overrides: true
  show_notes_in_crafter: true
  allow_text_export: true
  allow_data_download: false
```

## Field reference

| Field | Type | Required | Description |
| --- | --- | :---: | --- |
| `schema_version` | `3` (literal) | Yes | Must be `3`. Earlier schema versions and v1/v2 keys are rejected. |
| `slug` | `string` | Yes | Lowercase URL-safe identifier matching `^[a-z0-9]+(?:[-_][a-z0-9]+)*$`. |
| `name` | `LocalizedText` | Yes | Display name of the ruleset (plain string or locale map, max 100 chars per locale). |
| `catalog_version` | `string` | Yes | The exact game catalog version this ruleset is locked to (for example, `"2026.9.30"`). |
| `description` | `LocalizedText` | No | Short public description of the ruleset (plain string or locale map, max 2,000 chars per locale). |
| `visibility` | `object` | No | Default public presentation policy. All sub-keys are optional booleans. |

Unknown top-level keys are rejected (`schema_violation`).

## `catalog_version`

Locking `catalog_version` guarantees that a future game patch or catalog sync cannot silently alter a published tournament ruleset:

- The compiler ignores every catalog entity introduced after `catalog_version`.
- Naming a version that does not exist in `@rbd/catalog` is an `unknown_catalog_version` error.
- When a newer catalog version is available, the compiler emits a `catalog_update_available` warning.
- When you upgrade `catalog_version`, record or preserve `selected_from_catalog` in [`pool.yaml`](/schema/pool/#catalog-update-workflow) so newly added game content stays `out_of_pool` until you explicitly adopt it.

## `visibility`

Controls how the published ruleset is presented to visitors and players. These defaults can also be toggled in the Production UI. For full details on redaction and public exports, see [Visibility Policy & Public Output](/guides/visibility/).

| Key | Type | Effect when `false` |
| --- | --- | --- |
| `show_general_rules` | `boolean` | Hides the standalone General Rules overview section; visitors still see effective per-killer rulings. |
| `show_groups` | `boolean` | Hides group definitions and assignments so players see flattened per-killer rules only. Group names and slugs are also blanked out (word-matched) in public notes and changelogs. |
| `show_killer_overrides` | `boolean` | Hides the per-killer override breakdown view. |
| `show_notes_in_crafter` | `boolean` | Displays organizer `notes` only on the rules page, not inside the Build Crafter. |
| `allow_text_export` | `boolean` | Allows viewing only: visitors cannot copy or download the displayed rules as Markdown or text. Default `true`. Cannot be `false` while `allow_data_download` is `true`. |
| `allow_data_download` | `boolean` | Prevents visitors from downloading raw YAML (including inline `# comments`) and compiled IR. When `false`, inline YAML comment reasons are also omitted from public output. |

:::caution[Word-matching when `show_groups: false`]
When `show_groups` is `false`, group names and slugs are redacted from public notes and changelogs as whole words. Avoid naming a hidden group with an everyday word (such as `"All"` or `"Ban"`) that you use in public notes.
:::
