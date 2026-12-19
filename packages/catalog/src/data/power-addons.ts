import type { PowerAddonEntity, Rarity } from '../types.js';
import { KILLERS } from './killers.js';

type PowerAddonSeed = [
  slug: string,
  killerSlug: string,
  rarity: Rarity,
  en: string,
  ja: string,
  legacyBbdGlobalId: number,
];

const POWER_ADDON_SEEDS: PowerAddonSeed[] = [
  // The Trapper
  ['trapper_gloves', 'the_trapper', 'common', 'Trapper Gloves', 'トラッパーのグローブ', 0],
  ['padded_jaws', 'the_trapper', 'common', 'Padded Jaws', 'パッド付きの顎', 1],
  ['makeshift_wrap', 'the_trapper', 'common', 'Makeshift Wrap', '間に合わせのラップ', 2],
  ['wax_brick', 'the_trapper', 'uncommon', 'Wax Brick', 'ワックスブロック', 4],
  ['coffee_grounds', 'the_trapper', 'uncommon', 'Coffee Grounds', 'コーヒーかす', 7],
  ['trapper_bag', 'the_trapper', 'rare', 'Trapper Bag', 'トラッパーのバッグ', 9],
  ['tar_bottle', 'the_trapper', 'rare', 'Tar Bottle', 'タールの瓶', 10],
  ['fastening_tools', 'the_trapper', 'rare', 'Fastening Tools', '締め付け工具', 13],
  ['trapper_sack', 'the_trapper', 'very_rare', 'Trapper Sack', 'トラッパーの袋', 14],
  ['honing_stone', 'the_trapper', 'very_rare', 'Honing Stone', '砥石', 17],
  ['iridescent_stone', 'the_trapper', 'ultra_rare', 'Iridescent Stone', '玉虫色の石', 18],
  ['bloody_coil', 'the_trapper', 'ultra_rare', 'Bloody Coil', '血まみれのコイル', 19],

  // The Wraith
  ['the_serpent_soot', 'the_wraith', 'common', '"The Serpent" - Soot', '「蛇」- 煤', 20],
  ['bone_clapper', 'the_wraith', 'uncommon', 'Bone Clapper', '骨の鳴子', 24],
  ['windstorm_white', 'the_wraith', 'rare', '"Windstorm" - White', '「暴風」- 白', 29],
  ['swift_hunt_white', 'the_wraith', 'rare', '"Swift Hunt" - White', '「迅速な狩り」- 白', 30],
  ['windstorm_blood', 'the_wraith', 'very_rare', '"Windstorm" - Blood', '「暴風」- 血', 34],
  ['coxcombed_clapper', 'the_wraith', 'ultra_rare', 'Coxcombed Clapper', '暴走の鳴子', 38],
  ['all_seeing_spirit', 'the_wraith', 'ultra_rare', '"All Seeing" - Spirit', '「全てを見通す者」- 霊', 39],

  // The Hillbilly
  ['steel_toe_boots', 'the_hillbilly', 'common', 'Steel Toe Boots', '鉄芯入りブーツ', 40],
  ['thermal_casing', 'the_hillbilly', 'uncommon', 'Thermal Casing', '耐熱ケーシング', 44],
  ['the_thompsons_mix', 'the_hillbilly', 'rare', "The Thompsons' Mix", 'トンプソンの混合液', 49],
  ['lo_pro_chains', 'the_hillbilly', 'very_rare', 'Lo Pro Chains', 'ロープロチェーン', 54],
  ['spiked_boots', 'the_hillbilly', 'very_rare', 'Spiked Boots', 'スパイク付きブーツ', 55],
  ['tuned_carburetor', 'the_hillbilly', 'ultra_rare', 'Tuned Carburetor', '調整済みキャブレター', 58],
  ['iridescent_engravings', 'the_hillbilly', 'ultra_rare', 'Iridescent Engravings', '玉虫色の彫刻', 59],

  // The Nurse
  ['wooden_horse', 'the_nurse', 'common', 'Wooden Horse', '木馬', 60],
  ['white_nit_comb', 'the_nurse', 'common', 'White Nit Comb', '白いシラミ取り櫛', 61],
  ['plaid_flannel', 'the_nurse', 'common', 'Plaid Flannel', 'チェックのフランネル', 62],
  ['metal_spoon', 'the_nurse', 'common', 'Metal Spoon', '金属製のスプーン', 63],
  ['pocket_watch', 'the_nurse', 'uncommon', 'Pocket Watch', '懐中時計', 64],
  ['dull_bracelet', 'the_nurse', 'uncommon', 'Dull Bracelet', 'くすんだブレスレット', 65],
  ['spasmodic_breath', 'the_nurse', 'rare', 'Spasmodic Breath', '痙攣性の息', 69],
  ['heavy_panting', 'the_nurse', 'rare', 'Heavy Panting', '激しい喘ぎ', 70],
  ['fragile_wheeze', 'the_nurse', 'rare', 'Fragile Wheeze', 'もろい喘鳴', 71],
  ['kavanagh_s_last_breath', 'the_nurse', 'very_rare', "Kavanagh's Last Breath", 'カヴァナーの最期の息吹', 74],
  ['jenner_s_last_breath', 'the_nurse', 'very_rare', "Jenner's Last Breath", 'ジェンナーの最期の息吹', 75],
  ['campbell_s_last_breath', 'the_nurse', 'very_rare', "Campbell's Last Breath", 'キャンベルの最期の息吹', 76],
  ['torn_bookmark', 'the_nurse', 'ultra_rare', 'Torn Bookmark', '破れたしおり', 78],
  ['matchbox', 'the_nurse', 'ultra_rare', 'Matchbox', 'マッチ箱', 79],

  // The Shape
  ['tacky_earrings', 'the_shape', 'common', 'Tacky Earrings', '安っぽいイヤリング', 80],
  ['memorial_flower', 'the_shape', 'common', 'Memorial Flower', '追悼の花', 81],
  ['hair_brush', 'the_shape', 'uncommon', 'Hair Brush', 'ヘアブラシ', 86],
  ['judith_s_journal', 'the_shape', 'rare', "Judith's Journal", 'ジュディスの日記', 90],
  ['tombstone_piece', 'the_shape', 'very_rare', 'Tombstone Piece', '墓石の欠片', 95],
  ['scratched_mirror', 'the_shape', 'ultra_rare', 'Scratched Mirror', '傷ついた鏡', 96],
  ['judith_s_tombstone', 'the_shape', 'ultra_rare', "Judith's Tombstone", 'ジュディスの墓石', 98],

  // The Hag
  ['rope_necklet', 'the_hag', 'common', 'Rope Necklet', 'ロープの首飾り', 100],
  ['half_eggshell', 'the_hag', 'uncommon', 'Half Eggshell', '半分の卵の殻', 105],
  ['swamp_orchid_necklet', 'the_hag', 'rare', 'Swamp Orchid Necklet', '沼蘭の首飾り', 110],
  ['rusty_shackles', 'the_hag', 'very_rare', 'Rusty Shackles', '錆びた足枷', 115],
  ['waterlogged_shoe', 'the_hag', 'ultra_rare', 'Waterlogged Shoe', '水浸しの靴', 118],
  ['mint_rag', 'the_hag', 'ultra_rare', 'Mint Rag', 'ミントのボロ布', 119],

  // The Doctor
  ['mouldy_electrode', 'the_doctor', 'common', 'Mouldy Electrode', 'カビの生えた電極', 120],
  ['polished_electrode', 'the_doctor', 'uncommon', 'Polished Electrode', '磨かれた電極', 124],
  ['interview_tape', 'the_doctor', 'rare', 'Interview Tape', '面談テープ', 130],
  ['restraint_carters_notes', 'the_doctor', 'very_rare', '"Restraint" - Carter\'s Notes', '「抑制」- カーターのメモ', 134],
  ['iridescent_queen', 'the_doctor', 'ultra_rare', 'Iridescent Queen', '玉虫色のクイーン', 138],
  ['iridescent_king', 'the_doctor', 'ultra_rare', 'Iridescent King', '玉虫色のキング', 139],

  // The Huntress
  ['yellowed_cloth', 'the_huntress', 'common', 'Yellowed Cloth', '黄ばんだ布', 140],
  ['weighted_head', 'the_huntress', 'uncommon', 'Weighted Head', '重みのある斧頭', 144],
  ['rose_root', 'the_huntress', 'rare', 'Rose Root', 'バラの根', 150],
  ['wooden_fox', 'the_huntress', 'very_rare', 'Wooden Fox', '木製のキツネ', 153],
  ['infantry_belt', 'the_huntress', 'very_rare', 'Infantry Belt', '歩兵用ベルト', 154],
  ['iridescent_head', 'the_huntress', 'ultra_rare', 'Iridescent Head', '玉虫色の斧頭', 158],

  // The Cannibal
  ['vegetable_oil', 'the_cannibal', 'common', 'Vegetable Oil', '植物油', 159],
  ['primer_bulb', 'the_cannibal', 'uncommon', 'Primer Bulb', 'プライマーバルブ', 164],
  ['the_beast_s_marks', 'the_cannibal', 'rare', "The Beast's Marks", '野獣の傷跡', 169],
  ['light_chassis', 'the_cannibal', 'very_rare', 'Light Chassis', '軽量シャーシ', 174],
  ['iridescent_flesh', 'the_cannibal', 'ultra_rare', 'Iridescent Flesh', '玉虫色の肉', 177],
  ['carburettor_tuning_guide', 'the_cannibal', 'ultra_rare', 'Carburettor Tuning Guide', 'キャブレター調整ガイド', 178],

  // The Nightmare
  ['wool_shirt', 'the_nightmare', 'common', 'Wool Shirt', 'ウールのシャツ', 179],
  ['outdoor_rope', 'the_nightmare', 'uncommon', 'Outdoor Rope', '屋外用ロープ', 184],
  ['paint_thinner', 'the_nightmare', 'rare', 'Paint Thinner', 'シンナー', 189],
  ['pill_bottle', 'the_nightmare', 'very_rare', 'Pill Bottle', '薬瓶', 193],
  ['red_paint_brush', 'the_nightmare', 'ultra_rare', 'Red Paint Brush', '赤い絵筆', 197],
  ['black_box', 'the_nightmare', 'ultra_rare', 'Black Box', 'ブラックボックス', 198],

  // The Pig
  ['shattered_syringe', 'the_pig', 'common', 'Shattered Syringe', '砕けた注射器', 199],
  ['workshop_grease', 'the_pig', 'uncommon', 'Workshop Grease', '工房のグリス', 203],
  ['rusty_attachments', 'the_pig', 'rare', 'Rusty Attachments', '錆びたアタッチメント', 209],
  ['tampered_timer', 'the_pig', 'very_rare', 'Tampered Timer', '細工されたタイマー', 213],
  ['amanda_s_letter', 'the_pig', 'ultra_rare', "Amanda's Letter", 'アマンダの手紙', 217],
  ['pig_video_tape', 'the_pig', 'ultra_rare', 'Video Tape', 'ビデオテープ', 218],

  // The Clown
  ['robin_feather', 'the_clown', 'common', 'Robin Feather', 'コマドリの羽', 220],
  ['sticky_soda_bottle', 'the_clown', 'uncommon', 'Sticky Soda Bottle', 'べたつくソーダ瓶', 224],
  ['sulphuric_acid_vial', 'the_clown', 'rare', 'Sulphuric Acid Vial', '硫酸の小瓶', 228],
  ['garish_make_up_kit', 'the_clown', 'very_rare', 'Garish Make-Up Kit', 'けばけばしい化粧道具', 233],
  ['redhead_s_pinky_finger', 'the_clown', 'ultra_rare', "Redhead's Pinky Finger", '赤毛の小指', 238],

  // The Spirit
  ['zori', 'the_spirit', 'common', 'Zori', '草履', 239],
  ['white_hair_ribbon', 'the_spirit', 'uncommon', 'White Hair Ribbon', '白い髪リボン', 243],
  ['rin_s_broken_watch', 'the_spirit', 'uncommon', "Rin's Broken Watch", '凜の壊れた腕時計', 244],
  ['rusty_flute', 'the_spirit', 'rare', 'Rusty Flute', '錆びた笛', 248],
  ['yakuyoke_amulet', 'the_spirit', 'very_rare', 'Yakuyoke Amulet', '厄除けのお守り', 253],
  ['mother_daughter_ring', 'the_spirit', 'ultra_rare', 'Mother-Daughter Ring', '母娘の指輪', 257],
  ['kintsugi_teacup', 'the_spirit', 'ultra_rare', 'Kintsugi Teacup', '金継ぎの湯呑み', 258],

  // The Legion
  ['smiley_face_pin', 'the_legion', 'common', 'Smiley Face Pin', 'スマイルマークのバッジ', 259],
  ['never_sleep_pills', 'the_legion', 'uncommon', 'Never-Sleep Pills', '眠気覚ましの薬', 263],
  ['the_legion_pin', 'the_legion', 'rare', 'The Legion Pin', 'リージョンのバッジ', 268],
  ['frank_s_mix_tape', 'the_legion', 'very_rare', "Frank's Mix Tape", 'フランクのミックステープ', 274],
  ['iridescent_button', 'the_legion', 'ultra_rare', 'Iridescent Button', '玉虫色のバッジ', 277],

  // The Plague
  ['prayer_tablet_fragment', 'the_plague', 'common', 'Prayer Tablet Fragment', '祈りの石板の欠片', 279],
  ['potent_tincture', 'the_plague', 'uncommon', 'Potent Tincture', '強力なチンキ', 284],
  ['rubbing_oil', 'the_plague', 'rare', 'Rubbing Oil', '塗り油', 288],
  ['vile_emetic', 'the_plague', 'very_rare', 'Vile Emetic', '邪悪な吐剤', 294],
  ['iridescent_seal', 'the_plague', 'ultra_rare', 'Iridescent Seal', '玉虫色の印章', 297],
  ['black_incense', 'the_plague', 'ultra_rare', 'Black Incense', '黒いお香', 298],

  // The Ghost Face
  ['philly', 'the_ghost_face', 'common', 'Philly', 'フィリー', 299],
  ['walleye_s_matchbook', 'the_ghost_face', 'common', "Walleye's Matchbook", 'ウォルアイのマッチブック', 300],
  ['telephoto_lens', 'the_ghost_face', 'uncommon', 'Telephoto Lens', '望遠レンズ', 303],
  ['olsen_s_wallet', 'the_ghost_face', 'rare', "Olsen's Wallet", 'オルセンの財布', 308],
  ['drop_leg_knife_sheath', 'the_ghost_face', 'very_rare', 'Night Vision Monocular', '暗視単眼鏡', 314],
  ['outdoor_security_camera', 'the_ghost_face', 'ultra_rare', 'Outdoor Security Camera', '屋外用防犯カメラ', 318],

  // The Demogorgon
  ['black_heart', 'the_demogorgon', 'common', 'Black Heart', '黒い心臓', 320],
  ['viscous_webbing', 'the_demogorgon', 'uncommon', 'Viscous Webbing', '粘着性の網', 324],
  ['eleven_s_soda', 'the_demogorgon', 'rare', "Eleven's Soda", 'イレブンのソーダ', 328],
  ['lifeguard_whistle', 'the_demogorgon', 'very_rare', 'Lifeguard Whistle', '監視員のホイッスル', 333],
  ['leprose_lichen', 'the_demogorgon', 'ultra_rare', 'Leprose Lichen', '鱗状の地衣類', 337],

  // The Oni
  ['rotting_rope', 'the_oni', 'common', 'Rotting Rope', '腐った縄', 339],
  ['polished_maedate', 'the_oni', 'uncommon', 'Polished Maedate', '磨かれた前立', 343],
  ['yamaoka_sashimono', 'the_oni', 'rare', 'Yamaoka Sashimono', '山岡の指物', 348],
  ['splintered_hull', 'the_oni', 'very_rare', 'Splintered Hull', '砕けた船体', 354],
  ['renjiro_s_bloody_glove', 'the_oni', 'ultra_rare', "Renjiro's Bloody Glove", '廉二郎の血まみれの手袋', 357],

  // The Deathslinger
  ['spit_polish_rag', 'the_deathslinger', 'common', 'Spit Polish Rag', '磨き布', 359],
  ['modified_ammo_belt', 'the_deathslinger', 'common', 'Modified Ammo Belt', '改造弾薬ベルト', 362],
  ['rusted_spike', 'the_deathslinger', 'uncommon', 'Rusted Spike', '錆びた釘', 363],
  ['warden_s_keys', 'the_deathslinger', 'rare', "Warden's Keys", '看守の鍵', 368],
  ['bayshore_s_cigar', 'the_deathslinger', 'very_rare', "Bayshore's Cigar", 'ベイショアの葉巻', 375],
  ['iridescent_coin', 'the_deathslinger', 'ultra_rare', 'Iridescent Coin', '玉虫色のコイン', 377],

  // The Executioner
  ['black_strap', 'the_executioner', 'common', 'Black Strap', '黒いストラップ', 382],
  ['wax_doll', 'the_executioner', 'uncommon', 'Wax Doll', '蝋人形', 383],
  ['burning_man_painting', 'the_executioner', 'rare', 'Burning Man Painting', '燃える男の絵画', 392],
  ['scarlet_egg', 'the_executioner', 'very_rare', 'Scarlet Egg', '緋色の卵', 393],
  ['obsidian_goblet', 'the_executioner', 'ultra_rare', 'Obsidian Goblet', '黒曜石の杯', 397],

  // The Blight
  ['placebo_tablet', 'the_blight', 'common', 'Placebo Tablet', '偽薬の錠剤', 399],
  ['foxglove', 'the_blight', 'common', 'Foxglove', 'ジギタリス', 400],
  ['compound_seven', 'the_blight', 'common', 'Compound Seven', '化合物No.7', 401],
  ['chipped_monocle', 'the_blight', 'common', 'Chipped Monocle', '欠けた片眼鏡', 402],
  ['shredded_notes', 'the_blight', 'uncommon', 'Shredded Notes', '引き裂かれたメモ', 403],
  ['blighted_rat', 'the_blight', 'uncommon', 'Blighted Rat', '腐敗したネズミ', 407],
  ['umbra_salts', 'the_blight', 'rare', 'Umbra Salts', 'アンブラ塩', 408],
  ['blighted_crow', 'the_blight', 'rare', 'Blighted Crow', '腐敗したカラス', 411],
  ['adrenaline_vial', 'the_blight', 'rare', 'Adrenaline Vial', 'アドレナリンの小瓶', 412],
  ['vigo_s_journal', 'the_blight', 'very_rare', "Vigo's Journal", 'ヴィゴの日記', 413],
  ['alchemist_s_ring', 'the_blight', 'very_rare', "Alchemist's Ring", '錬金術師の指輪', 416],
  ['iridescent_blight_tag', 'the_blight', 'ultra_rare', 'Iridescent Blight Tag', '玉虫色のブライトタグ', 417],
  ['compound_thirty_three', 'the_blight', 'ultra_rare', 'Compound Thirty-Three', '化合物No.33', 418],

  // The Twins
  ['toy_sword', 'the_twins', 'common', 'Toy Sword', 'おもちゃの剣', 419],
  ['tiny_fingernail', 'the_twins', 'common', 'Tiny Fingernail', '小さな爪', 420],
  ['madeleine_s_glove', 'the_twins', 'uncommon', "Madeleine's Glove", 'マドレーヌの手袋', 423],
  ['stale_biscuit', 'the_twins', 'rare', 'Stale Biscuit', '湿気たビスケット', 429],
  ['spinning_top', 'the_twins', 'very_rare', 'Spinning Top', '独楽', 434],
  ['iridescent_pendant', 'the_twins', 'ultra_rare', 'Iridescent Pendant', '玉虫色のペンダント', 438],

  // The Trickster
  ['trick_pouch', 'the_trickster', 'common', 'Trick Pouch', 'トリックポーチ', 439],
  ['tequila_moonrock', 'the_trickster', 'uncommon', 'Tequila Moonrock', 'テキーラムーンロック', 443],
  ['melodious_murder', 'the_trickster', 'rare', 'Melodious Murder', 'メロディアス・マーダー', 448],
  ['trick_blades', 'the_trickster', 'very_rare', 'Trick Blades', 'トリックナイフ', 453],
  ['iridescent_photocard', 'the_trickster', 'ultra_rare', 'Iridescent Photocard', '玉虫色のフォトカード', 457],

  // The Nemesis
  ['visitor_wristband', 'the_nemesis', 'common', 'Visitor Wristband', '来客用リストバンド', 459],
  ['marvin_s_blood', 'the_nemesis', 'uncommon', "Mikhail's Eye", 'ミハイルの目', 464],
  ['t_virus_sample', 'the_nemesis', 'rare', 'T-Virus Sample', 'T-ウイルスサンプル', 469],
  ['ne_a_parasite', 'the_nemesis', 'very_rare', 'NE-α Parasite', 'NE-α寄生体', 473],
  ['iridescent_umbrella_badge', 'the_nemesis', 'ultra_rare', 'Iridescent Umbrella Badge', '玉虫色のアンブレラバッジ', 478],

  // The Cenobite
  ['leather_strip', 'the_cenobite', 'common', 'Leather Strip', '革ひも', 479],
  ['wriggling_maggots', 'the_cenobite', 'uncommon', 'Wriggling Maggots', 'うごめくウジ虫', 483],
  ['torture_pillar', 'the_cenobite', 'rare', 'Torture Pillar', '拷問柱', 488],
  ['original_pain', 'the_cenobite', 'very_rare', 'Original Pain', '原初の苦痛', 493],
  ['impaling_wire', 'the_cenobite', 'very_rare', 'Impaling Wire', '串刺しの針金', 494],
  ['engineer_s_fang', 'the_cenobite', 'ultra_rare', "Engineer's Fang", '技術者の牙', 498],

  // The Artist
  ['thick_tar', 'the_artist', 'common', 'Thick Tar', '濃いタール', 500],
  ['festering_carrion', 'the_artist', 'uncommon', 'Velvet Fabric', 'ベルベットの布地', 503],
  ['silver_bell', 'the_artist', 'rare', 'Silver Bell', '銀の鐘', 509],
  ['severed_tongue', 'the_artist', 'very_rare', 'Severed Tongue', '切断された舌', 513],
  ['severed_hands', 'the_artist', 'very_rare', 'Severed Hands', '切断された手', 514],
  ['iridescent_feather', 'the_artist', 'ultra_rare', 'Iridescent Feather', '玉虫色の羽', 517],

  // The Onryo
  ['old_newspaper', 'the_onryo', 'common', 'Old Newspaper', '古新聞', 520],
  ['yoichi_s_fishing_net', 'the_onryo', 'uncommon', "Yoichi's Fishing Net", '陽一の漁網', 523],
  ['well_water', 'the_onryo', 'rare', 'Well Water', '井戸水', 528],
  ['telephone', 'the_onryo', 'very_rare', 'Telephone', '電話機', 534],
  ['iridescent_videotape', 'the_onryo', 'ultra_rare', 'Iridescent Videotape', '玉虫色のビデオテープ', 538],

  // The Dredge
  ['wooden_plank', 'the_dredge', 'common', 'Wooden Plank', '木の板', 539],
  ['haddie_s_calendar', 'the_dredge', 'uncommon', "Haddie's Calendar", 'ハディのカレンダー', 544],
  ['worry_stone', 'the_dredge', 'rare', 'Worry Stone', 'お守り石', 548],
  ['lavalier_microphone', 'the_dredge', 'very_rare', 'Lavalier Microphone', 'ピンマイク', 554],
  ['iridescent_wooden_plank', 'the_dredge', 'ultra_rare', 'Iridescent Wooden Plank', '玉虫色の木の板', 558],

  // The Mastermind
  ['jewel_beetle', 'the_mastermind', 'common', 'Jewel Beetle', 'タマムシ', 559],
  ['unicorn_medallion', 'the_mastermind', 'common', 'Unicorn Medallion', 'ユニコーンのメダル', 560],
  ['loose_crank', 'the_mastermind', 'uncommon', 'Loose Crank', '緩んだクランク', 563],
  ['leather_gloves', 'the_mastermind', 'uncommon', 'Leather Gloves', '革の手袋', 564],
  ['portable_safe', 'the_mastermind', 'rare', 'Portable Safe', 'ポータブルセーフ', 568],
  ['dark_sunglasses', 'the_mastermind', 'very_rare', 'Dark Sunglasses', '黒いサングラス', 573],
  ['lab_photo', 'the_mastermind', 'ultra_rare', 'Lab Photo', '研究所の写真', 577],
  ['iridescent_uroboros_vial', 'the_mastermind', 'ultra_rare', 'Iridescent Uroboros Vial', '玉虫色のウロボロス小瓶', 578],

  // The Knight
  ['map_of_the_realm', 'the_knight', 'common', 'Map of the Realm', '領土の地図', 581],
  ['call_to_arms', 'the_knight', 'uncommon', 'Call to Arms', '招集の合図', 586],
  ['grim_iron_mask', 'the_knight', 'rare', 'Grim Iron Mask', '冷酷な鉄仮面', 590],
  ['blacksmith_s_hammer', 'the_knight', 'very_rare', "Blacksmith's Hammer", '鍛冶屋のハンマー', 596],
  ['iridescent_company_banner', 'the_knight', 'ultra_rare', 'Iridescent Company Banner', '玉虫色の中隊旗', 598],

  // The Skull Merchant
  ['ultrasonic_speaker', 'the_skull_merchant', 'common', 'Ultrasonic Speaker', '超音波スピーカー', 599],
  ['stereo_remote_mic', 'the_skull_merchant', 'uncommon', 'Stereo Remote Mic', 'ステレオリモートマイク', 603],
  ['vital_targeting_processor', 'the_skull_merchant', 'rare', 'Vital Targeting Processor', 'バイタル照準プロセッサー', 608],
  ['geographical_readout', 'the_skull_merchant', 'very_rare', 'Geographical Readout', '地形読み出し装置', 614],
  ['iridescent_unpublished_manuscript', 'the_skull_merchant', 'ultra_rare', 'Iridescent Unpublished Manuscript', '玉虫色の未公開原稿', 618],

  // The Singularity
  ['broken_security_key', 'the_singularity', 'common', 'Broken Security Key', '壊れたセキュリティキー', 622],
  ['android_arm', 'the_singularity', 'uncommon', 'Android Arm', 'アンドロイドの腕', 627],
  ['soma_family_photo', 'the_singularity', 'rare', 'Hyperawareness Spray', '過覚醒スプレー', 631],
  ['crew_manifest', 'the_singularity', 'very_rare', 'Crew Manifest', '乗組員名簿', 636],
  ['denied_requisition_form', 'the_singularity', 'ultra_rare', 'Denied Requisition Form', '却下された申請書', 638],

  // The Xenomorph
  ['cereal_rations', 'the_xenomorph', 'common', 'Cereal Rations', 'シリアル携帯食', 642],
  ['brett_s_cap', 'the_xenomorph', 'uncommon', "Brett's Cap", 'ブレットの帽子', 646],
  ['emergency_helmet', 'the_xenomorph', 'rare', 'Emergency Helmet', '緊急用ヘルメット', 652],
  ['harpoon_gun', 'the_xenomorph', 'very_rare', 'Harpoon Gun', 'ハープーンガン', 655],
  ['acidic_blood', 'the_xenomorph', 'ultra_rare', 'Acidic Blood', '酸性の血液', 658],

  // The Good Guy
  ['tiny_scalpel', 'the_good_guy', 'common', 'Tiny Scalpel', '小さなメス', 659],
  ['jump_rope', 'the_good_guy', 'uncommon', 'Jump Rope', '縄跳び', 664],
  ['yardstick', 'the_good_guy', 'rare', 'Yardstick', '物差し', 668],
  ['straight_razor', 'the_good_guy', 'very_rare', 'Straight Razor', '西洋剃刀', 673],
  ['iridescent_amulet', 'the_good_guy', 'ultra_rare', 'Iridescent Amulet', '玉虫色のアミュレット', 677],

  // The Unknown
  ['sketch_attempt', 'the_unknown', 'common', 'Sketch Attempt', 'スケッチの試み', 679],
  ['slashed_backpack', 'the_unknown', 'uncommon', 'Slashed Backpack', '切り裂かれたバックパック', 684],
  ['vanishing_box', 'the_unknown', 'rare', 'Vanishing Box', '消失の箱', 688],
  ['serum_vial', 'the_unknown', 'very_rare', 'Serum Vial', '血清の小瓶', 693],
  ['iridescent_oss_report', 'the_unknown', 'ultra_rare', 'Iridescent OSS Report', '玉虫色のOSS報告書', 697],

  // The Lich
  ['crystal_ball', 'the_lich', 'common', 'Crystal Ball', '水晶玉', 699],
  ['glass_eye', 'the_lich', 'uncommon', 'Glass Eye', '義眼', 703],
  ['boots_of_speed', 'the_lich', 'rare', 'Boots of Speed', '俊足のブーツ', 708],
  ['cloak_of_invisibility', 'the_lich', 'very_rare', 'Cloak of Invisibility', '透明化のマント', 714],
  ['iridescent_book_of_vile_darkness', 'the_lich', 'ultra_rare', 'Iridescent Book of Vile Darkness', '玉虫色の不浄なる暗黒の書', 717],

  // The Dark Lord
  ['cerberus_talon', 'the_dark_lord', 'common', 'Cerberus Talon', 'ケルベロスの鉤爪', 719],
  ['blood_filled_goblet', 'the_dark_lord', 'uncommon', 'Blood-Filled Goblet', '血に満ちた杯', 723],
  ['force_of_echo', 'the_dark_lord', 'rare', 'Force of Echo', 'エコーの力', 728],
  ['lapis_lazuli', 'the_dark_lord', 'very_rare', 'Lapis Lazuli', 'ラピスラズリ', 734],
  ['alucard_s_shield', 'the_dark_lord', 'ultra_rare', "Alucard's Shield", 'アルカードの盾', 737],

  // The Houndmaster
  ['creature_s_bone', 'the_houndmaster', 'common', "Creature's Bone", '生き物の骨', 739],
  ['barley_meal', 'the_houndmaster', 'uncommon', 'Barley Meal', '大麦の餌', 743],
  ['spiked_collar', 'the_houndmaster', 'rare', 'Spiked Collar', 'スパイク付き首輪', 749],
  ['gunpowder_tin', 'the_houndmaster', 'very_rare', 'Gunpowder Tin', '火薬缶', 753],
  ['iridescent_wheel_handle', 'the_houndmaster', 'ultra_rare', 'Iridescent Wheel Handle', '玉虫色の舵輪', 757],

  // The Ghoul
  ['anteiku_apron', 'the_ghoul', 'common', 'Anteiku Apron', 'あんていくのエプロン', 759],
  ['hide_s_headphones', 'the_ghoul', 'uncommon', "Hide's Headphones", 'ヒデのヘッドホン', 765],
  ['rize_s_glasses', 'the_ghoul', 'rare', "Rize's Glasses", 'リゼの眼鏡', 772],
  ['ccg_id_card', 'the_ghoul', 'very_rare', 'CCG ID Card', 'CCG職員証', 773],
  ['iridescent_eye_patch', 'the_ghoul', 'ultra_rare', 'Iridescent Eye Patch', '玉虫色の眼帯', 777],
];

export const POWER_ADDONS: Record<string, PowerAddonEntity> = Object.fromEntries(
  POWER_ADDON_SEEDS.map(([slug, killerSlug, rarity, en, ja, legacyBbdGlobalId]) => {
    const killer = KILLERS[killerSlug]!;
    return [
      slug,
      {
        slug,
        killerSlug,
        rarity,
        chapterSlug: killer.chapterSlug,
        releaseDate: killer.releaseDate,
        names: { en, ja },
        legacyBbdGlobalId,
        iconKey: `power_addons/${killerSlug}/${slug}.webp`,
      } satisfies PowerAddonEntity,
    ];
  }),
);
