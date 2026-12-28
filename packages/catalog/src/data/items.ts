import type { ItemAddonEntity, ItemEntity, ItemType, Rarity } from '../types.js';
import { CHAPTERS } from './chapters.js';

type ItemSeed = [
  slug: string,
  itemType: ItemType,
  rarity: Rarity,
  chapterSlug: string,
  en: string,
  ja: string,
  legacyBbdId?: number,
];

const ITEM_SEEDS: ItemSeed[] = [
  // Med-Kits
  ['camping_aid_kit', 'med_kit', 'common', 'base_game', 'Camping Aid Kit', 'キャンプ用救急箱', 7],
  ['first_aid_kit', 'med_kit', 'uncommon', 'base_game', 'First Aid Kit', '救急箱', 8],
  ['emergency_med_kit', 'med_kit', 'rare', 'base_game', 'Emergency Med-Kit', '応急処置キット', 9],
  ['ranger_med_kit', 'med_kit', 'very_rare', 'base_game', 'Ranger Med-Kit', 'レンジャー救急箱', 10],

  // Toolboxes
  ['worn_out_tools', 'toolbox', 'common', 'base_game', 'Worn-Out Tools', 'ぼろぼろの工具', 14],
  ['toolbox', 'toolbox', 'uncommon', 'base_game', 'Toolbox', '工具箱', 15],
  ['mechanic_s_toolbox', 'toolbox', 'rare', 'base_game', "Mechanic's Toolbox", '整備士の工具箱', 16],
  ['commodious_toolbox', 'toolbox', 'rare', 'base_game', 'Commodious Toolbox', 'ゆったりした工具箱', 17],
  ['engineer_s_toolbox', 'toolbox', 'very_rare', 'base_game', "Engineer's Toolbox", '技術者の工具箱', 18],
  ['alex_s_toolbox', 'toolbox', 'very_rare', 'base_game', "Alex's Toolbox", 'アレックスの工具箱', 19],

  // Flashlights
  ['flashlight', 'flashlight', 'uncommon', 'base_game', 'Flashlight', '懐中電灯', 4],
  ['sport_flashlight', 'flashlight', 'rare', 'base_game', 'Sport Flashlight', 'スポーツ用懐中電灯', 5],
  ['utility_flashlight', 'flashlight', 'very_rare', 'base_game', 'Utility Flashlight', '実用的な懐中電灯', 6],

  // Keys
  ['broken_key', 'key', 'rare', 'base_game', 'Broken Key', '壊れた鍵', 23],
  ['dull_key', 'key', 'very_rare', 'base_game', 'Dull Key', '鈍い鍵', 24],
  ['skeleton_key', 'key', 'ultra_rare', 'base_game', 'Skeleton Key', 'スケルトンキー', 25],

  // Maps
  ['map', 'map', 'rare', 'base_game', 'Map', '地図', 26],
  ['rainbow_map', 'map', 'ultra_rare', 'base_game', 'Rainbow Map', '虹色の地図', 29],

  // Firecrackers
  // Renamed from Chinese Firecracker. Saved builds and published rulesets keep referring to it by this slug.
  ['chinese_firecracker', 'firecracker', 'event', 'base_game', 'Firecracker', '爆竹', 0],
  ['winter_party_starter', 'firecracker', 'event', 'base_game', 'Winter Party Starter', '冬祭りの爆竹'],
];

export const ITEMS: Record<string, ItemEntity> = Object.fromEntries(
  ITEM_SEEDS.map(([slug, itemType, rarity, chapterSlug, en, ja, legacyBbdId]) => {
    const chapter = CHAPTERS[chapterSlug]!;
    return [
      slug,
      {
        slug,
        itemType,
        rarity,
        chapterSlug,
        releaseDate: chapter.releaseDate,
        names: { en, ja },
        legacyBbdId,
        iconKey: `items/${slug}.webp`,
      } satisfies ItemEntity,
    ];
  }),
);

type ItemAddonSeed = [
  slug: string,
  itemType: ItemType,
  rarity: Rarity,
  chapterSlug: string,
  en: string,
  ja: string,
  legacyBbdId?: number,
];

const ITEM_ADDON_SEEDS: ItemAddonSeed[] = [
  // Med-Kit Add-ons
  ['rubber_gloves', 'med_kit', 'common', 'base_game', 'Rubber Gloves', 'ゴム手袋', 0],
  ['butterfly_tape', 'med_kit', 'common', 'base_game', 'Butterfly Tape', '絆創膏', 1],
  ['bandages', 'med_kit', 'common', 'base_game', 'Bandages', '包帯', 2],
  ['sponge', 'med_kit', 'uncommon', 'base_game', 'Sponge', 'スポンジ', 3],
  ['self_adherent_wrap', 'med_kit', 'uncommon', 'base_game', 'Self Adherent Wrap', '自着性包帯', 4],
  ['needle_and_thread', 'med_kit', 'uncommon', 'base_game', 'Needle & Thread', '針と糸', 5],
  ['medical_scissors', 'med_kit', 'uncommon', 'base_game', 'Medical Scissors', '医療用ハサミ', 6],
  ['surgical_suture', 'med_kit', 'rare', 'base_game', 'Surgical Suture', '外科用縫合糸', 7],
  ['gauze_roll', 'med_kit', 'rare', 'base_game', 'Gauze Roll', 'ガーゼロール', 8],
  ['styptic_agent', 'med_kit', 'very_rare', 'base_game', 'Styptic Agent', '止血剤', 9],
  ['abdominal_dressing', 'med_kit', 'rare', 'base_game', 'Abdominal Dressing', '腹部用ドレッシング', 10],
  ['gel_dressings', 'med_kit', 'ultra_rare', 'base_game', 'Gel Dressings', 'ゲルパッド', 11],
  ['anti_hemorrhagic_syringe', 'med_kit', 'ultra_rare', 'base_game', 'Anti-Haemorrhagic Syringe', '止血用注射器', 12],
  ['refined_serum', 'med_kit', 'event', 'base_game', 'Refined Serum', '精製された血清', 13],

  // Toolbox Add-ons
  ['scraps', 'toolbox', 'common', 'base_game', 'Scraps', 'スクラップ', 0],
  ['instructions', 'toolbox', 'common', 'base_game', 'Instructions', '説明書', 1],
  ['clean_rag', 'toolbox', 'common', 'base_game', 'Clean Rag', 'きれいな布', 2],
  ['wire_spool', 'toolbox', 'uncommon', 'base_game', 'Wire Spool', 'ワイヤースプール', 3],
  ['spring_clamp', 'toolbox', 'uncommon', 'base_game', 'Spring Clamp', 'スプリングクランプ', 4],
  ['socket_swivels', 'toolbox', 'uncommon', 'base_game', 'Socket Swivels', 'ソケットスイベル', 5],
  ['protective_gloves', 'toolbox', 'uncommon', 'base_game', 'Protective Gloves', '保護手袋', 6],
  ['cutting_wire', 'toolbox', 'uncommon', 'base_game', 'Cutting Wire', '切断ワイヤー', 7],
  ['hacksaw', 'toolbox', 'rare', 'base_game', 'Hacksaw', '金切りノコギリ', 8],
  ['grip_wrench', 'toolbox', 'rare', 'base_game', 'Grip Wrench', 'グリップレンチ', 9],
  ['brand_new_part', 'toolbox', 'ultra_rare', 'base_game', 'Brand New Part', '新しいパーツ', 10],

  // Flashlight Add-ons
  ['broken_bulb', 'flashlight', 'event', 'base_game', 'Broken Bulb', '割れた電球', 0],
  ['wide_lens', 'flashlight', 'common', 'base_game', 'Wide Lens', '広角レンズ', 1],
  ['power_bulb', 'flashlight', 'common', 'base_game', 'Power Bulb', '強力電球', 2],
  ['leather_grip', 'flashlight', 'common', 'base_game', 'Leather Grip', '革製グリップ', 3],
  ['battery', 'flashlight', 'common', 'base_game', 'Battery', 'バッテリー', 4],
  ['tir_optic', 'flashlight', 'uncommon', 'base_game', 'TIR Optic', 'TIR光学レンズ', 5],
  ['rubber_grip', 'flashlight', 'uncommon', 'base_game', 'Rubber Grip', 'ゴム製グリップ', 6],
  ['low_amp_filament', 'flashlight', 'uncommon', 'base_game', 'Low Amp Filament', '低アンペアフィラメント', 7],
  ['heavy_duty_battery', 'flashlight', 'uncommon', 'base_game', 'Heavy Duty Battery', '高耐久バッテリー', 8],
  ['focus_lens', 'flashlight', 'uncommon', 'base_game', 'Focus Lens', '集光レンズ', 9],
  ['long_life_battery', 'flashlight', 'rare', 'base_game', 'Long Life Battery', '長寿命バッテリー', 10],
  ['intense_halogen', 'flashlight', 'rare', 'base_game', 'Intense Halogen', '強力ハロゲン電球', 11],
  ['high_end_sapphire_lens', 'flashlight', 'very_rare', 'base_game', 'High-End Sapphire Lens', '高級サファイアレンズ', 12],
  ['odd_bulb', 'flashlight', 'very_rare', 'base_game', 'Odd Bulb', '奇妙な電球', 13],

  // Key Add-ons
  ['prayer_rope', 'key', 'common', 'base_game', 'Prayer Rope', '祈りのロープ', 0],
  ['prayer_beads', 'key', 'uncommon', 'base_game', 'Prayer Beads', '数珠', 1],
  ['eroded_token', 'key', 'uncommon', 'base_game', 'Eroded Token', '侵食されたトークン', 2],
  ['unique_wedding_ring', 'key', 'very_rare', 'base_game', 'Unique Wedding Ring', '特製の結婚指輪', 3],
  ['blood_amber', 'key', 'very_rare', 'base_game', 'Blood Amber', '血の琥珀', 4],
  ['milky_glass', 'key', 'very_rare', 'base_game', 'Milky Glass', '乳白色のガラス'],

  // Map Add-ons
  ['map_addendum', 'map', 'common', 'base_game', 'Map Addendum', '地図の補遺', 0],
  ['yellow_wire', 'map', 'uncommon', 'base_game', 'Yellow Wire', '黄色いワイヤー', 1],
  ['unusual_stamp', 'map', 'uncommon', 'base_game', 'Unusual Stamp', '珍しいスタンプ', 2],
  ['glass_bead', 'map', 'uncommon', 'base_game', 'Glass Bead', 'ガラスのビーズ', 3],
  ['red_twine', 'map', 'uncommon', 'base_game', 'Red Twine', '赤い麻ひも', 4],
  ['white_glass', 'map', 'rare', 'base_game', 'Odd Stamp', '奇妙なスタンプ'],
  ['crystal_bead', 'map', 'very_rare', 'base_game', 'Crystal Bead', 'クリスタルビーズ'],
];

export const ITEM_ADDONS: Record<string, ItemAddonEntity> = Object.fromEntries(
  ITEM_ADDON_SEEDS.map(([slug, itemType, rarity, chapterSlug, en, ja, legacyBbdId]) => {
    const chapter = CHAPTERS[chapterSlug]!;
    return [
      slug,
      {
        slug,
        itemType,
        rarity,
        chapterSlug,
        releaseDate: chapter.releaseDate,
        names: { en, ja },
        legacyBbdId,
        iconKey: `item_addons/${slug}.webp`,
      } satisfies ItemAddonEntity,
    ];
  }),
);
