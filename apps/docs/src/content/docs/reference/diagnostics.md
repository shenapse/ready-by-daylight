---
title: "Errors & Warnings Reference"
description: "Complete reference of every compiler and validator diagnostic code in Ready by Daylight, with causes and fixes."
---

The Ready by Daylight compiler validates every file in a ruleset workspace and produces structured diagnostics with a `code`, `severity`, `file`, `line`, `column`, and—where applicable—suggested fixes (`suggestions`) and affected killers or entities (`affected`).

- **Errors** block compilation and publishing. You can still save a draft with errors in a project (previews keep using the last valid version), but publishing is refused until all errors are resolved.
- **Warnings** never block compilation and **never grant permission**. They flag rules that have no effect, conflict with another scope, or deserve a closer look before publishing.
- **Information** (`severity: info`) describes normal situations worth knowing, such as a whitelist that a narrower file tightens. Nothing needs fixing. The project pages list these entries as notices.

Two codes depend on context: [`unknown_file`](#unknown_file) is an error or a warning, and [`diagnostics_truncated`](#diagnostics_truncated) has the severity of the entries it left out.

## Quick Reference

### Errors

| Code | Scope | Summary |
| --- | --- | --- |
| [`invalid_path`](#invalid_path) | Workspace | Unsafe or invalid relative file path |
| [`missing_file`](#missing_file) | Workspace | Required file (`manifest.yaml` or `general.yaml`) is missing |
| [`yaml_syntax_error`](#yaml_syntax_error) | Any YAML | Invalid YAML syntax or unsafe alias expansion |
| [`schema_violation`](#schema_violation) | Any YAML | Missing required field, wrong type, or invalid value/format |
| [`unknown_key`](#unknown_key) | Any YAML | Unrecognized key (including obsolete v1/v2 keys) |
| [`misplaced_key`](#misplaced_key) | `general.yaml` | `power_addons` placed in `general.yaml` instead of a group or killer file |
| [`duplicate_definition`](#duplicate_definition) | Pool / Killer / Changelog | Same rule or changelog entry defined in two conflicting ways |
| [`file_name_mismatch`](#file_name_mismatch) | Manifest / Group / Killer | Declared slug does not match the filename or target ruleset slug |
| [`unknown_catalog_version`](#unknown_catalog_version) | `manifest.yaml` / `pool.yaml` | Unknown catalog version or `selected_from_catalog` newer than `catalog_version` |
| [`unknown_slug`](#unknown_slug) | Any rule / pool / assignment | Entity or chapter slug does not exist in the locked catalog |
| [`unknown_item_type`](#unknown_item_type) | `team_constraints` | Unrecognized item type key in `item_type_caps` |
| [`wrong_role`](#wrong_role) | Any rule | Entity belongs to the opposite role (e.g. killer perk under `survivor`) |
| [`wrong_killer_addon`](#wrong_killer_addon) | `killers/<slug>.yaml` | Power add-on does not belong to that killer |
| [`conflicting_rule`](#conflicting_rule) | Pool / Rule block / Maps | Contradictory rules in the same file or block |
| [`invalid_exception`](#invalid_exception) | Rule block / Combo | Exception placed where exceptions are not allowed |
| [`duplicate_group`](#duplicate_group) | `groups/assignment.yaml` | Same group slug declared more than once |
| [`duplicate_group_assignment`](#duplicate_group_assignment) | `groups/assignment.yaml` | Same killer listed twice in one group |
| [`undeclared_group`](#undeclared_group) | Groups / Exceptions | Referenced group is not declared in `groups/assignment.yaml` |
| [`exclusive_group_conflict`](#exclusive_group_conflict) | `groups/assignment.yaml` | Killer assigned to two groups in the same `exclusive` set |
| [`too_many_groups`](#too_many_groups) | `groups/assignment.yaml` | Killer assigned to more than 20 groups |
| [`unknown_file`](#unknown_file) *(error or warning)* | Workspace | Legacy `tiers/*.yaml` file (error) or unrecognized YAML file (warning) |
| [`diagnostics_truncated`](#diagnostics_truncated) *(any severity)* | File / Workspace | Diagnostic limit reached; remaining checks or messages omitted |

### Warnings

| Code | Scope | Summary |
| --- | --- | --- |
| [`catalog_update_available`](#catalog_update_available) | `manifest.yaml` | A newer game catalog version is available |
| [`out_of_pool_reference`](#out_of_pool_reference) | Pool / Any rule | Referenced entity is outside the pool and stays `out_of_pool` |
| [`empty_whitelist`](#empty_whitelist) | Pool / Rule block / Maps | Empty `whitelist: []` bans every entry in the category |
| [`whitelist_entry_banned`](#whitelist_entry_banned) | Group / Killer / General | Whitelisted entry is banned by other rules for every killer the list applies to |
| [`duplicate_entry`](#duplicate_entry) | Pool / Any list | The same entry is listed twice |
| [`ineffective_exception`](#ineffective_exception) | General / Group | Exception lifts one ban, but another restriction still prohibits the entry |
| [`unused_exception`](#unused_exception) | General / Group | Exception never matches or lifts any restriction |
| [`category_fully_banned`](#category_fully_banned) | Cross-scope | Multiple scopes together leave zero allowed entries in a category |
| [`overruled_team_limit`](#overruled_team_limit) | Group / Killer | Team limit is looser than a broader scope's limit and has no effect |

### Information

| Code | Scope | Summary |
| --- | --- | --- |
| [`whitelist_narrowed`](#whitelist_narrowed) | Group / Killer / General | Other rules ban some entries of a whitelist for some of its killers |
| [`addon_item_banned`](#addon_item_banned) | Group / Killer / General | A list allows item add-ons of a type of which no item is allowed |
| [`redundant_ban`](#redundant_ban) | Group / Killer | A broader file already bans the entry |
| [`former_name`](#former_name) | Any perk list | A perk is written with a name it no longer has |

---

## Errors

### `invalid_path`

- **Severity:** Error
- **When it triggers:** A workspace file path cannot be normalized to a safe relative POSIX path (for example, it contains `..`, a leading `/`, backslashes, or invalid path segments).
- **Cause:** Uploading a `.zip` archive with traversal segments or non-standard paths.
- **How to fix:** Use clean relative paths from the ruleset root (such as `manifest.yaml`, `groups/s-tier.yaml`, `killers/the_nurse.yaml`).

### `missing_file`

- **Severity:** Error
- **When it triggers:** One of the two required workspace files—`manifest.yaml` or `general.yaml`—is absent.
- **Cause:** Starting a workspace without both required files, or accidentally zipping a subfolder with an extra nesting level that hides `manifest.yaml`.
- **How to fix:** Ensure `manifest.yaml` and `general.yaml` exist at the root of the workspace (see [Schema Overview](/schema/overview/)).

### `yaml_syntax_error`

- **Severity:** Error
- **When it triggers:** A YAML file cannot be parsed—due to bad indentation, unclosed quotes, invalid colons, duplicate keys in a mapping, or excessive YAML alias expansion.
- **Example / Cause:**
  ```yaml
  # Broken: unquoted colon in a mapping value
  perk_repetition_overrides:
    Hex: Ruin: 1
  ```
- **How to fix:** Fix the YAML syntax at the reported line and column. Quote perk names that contain `: ` when used as mapping keys or after `slug:` (for example, `"Hex: Ruin": 1` or `slug: "Hex: Ruin"`).

### `schema_violation`

- **Severity:** Error
- **When it triggers:** A YAML file parses cleanly, but a value does not match the v3 schema: a required field is missing, a field has the wrong type (e.g. a string instead of a list), a number is out of range, a string exceeds length limits, a date is not `YYYY-MM-DD`, a color is not `#rgb`/`#rrggbb`, or an enum value (such as a rarity name) is invalid.
- **Example / Cause:** `schema_version: 2`, `color: "red"`, or `max_perk_repetition: 5`.
- **How to fix:** Check the reported path and message against the schema page for that file—[manifest.yaml](/schema/manifest/), [pool.yaml](/schema/pool/), [general.yaml](/schema/general/), [groups](/schema/groups/), [killers](/schema/killers/), or [changelog](/schema/changelog/)—or validate against the JSON Schemas under `<a href="/docs/schemas/manifest.schema.json">/docs/schemas/</a>`.

### `unknown_key`

- **Severity:** Error
- **When it triggers:** A YAML mapping contains a key that is not part of schema v3.
- **Cause:** A typo in a key name, or a key left over from schema v1 or v2 (such as `tiers`, `tier`, `show_tiers`, `show_tier_assignments`, `mode`, `ban`, `allow`, or `replace_combo_bans`). Legacy keys include a direct migration hint in the diagnostic message.
- **How to fix:** Rename the key to its v3 equivalent or remove it. Follow the suggestion in the diagnostic message if one is provided.

### `misplaced_key`

- **Severity:** Error
- **When it triggers:** `power_addons` is written in `general.yaml` (either at top level or under `killer:`).
- **Cause:** Power add-ons belong to specific killers, so `general.yaml` does not accept `power_addons`.
- **How to fix:** Move the `power_addons` block to a group file (`groups/<group>.yaml`, e.g. for rarity bans across a tier) or a per-killer file (`killers/<killer>.yaml`).

### `duplicate_definition`

- **Severity:** Error
- **When it triggers:** The same rule or entry is defined twice in conflicting or redundant ways:
  - `pool.yaml` has both non-empty `disabled_maps` and `maps.blacklist`.
  - `killers/<slug>.yaml` defines both a shorthand key (such as `killer_perks`) and its nested equivalent (`killer.perks`).
  - `team_constraints.perk_repetition_overrides` lists two different names/aliases for the same perk (for example, `will_to_live` and `DS`).
  - `changelog/` has two files for the same version and locale (for example, `v1.2.0.md` and `v1.2.0.en.md`, since an unsuffixed file defaults to `en`).
- **How to fix:** Keep only one definition and remove the duplicate.

### `file_name_mismatch`

- **Severity:** Error
- **When it triggers:**
  - `groups/<slug>.yaml` declares a `group:` value that does not match `<slug>`.
  - `killers/<slug>.yaml` declares a `killer:` (or `killer.slug:`) value that does not match `<slug>`.
  - When compiling for an organization project, `manifest.yaml`'s `slug` does not match the project's ruleset slug.
- **How to fix:** Rename the file to match the declared slug, or update the key inside the file to match the filename (or project slug).

### `unknown_catalog_version`

- **Severity:** Error
- **When it triggers:**
  - `manifest.yaml` sets `catalog_version` to a version this deployment of Ready by Daylight does not have.
  - `pool.yaml` sets `selected_from_catalog` to an unknown version or a version **newer** than `manifest.yaml`'s `catalog_version`.
- **How to fix:** Set `catalog_version` to one of the known versions listed in the error message, and ensure `selected_from_catalog` (if set) is less than or equal to `catalog_version`.

### `unknown_slug`

- **Severity:** Error
- **When it triggers:** A referenced killer, perk, item, add-on, offering, map, or chapter does not exist in the locked `catalog_version`.
- **Cause:** A typo in a slug, using a non-English perk name (only English perk names/aliases and canonical slugs are accepted), or referencing content released after the ruleset's locked `catalog_version`.
- **How to fix:** Use the suggested slug in `suggestions`, look up the exact slug with `catalog_search` (over MCP) or in the Web Editor, or update `catalog_version` in `manifest.yaml` if the entity was added in a newer game patch.

### `unknown_item_type`

- **Severity:** Error
- **When it triggers:** A key under `team_constraints.item_type_caps` is not a valid item type.
- **Cause:** Writing an individual item slug (like `camping_aid_kit`) or misspelling an item type.
- **How to fix:** Use one of the valid item types: `med_kit`, `toolbox`, `flashlight`, `key`, `map`, or `firecracker`.

### `wrong_role`

- **Severity:** Error
- **When it triggers:** An entity is referenced in a section for the opposite role—for example, placing a killer perk under `survivor.perks`, a survivor perk in `killer.combo_perks_ban`, or a survivor offering under `killer.offerings`.
- **How to fix:** Move the entry to the matching `survivor` or `killer` section.

### `wrong_killer_addon`

- **Severity:** Error
- **When it triggers:** A power add-on referenced in `killers/<killer>.yaml` exists in the catalog, but belongs to a different killer.
- **How to fix:** Remove the add-on from that killer's file, or move it to the killer file that owns it.

### `conflicting_rule`

- **Severity:** Error
- **When it triggers:** One file or rule block makes two contradictory statements:
  - A rule block defines both `blacklist` and `whitelist`.
  - A rule block requires (`require`) an entry that the same block bans (listed in `blacklist`, omitted from `whitelist`, or covered by `ban_rarities` without exemption).
  - An add-on block lists the same rarity in `whitelist` and, without exceptions, in `ban_rarities`.
  - A `maps` block (in `pool.yaml` or `killers/<slug>.yaml`) defines both `blacklist` and `whitelist`.
  - `pool.yaml` lists the same slug in both `include_*` and `disabled_*`.
  - `pool.yaml` has non-empty `disabled_maps` alongside `maps.whitelist`.
  - `pool.yaml` lists a map in `include_maps` and also in `maps.blacklist`.
  - `pool.yaml` lists a map in `include_maps` but omits it from `maps.whitelist`.
- **How to fix:** Keep a single list per block (`blacklist` or `whitelist`), ensure required entries are permitted in the same block, and resolve any contradiction in `pool.yaml` (if using `maps.whitelist`, also list every `include_maps` entry on the whitelist).

### `invalid_exception`

- **Severity:** Error
- **When it triggers:** An `except` clause is placed where it cannot legally apply:
  - `except:` is written on a rule block that does not have a `whitelist` (blacklist exceptions belong on each blacklist entry as `{ slug: ..., except: [...] }`).
  - A killer file (`killers/<killer>.yaml`) records an exception targeting a killer or group (a killer file only applies to one killer).
  - A group file (`groups/<group>.yaml`) records an exception targeting its own group (`group: <group>`), which would cancel the rule for everyone it applies to.
- **How to fix:**
  - For a blacklist entry, attach `except` to that entry rather than the block.
  - In a killer file, edit the killer's own rule directly instead of adding an exception.
  - In a group file, remove the rule, or narrow the exception to a specific `killer` or a different overlapping `group`.

### `duplicate_group`

- **Severity:** Error
- **When it triggers:** The same group `slug` is declared more than once under `groups:` in `groups/assignment.yaml`.
- **How to fix:** Remove or merge the duplicate group declaration so each slug appears once.

### `duplicate_group_assignment`

- **Severity:** Error
- **When it triggers:** The same killer slug appears more than once under the same group in `groups/assignment.yaml` `assignments`.
- **How to fix:** Remove the duplicate killer entry from that group's assignment list.

### `undeclared_group`

- **Severity:** Error
- **When it triggers:** A group slug is referenced in `groups/<group>.yaml`, `groups/assignment.yaml` (`exclusive` or `assignments`), or an exception (`group: <slug>`), but is not declared under `groups:` in `groups/assignment.yaml`.
- **How to fix:** Declare the group under `groups:` in `groups/assignment.yaml`, or fix the typo in the referenced group slug.

### `exclusive_group_conflict`

- **Severity:** Error
- **When it triggers:** A killer is assigned to two groups that belong to the same `exclusive` set in `groups/assignment.yaml` (for example, both `s-tier` and `a-tier`).
- **Cause:** Usually happens when moving a killer to a new tier and forgetting to remove it from the old tier.
- **How to fix:** Remove the killer from one of the conflicting groups in `groups/assignment.yaml` (note: the Web Editor and MCP `mutate_killer_groups` automatically remove conflicting exclusive groups when adding a killer to a new one).

### `too_many_groups`

- **Severity:** Error
- **When it triggers:** A single killer is assigned to more than 20 groups in `groups/assignment.yaml`.
- **How to fix:** Consolidate overlapping groups so every killer belongs to at most 20 groups.

---

## Errors or Warnings

### `unknown_file`

- **Severity:** **Error** for `tiers/*.yaml` / `tiers/*.yml`; **Warning** for other unrecognized `.yaml` / `.yml` files.
- **When it triggers:**
  - **Error:** A file is placed under `tiers/` (schema v2 layout). Ignoring it would silently drop tier restrictions, so the compiler rejects it.
  - **Warning:** Any other non-hidden `.yaml` or `.yml` file that is not part of the v3 layout (for example, `general.yml` instead of `general.yaml`, or a misspelled filename). The file is ignored.
- **How to fix:** Move `tiers/*.yaml` files to `groups/*.yaml` (and update their keys to v3). For other files, rename them to a valid v3 path or remove them from the workspace.

### `diagnostics_truncated`

- **Severity:** That of the omitted entries: **Error**, **Warning** or **Information**. Each has a cap of its own, so many notes never hide a warning.
- **When it triggers:** A single file or the workspace as a whole exceeds the compiler's diagnostic cap, so additional entries are omitted (and remaining files may be skipped).
- **How to fix:** Fix the reported errors or warnings first and re-validate so any remaining diagnostics can surface.

---

## Warnings

Warnings never grant permission and never lift a ban. Always review them before publishing.

### `catalog_update_available`

- **Severity:** Warning
- **When it triggers:** `manifest.yaml` locks `catalog_version` to an older catalog than the newest version available on this deployment.
- **How to fix:** No immediate action is required if you intentionally pinned the event to an older patch. When ready to adopt newer game data, raise `catalog_version` in `manifest.yaml` (via the Web Editor, `mutate_catalog_version`, or YAML). Raising `catalog_version` keeps your existing pool selection via `selected_from_catalog`; review newly added or modified entries before adopting them in `pool.yaml`.

### `out_of_pool_reference`

- **Severity:** Warning
- **When it triggers:**
  - A rule in `general.yaml`, `groups/<group>.yaml`, or `killers/<killer>.yaml` references an entity that is outside the pool.
  - `pool.yaml` lists a map on `maps.whitelist`, but a chapter/date cutoff or `exclude_chapters` keeps that map out of the pool.
- **Effect:** The entity remains `out_of_pool`. A whitelist or balance rule cannot admit out-of-pool content.
- **How to fix:** Either remove the dead reference from the rule file, or adopt the entity in `pool.yaml` (remove it from `disabled_*`, or add it to `include_*`—for a map on `maps.whitelist`, add it to `include_maps` as well).

### `empty_whitelist`

- **Severity:** Warning
- **When it triggers:** A rule block writes `whitelist: []`, or `pool.yaml` / `killers/<slug>.yaml` writes `maps: { whitelist: [] }`.
- **Effect:** Prohibits every single entry in that category (or every map).
- **How to fix:** Confirm that banning the entire category is intentional. If you meant to impose **no** restriction, remove the `whitelist` key (or remove `maps`). Note that in `killers/<slug>.yaml`, the legacy shorthand `maps: []` allows every map, whereas `maps: { whitelist: [] }` bans every map.

### `whitelist_entry_banned`

- **Severity:** Warning
- **When it triggers:** An entity is explicitly listed on a `whitelist`, but other restrictions (such as a `general.yaml` blacklist or a narrower group whitelist) ban it for **every** killer the list applies to. Disabled and out-of-pool killers and hotfix bans do not count. If it stays allowed for at least one killer, the list is reported once as [`whitelist_narrowed`](#whitelist_narrowed) instead. A rarity on a whitelist is reported only when it lets **no** add-on through for any of those killers, because all are banned elsewhere or the pool has none.
- **Effect:** The entity stays **banned**—listing it on a whitelist only satisfies that whitelist.
- **How to fix:** If you intended to allow the entity for those matchups, record an exception on the banning restriction (`except:`). Otherwise, remove the entry from the whitelist so the file reflects what is actually allowed.

### `duplicate_entry`

- **Severity:** Warning
- **When it triggers:** One list names the same entry twice. For perks this includes two spellings of one perk, such as its former name `Deadlock` and its current name `No Holds Barred`; the message quotes both. A rarity counts as listed twice when an earlier entry covers the same add-ons; an add-on listed by name next to its rarity is not reported.
- **Effect:** None: the entry counts once. On a blacklist, the exceptions of **each** entry apply only to that entry, so an exception on one of them does not lift the other.
- **How to fix:** Delete one of the two entries. If you meant a different perk, correct the name.

### `ineffective_exception`

- **Severity:** Warning
- **When it triggers:** An `except` entry lifts one restriction on an entity, but a different active restriction (in another scope or a rarity ban) still prohibits that entity for one or more affected killers.
- **Effect:** The entity remains **banned** for those matchups.
- **How to fix:** Check `affected.blockedBy` (or run `explain_killer_rules` / `rbd explain`) to see every remaining ban. Record exceptions on the other restrictions if you want the entity allowed, or remove the exception if the ban should stand.

### `unused_exception`

- **Severity:** Warning
- **When it triggers:** An `except` entry never lifts any restriction. Common causes:
  - In a group file, the targeted `killer` is not a member of that group.
  - In a group file, the targeted `group` shares no killers with that group.
  - On a whitelist, the exempted `slug` is already listed in `whitelist`.
  - On a blacklist or rarity ban, the entity is out of pool, not of that rarity, or not covered by the rule.
- **How to fix:** Fix the target killer/group or entity slug, or delete the unused exception.

### `category_fully_banned`

- **Severity:** Warning
- **When it triggers:** For one or more killers, restrictions from multiple scopes combine so that **zero** entries remain allowed in a category, even though no single file bans all of them (most commonly caused by intersecting whitelists across overlapping groups).
- **Effect:** Players have no legal choices in that category for the affected matchups.
- **How to fix:** Inspect the rules listed in `affected.blockedBy`. Prefer blacklists for overlapping groups, align the whitelists, or record exceptions where intended.

### `overruled_team_limit`

- **Severity:** Warning
- **When it triggers:** A `team_constraints` or killer slot limit (`killer.max_perks`, `killer.max_power_addons`) value in a group file or killer file is **looser** (higher) than a limit set by a broader scope (General for a group; General or a group for a killer).
- **Effect:** Limits can only tighten across scopes, so the stricter value wins and the looser value has no effect.
- **How to fix:** Remove the looser value from the group or killer file, loosen the stricter value in the broader scope, or record a targeted `except:` entry under `perk_repetition_overrides` on the broader scope where the repetition cap is defined. (Note: within a *single* file, `perk_repetition_overrides` is allowed to exceed that same file's `max_perk_repetition`, as long as no other applicable scope sets a stricter limit.)

### `unsatisfiable_requirement`

- **Severity:** Warning
- **When it triggers:** For one or more matchups, an active `require` rule cannot be satisfied under the effective rules—for example:
  - Every candidate in `require` is banned or out of pool for that matchup.
  - A Survivor requirement demands `count` Survivors, which exceeds `max_survivors`, the effective perk repetition cap, an `item_type_caps` limit, `max_perks_per_survivor`, or `max_total_perks`.
  - Killer requirements demand more perks or power add-ons than `killer.max_perks` / `killer.max_power_addons` (or more distinct items/offerings than slots exist).
- **Effect:** No build can be compliant in the affected matchups until the contradiction is resolved.
- **How to fix:** Lower `count`, exempt the affected killer/group on either the `require` entry or the conflicting ban/limit (`except:`), or raise the conflicting slot/team limit.

---

## Information

These entries need no action. They have `severity: info` in the CLI, the MCP tools and the API.

### `whitelist_narrowed`

- **Severity:** Information
- **When it triggers:** Other rules ban some entries of a `whitelist` for some, but not all, of the killers it applies to. This is how layered whitelists normally work: `general.yaml` lists everything that is allowed anywhere, and each group file lists fewer entries.
- **What it shows:** One entry per whitelist. `affected.entities` holds the banned entries, `affected.killers` the killers, and `affected.blockedBy` the restrictions responsible.
- **What to do:** Nothing, if the narrower list is intended. To see what one killer ends up with, use `rbd explain` or `explain_killer_rules`.

### `addon_item_banned`

- **Severity:** Information
- **When it triggers:** An `item_addons` whitelist or exception allows add-ons, but for **every** killer it applies to, no item of their type is allowed. The items may be banned by item rules or by an `item_type_caps` limit of `0`. A rarity on a whitelist is reported if it allows nothing else.
- **Effect:** The add-ons are **banned** in the effective rules, because no allowed item can carry them.
- **What it shows:** One entry per list. `affected.entities` holds the add-ons, `affected.killers` the killers, and `affected.blockedBy` the rules that ban the items.
- **What to do:** Nothing, if the item type is meant to be banned. Otherwise allow an item of that type.

### `redundant_ban`

- **Severity:** Information
- **When it triggers:** A `blacklist` entry, a rarity in `ban_rarities` or a combination ban in a group or killer file is already banned by a broader file (`general.yaml`, or a group for a killer file) for every killer it affects. A rarity counts when all of its add-ons are banned already, a combination when a broader file bans the same one. Entries with an `except` and bans repeated between two groups are not reported.
- **Effect:** The entry changes nothing today. It would take effect if the broader ban were removed.
- **What to do:** Delete the entry, or keep it if the ban should survive a change to the broader file.

### `former_name`

- **Severity:** Information
- **When it triggers:** A perk is written with an English name it had in an earlier game version. The message gives the current name and slug. Nicknames and other aliases are not reported.
- **Effect:** None: former names keep working.
- **What to do:** Replace the name if you want the file to match the current game.
