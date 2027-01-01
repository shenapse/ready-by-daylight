# Ready by Daylight — Multi-File YAML Balancing Schema (`v3`)

This document defines the human-readable, Git-manageable multi-file YAML schema used by organizers, the local sandbox, the `rbd` CLI, the MCP servers (Remote MCP and local stdio), and the Production compiler. [Balancing rules for tournament organizers](balancing-rules.md) explains the rules in plain terms; this document is the file reference.

---

## 1. Design Principles

1. **One File = One Semantic Scope:** The locked catalog version, the pool, general rules, group assignments, individual group rules, per-killer rules, and changelog entries live in separate, small, diff-friendly files.
2. **Human-Readable Canonical Slugs:** Entities are referenced by stable snake_case slugs (`dead_hard`, `sprint_burst`, `scourge_hook_pain_resonance`, `the_nurse`, `med_kit`, `gel_dressings`), never opaque numeric IDs. Perks may also be written by name (below). The compiler provides fuzzy "did you mean" diagnostics for typos.
3. **Comment-Preserving Edits:** Organizers document *why* a rule or an exception exists with standard `# YAML comments`. Programmatic mutations via MCP use the YAML CST (`yaml.parseDocument`), so comments remain intact.
4. **Every Applicable Restriction Must Pass:**
   ```text
   locked catalog -> pool.yaml -> general.yaml -> every groups/<group>.yaml of the killer -> killers/<killer>.yaml -> (optional production hotfix)
   ```
   An entity is usable in a matchup only if it is in the locked catalog and in the pool, and **every** applicable scope allows it. One active ban is enough to prohibit it. A later scope never lifts an earlier ban: a ban is lifted only by an **exception recorded on that ban**.
5. **Optional Localization for Free Text:** Any note or text field (`LocalizedText`) accepts either a plain string (`"No facecamping."`) or a locale map (`{ en: "No facecamping.", ja: "フェイスキャンプ禁止。" }`).

### Writing perk names

Wherever a file names a perk (pool lists, blacklists, whitelists, exceptions, combination bans and `perk_repetition_overrides`), any of these English forms works:

| Form | Example for `will_to_live` |
| --- | --- |
| Slug | `will_to_live` |
| Name | `Will to Live` |
| Former name | `Decisive Strike`, `decisive_strike` |
| Alias or abbreviation from [dbd-assets](https://github.com/shenapse/dbd-assets) | `DS` |

Case, spaces and punctuation do not matter (`better than new`, `Better-Than-New`). Other languages are not accepted. Your files keep what you wrote; the compiled ruleset uses slugs. MCP edits accept the same forms, match an entry however it is written, and write new entries as slugs.

A name that contains `: `, such as `Hex: Ruin`, can stand alone in a list without quotes. After `slug:` or as a `perk_repetition_overrides` key it needs them: `slug: "Hex: Ruin"`.

`pnpm catalog:sync` records the names in `packages/catalog/data/perk-names.json` and only adds to it, so a file keeps its meaning after a perk is renamed. The sync stops if one name would mean two perks. Other entities (killers, items, add-ons, offerings, maps) are written by slug.

---

## 2. Directory Layout

```text
my-balancing/
├── manifest.yaml                # Required: identity, locked catalog version, visibility defaults
├── pool.yaml                    # Optional: content the event has adopted
├── general.yaml                 # Required: team limits and restrictions for every match
├── groups/
│   ├── assignment.yaml          # Optional: group labels, exclusive sets, group -> killers
│   ├── s-tier.yaml              # Optional: extra restrictions for killers in 's-tier'
│   └── ...
├── killers/
│   ├── the_nurse.yaml           # Optional: maps, notes, power add-ons, extra restrictions
│   └── ...
└── changelog/
    ├── v1.0.0.md                # Optional: Markdown update history entries
    ├── v1.1.0.en.md             # ...or one file per language
    └── v1.1.0.ja.md
```

Only `manifest.yaml` and `general.yaml` are strictly required; every other file is optional so a small tournament can start with 2 files while a major league can split every group and killer cleanly.

---

## 3. File Specifications

### 3.1 `manifest.yaml`

```yaml
schema_version: 3
slug: dbdl-season-12
name:
  en: "DBDLeague Season 12"
  ja: "DBDLeague シーズン12"
catalog_version: "2026.9.30"     # Required: the game data this ruleset is locked to
description:
  en: "Official competitive ruleset for Season 12 Division 1."

# Default public presentation policy (can also be toggled in Production UI)
visibility:
  show_general_rules: true
  show_groups: false             # If false, players only see flattened per-killer effective rules
  show_killer_overrides: true
  show_notes_in_crafter: true    # If false, notes appear only on the rules page, not in the Build Crafter
  allow_text_export: true        # Whether visitors can copy the displayed rules as Markdown or text (default true)
  allow_data_download: false     # Needs allow_text_export. Whether visitors can download the raw YAML (with its comments) and IR
```

- `schema_version` must be `3`. Keys of older formats (v2: `tiers/`, `tier`, `tiers`, `show_tiers`, `show_tier_assignments`; v1: `mode`, `ban`, `allow`, `replace_combo_bans`) are rejected with a hint to the current key.
- With `show_groups: false`, group names and slugs are also blanked out in public notes and changelogs. The names are matched as words, so a group named with an everyday term hides that term there too.
- `catalog_version` locks the ruleset to one version of the game catalog: the compiler ignores catalog entries added after it, so a later catalog release cannot change an existing ruleset. An unknown version is an `unknown_catalog_version` error; a newer available version is reported as `catalog_update_available` (a warning).

---

### 3.2 `pool.yaml` (Adopted Content)

Selects which content of the locked catalog the event has adopted. Any killer, perk, item, add-on, offering, or map outside the pool has status `out_of_pool`, and no balance rule or exception can allow it.

```yaml
# Keep only content released on or before a chapter or an ISO date:
until_chapter: chapter_34        # Optional: inclusive chapter cutoff (by chapter release order)
until_date: "2026-10-01"         # Optional: inclusive ISO-8601 release date cutoff (YYYY-MM-DD)

# The catalog version the cutoffs were chosen against. Content the catalog added later stays out
# of the pool until it is included below. Written automatically when catalog_version is raised.
selected_from_catalog: "2026.9.30"

# Exclusions (e.g. a bugged mid-chapter killswitch):
exclude_chapters: []
disabled_killers:
  - the_skull_merchant
disabled_perks: []
disabled_items: []
disabled_addons: []
disabled_offerings: []
disabled_maps: []

# Pool exceptions: content adopted despite the cutoffs above, one entry at a time.
include_killers: []
include_perks:
  - wicked
include_items: []
include_addons: []
include_offerings: []
include_maps: []

# Optional, instead of disabled_maps: one list of maps, either kind.
maps:
  whitelist:                     # The only maps in the pool
    - coal_tower_1
    - dead_dawg_saloon
  # blacklist: [family_residence]  # Or: the maps out of the pool, like disabled_maps
```

- When both `until_chapter` and `until_date` are set, content must pass both, so the earlier cutoff decides. Changing or clearing a cutoff leaves `include_*`, `disabled_*`, `exclude_chapters` and the catalog lock as they are.
- `include_*` admits an entity for evaluation under the event's rules; it does not allow it in any matchup by itself.
- `disabled_*` wins over everything. Listing a slug in both `include_*` and `disabled_*` is a `conflicting_rule` error.

**`maps`** holds one list, a `whitelist` or a `blacklist`:

| `maps` | Effect |
| --- | --- |
| `blacklist: [...]` | The listed maps are `out_of_pool`, exactly as with `disabled_maps`. Empty restricts nothing. |
| `whitelist: [...]` | Every map that is not listed is `out_of_pool`. Empty leaves no map in the pool and gives an `empty_whitelist` warning. |
| absent, or without a list | Only the cutoffs, `disabled_maps` and `include_maps` decide. |

- **A whitelist only narrows the pool.** A listed map must still pass the cutoffs. If one keeps it out, the entry gets an `out_of_pool_reference` warning; add the map to `include_maps` as well to adopt it.
- `disabled_maps` keeps working. Files that use it need no change.
- These combinations are errors:

| Combination | Error |
| --- | --- |
| Both `maps.whitelist` and `maps.blacklist` | `conflicting_rule` |
| `disabled_maps` with entries, and `maps.blacklist` | `duplicate_definition` |
| `disabled_maps` with entries, and `maps.whitelist` | `conflicting_rule` |
| A map in `include_maps` and in `maps.blacklist` | `conflicting_rule` |
| A map in `include_maps` that is missing from `maps.whitelist` | `conflicting_rule` |

An empty `disabled_maps: []` may stay next to `maps`.

---

### 3.3 Restriction blocks

`general.yaml`, group files and killer files restrict a category with a **block**. A block holds at most one list, plus optional rarity bans:

```yaml
perks:
  blacklist:                     # Listed entries are banned here; everything else passes this check
    - adrenaline                 # Decides endgames on its own
    - slug: unbreakable          # An entry with exceptions
      except:
        - group: s-tier           # Counterplay to slugging by highly mobile killers
        - killer: the_spirit
```

```yaml
items:
  whitelist:                     # Listed entries pass this check; everything else is banned here
    - camping_aid_kit
    - flashlight
  except:                        # Unlisted entries this whitelist permits for some matchups
    - slug: emergency_med_kit
      group: s-tier
```

```yaml
power_addons:
  ban_rarities:                  # Bans every entry of these rarities
    - very_rare
    - rarity: ultra_rare
      except:
        - slug: bloody_coil      # This add-on is exempt in every matchup the ban covers
        - slug: iridescent_stone
          killer: the_trapper    # ...or only against one killer
```

```yaml
item_addons:
  whitelist:
    - rarity: common              # Every common add-on
    - rarity: uncommon            # Every uncommon add-on for Med-Kits
      item_type: med_kit
    - gel_dressings               # And one by name
```

In add-on blocks only, a whitelist may name rarities next to slugs. `item_type` narrows a rarity to the add-ons for one type of item, in `item_addons` only. An add-on passes when any entry covers it. A rarity takes no `except` entries: bans of other scopes and `ban_rarities` still apply, and allowing a rarity that the same block bans without exceptions is a `conflicting_rule` error.

Like `ban_rarities`, such an entry follows the rarities of the current game data. `catalog_version` locks which add-ons exist, not their rarity. When a game update moves an add-on into or out of an allowed rarity, the next publication review lists it, and newly allowed ones need an acknowledgement.

| Rule | Listed content | Unlisted content |
| --- | --- | --- |
| `blacklist` | Banned here | Passes this check |
| `whitelist` | Passes this check | Banned here |
| No list | — | Passes this check |

- A block with both `blacklist` and `whitelist` is a `conflicting_rule` error. An empty `whitelist` bans the whole category (warning `empty_whitelist`).
- `except` outside a whitelist block is an `invalid_exception` error.
- **Exception targets** depend on the file: a restriction in `general.yaml` may name a `killer` or a `group`; a restriction in a group file may name a `killer` or **another** `group`, which spares the killers both groups share (its own group is an `invalid_exception` error, and an exception that no member of the group can use is reported as `unused_exception`); restrictions in killer files take no exceptions (edit the killer's own rule instead). A rarity exception names the exempt `slug`, optionally with a target.
- A `group` exception covers every member of the group, whatever other groups the killer is in.
- When lists of several files together ban every entry of a category for a killer, although none does alone, a `category_fully_banned` warning names them.
- A whitelist entry that other rules ban for every killer the list applies to, an exception that leaves another ban in force, and an exception that matches no killer are reported as warnings (`whitelist_entry_banned`, `ineffective_exception`, `unused_exception`). A warning never grants permission.
- A list that names an entry twice is reported as a `duplicate_entry` warning. Normal situations are only noted (severity `info`): a whitelist that other rules narrow for some killers (`whitelist_narrowed`), a list that allows add-ons of which no item is allowed (`addon_item_banned`), a ban that a broader file already makes (`redundant_ban`) and a perk under a former name (`former_name`).

**Equipment requirements (`require`)** may be included in any restriction block alongside `blacklist`, `whitelist` and `ban_rarities`, and accumulate across applicable scopes:

```yaml
perks:
  require:
    - borrowed_time                      # At least 1 Survivor (or the Killer) must equip it
    - slug: kindred
      count: 2                           # At least 2 Survivors must equip Kindred
      except:
        - killer: the_nurse
    - any_of: [sprint_burst, lithe]      # Candidate list: at least 2 Survivors must equip one of these
      count: 2
```

- Requiring an entry banned by the same block is a `conflicting_rule` error; if cross-scope bans or slot/team limits make a requirement impossible to satisfy for a matchup, an `unsatisfiable_requirement` warning is emitted.

**Combination bans** accumulate across every applicable scope. Each entry is a list of perks, or a map with exceptions:

```yaml
combo_perks_ban:
  - [for_the_people, buckle_up]          # Instant pick-up with Endurance
  - perks: [pop_goes_the_weasel, eruption]
    except:
      - group: c-tier
```

---

### 3.4 `general.yaml` (Restrictions for Every Match & Team Limits)

```yaml
notes:
  en: "No duplicate perks across survivors unless explicitly noted."

team_constraints:
  max_survivors: 4               # Max Survivors on the team (1..4; 4 = standard)
  max_perks_per_survivor: 4      # Max perks per individual Survivor (0..4; 0 = perkless)
  max_total_perks: 16            # Max total perks across the Survivor team (0..16)
  max_perk_repetition: 1         # Copies of one perk across the Survivors (4 = unrestricted)
  perk_repetition_overrides:
    borrowed_time: 2
    kindred:                     # Targeted exceptions to this scope's repetition limit
      limit: 1
      except:
        - killer: the_wraith
          limit: 3               # Omitting limit inside except defaults to 4 (unrestricted)
  item_type_caps:                # Items of one type across the team; 0 bans the type
    med_kit: 2
    toolbox: 1
    key: 0

survivor:
  perks:
    blacklist:
      - adrenaline
      - slug: deliverance
        except:
          - killer: the_nurse    # Compensates for early double downs
  combo_perks_ban:               # Illegal together on the same survivor
    - [will_to_live, dead_hard]
  team_combo_perks_ban:          # Illegal together anywhere in the team
    - [prove_thyself, hyperfocus]
  items:
    whitelist: [camping_aid_kit, first_aid_kit, worn_out_tools, flashlight]
  item_addons:
    ban_rarities: [very_rare, ultra_rare]
    blacklist: [styptic_agent, gel_dressings]
  offerings:
    whitelist: [annotated_blueprint, bloodied_blueprint]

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
    whitelist: [sacrificial_ward]
```

`killer.power_addons` is not allowed here. Power add-ons belong to individual killers, so only group files (§3.6) and killer files (§3.7) can restrict them; in `general.yaml` the key is a `misplaced_key` error.

---

### 3.5 `groups/assignment.yaml` (Killer Groups)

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

# Optional: a killer can be in at most one group of each set.
exclusive:
  - [s-tier, c-tier]

# A killer may be listed in several groups. Killers without a group skip the group check.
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

- A killer follows the rules of **every** group it is in. The order of `groups` is only for display: no group overrides or includes another.
- `exclusive` holds sets of two or more declared groups. A killer in two groups of one set is an `exclusive_group_conflict` error. This catches a killer added to its new tier but not removed from the old one.
- Listing a killer twice in one group is a `duplicate_group_assignment` error. A killer can be in at most 20 groups (`too_many_groups`).

A group exception (`group: s-tier`) follows the group's membership: adding a killer to a group or removing it changes which exceptions apply to it, so joining a group can also allow something. The publication review lists the groups each killer joined and left, with the number of entries its changes newly allow or prohibit.

---

### 3.6 `groups/<group-slug>.yaml` (Per-Group Restrictions)

Adds restrictions for every killer in `<group-slug>`. It cannot lift a ban of `general.yaml` or of another group; record that as an exception on the restriction itself.

```yaml
group: s-tier
notes:
  en: "Strictest killer slowdown restrictions."

team_constraints:                # Can only tighten: the strictest value of every applicable scope holds
  item_type_caps:
    med_kit: 1

killer:
  perks:
    blacklist:
      - grim_embrace
      - slug: pop_goes_the_weasel
        except:
          - killer: the_blight   # One killer of this group...
          - group: high-mobility # ...or every killer it shares with another group
  power_addons:
    ban_rarities: [very_rare, ultra_rare]
```

---

### 3.7 `killers/<killer-slug>.yaml` (Per-Killer Restrictions & Settings)

Adds restrictions for one killer's matches, plus killer-specific maps, power add-ons, notes, and match flags. Its restrictions take no exceptions: to allow something again, change the killer's own rule.

```yaml
killer: the_nurse
disabled: false
anti_facecamp_permitted: false

notes:
  en: "Common add-ons only."

maps:                            # One list: the only maps allowed, or the maps banned
  whitelist:
    - coal_tower_1
    - wrecker_s_yard

power_addons:                    # Scoped to the_nurse's add-ons in @rbd/catalog
  whitelist: [plaid_flannel, wooden_horse, white_nit_comb, metal_spoon]

team_constraints:
  item_type_caps:
    flashlight: 1

killer_perks:                    # Same as killer.perks
  whitelist: [agitation, barbecue_and_chili, brutal_strength, enduring]

survivor:                        # Restrictions for survivors facing this killer
  perks:
    blacklist: [bond]
  combo_perks_ban: []
```

**`maps`** takes any of these forms:

| Form | Effect |
| --- | --- |
| `maps: { whitelist: [...] }` | Only the listed maps are allowed. Empty bans every map and gives an `empty_whitelist` warning. |
| `maps: { blacklist: [...] }` | The listed maps are banned. Empty restricts nothing. |
| `maps: [...]` | The older short form of a whitelist, still supported. **An empty `maps: []` allows every map**, unlike an empty `whitelist`. |
| absent | Every map in the pool is allowed. |

- A block with both lists is a `conflicting_rule` error. There is no `except`, as in the rest of the file.
- A map outside the pool stays `out_of_pool`, whichever list names it. Naming one gives an `out_of_pool_reference` warning.
- A temporary ruling (hotfix) on a map replaces the result of either list.

---

### 3.8 `changelog/<version>[.<locale>].md` (Update History)

Markdown files with YAML frontmatter so organizers maintain clean, Git-versioned patch notes. A single `changelog/<version>.md` is enough for a one-language changelog. To publish several languages, write one file per language:

```text
changelog/
├── v1.2.0.en.md
└── v1.2.0.ja.md
```

```markdown
---
version: "v1.2.0"
date: "2026-12-19"
title: "ミッドシーズン：ナースおよびSティア調整"
---

- **ヒルビリー**をAティアへ移動。
- Sティアキラー対面時、サバイバーの**不滅**を解禁。
```

- `<locale>` is one of the catalog locales: `en`, `ja`, `ko`, `fr`, `de`, `es`, `pt-BR`, `ru`, `pl`, `zh-Hans`, `zh-Hant`, `it`, `tr`, `th`. Anything else after a dot is part of the version.
- Every frontmatter key is optional. `version` defaults to the file name without the locale.
- Files with the same version become one entry whose body is a locale map. A file without a suffix then counts as `en`, the fallback language. Two files for the same version and language (such as `v1.2.0.md` and `v1.2.0.en.md`) are a `duplicate_definition` error.
- `date` is needed in only one of the files. A plain `title` applies to its file's language; a `title` map may cover several. Languages with an empty body are left out.

---

## 4. Rule Resolution

For every killer $K$ (with groups $G_1 … G_n$, if any) and every category:

1. **Locked catalog.** Only entities of the catalog version named by `catalog_version` exist. A reference to anything else is an error.
2. **Pool.** Entities outside the pool are `out_of_pool`. No restriction, exception or whitelist entry can change that; referencing one is an `out_of_pool_reference` warning.
3. **Restrictions.** The entity must pass every applicable check, in any order:
   - each list (`blacklist` or `whitelist`) and each `ban_rarities` entry in `general.yaml`, in `groups/<G>.yaml` for every group $G$ of the killer, and in `killers/<K>.yaml`;
   - an `item_type_caps` limit of `0` in any of these files, which bans every item of the type;
   - for item add-ons, that the matchup allows at least one item of their `itemType`. No exception on the add-on lifts this check.

   A check is skipped when an exception recorded on it covers the matchup (`killer: K`, or `group: G` for any group of the killer). A scope without a rule for the category adds no check, and a missing rule never clears an earlier ban.
4. **Combination bans** accumulate from every applicable scope, minus those whose exceptions cover the matchup.
5. **Team constraints** can only tighten. Each scope first resolves its own per-perk caps: its `perk_repetition_overrides` entry for the perk, otherwise its own `max_perk_repetition`. Across General, every Group and Killer, the **strictest** value of every key then holds: `max_perk_repetition`, each per-perk cap and each `item_type_caps` entry. A scope that leaves a key out adds no limit for it. So an override can loosen its own scope's maximum (General `max_perk_repetition: 1` with `borrowed_time: 2`), but never a stricter limit set by another scope: a group with `max_perk_repetition: 1` and no override caps Borrowed Time at 1 for its killers. A value looser than a broader scope's (General for groups; General and groups for a killer) has no effect and is reported as `overruled_team_limit`. Groups are not compared with each other.
6. **Survivor equipment** is judged by the killer the survivors face; **killer equipment** by the killer being played. Builds without a chosen opponent use the General rules only.
7. **Temporary rulings** of a [hotfix](projects.md#temporary-rulings-hotfix) are not part of the files. They come last and replace the status of the entities they name, `out_of_pool` included; steps 4 and 5 and the requirements still hold for those entities.

### Provenance

Every effective decision (`allowed`, `banned`, `out_of_pool`) records its provenance: the deciding layer, file and reason, and `checks`, the list of **every** applicable restriction with its outcome (`banned`, `exempt` with the exception that lifted it, or `listed` on a whitelist). The studio's Rules by killer and Where rules come from, `rbd explain` and the MCP `explain_killer_rules` tool show this list, so a disputed ruling can be settled by reading every remaining ban.

Inline YAML comments become the `reason` of a restriction, an exception or a team limit. They are public only when `allow_data_download` is enabled; hotfix reasons are always public.

## 5. Publication Review

Before a version goes live, the server compares it with the live version **including its hotfix** (`reviewPublication` in `@rbd/core`) and lists, newly allowed content first:

- content that becomes allowed, per matchup, with the exceptions, pool inclusions or temporary rulings (or withdrawn temporary bans) that allow it;
- **restrictions relaxed**, listed apart from individual unlocks: combination bans no longer in force for some matchups (individual survivor, survivor team and killer combinations are kept apart; a combination still banned by an identical entry in another scope is not listed), and team limits that become looser (`max_perk_repetition`, per-perk caps, item and tag caps). A lifted combination ban relaxes only that restriction: each perk still follows its own rules;
- what the files newly allow while a temporary ruling decides, so that it stays allowed once the ruling is withdrawn. It is apart from the content that becomes allowed now;
- content that becomes prohibited, combination bans newly in force, exceptions added and removed, pool inclusions, group changes and catalog changes;
- warnings that call for review.

A first publication lists only what exceptions and pool inclusions allow, combination bans that exceptions lift, and per-perk caps set above the maximum. Whenever something becomes newly allowed or a restriction is relaxed, publishing requires **one acknowledgement of all these lists**: every publishing path (web upload, hotfix, temporary events) refuses with `409 review_acknowledgement_required`, and GitHub sync holds the change as *awaiting approval*, and the review until the request carries `acknowledgeNewlyAllowed` set to the review's token. The token identifies the reviewed lists, so any change to them requires a new acknowledgement. `rbd review <liveDir> <dir>` prints the same review locally.
