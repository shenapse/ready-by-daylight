import type { EntityCategory, GameCatalog, ItemType, Role } from './types.js';
import { CATALOG } from './data/catalog.js';

/**
 * Normalize a string for canonical / legacy lookup:
 * lowercase, strip diacritics, collapse punctuation & whitespace to single underscores.
 */
export function normalizeLookupKey(input: string): string {
  return input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’`"“”]/g, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9\u3040-\u30ff\u4e00-\u9fff\uac00-\ud7af]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

/**
 * Compact alphanumeric key (removes all separators) for resilient punctuation-insensitive matching.
 */
export function compactLookupKey(input: string): string {
  return normalizeLookupKey(input).replace(/_/g, '');
}

/**
 * Legacy Balanced-by-Daylight numeric killer IDs (from Killers.json).
 */
const LEGACY_BBD_KILLER_IDS: Record<number, string> = {
  0: 'the_trapper',
  1: 'the_wraith',
  2: 'the_hillbilly',
  3: 'the_nurse',
  4: 'the_shape',
  5: 'the_hag',
  6: 'the_doctor',
  7: 'the_huntress',
  8: 'the_cannibal',
  9: 'the_nightmare',
  10: 'the_pig',
  11: 'the_clown',
  12: 'the_spirit',
  13: 'the_legion',
  14: 'the_plague',
  15: 'the_ghost_face',
  16: 'the_demogorgon',
  17: 'the_oni',
  18: 'the_deathslinger',
  19: 'the_executioner',
  20: 'the_blight',
  21: 'the_twins',
  22: 'the_trickster',
  23: 'the_nemesis',
  24: 'the_cenobite',
  25: 'the_artist',
  26: 'the_onryo',
  27: 'the_dredge',
  28: 'the_mastermind',
  29: 'the_knight',
  30: 'the_skull_merchant',
  31: 'the_singularity',
  32: 'the_xenomorph',
  33: 'the_good_guy',
  34: 'the_unknown',
  35: 'the_lich',
  36: 'the_dark_lord',
  37: 'the_houndmaster',
  38: 'the_ghoul',
};

/**
 * Legacy BBD variant map IDs (e.g., Coal Tower II -> coal_tower_2, Badham II..V -> badham_preschool).
 */
const LEGACY_BBD_MAP_VARIANT_IDS: Record<string, string> = {
  '24': 'badham_preschool',
  '25': 'badham_preschool',
  '26': 'badham_preschool',
  '27': 'badham_preschool',
  '42': 'coal_tower_2',
  '43': 'groaning_storehouse',
  '44': 'ironworks_of_misery',
  '45': 'shelter_woods',
  '46': 'suffocation_pit',
  '50': 'family_residence',
  '51': 'sanctum_of_wrath',
  '52': 'mount_ormond_resort',
  '53': 'mount_ormond_resort',
};

/**
 * Legacy BBD offering IDs split by Survivor / Killer lists in Offerings.json.
 */
const LEGACY_BBD_SURVIVOR_OFFERING_IDS: Record<number, string> = {
  0: 'bloodied_blueprint',
  1: 'torn_blueprint',
  2: 'annotated_blueprint',
  3: 'vigo_s_blueprint',
  4: 'shroud_of_binding',
  5: 'vigo_s_shroud',
  6: 'shroud_of_separation',
  7: 'chalk_pouch',
  12: 'vigo_s_jar_of_salty_lips',
  13: 'petrified_oak',
  17: 'murky_reagent',
  18: 'shiny_coin',
};

const LEGACY_BBD_KILLER_OFFERING_IDS: Record<number, string> = {
  0: 'bloodied_blueprint',
  1: 'torn_blueprint',
  2: 'annotated_blueprint',
  3: 'vigo_s_blueprint',
  5: 'cut_coin',
  8: 'putrid_oak',
  9: 'shroud_of_vanishing',
  13: 'murky_reagent',
  14: 'cypress_memento_mori',
  15: 'ivory_memento_mori',
  16: 'ebony_memento_mori',
};

/**
 * Canonical community & historical rename aliases per category.
 * Keys are normalized with `normalizeLookupKey`.
 */
export const ENTITY_ALIASES: Record<EntityCategory, Record<string, string>> = {
  chapter: {
    base: 'base_game',
    core: 'base_game',
  },
  killer: {
    the_wesker: 'the_mastermind',
    wesker: 'the_mastermind',
    albert_wesker: 'the_mastermind',
    trapper: 'the_trapper',
    wraith: 'the_wraith',
    hillbilly: 'the_hillbilly',
    billy: 'the_hillbilly',
    nurse: 'the_nurse',
    shape: 'the_shape',
    myers: 'the_shape',
    michael_myers: 'the_shape',
    hag: 'the_hag',
    doctor: 'the_doctor',
    huntress: 'the_huntress',
    cannibal: 'the_cannibal',
    bubba: 'the_cannibal',
    leatherface: 'the_cannibal',
    nightmare: 'the_nightmare',
    freddy: 'the_nightmare',
    freddy_krueger: 'the_nightmare',
    pig: 'the_pig',
    clown: 'the_clown',
    spirit: 'the_spirit',
    legion: 'the_legion',
    plague: 'the_plague',
    ghostface: 'the_ghost_face',
    ghost_face: 'the_ghost_face',
    demogorgon: 'the_demogorgon',
    demo: 'the_demogorgon',
    oni: 'the_oni',
    deathslinger: 'the_deathslinger',
    slinger: 'the_deathslinger',
    executioner: 'the_executioner',
    pyramid_head: 'the_executioner',
    blight: 'the_blight',
    twins: 'the_twins',
    trickster: 'the_trickster',
    nemesis: 'the_nemesis',
    cenobite: 'the_cenobite',
    pinhead: 'the_cenobite',
    artist: 'the_artist',
    onryo: 'the_onryo',
    sadako: 'the_onryo',
    dredge: 'the_dredge',
    mastermind: 'the_mastermind',
    knight: 'the_knight',
    skull_merchant: 'the_skull_merchant',
    singularity: 'the_singularity',
    xenomorph: 'the_xenomorph',
    xeno: 'the_xenomorph',
    alien: 'the_xenomorph',
    good_guy: 'the_good_guy',
    chucky: 'the_good_guy',
    unknown: 'the_unknown',
    lich: 'the_lich',
    vecna: 'the_lich',
    dark_lord: 'the_dark_lord',
    dracula: 'the_dark_lord',
    houndmaster: 'the_houndmaster',
    ghoul: 'the_ghoul',
    kaneki: 'the_ghoul',
  },
  survivor: {
    bill: 'bill_overbeck',
    william_bill_overbeck: 'bill_overbeck',
    ash: 'ash_williams',
    ashley_j_williams: 'ash_williams',
    tapp: 'david_tapp',
    detective_david_tapp: 'david_tapp',
    leon: 'leon_s_kennedy',
    jill: 'jill_valentine',
    ada: 'ada_wong',
    rebecca: 'rebecca_chambers',
    sable: 'sable_ward',
    nic_cage: 'nicolas_cage',
  },
  perk: {
    // Historical renames & license swaps
    jolt: 'surge',
    ruin: 'hex_ruin',
    noed: 'hex_no_one_escapes_death',
    pain_res: 'scourge_hook_pain_resonance',
    pain_resonance: 'scourge_hook_pain_resonance',
    pop: 'pop_goes_the_weasel',
    bbq: 'barbecue_and_chili',
    barbecue_and_chilli: 'barbecue_and_chili',
    hex_blood_favor: 'hex_blood_favour',
    blood_favor: 'hex_blood_favour',
    blood_favour: 'hex_blood_favour',
    deadlock: 'no_holds_barred',
    hex_plaything: 'hex_fortune_s_fool',
    hex_fortunes_fool: 'hex_fortune_s_fool',
    scourge_hook_gift_of_pain: 'scourge_hook_weeping_wounds',
    decisive_strike: 'will_to_live',
    save_the_best_for_last: 'keep_them_waiting',
    play_with_your_food: 'see_how_they_run',
    dying_light: 'cull_the_weak',
    batteries_included: 'gaining_steam',
    friends_til_the_end: 'one_track_mind',
    hex_two_can_play: 'hex_eye_for_an_eye',
    object_of_obsession: 'bound_by_obsession',
    self_aware: 'fixated',
    guardian: 'babysitter',
    inner_healing: 'inner_strength',
    renewal: 'second_wind',
    fearmonger: 'mindbreaker',
    hex_haunted_grounds: 'hex_haunted_ground',
    knockout: 'knock_out',
    // Common competitive abbreviations
    dh: 'dead_hard',
    sb: 'sprint_burst',
    ds: 'will_to_live',
    otr: 'off_the_record',
    bt: 'borrowed_time',
    ub: 'unbreakable',
    mft: 'made_for_this',
    ftp: 'for_the_people',
    coh: 'boon_circle_of_healing',
    circle_of_healing: 'boon_circle_of_healing',
    dms: 'dead_man_s_switch',
    stbfl: 'keep_them_waiting',
    pwyf: 'see_how_they_run',
    wglf: 'we_re_gonna_live_forever',
    woo: 'windows_of_opportunity',
  },
  item: {
    firecracker: 'chinese_firecracker',
    brown_medkit: 'camping_aid_kit',
    brown_med_kit: 'camping_aid_kit',
    yellow_medkit: 'first_aid_kit',
    green_medkit: 'emergency_med_kit',
    purple_medkit: 'ranger_med_kit',
    brown_toolbox: 'worn_out_tools',
    yellow_toolbox: 'toolbox',
    green_toolbox: 'commodious_toolbox',
    cryptic_map: 'map',
    scribbled_map: 'map',
    annotated_map: 'map',
    bloodsense_map: 'rainbow_map',
    will_o_wisp: 'flashlight',
    all_hallows_eve_lunchbox: 'emergency_med_kit',
  },
  item_addon: {
    syringe: 'anti_hemorrhagic_syringe',
    anti_haemorrhagic_syringe: 'anti_hemorrhagic_syringe',
    styptic: 'styptic_agent',
    bnp: 'brand_new_part',
    sapphire_lens: 'high_end_sapphire_lens',
    friendship_charm: 'prayer_rope',
    shrill_whistle: 'prayer_beads',
    braided_bauble: 'eroded_token',
    blood_amber: 'blood_amber',
    glowing_ink: 'map_addendum',
    gnarled_compass: 'yellow_wire',
    battered_tape: 'unusual_stamp',
    sharpened_flint: 'glass_bead',
    crimson_stamp: 'red_twine',
  },
  power_addon: {
    compound_33: 'compound_thirty_three',
    alch_ring: 'alchemist_s_ring',
    alchemists_ring: 'alchemist_s_ring',
    jenners_last_breath: 'jenner_s_last_breath',
    mdr: 'mother_daughter_ring',
    iri_head: 'iridescent_head',
    iri_stone: 'iridescent_stone',
    iri_blight_tag: 'iridescent_blight_tag',
    video_tape: 'pig_video_tape',
  },
  offering: {
    shroud_of_union: 'shroud_of_binding',
    ward: 'sacrificial_ward',
    ebony_mori: 'ebony_memento_mori',
    ivory_mori: 'ivory_memento_mori',
    cypress_mori: 'cypress_memento_mori',
    bps: 'bloody_party_streamers',
    vigos_blueprint: 'vigo_s_blueprint',
  },
  map: {
    coal_tower: 'coal_tower_1',
    coal_tower_i: 'coal_tower_1',
    coal_tower_ii: 'coal_tower_2',
    groaning_storehouse_i: 'groaning_storehouse',
    groaning_storehouse_ii: 'groaning_storehouse',
    ironworks_of_misery_i: 'ironworks_of_misery',
    ironworks_of_misery_ii: 'ironworks_of_misery',
    shelter_woods_i: 'shelter_woods',
    shelter_woods_ii: 'shelter_woods',
    suffocation_pit_i: 'suffocation_pit',
    suffocation_pit_ii: 'suffocation_pit',
    gas_heaven: 'gas_haven',
    wreckers_yard: 'wrecker_s_yard',
    the_thompson_house: 'thompson_house',
    the_pale_rose: 'pale_rose',
    the_temple_of_purgation: 'temple_of_purgation',
    badham_preschool_i: 'badham_preschool',
    badham_preschool_ii: 'badham_preschool',
    badham_preschool_iii: 'badham_preschool',
    badham_preschool_iv: 'badham_preschool',
    badham_preschool_v: 'badham_preschool',
    family_residence_i: 'family_residence',
    family_residence_ii: 'family_residence',
    sanctum_of_wrath_i: 'sanctum_of_wrath',
    sanctum_of_wrath_ii: 'sanctum_of_wrath',
    mount_ormond_resort_i: 'mount_ormond_resort',
    mount_ormond_resort_ii: 'mount_ormond_resort',
    mount_ormond_resort_iii: 'mount_ormond_resort',
    the_underground_complex: 'hawkins_national_laboratory',
    underground_complex: 'hawkins_national_laboratory',
    r_c_p_s_east_wing: 'rpd_east_wing',
    r_c_p_s_west_wing: 'rpd_west_wing',
    rcps_east_wing: 'rpd_east_wing',
    rcps_west_wing: 'rpd_west_wing',
    the_shattered_square: 'shattered_square',
  },
};

function getCategoryMap(
  catalog: GameCatalog,
  category: EntityCategory,
): Record<string, { slug: string; names: Record<string, string> }> {
  switch (category) {
    case 'chapter':
      return catalog.chapters;
    case 'killer':
      return catalog.killers;
    case 'survivor':
      return catalog.survivors;
    case 'perk':
      return catalog.perks;
    case 'item':
      return catalog.items;
    case 'item_addon':
      return catalog.itemAddons;
    case 'power_addon':
      return catalog.powerAddons;
    case 'offering':
      return catalog.offerings;
    case 'map':
      return catalog.maps;
  }
}

export function resolveLegacyBbdSlug(
  category: EntityCategory,
  legacyIdOrName: string | number,
  context?: { killerSlug?: string; itemType?: ItemType; role?: Role },
): string | undefined {
  const rawString = String(legacyIdOrName).trim();
  if (!rawString) return undefined;

  const isNumeric = typeof legacyIdOrName === 'number' || /^\d+$/.test(rawString);
  const numericId = isNumeric ? Number(rawString) : undefined;
  const entities = getCategoryMap(CATALOG, category);

  // 1. Exact or case-insensitive canonical slug match
  if (rawString in entities) return rawString;
  const lower = rawString.toLowerCase();
  if (lower in entities) return lower;

  // 2. Category-specific legacy BBD numeric/string ID resolution
  if (numericId !== undefined && Number.isInteger(numericId)) {
    switch (category) {
      case 'killer': {
        const mapped = LEGACY_BBD_KILLER_IDS[numericId];
        if (mapped && mapped in CATALOG.killers) return mapped;
        break;
      }
      case 'perk': {
        for (const perk of Object.values(CATALOG.perks)) {
          if (perk.legacyBbdId === rawString) {
            if (!context?.role || perk.role === context.role) return perk.slug;
          }
        }
        break;
      }
      case 'item': {
        for (const item of Object.values(CATALOG.items)) {
          if (item.legacyBbdId === numericId) {
            if (!context?.itemType || item.itemType === context.itemType) return item.slug;
          }
        }
        break;
      }
      case 'item_addon': {
        for (const addon of Object.values(CATALOG.itemAddons)) {
          if (addon.legacyBbdId === numericId) {
            if (!context?.itemType || addon.itemType === context.itemType) return addon.slug;
          }
        }
        break;
      }
      case 'power_addon': {
        for (const addon of Object.values(CATALOG.powerAddons)) {
          if (addon.legacyBbdGlobalId === numericId) {
            if (!context?.killerSlug || addon.killerSlug === context.killerSlug) return addon.slug;
          }
        }
        break;
      }
      case 'offering': {
        if (context?.role === 'killer') {
          const slug = LEGACY_BBD_KILLER_OFFERING_IDS[numericId];
          if (slug && slug in CATALOG.offerings) return slug;
        } else if (context?.role === 'survivor') {
          const slug = LEGACY_BBD_SURVIVOR_OFFERING_IDS[numericId];
          if (slug && slug in CATALOG.offerings) return slug;
        }
        for (const offering of Object.values(CATALOG.offerings)) {
          if (offering.legacyBbdId === numericId) {
            if (
              !context?.role ||
              offering.role === 'shared' ||
              offering.role === context.role
            ) {
              return offering.slug;
            }
          }
        }
        break;
      }
      case 'map': {
        const variant = LEGACY_BBD_MAP_VARIANT_IDS[rawString];
        if (variant && variant in CATALOG.maps) return variant;
        for (const map of Object.values(CATALOG.maps)) {
          if (map.legacyBbdId === rawString) return map.slug;
        }
        break;
      }
      default:
        break;
    }
  }

  // 3. Normalized slug & alias table match
  const norm = normalizeLookupKey(rawString);
  if (norm in entities) return norm;

  const aliasHit = ENTITY_ALIASES[category][norm];
  if (aliasHit && aliasHit in entities) return aliasHit;

  // 4. Killer legacyBbdName match
  if (category === 'killer') {
    for (const killer of Object.values(CATALOG.killers)) {
      if (killer.legacyBbdName && normalizeLookupKey(killer.legacyBbdName) === norm) {
        return killer.slug;
      }
    }
  }

  // 5. Fallback: match normalized English or any localized display name
  const compact = compactLookupKey(rawString);

  // Respect context filters if provided
  const candidateEntries = Object.values(entities).filter((entity) => {
    if (category === 'perk' && context?.role) {
      return CATALOG.perks[entity.slug]?.role === context.role;
    }
    if (category === 'item' && context?.itemType) {
      return CATALOG.items[entity.slug]?.itemType === context.itemType;
    }
    if (category === 'item_addon' && context?.itemType) {
      return CATALOG.itemAddons[entity.slug]?.itemType === context.itemType;
    }
    if (category === 'power_addon' && context?.killerSlug) {
      return CATALOG.powerAddons[entity.slug]?.killerSlug === context.killerSlug;
    }
    if (category === 'offering' && context?.role) {
      const off = CATALOG.offerings[entity.slug];
      return off ? off.role === 'shared' || off.role === context.role : false;
    }
    return true;
  });

  for (const entity of candidateEntries) {
    if (compactLookupKey(entity.slug) === compact) return entity.slug;
    for (const name of Object.values(entity.names)) {
      if (normalizeLookupKey(name) === norm || compactLookupKey(name) === compact) {
        return entity.slug;
      }
    }
  }

  return undefined;
}
