---
title: "Visibility Policy & Public Output"
description: "How manifest.yaml visibility flags control what players see on the Rules Explorer, Build Crafter, and downloads—and how group redaction works."
---

Tournament organizers do not always want to publish their internal tier list or YAML comments alongside the playable ruleset. Ready by Daylight enforces your visibility settings **on the server** via a strict **Visibility Projection** (`projectPublicRuleset`) before any data reaches public visitors or preview links.

Configure the defaults in `manifest.yaml` (see [manifest.yaml](/schema/manifest/)):

```yaml
visibility:
  show_general_rules: true
  show_groups: false
  show_killer_overrides: true
  show_notes_in_crafter: true
  allow_data_download: false
```

---

## Visibility Flags Reference

| Flag | Default | When `true` | When `false` |
| --- | --- | --- | --- |
| `show_general_rules` | `true` | Publishes the `general` scope rules, general notes, and the `baseline` effective rules (for builds without a chosen killer). | Hides `general` and `baseline` from the public payload and strips organizer-layer provenance. |
| `show_groups` | `true` | Publishes group definitions (`groups`), group rules, group notes, killer `groupSlugs`, and group-targeted exceptions. | Strips **all** traces of groups: group definitions, killer group memberships, group-targeted exceptions, per-killer `overrides`, organizer-layer provenance, and group mentions in notes and changelogs. |
| `show_killer_overrides` | `true` | Publishes each killer's `overrides` (when `show_groups` is also `true`) and its authored `mapList` structure. | Hides per-killer `overrides` and `mapList`, and strips organizer-layer provenance. Players still see each killer's flattened effective rules and allowed maps. |
| `show_notes_in_crafter` | `true` | Shows organizer `notes` next to the build in the Build Crafter as well as on the Rules Explorer. | Shows organizer `notes` on the Rules Explorer only, keeping the Build Crafter compact. |
| `allow_data_download` | `false` | Allows visitors to download the raw YAML source files and compiled IR, and to start their own project from a copy of them, and includes inline YAML comment `reason` strings in public provenance (where provenance is visible). | Disables raw YAML/IR downloads and strips inline YAML comment `reason` strings from public provenance. |

> **Important:** Every player always receives each killer's **flattened effective rules** (`allowed`, `banned`, `outOfPool`, allowed maps, effective combo bans, and effective team limits) because players and the Build Crafter need them to verify legal builds.

---

## How Server-Side Projection Protects Hidden Layers

When you hide **any** rule layer (`show_general_rules: false`, `show_groups: false`, or `show_killer_overrides: false`), the server does more than omit top-level keys—it also removes indirect leaks:

1. **Organizer provenance is stripped:** A gap in provenance would reveal which hidden layer banned an entry. Whenever any layer is hidden, public provenance is kept **only** for `pool` and `hotfix` rulings (which apply uniformly to every killer) and omitted for `general`, `group`, and `killer` rulings.
2. **Combination bans are canonically sorted:** When all layers are visible, combo bans keep their scope provenance. When any layer is hidden, combo bans are flattened and sorted alphabetically so authoring order cannot leak which group added a combo.
3. **Group exceptions are filtered out:** When `show_groups: false` (even if `show_general_rules: true`), any `except` entry naming a `group:` is removed from `general` so hidden group slugs never appear there.
4. **Exclusive group sets are never public:** `exclusiveGroups` is author-only and is omitted from every public projection, regardless of visibility flags.

---

## Crucial Gotchas

### 1. Group Name & Slug Redaction (`show_groups: false`)

When `show_groups: false`, the server scans **all public organizer text**—general notes, killer notes, changelog titles and bodies, and hotfix reasons/notes—and replaces every hidden group's **slug** and **localized names (in every locale)** with `[hidden]`.

- Matching is word-boundary aware and treats spaces, hyphens, and underscores as equivalent (`S Tier`, `S-Tier`, and `s_tier` all match).
- Labels of 3 or more characters match **case-insensitively**; 1–2 character labels match case-sensitively.

> **Warning:** Do **not** name a hidden group with an everyday English or Japanese word (such as `"Fast"`, `"Range"`, `"Basic"`, or `"通常"`). If `show_groups` is `false`, that word will be blanked out to `[hidden]` wherever it appears in your public notes and changelogs! Use distinctive labels like `"Tier S"` or `"Group-HM"` if you plan to hide groups.

### 2. YAML Inline Comments (`reason`) vs. `notes` vs. Hotfix Reasons

Three different kinds of text exist in a ruleset, and they follow different visibility rules:

| Text type | Where it is written | Publicly visible when… |
| --- | --- | --- |
| **Inline YAML comments (`reason`)** | `# comment` next to a rule, exception, or pool entry | **Only when `allow_data_download: true`** (and only on visible provenance layers). Treated as private author source data otherwise. |
| **Organizer `notes`** | `notes:` field in `general.yaml`, `groups/<slug>.yaml`, or `killers/<slug>.yaml` | **Always public** wherever that scope is visible (`show_general_rules` for general notes, `show_groups` for group notes, always for killer notes). Controlled in the Build Crafter by `show_notes_in_crafter`. |
| **Hotfix `reason` & `globalNotesOverride`** | Production Hotfix modal | **Always public** while the hotfix is active (subject to group redaction if `show_groups: false`). |

---

## Mapping to Player-Facing Surfaces

| Surface | What players see | Visibility flags that affect it |
| --- | --- | --- |
| **Rules Explorer** | Per-killer effective rules, maps, combo bans, team limits, changelog, and optional General / Group tabs | `show_general_rules`, `show_groups`, `show_killer_overrides`, `allow_data_download` (for comment reasons & download button) |
| **Build Crafter** | Live legality validation against a selected killer (or baseline when `show_general_rules: true`), violation explanations, and optional notes | `show_general_rules`, `show_notes_in_crafter`, `allow_data_download` (for comment reasons in violation details) |
| **PNG Build Sheets** | Rendered loadout card with legal perks, items, add-ons, offerings, and ruleset version tag | Reflects the same effective rules and visibility projection as the Build Crafter |
| **Rulebook exports** (Discord Markdown and plain text, from the website, `rbd export`, the local Studio or MCP) | The same rules as the Rules Explorer. Organizers can ask for everything with `rbd export --author` or `audience: author`; JSON and ZIP exports for organizers always contain everything | `show_general_rules`, `show_groups`, `show_killer_overrides` |
| **Preview Links (`/preview/<token>`)** | Exact Player View of the project's latest valid snapshot (`good`) | Uses the same `visibility` policy, **except** raw file downloads are always disabled on preview links |

To verify exactly what players will see before publishing, switch to **Player preview** in your project's Preview page (see [Editing Workflows & Publishing](/guides/workflows/#previewing--preview-links)).
