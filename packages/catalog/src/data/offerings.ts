import type { OfferingCategory, OfferingEntity, Rarity, SharedRole } from '../types.js';
import { CHAPTERS } from './chapters.js';

type OfferingSeed = [
  slug: string,
  role: SharedRole,
  rarity: Rarity,
  category: OfferingCategory,
  chapterSlug: string,
  en: string,
  ja: string,
  legacyBbdId?: number,
];

const OFFERING_SEEDS: OfferingSeed[] = [
  // Wards & Blueprints
  ['sacrificial_ward', 'shared', 'rare', 'ward', 'base_game', 'Sacrificial Ward', '生贄の護符'],
  ['annotated_blueprint', 'shared', 'common', 'hatch', 'base_game', 'Annotated Blueprint', '注釈付きの設計図', 2],
  ['bloodied_blueprint', 'shared', 'common', 'hatch', 'base_game', 'Bloodied Blueprint', '血まみれの設計図', 0],
  ['torn_blueprint', 'shared', 'common', 'hatch', 'base_game', 'Torn Blueprint', '破れた設計図', 1],
  ['vigo_s_blueprint', 'shared', 'common', 'hatch', 'base_game', "Vigo's Blueprint", 'ヴィゴの設計図', 3],

  // Shrouds
  ['shroud_of_separation', 'killer', 'uncommon', 'other', 'base_game', 'Shroud of Separation', '分離の黒布', 6],
  ['shroud_of_binding', 'survivor', 'very_rare', 'other', 'base_game', 'Shroud of Binding', '結束の黒布', 4],
  ['shroud_of_vanishing', 'killer', 'uncommon', 'other', 'base_game', 'Shroud of Vanishing', '消失の黒布', 9],
  ['vigo_s_shroud', 'survivor', 'uncommon', 'other', 'base_game', "Vigo's Shroud", 'ヴィゴの黒布', 5],

  // Luck, Hooks, Mist, Chests
  ['chalk_pouch', 'survivor', 'common', 'luck', 'base_game', 'Chalk Pouch', 'チョークの袋', 7],
  ['vigo_s_jar_of_salty_lips', 'survivor', 'very_rare', 'luck', 'base_game', "Vigo's Jar of Salty Lips", 'ヴィゴの塩漬け唇の瓶', 12],
  ['petrified_oak', 'survivor', 'very_rare', 'hook', 'base_game', 'Petrified Oak', '石化した樫の木', 13],
  ['putrid_oak', 'killer', 'very_rare', 'hook', 'base_game', 'Putrid Oak', '腐敗した樫の木', 8],
  ['murky_reagent', 'shared', 'very_rare', 'mist', 'base_game', 'Murky Reagent', '濁った試薬', 17],
  ['shiny_coin', 'survivor', 'very_rare', 'chest', 'base_game', 'Shiny Coin', '輝くコイン', 18],
  ['cut_coin', 'killer', 'very_rare', 'chest', 'base_game', 'Cut Coin', '切られたコイン', 5],

  // Moris
  ['cypress_memento_mori', 'killer', 'uncommon', 'mori', 'base_game', 'Cypress Memento Mori', 'メメント・モリ（糸杉）', 14],
  ['ivory_memento_mori', 'killer', 'rare', 'mori', 'base_game', 'Ivory Memento Mori', 'メメント・モリ（象牙）', 15],
  ['ebony_memento_mori', 'killer', 'ultra_rare', 'mori', 'base_game', 'Ebony Memento Mori', 'メメント・モリ（黒檀）', 16],

  // Bloodpoints
  ['escape_cake', 'survivor', 'uncommon', 'bloodpoints', 'base_game', 'Escape! Cake', '脱出！ケーキ'],
  ['survivor_pudding', 'killer', 'uncommon', 'bloodpoints', 'base_game', 'Survivor Pudding', 'サバイバー・プディング'],
  ['bloody_party_streamers', 'shared', 'rare', 'bloodpoints', 'base_game', 'Bloody Party Streamers', '血まみれのパーティーリボン'],

  // Realm Map Offerings
  ['macmillan_s_phalanx_bone', 'shared', 'rare', 'map', 'base_game', "MacMillan's Phalanx Bone", 'マクミランの指骨'],
  ['azarov_s_key', 'shared', 'rare', 'map', 'base_game', "Azarov's Key", 'アザロフの鍵'],
  ['heart_locket', 'shared', 'rare', 'map', 'base_game', 'Heart Locket', 'ハートのロケット'],
  ['charred_wedding_photograph', 'shared', 'rare', 'map', 'chapter_1', 'Charred Wedding Photograph', '焦げた結婚式の写真'],
  ['strode_realty_key', 'shared', 'rare', 'map', 'chapter_2', 'Strode Realty Key', 'ストロード不動産の鍵'],
  ['grandma_s_cookbook', 'shared', 'rare', 'map', 'chapter_3', "Grandma's Cookbook", '祖母のレシピ本'],
  ['shattered_glasses', 'shared', 'rare', 'map', 'chapter_4', 'Shattered Glasses', '割れたメガネ'],
  ['the_last_mask', 'shared', 'rare', 'map', 'chapter_5', 'The Last Mask', '最期の仮面'],
  ['jigsaw_piece', 'shared', 'rare', 'map', 'chapter_7', 'Jigsaw Piece', 'ジグソウのピース'],
  ['yamaoka_family_crest', 'shared', 'rare', 'map', 'chapter_9', 'Yamaoka Family Crest', '山岡家の家紋'],
  ['damaged_photo', 'shared', 'rare', 'map', 'chapter_10', 'Damaged Photo', '破損した写真'],
  ['dusty_noose', 'shared', 'rare', 'map', 'chapter_15', 'Dusty Noose', '埃まみれの縄'],
  ['mary_s_letter', 'shared', 'rare', 'map', 'chapter_16', "Mary's Letter", 'メアリーの手紙'],
  ['rpd_badge', 'shared', 'rare', 'map', 'chapter_20', 'RPD Badge', 'RPDバッジ'],
  ['crow_s_eye', 'shared', 'rare', 'map', 'chapter_22', "Crow's Eye", 'カラスの目'],
  ['ichorous_loam', 'shared', 'rare', 'map', 'chapter_24', 'Ichorous Loam', '霊液の壌土'],
  ['beef_tallow_mixture', 'shared', 'rare', 'map', 'chapter_26', 'Beef Tallow Mixture', '牛脂の混合物'],
  ['alien_flora', 'shared', 'rare', 'map', 'chapter_28', 'Alien Flora', '異星の植物'],
  ['airlock_doors', 'shared', 'rare', 'map', 'chapter_29', 'Airlock Doors', 'エアロックの扉'],
];

export const OFFERINGS: Record<string, OfferingEntity> = Object.fromEntries(
  OFFERING_SEEDS.map(([slug, role, rarity, category, chapterSlug, en, ja, legacyBbdId]) => {
    const chapter = CHAPTERS[chapterSlug]!;
    return [
      slug,
      {
        slug,
        role,
        rarity,
        category,
        chapterSlug,
        releaseDate: chapter.releaseDate,
        names: { en, ja },
        legacyBbdId,
        iconKey: `offerings/${slug}.webp`,
      } satisfies OfferingEntity,
    ];
  }),
);
