import { getCatalog } from '@rbd/catalog';
import { mutateManifest } from './mutator.js';
import { classifyPath, GENERAL_PATH, MANIFEST_PATH, ASSIGNMENT_PATH, POOL_PATH, SAFE_SLUG, groupPath } from './paths.js';
import type { BalancingFileMap } from './types.js';

export interface StarterWorkspaceOptions {
  slug?: string;
  name?: string;
  /** Catalog version to lock the ruleset to. Defaults to the bundled catalog. */
  catalogVersion?: string;
}

const requireSlug = (slug: string): void => {
  if (!SAFE_SLUG.test(slug)) {
    throw new Error(`Invalid ruleset slug ${JSON.stringify(slug)}; use lowercase words joined by "-".`);
  }
};

const manifestText = ({ slug, name, catalogVersion }: Required<StarterWorkspaceOptions>): string => `schema_version: 3
slug: ${JSON.stringify(slug)}
name: ${JSON.stringify(name)}          # or a map per language: { en: "...", ja: "..." }
catalog_version: ${JSON.stringify(catalogVersion)}   # The game data this event is locked to

# What visitors can see on the public page
visibility:
  show_general_rules: true
  show_groups: false             # Groups, their rules and which killers they apply to
  show_killer_overrides: true
  show_notes_in_crafter: true    # Show the notes to players while they make a build
  allow_text_export: true        # Offer the rules above as text to copy. Reading them is always possible
  allow_data_download: false     # Also share these files, comments and hidden groups included
`;

/** A workspace without a single rule: only the files that every ruleset must have. Edits add the others. */
export function createEmptyWorkspace({
  slug = 'my-balancing',
  name = 'My Balancing',
  catalogVersion = getCatalog().version,
}: StarterWorkspaceOptions = {}): BalancingFileMap {
  requireSlug(slug);
  return {
    [MANIFEST_PATH]: manifestText({ slug, name, catalogVersion }),
    [GENERAL_PATH]: '# Restrictions for every match. Group and killer files add their own; a single ban prohibits.\n',
  };
}

/**
 * The files of another ruleset as the start of a new one. What is true of the original only stays
 * behind: its identity, description and changelog, and that anyone may download the files.
 */
export function rebaseWorkspace(files: BalancingFileMap, { slug, name }: { slug: string; name: string }): BalancingFileMap {
  const rules = Object.fromEntries(Object.entries(files).filter(([path]) => classifyPath(path)?.kind !== 'changelog'));
  return mutateManifest(rules, { slug, name, description: null, allowDataDownload: null });
}

/**
 * A small workspace that compiles as is. Example slugs appear only in comments, so it stays valid
 * with any catalog version.
 */
export function createStarterWorkspace({
  slug = 'my-balancing',
  name = 'My Balancing',
  catalogVersion = getCatalog().version,
}: StarterWorkspaceOptions = {}): BalancingFileMap {
  requireSlug(slug);
  return {
    [MANIFEST_PATH]: manifestText({ slug, name, catalogVersion }),
    [POOL_PATH]: `# The content this event has adopted. Nothing outside the pool can be allowed by any rule.
# until_chapter: chapter_34      # Keep content up to and including this chapter
# until_date: "2026-10-01"       # Keep content released on or before this date

exclude_chapters: []
disabled_killers: []
disabled_perks: []
disabled_items: []
disabled_addons: []
disabled_offerings: []
disabled_maps: []
# Or name the only maps to play: maps: { whitelist: [...] }

# Pool exceptions: content adopted despite the cutoffs above, e.g. - some_newer_perk
include_perks: []
`,
    [GENERAL_PATH]: `# Restrictions for every match. Group and killer files add their own; a single ban prohibits.
notes: "No perk may be used by more than one Survivor."

team_constraints:
  max_perk_repetition: 1         # Copies of one perk across the team (4 = no limit)
  item_type_caps:
    med_kit: 2
    toolbox: 1

survivor:
  perks:
    blacklist: []                # Banned here; or "whitelist:" to approve entries one by one
    # e.g. - dead_hard
    #      - slug: unbreakable   # An exception lifts this ban for one killer or group
    #        except:
    #          - killer: the_nurse
  combo_perks_ban: []            # e.g. - [lithe, balanced_landing]

killer:
  perks:
    blacklist: []
  # Power add-on rules are not allowed here: put them in groups/<group>.yaml or killers/<killer>.yaml
`,
    [ASSIGNMENT_PATH]: `# Groups of killers that share extra restrictions: tiers, play styles, anything. Their order is only
# for display.
groups:
  - slug: s-tier
    name: "S Tier"
    color: "#ef4444"
  - slug: a-tier
    name: "A Tier"
    color: "#f97316"
  - slug: b-tier
    name: "B Tier"
    color: "#eab308"

# A killer may be in several groups and then follows the rules of all of them, except that it can
# hold only one group of each exclusive set. Killers without a group use only the general rules.
exclusive:
  - [s-tier, a-tier, b-tier]

assignments:
  s-tier: []                     # e.g. - the_nurse
  a-tier: []
  b-tier: []
`,
    [groupPath('s-tier')]: `group: s-tier
notes: "Stricter add-on rules for the strongest killers."

killer:
  power_addons:                  # Only group and killer files can restrict power add-ons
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
