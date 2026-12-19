import { GENERAL_PATH, MANIFEST_PATH, ASSIGNMENT_PATH, POOL_PATH, SAFE_SLUG, tierPath } from './paths.js';
import type { BalancingFileMap } from './types.js';

export interface StarterWorkspaceOptions {
  slug?: string;
  name?: string;
}

/**
 * A small workspace that compiles as is. Example slugs appear only in comments, so it stays valid
 * with any catalog version.
 */
export function createStarterWorkspace({
  slug = 'my-balancing',
  name = 'My Balancing',
}: StarterWorkspaceOptions = {}): BalancingFileMap {
  if (!SAFE_SLUG.test(slug)) {
    throw new Error(`Invalid ruleset slug ${JSON.stringify(slug)}; use lowercase words joined by "-".`);
  }
  return {
    [MANIFEST_PATH]: `schema_version: 1
slug: ${JSON.stringify(slug)}
name: ${JSON.stringify(name)}          # or a map per language: { en: "...", ja: "..." }

# What visitors can see on the public page
visibility:
  show_general_rules: true
  show_tiers: false              # Tier rules and which killers they apply to...
  show_tier_assignments: false   # ...are shown only when both of these are true
  show_killer_overrides: true
  allow_data_download: false
`,
    [POOL_PATH]: `# Limits which game content exists before any balance rule applies.
# until_chapter: chapter_34      # Keep content up to and including this chapter
# until_date: "2026-10-01"       # Keep content released on or before this date

exclude_chapters: []
disabled_killers: []
disabled_perks: []
disabled_items: []
disabled_addons: []
disabled_offerings: []
disabled_maps: []
`,
    [GENERAL_PATH]: `# Rules that apply to every match. Tier and killer files build on top of these.
notes: "No perk may be used by more than one Survivor."

team_constraints:
  max_perk_repetition: 1         # Copies of one perk across the team (4 = no limit)
  item_type_caps:
    med_kit: 2
    toolbox: 1
  individual_perk_tag_caps:
    exhaustion: 1

survivor:
  perks:
    mode: delta                  # delta = everything is allowed except "ban"; whitelist = only "allow"
    ban: []                      # e.g. - dead_hard
  combo_perks_ban: []            # e.g. - [lithe, balanced_landing]

killer:
  perks:
    mode: delta
    ban: []
  # Power add-on rules are not allowed here: put them in tiers/<tier>.yaml or killers/<killer>.yaml
`,
    [ASSIGNMENT_PATH]: `tiers:
  - slug: s-tier
    name: "S Tier"
    color: "#ef4444"
  - slug: a-tier
    name: "A Tier"
    color: "#f97316"
  - slug: b-tier
    name: "B Tier"
    color: "#eab308"

# A killer can be in at most one tier. Killers without a tier use only the general rules.
assignments:
  s-tier: []                     # e.g. - the_nurse
  a-tier: []
  b-tier: []
`,
    [tierPath('s-tier')]: `tier: s-tier
notes: "Stricter add-on rules for the strongest killers."

killer:
  power_addons:                  # Only tier and killer files can restrict power add-ons
    ban_rarities: [very_rare, ultra_rare]
`,
    // Other languages go next to it, e.g. changelog/v0.1.0.ja.md
    'changelog/v0.1.0.md': `---
version: "v0.1.0"
title: "First draft"
---

- Created the ruleset.
`,
  };
}
