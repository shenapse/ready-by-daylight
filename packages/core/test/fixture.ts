import type {
  ChapterEntity,
  GameCatalog,
  ItemType,
  PerkTag,
  Rarity,
  Role,
  SharedRole,
} from '@rbd/catalog';
import { type BalancingFileMap, type CompileOptions, compileRuleset } from '../src/index.js';

/*
 * A small, self-contained catalog, so that these tests never depend on the contents of @rbd/catalog.
 * It covers every slug used by examples/sample-league.
 */

const title = (slug: string): string =>
  slug
    .split('_')
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(' ');

const CHAPTERS: Record<string, ChapterEntity> = Object.fromEntries(
  (
    [
      ['base_game', 0, '2016-06-14'],
      ['chapter_10', 10, '2018-12-11'],
      ['chapter_34', 34, '2024-11-26'],
      ['chapter_35', 35, '2025-04-22'],
    ] as const
  ).map(([slug, order, releaseDate]) => [
    slug,
    { slug, order, releaseDate, names: { en: title(slug) } },
  ]),
);

interface Extra {
  chapter?: string;
  ja?: string;
  en?: string;
  legacy?: string | number;
}

const base = (slug: string, { chapter = 'base_game', en, ja }: Extra = {}) => ({
  slug,
  chapterSlug: chapter,
  releaseDate: CHAPTERS[chapter]!.releaseDate,
  names: { en: en ?? title(slug), ...(ja && { ja }) } as Record<string, string>,
});

const index = <T extends { slug: string }>(entities: T[]): Record<string, T> =>
  Object.fromEntries(entities.map((entity) => [entity.slug, entity]));

const perk = (role: Role, slug: string, tags: PerkTag[] = [], extra: Extra = {}) => ({
  ...base(slug, extra),
  role,
  tags,
  legacyBbdId: extra.legacy?.toString(),
});
const killer = (slug: string, extra: Extra = {}) => ({
  ...base(slug, extra),
  codeName: title(slug.replace(/^the_/, '')),
  powerNames: {},
});
const item = (slug: string, itemType: ItemType, rarity: Rarity, extra: Extra = {}) => ({
  ...base(slug, extra),
  itemType,
  rarity,
  legacyBbdId: extra.legacy as number | undefined,
});
const powerAddon = (killerSlug: string, slug: string, rarity: Rarity, extra: Extra = {}) => ({
  ...base(slug, extra),
  killerSlug,
  rarity,
  legacyBbdGlobalId: extra.legacy as number | undefined,
});
const offering = (slug: string, role: SharedRole, extra: Extra = {}) => ({
  ...base(slug, extra),
  role,
  rarity: 'common' as const,
  category: 'other' as const,
  legacyBbdId: extra.legacy as number | undefined,
});

export const catalog: GameCatalog = {
  version: '2026.12.1',
  updatedAt: '2026-01-01',
  chapters: CHAPTERS,
  killers: index([
    killer('the_nurse', { ja: 'ナース' }),
    killer('the_blight'),
    killer('the_spirit', { chapter: 'chapter_10' }),
    killer('the_hillbilly'),
    killer('the_artist'),
    killer('the_huntress'),
    killer('the_mastermind'),
    killer('the_oni'),
    killer('the_trapper', { ja: 'トラッパー' }),
    killer('the_wraith'),
    killer('the_skull_merchant'),
    // Only in the sample league, as killers without a tier.
    ...[
      'the_cannibal',
      'the_cenobite',
      'the_clown',
      'the_dark_lord',
      'the_deathslinger',
      'the_demogorgon',
      'the_doctor',
      'the_dredge',
      'the_executioner',
      'the_ghost_face',
      'the_good_guy',
      'the_hag',
      'the_houndmaster',
      'the_knight',
      'the_legion',
      'the_lich',
      'the_nemesis',
      'the_nightmare',
      'the_onryo',
      'the_pig',
      'the_plague',
      'the_shape',
      'the_singularity',
      'the_trickster',
      'the_twins',
      'the_unknown',
      'the_xenomorph',
    ].map((slug) => killer(slug)),
    killer('the_ghoul', { chapter: 'chapter_35' }),
  ]),
  survivors: index([base('meg_thomas'), base('dwight_fairfield')]),
  perks: index([
    perk('survivor', 'dead_hard', ['exhaustion'], { ja: 'デッド・ハード', legacy: 1 }),
    perk('survivor', 'sprint_burst', ['exhaustion'], { legacy: 2 }),
    perk('survivor', 'lithe', ['exhaustion'], { legacy: 3 }),
    perk('survivor', 'balanced_landing', ['exhaustion']),
    perk('survivor', 'adrenaline', ['exhaustion', 'endgame'], { ja: 'アドレナリン', legacy: 4 }),
    perk('survivor', 'unbreakable', ['second_chance'], { legacy: 5 }),
    perk('survivor', 'deliverance', [], { legacy: 6 }),
    perk('survivor', 'off_the_record'),
    perk('survivor', 'decisive_strike'),
    perk('survivor', 'borrowed_time'),
    perk('survivor', 'streetwise'),
    perk('survivor', 'prove_thyself'),
    perk('survivor', 'hyperfocus'),
    perk('survivor', 'for_the_people'),
    perk('survivor', 'buckle_up'),
    perk('survivor', 'kindred'),
    perk('survivor', 'bond'),
    perk('survivor', 'alert'),
    perk('survivor', 'boon_circle_of_healing', ['boon', 'healing'], { en: 'Boon: Circle of Healing' }),
    perk('survivor', 'boon_shadow_step', ['boon'], { en: 'Boon: Shadow Step' }),
    perk('survivor', 'wicked', [], { chapter: 'chapter_35' }),
    perk('killer', 'scourge_hook_pain_resonance', ['scourge_hook'], { en: 'Scourge Hook: Pain Resonance', legacy: 101 }),
    perk('killer', 'grim_embrace', [], { legacy: 102 }),
    perk('killer', 'pop_goes_the_weasel', [], { legacy: 103 }),
    perk('killer', 'eruption', [], { legacy: 104 }),
    perk('killer', 'corrupt_intervention', [], { legacy: 105 }),
    perk('killer', 'deadlock'),
    perk('killer', 'hex_no_one_escapes_death', ['hex'], { en: 'Hex: No One Escapes Death' }),
    perk('killer', 'hex_ruin', ['hex'], { en: 'Hex: Ruin' }),
    perk('killer', 'hex_undying', ['hex'], { en: 'Hex: Undying' }),
    ...[
      'agitation',
      'barbecue_and_chili',
      'brutal_strength',
      'enduring',
      'infectious_fright',
      'lethal_pursuer',
      'nowhere_to_hide',
      'shadowborn',
      'sloppy_butcher',
      'spies_from_the_shadows',
    ].map((slug) => perk('killer', slug)),
  ]),
  items: index([
    item('camping_aid_kit', 'med_kit', 'common', { legacy: 7 }),
    item('first_aid_kit', 'med_kit', 'uncommon', { legacy: 8 }),
    item('emergency_med_kit', 'med_kit', 'rare', { en: 'Emergency Med-Kit' }),
    item('worn_out_tools', 'toolbox', 'common', { legacy: 14 }),
    item('flashlight', 'flashlight', 'uncommon', { legacy: 4 }),
    item('skeleton_key', 'key', 'rare'),
    item('rainbow_map', 'map', 'event'),
    item('winter_party_starter', 'firecracker', 'event'),
  ]),
  itemAddons: index([
    item('bandages', 'med_kit', 'common', { legacy: 0 }),
    item('gauze_roll', 'med_kit', 'rare', { legacy: 1 }),
    item('styptic_agent', 'med_kit', 'very_rare'),
    item('gel_dressings', 'med_kit', 'ultra_rare'),
    item('anti_hemorrhagic_syringe', 'med_kit', 'ultra_rare', { en: 'Anti-Hemorrhagic Syringe' }),
    item('refined_serum', 'med_kit', 'event'),
    item('scraps', 'toolbox', 'common'),
    item('brand_new_part', 'toolbox', 'ultra_rare'),
    item('battery', 'flashlight', 'common', { legacy: 0 }),
    item('broken_bulb', 'flashlight', 'event'),
  ]),
  powerAddons: index([
    powerAddon('the_nurse', 'plaid_flannel', 'common'),
    powerAddon('the_nurse', 'wooden_horse', 'common'),
    powerAddon('the_nurse', 'white_nit_comb', 'common'),
    powerAddon('the_nurse', 'metal_spoon', 'common'),
    powerAddon('the_nurse', 'heavy_panting', 'rare', { legacy: 70 }),
    powerAddon('the_nurse', 'matchbox', 'ultra_rare', { legacy: 79 }),
    powerAddon('the_blight', 'foxglove', 'common'),
    powerAddon('the_blight', 'adrenaline_vial', 'rare'),
    powerAddon('the_blight', 'blighted_crow', 'rare'),
    powerAddon('the_blight', 'alchemists_ring', 'very_rare', { en: "Alchemist's Ring" }),
    powerAddon('the_trapper', 'padded_jaws', 'common', { legacy: 1 }),
    powerAddon('the_trapper', 'honing_stone', 'very_rare'),
    powerAddon('the_trapper', 'iridescent_stone', 'ultra_rare', { legacy: 18 }),
    powerAddon('the_trapper', 'bloody_coil', 'ultra_rare'),
  ]),
  offerings: index([
    offering('annotated_blueprint', 'shared', { legacy: 2 }),
    offering('bloodied_blueprint', 'shared', { legacy: 0 }),
    offering('torn_blueprint', 'shared', { legacy: 1 }),
    offering('vigo_s_blueprint', 'shared', { en: "Vigo's Blueprint" }),
    offering('sacrificial_ward', 'shared'),
    offering('vigo_s_shroud', 'survivor', { en: "Vigo's Shroud", legacy: 5 }),
    offering('cut_coin', 'killer', { legacy: 5 }),
    offering('ebony_memento_mori', 'killer'),
  ]),
  maps: index(
    [
      'coal_tower',
      'wreckers_yard',
      'blood_lodge',
      'wretched_shop',
      'family_residence',
      'sanctum_of_wrath',
      'shelter_woods',
      'suffocation_pit',
      'rotten_fields',
    ].map((slug, i) => ({
      ...base(slug),
      realmSlug: 'realm',
      realmNames: {},
      legacyBbdId: String(i),
    })),
  ),
};

export const MANIFEST =
  'schema_version: 2\nslug: test-league\nname: Test League\ncatalog_version: "2026.12.1"\n';

/** A workspace with the two required files; `overrides` adds or replaces files. */
export const workspace = (overrides: BalancingFileMap = {}): BalancingFileMap => ({
  'manifest.yaml': MANIFEST,
  'general.yaml': '{}\n',
  ...overrides,
});

export const TIERS = `tiers:
  - slug: s-tier
    name: { en: "S Tier", ja: "Sティア" }
  - slug: a-tier
    name: { en: "A Tier", ja: "Aティア" }
assignments:
  s-tier:
    - the_nurse
  a-tier:
    - the_trapper
`;

/** Compiles and fails loudly when the workspace has errors. */
export function compile(files: BalancingFileMap, options: CompileOptions = {}) {
  const result = compileRuleset(files, { catalog, ...options });
  if (!result.ruleset) throw new Error(JSON.stringify(result.diagnostics, null, 2));
  return result.ruleset;
}
