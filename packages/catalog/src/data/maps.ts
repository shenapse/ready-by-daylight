import type { MapEntity } from '../types.js';
import { CHAPTERS } from './chapters.js';

interface RealmInfo {
  slug: string;
  en: string;
  ja: string;
}

const REALMS: Record<string, RealmInfo> = {
  macmillan_estate: { slug: 'macmillan_estate', en: 'The MacMillan Estate', ja: 'マクミラン・エステート' },
  autohaven_wreckers: { slug: 'autohaven_wreckers', en: 'Autohaven Wreckers', ja: 'オートヘイヴン・レッカーズ' },
  coldwind_farm: { slug: 'coldwind_farm', en: 'Coldwind Farm', ja: 'コールドウィンド・ファーム' },
  crotus_prenn_asylum: { slug: 'crotus_prenn_asylum', en: 'Crotus Prenn Asylum', ja: 'クロータス・プレン・アサイラム' },
  haddonfield: { slug: 'haddonfield', en: 'Haddonfield', ja: 'ハドンフィールド' },
  backwater_swamp: { slug: 'backwater_swamp', en: 'Backwater Swamp', ja: 'バックウォーター・スワンプ' },
  lerys_memorial_institute: { slug: 'lerys_memorial_institute', en: "Léry's Memorial Institute", ja: 'レリー記念研究所' },
  red_forest: { slug: 'red_forest', en: 'Red Forest', ja: 'レッド・フォレスト' },
  springwood: { slug: 'springwood', en: 'Springwood', ja: 'スプリングウッド' },
  gideon_meat_plant: { slug: 'gideon_meat_plant', en: 'Gideon Meat Plant', ja: 'ギデオン食肉工場' },
  yamaoka_estate: { slug: 'yamaoka_estate', en: 'Yamaoka Estate', ja: '山岡邸' },
  ormond: { slug: 'ormond', en: 'Ormond', ja: 'オーモンド' },
  hawkins_national_laboratory: { slug: 'hawkins_national_laboratory', en: 'Hawkins National Laboratory', ja: 'ホーキンス国立研究所' },
  grave_of_glenvale: { slug: 'grave_of_glenvale', en: 'Grave of Glenvale', ja: 'グレンベールの墓' },
  silent_hill: { slug: 'silent_hill', en: 'Silent Hill', ja: 'サイレントヒル' },
  raccoon_city: { slug: 'raccoon_city', en: 'Raccoon City', ja: 'ラクーンシティ' },
  forsaken_boneyard: { slug: 'forsaken_boneyard', en: 'Forsaken Boneyard', ja: '見捨てられた墓場' },
  withered_isle: { slug: 'withered_isle', en: 'Withered Isle', ja: '枯死の島' },
  the_decimated_borgo: { slug: 'the_decimated_borgo', en: 'The Decimated Borgo', ja: '瓦礫と化したボルゴ' },
  dvarka_deepwood: { slug: 'dvarka_deepwood', en: 'Dvarka Deepwood', ja: 'ドヴァルカ深林' },
};

type MapSeed = [
  slug: string,
  realmSlug: string,
  chapterSlug: string,
  en: string,
  ja: string,
  legacyBbdId: string,
];

const MAP_SEEDS: MapSeed[] = [
  // MacMillan Estate
  ['coal_tower_1', 'macmillan_estate', 'base_game', 'Coal Tower 1', 'コール・タワー 1', '0'],
  ['groaning_storehouse', 'macmillan_estate', 'base_game', 'Groaning Storehouse', 'うめき声の貯蔵庫', '1'],
  ['ironworks_of_misery', 'macmillan_estate', 'base_game', 'Ironworks of Misery', 'アイアンワークス・オブ・ミザリー', '2'],
  ['shelter_woods', 'macmillan_estate', 'base_game', 'Shelter Woods', 'シェルター・ウッズ', '3'],
  ['suffocation_pit', 'macmillan_estate', 'base_game', 'Suffocation Pit', 'サフォケーション・ピット', '4'],

  // Autohaven Wreckers
  ['azarov_s_resting_place', 'autohaven_wreckers', 'base_game', "Azarov's Resting Place", 'アザロフの休憩所', '5'],
  ['blood_lodge', 'autohaven_wreckers', 'base_game', 'Blood Lodge', 'ブラッド・ロッジ', '6'],
  ['gas_haven', 'autohaven_wreckers', 'base_game', 'Gas Heaven', 'ガス・ヘヴン', '7'],
  ['wrecker_s_yard', 'autohaven_wreckers', 'base_game', "Wrecker's Yard", 'レッカーズ・ヤード', '8'],
  ['wretched_shop', 'autohaven_wreckers', 'base_game', 'Wretched Shop', '惨めな店', '9'],

  // Coldwind Farm
  ['fractured_cowshed', 'coldwind_farm', 'base_game', 'Fractured Cowshed', 'フラクチャード・カウシェッド', '10'],
  ['rancid_abattoir', 'coldwind_farm', 'base_game', 'Rancid Abattoir', 'ランシッド・アバトワー', '11'],
  ['rotten_fields', 'coldwind_farm', 'base_game', 'Rotten Fields', 'ロッテン・フィールズ', '12'],
  ['thompson_house', 'coldwind_farm', 'base_game', 'The Thompson House', 'トンプソン・ハウス', '13'],
  ['torment_creek', 'coldwind_farm', 'base_game', 'Torment Creek', 'トーメント・クリーク', '14'],

  // Crotus Prenn Asylum
  ['disturbed_ward', 'crotus_prenn_asylum', 'chapter_1', 'Disturbed Ward', 'ディスターブド・ウォード', '15'],
  ['father_campbell_s_chapel', 'crotus_prenn_asylum', 'chapter_8', "Father Campbell's Chapel", 'キャンベル神父の礼拝堂', '16'],

  // Haddonfield & Swamp & Lery's
  ['lampkin_lane', 'haddonfield', 'chapter_2', 'Lampkin Lane', 'ランプキン・レーン', '17'],
  ['pale_rose', 'backwater_swamp', 'chapter_3', 'The Pale Rose', 'ペイル・ローズ', '18'],
  ['grim_pantry', 'backwater_swamp', 'chapter_3', 'Grim Pantry', '不気味な貯蔵室', '19'],
  ['treatment_theatre', 'lerys_memorial_institute', 'chapter_4', 'Treatment Theatre', '治療シアター', '20'],

  // Red Forest, Springwood, Gideon
  ['mother_s_dwelling', 'red_forest', 'chapter_5', "Mother's Dwelling", 'マザーズ・ドゥエリング', '21'],
  ['temple_of_purgation', 'red_forest', 'chapter_11', 'The Temple of Purgation', '浄罪の神殿', '22'],
  ['badham_preschool', 'springwood', 'chapter_6', 'Badham Preschool', 'バダム幼稚園', '23'],
  ['the_game', 'gideon_meat_plant', 'chapter_7', 'The Game', 'ザ・ゲーム', '28'],

  // Yamaoka, Ormond, Hawkins
  ['family_residence', 'yamaoka_estate', 'chapter_9', 'Family Residence', 'ファミリー・レジデンス', '29'],
  ['sanctum_of_wrath', 'yamaoka_estate', 'chapter_14', 'Sanctum of Wrath', '怒りの聖域', '30'],
  ['mount_ormond_resort', 'ormond', 'chapter_10', 'Mount Ormond Resort', 'オーモンド山のリゾート', '31'],
  ['ormond_lake_mine', 'ormond', 'chapter_34', 'Ormond Lake Mine', 'オーモンド湖の鉱山', '49'],
  ['hawkins_national_laboratory', 'hawkins_national_laboratory', 'chapter_13', 'Hawkins National Laboratory', 'ホーキンス国立研究所', '32'],

  // Glenvale, Silent Hill, Raccoon City
  ['dead_dawg_saloon', 'grave_of_glenvale', 'chapter_15', 'Dead Dawg Saloon', '死んだ犬の酒場', '33'],
  ['midwich_elementary_school', 'silent_hill', 'chapter_16', 'Midwich Elementary School', 'ミッドウィッチ小学校', '34'],
  ['rpd_east_wing', 'raccoon_city', 'chapter_20', 'Raccoon City Police Station East Wing', 'ラクーンシティ警察署 東棟', '35'],
  ['rpd_west_wing', 'raccoon_city', 'chapter_20', 'Raccoon City Police Station West Wing', 'ラクーンシティ警察署 西棟', '36'],

  // Boneyard, Withered Isle, Borgo, Dvarka
  ['eyrie_of_crows', 'forsaken_boneyard', 'chapter_22', 'Eyrie of Crows', 'カラスの巣', '37'],
  ['garden_of_joy', 'withered_isle', 'chapter_24', 'Garden of Joy', '喜びの庭', '38'],
  ['greenville_square', 'withered_isle', 'chapter_31', 'Greenville Square', 'グリーンビル広場', '47'],
  ['shattered_square', 'the_decimated_borgo', 'chapter_26', 'The Shattered Square', '瓦礫と化した広場', '39'],
  ['forgotten_ruins', 'the_decimated_borgo', 'chapter_32', 'Forgotten Ruins', '忘れ去られた遺跡', '48'],
  ['toba_landing', 'dvarka_deepwood', 'chapter_28', 'Toba Landing', 'トーバ着陸地点', '40'],
  ['nostromo_wreckage', 'dvarka_deepwood', 'chapter_29', 'Nostromo Wreckage', 'ノストロモ号の残骸', '41'],
];

export const MAPS: Record<string, MapEntity> = Object.fromEntries(
  MAP_SEEDS.map(([slug, realmSlug, chapterSlug, en, ja, legacyBbdId]) => {
    const realm = REALMS[realmSlug]!;
    const chapter = CHAPTERS[chapterSlug]!;
    return [
      slug,
      {
        slug,
        realmSlug,
        realmNames: { en: realm.en, ja: realm.ja },
        chapterSlug,
        releaseDate: chapter.releaseDate,
        names: { en, ja },
        legacyBbdId,
      } satisfies MapEntity,
    ];
  }),
);
