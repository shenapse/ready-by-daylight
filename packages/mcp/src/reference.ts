import { ITEM_TYPES, RARITIES, SUPPORTED_GAME_LOCALES } from '@rbd/catalog';
import { type DiagnosticCode, MAX_GROUPS_PER_KILLER, REPAIRABLE_CODES, TEXT_LIMITS } from '@rbd/core';
import { MAX_BATCH_OPERATIONS } from './mutations.js';

/*
 * What an agent needs to read the files of a workspace and to resolve its diagnostics. The full
 * reference is `docs/balancing-schema.md`; keep the two consistent. The tools for each edit describe
 * themselves, so they are only named here.
 */

/** Cause and remedy of every diagnostic. A code without an entry does not compile. */
const DIAGNOSTICS: Record<DiagnosticCode, { severity: 'error' | 'warning' | 'info' | 'error or warning' | 'error, warning or info'; help: string }> = {
  invalid_path: { severity: 'error', help: 'A path is absolute, contains "..", or is otherwise unsafe. Use plain relative paths.' },
  unknown_file: { severity: 'error or warning', help: 'A YAML file outside the layout is ignored (warning): correct its name. Files under `tiers/` are an error: schema 3 uses `groups/`.' },
  missing_file: { severity: 'error', help: '`manifest.yaml` and `general.yaml` are required.' },
  yaml_syntax_error: { severity: 'error', help: 'Fix the YAML at the reported position. Names with ": " need quotes as a key or after `slug:`. Other mutate_* tools refuse to edit a file with syntax errors: correct it with mutate_repair_file.' },
  schema_violation: { severity: 'error', help: 'A value is missing, of the wrong type, too long or out of range. The message names the path and what is expected. Set it with the tool for that rule, which can still edit the file; if none can, use mutate_repair_file.' },
  unknown_key: { severity: 'error', help: 'A misspelled key, or one of schema 1 or 2; the message names its replacement. Other mutate_* tools can still edit the file, but leave the key in place: correct it with mutate_repair_file.' },
  misplaced_key: { severity: 'error', help: '`power_addons` is not allowed in `general.yaml`. Take it out with mutate_repair_file, then set the rules in group or killer files.' },
  duplicate_definition: { severity: 'error', help: 'The same thing is defined twice: `disabled_maps` and `maps.blacklist`, `killer_perks` and `killer.perks`, one perk limited under two names, or two changelog files for one version and language. Keep one.' },
  file_name_mismatch: { severity: 'error or warning', help: 'A group or killer file declares another slug than its file name (error), or the manifest slug differs from the ruleset this project publishes (warning). The slug of the manifest cannot be changed over MCP: tell the organizer.' },
  unknown_slug: { severity: 'error', help: 'The locked catalog has no such entity. Take one of `suggestions` or use catalog_search. Content newer than `catalog_version` needs mutate_catalog_version first.' },
  unknown_item_type: { severity: 'error', help: `Keys of \`item_type_caps\` are item types, not items: ${ITEM_TYPES.join(', ')}.` },
  wrong_role: { severity: 'error', help: 'A Killer entity is listed under `survivor`, or the reverse. Move it.' },
  wrong_killer_addon: { severity: 'error', help: 'The power add-on belongs to another killer. Move it to the file of that killer.' },
  out_of_pool_reference: { severity: 'warning', help: 'The entity is out of the pool, so the entry has no effect. Remove it, or adopt the entity with mutate_pool_entries: out of `disabled_*`, or into `include_*` when a cutoff excludes it.' },
  conflicting_rule: { severity: 'error', help: 'One block has both a blacklist and a whitelist, or the pool both includes and disables an entity. Keep one.' },
  invalid_exception: { severity: 'error', help: 'An exception where none is possible: in a killer file, for the own group of a group file, or as a block-level `except` without a whitelist. Record it on the restriction itself, or change the rule.' },
  empty_whitelist: { severity: 'warning', help: 'An empty whitelist bans the whole category. Confirm that this is meant, or remove the list.' },
  whitelist_entry_banned: { severity: 'warning', help: 'Other scopes ban the entry for every killer this whitelist applies to; a whitelist does not lift bans. For a rarity, it lets nothing through at all. Record an exception on that ban, or remove the entry.' },
  whitelist_narrowed: { severity: 'info', help: 'Other rules ban these entries of the whitelist for some of its killers, as usual when groups and killers narrow a broader list. Nothing to fix unless an exception was intended.' },
  addon_item_banned: { severity: 'info', help: 'The list allows add-ons for a type of which no item is allowed, so they cannot be used. Nothing to fix, unless an item of the type should be allowed; `affected.blockedBy` names the rules that ban them.' },
  redundant_ban: { severity: 'info', help: 'A broader scope already bans the entry for every killer this file applies to. Remove it, or keep it so that the ban outlasts a change of the broader rule.' },
  duplicate_entry: { severity: 'warning', help: 'A list names the same entry twice, possibly a perk under two names. Only the first counts, with its exceptions: remove the other with mutate_repair_file.' },
  former_name: { severity: 'info', help: 'A perk is written by a name it no longer has. It still works; the message gives the current name and slug.' },
  ineffective_exception: { severity: 'warning', help: 'The exception lifts one ban while another stays in force; `affected.blockedBy` names it. Record an exception there too, or remove this one.' },
  unused_exception: { severity: 'warning', help: 'The exception matches no matchup: its target is not covered by the rule, or the entity is not restricted by it. Correct the target or remove it.' },
  category_fully_banned: { severity: 'warning', help: 'Several scopes together leave nothing allowed in a category, often through whitelists of overlapping groups. `affected.blockedBy` names the rules.' },
  overruled_team_limit: { severity: 'warning', help: 'The limit is looser than that of a broader scope, so it has no effect. Limits only tighten: loosen the broader one, or remove this one.' },
  unsatisfiable_requirement: { severity: 'warning', help: 'An equipment requirement in force cannot be satisfied legally (candidates banned or out of pool, count exceeds team size or perk repetition cap, or required slots exceed slot limits). `affected.blockedBy` names the conflicting rules.' },
  unknown_catalog_version: { severity: 'error', help: 'workspace_status lists the available `catalogVersions`. `selected_from_catalog` must not be newer than `catalog_version`.' },
  catalog_update_available: { severity: 'warning', help: 'A newer catalog exists. Nothing is wrong: update with mutate_catalog_version only when the organizer wants newer content.' },
  duplicate_group: { severity: 'error', help: 'A group is declared twice under `groups` in `groups/assignment.yaml`. Keep one.' },
  duplicate_group_assignment: { severity: 'error', help: 'A killer is listed twice in one group. Remove one entry.' },
  undeclared_group: { severity: 'error', help: 'Every group that is used must be declared in `groups/assignment.yaml`. Correct the slug, or declare it with mutate_group.' },
  exclusive_group_conflict: { severity: 'error', help: 'A killer is in two groups of one `exclusive` set. Take it out of one with mutate_killer_groups.' },
  too_many_groups: { severity: 'error', help: `A killer can be in at most ${MAX_GROUPS_PER_KILLER} groups.` },
  diagnostics_truncated: { severity: 'error, warning or info', help: 'There are more problems than are shown. Fix those listed, then validate again.' },
};

const code = (values: readonly string[]): string => values.map((value) => `\`${value}\``).join(', ');

const SECTIONS = `# Ready by Daylight workspace reference

The YAML format has \`schema_version: 3\`. Unknown keys are errors.

## Files

| Path | Required | Contents |
| --- | --- | --- |
| \`manifest.yaml\` | yes | Identity, locked catalog version, public visibility |
| \`pool.yaml\` | no | Which game content exists in this ruleset |
| \`general.yaml\` | yes | Restrictions and team limits for every match |
| \`groups/assignment.yaml\` | no | Killer groups, exclusive sets, members |
| \`groups/<group>.yaml\` | no | Restrictions against every killer of one group |
| \`killers/<killer>.yaml\` | no | Restrictions and settings of one killer |
| \`changelog/<version>[.<locale>].md\` | no | Update history |

Entities are written as catalog slugs. Perks may also be written by an English name, former name or alias (\`DS\`); other languages are not accepted in files. A YAML comment beside an entry, an exception or a team limit is its reason; mutate_reasons writes it.

*Localized text* is a string, or a map of locale to text such as \`{ en: "...", ja: "..." }\`. Limits in characters: name ${TEXT_LIMITS.name}, description ${TEXT_LIMITS.description}, notes ${TEXT_LIMITS.notes}, changelog title ${TEXT_LIMITS.changelogTitle}, reason ${TEXT_LIMITS.reason}.

### manifest.yaml

\`\`\`yaml
schema_version: 3
slug: my-league                  # Identity on the site; not editable over MCP
name: { en: "My League" }        # Localized text
description: "Season 1"          # Optional, localized text
catalog_version: "<version>"     # Content added to the game data later does not exist here
visibility:                      # Optional; what the public sees. Not editable over MCP
  show_general_rules: true
  show_groups: false
  show_killer_overrides: true
  show_notes_in_crafter: true
  allow_text_export: true        # Visitors can copy the rules as text
  allow_data_download: false     # Visitors can download these files; needs allow_text_export
\`\`\`

### pool.yaml

\`\`\`yaml
until_chapter: chapter_34        # Last chapter to include, by release order
until_date: "2026-10-01"         # Last release date to include. With both, the earlier decides
selected_from_catalog: "<version>" # Content added to the catalog later stays out until included
exclude_chapters: []
disabled_perks: []               # Out of the pool. Also _killers, _items, _addons, _offerings, _maps
include_perks: []                # In despite the cutoffs. Same kinds. disabled_* and include_* must not overlap
maps:                            # Instead of disabled_maps: one of whitelist or blacklist
  whitelist: [coal_tower_1]      # Only narrows the pool; it does not lift the cutoffs
\`\`\`

### Restriction blocks

\`general.yaml\`, group files and killer files share these keys:

\`\`\`yaml
notes: "..."                     # Localized text
team_constraints:                # Across the survivor team
  max_survivors: 4               # 1-4; max survivors on the team (default 4)
  max_perks_per_survivor: 4      # 0-4; max perks each survivor may equip (default 4)
  max_total_perks: 16            # 0-16; max total perks across the survivor team (default 16)
  max_perk_repetition: 1         # 1-4; copies of one perk across the team (4 = no limit)
  perk_repetition_overrides:     # Per-perk repetition caps and targeted exceptions
    borrowed_time: 2             # 0-4 for all matchups in this scope
    unbreakable:                 # Or targeted exceptions to max_perk_repetition (or a base limit)
      except:
        - { group: s-tier, limit: 2 }
        - { killer: the_spirit } # Omitted limit defaults to 4 (unrestricted)
  item_type_caps: { med_kit: 2 } # 0-4; 0 bans the type
survivor:                        # perks, items, item_addons, offerings,
  perks:                         #   combo_perks_ban, team_combo_perks_ban
    blacklist:                   # Bans what is listed
      - adrenaline
      - slug: unbreakable
        except:
          - group: s-tier        # The reason of this exception
          - killer: the_spirit
    require:                     # Equipment requirements (accumulate across scopes)
      - borrowed_time            # At least 1 survivor must equip this
      - { slug: kindred, count: 2, except: [{ group: a-tier }] }
      - { any_of: [sprint_burst, lithe], count: 1 }
  items:
    whitelist: [flashlight]      # Bans what is not listed
    except: [{ slug: emergency_med_kit, group: s-tier }]
  item_addons:
    ban_rarities:                # item_addons and power_addons only
      - very_rare
      - { rarity: ultra_rare, except: [{ slug: odd_bulb }] }
  combo_perks_ban:               # Not together on one survivor
    - [will_to_live, dead_hard]
  team_combo_perks_ban:          # Not together anywhere in the team
    - { perks: [prove_thyself, hyperfocus], except: [{ killer: the_nurse }] }
killer:                          # max_perks (0-4), max_power_addons (0-2), perks, power_addons, offerings, combo_perks_ban
  max_perks: 4
  max_power_addons: 2
  perks:
    blacklist: [corrupt_intervention]
    require: [shadowborn]
\`\`\`

- A block has a \`blacklist\` or a \`whitelist\`, never both.
- A whitelist of add-ons may also list rarities: \`whitelist: [{ rarity: common }, odd_bulb]\`; in \`item_addons\` also with \`item_type: flashlight\`. A ban of another scope still wins, and rarities follow the current game data, not the locked version.
- \`power_addons\` is not allowed in \`general.yaml\`.
- An exception names exactly one \`killer\` or \`group\`. One on a rarity ban may instead, or also, name a \`slug\`.
- Killer files take no exceptions. A group file cannot name its own group.
- Item types: ${code(ITEM_TYPES)}. Rarities: ${code(RARITIES)}.

### groups/assignment.yaml

\`\`\`yaml
groups:                          # Declares every group. The order is for display only
  - { slug: s-tier, name: "S Tier", color: "#ef4444" }
  - { slug: a-tier, name: "A Tier" }
exclusive: [[s-tier, a-tier]]    # A killer can be in at most one group of each set
assignments:                     # Group -> killers. A killer may be in several groups
  s-tier: [the_nurse]
\`\`\`

A group file starts with \`group: <slug>\` and otherwise holds restriction blocks.

### killers/<killer>.yaml

\`\`\`yaml
killer: the_nurse
disabled: false                  # true: nobody may play this killer
anti_facecamp_permitted: false
maps: { whitelist: [coal_tower_1] }  # Or blacklist
killer_max_perks: 3              # Short forms of killer.*, also max_power_addons,
power_addons: { ban_rarities: [ultra_rare] }   #   killer_perks, killer_offerings, killer_combo_perks_ban
killer_perks: { blacklist: [grim_embrace] }
survivor: {}                     # Restrictions of survivors against this killer
\`\`\`

\`maps: { whitelist: [] }\` bans every map, but the older plain list \`maps: []\` allows every map.

### changelog/<version>[.<locale>].md

Markdown after optional frontmatter with \`version\`, \`date\` (YYYY-MM-DD) and \`title\` (localized text). The newest version is the version of the ruleset. Locales: ${code(SUPPORTED_GAME_LOCALES)}. Files of one version form one entry. A file without a locale counts as \`en\` next to others, so \`v1.md\` and \`v1.en.md\` together are an error.

## How rules combine

\`\`\`text
locked catalog -> pool -> general -> every group of the killer -> killer
\`\`\`

1. Only entities of the locked catalog exist, and only those in the pool can be allowed.
2. **Every applicable scope must allow an entity.** One ban prohibits it. No later or more specific file lifts a ban, and neither does a whitelist elsewhere.
3. A ban is lifted only by an exception recorded on that ban, for the matchups its target covers. A \`group\` target covers every killer of the group, whatever other groups they are in. So joining a group can also allow something.
4. An exception lifts one restriction. When several scopes ban an entity, each needs its own.
5. Combination bans and equipment requirements (\`require\`) of all scopes accumulate; for identical required candidate sets, the highest \`count\` holds.
6. Team and killer slot limits only tighten: the strictest value of all scopes holds for each limit. A \`perk_repetition_overrides\` entry (or its targeted \`except\` entries) can exceed \`max_perk_repetition\` of its own scope only.
7. A Hot fix is a temporary ruling on a published version, outside of these files. It replaces the result for the entities it names, pool included, and nothing else: limits, combination bans and requirements still hold. It survives new versions until an organizer withdraws it on the website. These tools neither show nor change it.
8. Survivors are judged by the killer they face. Without a known opponent only the general rules apply.

An entity ends up \`allowed\`, \`banned\` or \`out_of_pool\`. explain_killer_rules lists every restriction behind a result.

## Several edits, and broken files

- mutate_batch applies up to ${MAX_BATCH_OPERATIONS} edits in order and saves all or none. Each operation is \`{ "type": "entity_rule", "input": { ... } }\`: the name of a tool without \`mutate_\`, and its arguments. A failure names its \`operationIndex\`, from 0. \`group_delete\` and \`repair_file\` are calls of their own.
- mutate_repair_file replaces the whole text of a file with a ${code(REPAIRABLE_CODES)} error, and only then. The new text must have none of them. Read the file first and keep everything that is not broken. The other tools refuse a file with a \`yaml_syntax_error\`; one with another of these errors they still edit, but the error stays unless the edit replaces the wrong value.
- A broken \`manifest.yaml\` cannot be repaired over MCP: tell the organizer.

## Diagnostics

Errors prevent compiling and publishing; the inspection tools then use the last version without errors (\`usingLastGood\`). Warnings never grant permission, and point out rules that do not do what they seem to say.
`;

/** Markdown served as `rbd://reference/schema`. Contains no text of the workspace. */
export const SCHEMA_REFERENCE: string = `${SECTIONS}
| Code | Severity | Meaning and remedy |
| --- | --- | --- |
${Object.entries(DIAGNOSTICS)
  .map(([name, { severity, help }]) => `| \`${name}\` | ${severity} | ${help} |`)
  .join('\n')}
`;
