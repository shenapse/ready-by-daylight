# Ready by Daylight — Multi-File YAML Balancing Schema (`v1`)

This document defines the human-readable, Git-manageable multi-file YAML schema used by organizers, the Local Docker Sandbox, the `rbd` CLI/MCP server, and the Production compiler.

---

## 1. Design Principles

1. **One File = One Semantic Scope:** Global cutoffs, general rules, tier assignments, individual tier definitions, per-killer rules, and changelog entries live in separate, small, diff-friendly files.
2. **Human-Readable Canonical Slugs:** Entities are referenced by stable snake_case slugs (`dead_hard`, `sprint_burst`, `scourge_hook_pain_resonance`, `the_nurse`, `med_kit`, `gel_dressings`), never opaque numeric IDs. The compiler also provides fuzzy "did you mean" diagnostics if an organizer writes a display name or typo.
3. **Comment-Preserving Edits:** Organizers can document *why* a rule exists with standard `# YAML comments`. Programmatic mutations via MCP/CLI use YAML CST (`yaml.parseDocument`) so comments remain intact.
4. **Deterministic Layered Inheritance:**
   ```text
   Catalog -> pool.yaml -> general.yaml -> tiers/<tier>.yaml -> killers/<killer>.yaml -> (optional production hotfix)
   ```
   Each downstream layer can either apply **deltas** (`ban` / `allow` overrides) or switch a category into strict **`whitelist`** mode.
5. **Optional Localization for Free Text:** Any note or text field (`LocalizedText`) accepts either a plain string (`"No facecamping."`) or a locale map (`{ en: "No facecamping.", ja: "フェイスキャンプ禁止。" }`).

---

## 2. Directory Layout

```text
my-balancing/
├── manifest.yaml                # Required: Ruleset identity, visibility defaults, metadata
├── pool.yaml                    # Optional: Chapter / release-date cutoff & global entity exclusions
├── general.yaml                 # Required: Team repetition/quantity caps & global base rules
├── tiers/
│   ├── assignment.yaml          # Optional: Tier order, labels, killer -> tier assignments, disabled killers
│   ├── s-tier.yaml              # Optional: Rules for killers assigned to 's-tier'
│   ├── a-tier.yaml              # Optional: Rules for killers assigned to 'a-tier'
│   └── ...
├── killers/
│   ├── the_nurse.yaml           # Optional: Per-killer maps, notes, power addons, perk/item overrides
│   ├── the_trapper.yaml
│   └── ...
└── changelog/
    ├── v1.0.0.md                # Optional: Markdown update history entries (sorted by frontmatter/version)
    ├── v1.1.0.en.md            # ...or one file per language
    └── v1.1.0.ja.md
```

Only `manifest.yaml` and `general.yaml` are strictly required; every other file is optional so a small tournament can start with 2 files while a major league can split every tier and killer cleanly.

---

## 3. File Specifications

### 3.1 `manifest.yaml`

```yaml
schema_version: 1
slug: dbdl-season-12
name:
  en: "DBDLeague Season 12"
  ja: "DBDLeague シーズン12"
description:
  en: "Official competitive ruleset for Season 12 Division 1."
  ja: "シーズン12 ディビジョン1 公式競技ルールセット。"

# Default public presentation policy (can also be toggled in Production UI)
visibility:
  show_general_rules: true
  show_tiers: false              # If false, players only see flattened per-killer effective rules
  show_tier_assignments: false
  show_killer_overrides: true
  allow_data_download: false     # Whether end users / other orgs can download raw YAML/IR
```

---

### 3.2 `pool.yaml` (Chapter & Time Availability Cutoff)

Restricts which game content exists in the legal pool before any balance rules run. Any killer, perk, item, add-on, offering, or map outside the pool is automatically flagged as `out_of_pool` (`unavailable`).

```yaml
# Keep only content released on or before a specific chapter slug or ISO date:
until_chapter: chapter_34        # Optional: inclusive chapter cutoff (by chapter release order)
until_date: "2026-10-01"         # Optional: inclusive ISO-8601 release date cutoff (YYYY-MM-DD)

# Fine-grained chapter or entity exclusions (e.g. bugged mid-chapter killswitch):
exclude_chapters: []
disabled_killers:
  - the_skull_merchant
disabled_perks: []
disabled_items: []
disabled_addons: []
disabled_offerings: []
disabled_maps: []
```

---

### 3.3 `general.yaml` (Global Base Rules & Squad Constraints)

Defines team-wide constraints across the 4 Survivors and baseline `survivor` / `killer` bans & whitelists inherited by all tiers and killers.

```yaml
notes:
  en: "No duplicate perks across survivors unless explicitly noted."
  ja: "特記がない限り、サバイバー間での同一パーク重複は禁止です。"

team_constraints:
  # Max copies of any single perk across all 4 survivors (1 = no duplicates across team; 4 = unrestricted)
  max_perk_repetition: 1
  # Optional per-perk repetition overrides (e.g., allow up to 2 copies of a specific perk)
  perk_repetition_overrides:
    borrowed_time: 2

  # Max total items of a given item type across all 4 survivors
  item_type_caps:
    med_kit: 1
    toolbox: 1
    flashlight: 2
    key: 0
    map: 0
    firecracker: 0

  # Max perks sharing a gameplay tag across all 4 survivors (or per-survivor)
  team_perk_tag_caps:
    boon: 1
  individual_perk_tag_caps:
    exhaustion: 1

survivor:
  perks:
    mode: delta                  # 'delta' (all in-pool allowed except `ban`) or 'whitelist' (only `allow` permitted)
    ban:
      - adrenaline               # Too strong endgame swing in comp
      - unbreakable
      - deliverance
      - off_the_record
    allow: []
  # Combo bans: illegal together on the SAME survivor
  combo_perks_ban:
    - [lithe, balanced_landing]
    - [for_the_people, buckle_up]
  # Team combo bans: illegal together anywhere across the 4-survivor team
  team_combo_perks_ban:
    - [prove_thyself, streetwise]
  items:
    mode: whitelist
    allow:
      - camping_aid_kit          # Brown Med-Kit
      - worn_out_tools           # Brown Toolbox
      - flashlight               # Yellow Flashlight
  item_addons:
    ban_rarities: [very_rare, ultra_rare]
    mode: delta
    ban:
      - gel_dressings
      - anti_hemorrhagic_syringe
      - styptic_agent
      - brand_new_part
  offerings:
    mode: whitelist
    allow:
      - annotated_blueprint
      - bloodied_blueprint
      - torn_blueprint
      - vigo_s_blueprint

killer:
  perks:
    mode: delta
    ban:
      - hex_no_one_escapes_death
      - deadlock
      - corrupt_intervention
  combo_perks_ban:
    - [scourge_hook_pain_resonance, grim_embrace]
    - [pop_goes_the_weasel, eruption]
  offerings:
    mode: whitelist
    allow:
      - sacrificial_ward
```

`killer.power_addons` is not allowed here. Power add-ons belong to individual killers, so only tier files (§3.5) and killer files (§3.6) can restrict them; in `general.yaml` the key is a `misplaced_key` error. Killers without a tier need the rule in their own file.

---

### 3.4 `tiers/assignment.yaml` (Killer-to-Tier Mapping)

```yaml
tiers:
  - slug: s-tier
    name: { en: "S Tier", ja: "Sティア" }
    color: "#ef4444"
  - slug: a-tier
    name: { en: "A Tier", ja: "Aティア" }
    color: "#f97316"
  - slug: b-tier
    name: { en: "B Tier", ja: "Bティア" }
    color: "#eab308"
  - slug: c-tier
    name: { en: "C Tier", ja: "Cティア" }
    color: "#22c55e"

# Every killer can be assigned to at most one tier. Unassigned killers inherit only `general.yaml`,
# so restrict their power add-ons in `killers/<killer>.yaml`.
assignments:
  s-tier:
    - the_nurse
    - the_blight
  a-tier:
    - the_spirit
    - the_artist
    - the_hillbilly
  b-tier:
    - the_huntress
    - the_mastermind
  c-tier:
    - the_trapper
    - the_wraith
```

---

### 3.5 `tiers/<tier-slug>.yaml` (Per-Tier Rule File)

Modifies `general.yaml` for all killers assigned to `<tier-slug>`.

```yaml
tier: s-tier
notes:
  en: "Strictest killer slowdown restrictions; survivors gain extra resilience options."

# Optional overrides to team_constraints when facing a killer in this tier:
team_constraints:
  max_perk_repetition: 1
  item_type_caps:
    med_kit: 2                   # Allow 2 Med-Kits against S-tier killers

survivor:
  perks:
    mode: delta
    allow:
      - unbreakable              # Re-enabled against S-tier killers!
      - adrenaline
    ban: []

killer:
  perks:
    mode: delta
    ban:
      - scourge_hook_pain_resonance
      - grim_embrace
      - pop_goes_the_weasel
  power_addons:                  # 'ban', 'allow', 'mode' and 'ban_rarities', for every killer in the tier
    ban_rarities: [very_rare, ultra_rare]
```

---

### 3.6 `killers/<killer-slug>.yaml` (Per-Killer Scope File)

Applies highest-precedence rules for a specific killer, plus killer-specific maps, power add-ons, notes, and match flags.

```yaml
killer: the_nurse
disabled: false
anti_facecamp_permitted: false

notes:
  en: "Playable on Coal Tower or Wreckers' Yard. Only Common (Brown) add-ons permitted."
  ja: "コール・タワーまたはレッカーズ・ヤードで実施。コモン（茶）アドオンのみ使用可能。"

maps:
  - coal_tower
  - wreckers_yard

# Killer's own power add-ons (scoped to `the_nurse` add-ons in @rbd/catalog)
power_addons:
  mode: whitelist                # 'delta' or 'whitelist'
  allow:
    - plaid_flannel
    - wooden_horse
    - white_nit_comb
    - metal_spoon

# Optional overrides to team_constraints for matches against this killer
team_constraints:
  item_type_caps:
    flashlight: 1

# Optional killer perk overrides (delta on top of tier, OR full whitelist!)
killer_perks:
  mode: whitelist
  allow:
    - agitation
    - barbecue_and_chili
    - brutal_strength
    - enduring
    - infectious_fright
    - lethal_pursuer
    - nowhere_to_hide
    - shadowborn
    - sloppy_butcher
    - spies_from_the_shadows

# Optional survivor overrides against this killer
survivor:
  perks:
    mode: delta
    allow:
      - dead_hard
    ban: []
  combo_perks_ban: []
  items:
    mode: whitelist
    allow:
      - camping_aid_kit
      - emergency_med_kit
      - flashlight
  offerings:
    mode: delta
    ban: []
```

---

### 3.7 `changelog/<version>[.<locale>].md` (Update History)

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

## 4. Rule Resolution & Precedence Semantics

For every Killer $K$ (with assigned tier $T$, if any):

1. **Pool Filter (`pool.yaml`):**
   - Compute `inPoolEntities` by filtering `@rbd/catalog` against `until_chapter`, `until_date`, `exclude_chapters`, and `disabled_*`.
   - Any entity outside `inPoolEntities` gets status `OUT_OF_POOL` and cannot be re-enabled by downstream `allow` lists (compiler emits a warning if a downstream rule references an out-of-pool slug).
2. **Base Set (`general.yaml`):**
   - If `mode: delta` (default): allowed set starts as all `inPoolEntities` of that category, minus `ban` (and minus `ban_rarities` for add-ons), union `allow`.
   - If `mode: whitelist`: allowed set is `allow ∩ inPoolEntities` (minus `ban_rarities` / `ban`).
   - Power add-ons have no rules at this layer: every in-pool power add-on starts out allowed.
3. **Tier Layer (`tiers/<T>.yaml`, if killer $K$ is assigned to tier $T$):**
   - If `mode: delta`: `allowed = (allowed \ tier.ban) ∪ (tier.allow ∩ inPoolEntities)`.
   - This is the first layer that can restrict power add-ons (`killer.power_addons`).
   - If `mode: whitelist`: `allowed = tier.allow ∩ inPoolEntities` (replaces inherited set completely).
   - Combo bans accumulate (`general.combo ∪ tier.combo`), unless `replace_combo_bans: true` is set.
   - `team_constraints` fields shallow-merge per key (`max_perk_repetition`, `perk_repetition_overrides`, `item_type_caps`, `*_perk_tag_caps`).
4. **Killer Layer (`killers/<K>.yaml`):**
   - Same `delta` vs `whitelist` resolution on top of the Tier Layer.
   - Killer `power_addons` filters `K`'s own add-ons from `@rbd/catalog` using the tier's `ban_rarities` unless `power_addons.mode: whitelist` explicitly whitelists specific add-on slugs.
5. **Provenance Tracking:**
   - Every effective decision (`ALLOWED`, `BANNED`, `OUT_OF_POOL`) records its provenance (`{ layer: 'pool' | 'general' | 'tier' | 'killer' | 'hotfix', file: string, reason?: string }`) so the Local Docker Sandbox Inspector can explain *why* any entity is allowed or banned.
