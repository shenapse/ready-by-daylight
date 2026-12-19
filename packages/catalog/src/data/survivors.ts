import type { SurvivorEntity } from '../types.js';
import { CHAPTERS } from './chapters.js';

interface SurvivorSeed {
  slug: string;
  chapterSlug: string;
  en: string;
  ja: string;
}

const SURVIVOR_SEEDS: SurvivorSeed[] = [
  { slug: 'dwight_fairfield', chapterSlug: 'base_game', en: 'Dwight Fairfield', ja: 'ドワイト・フェアフィールド' },
  { slug: 'meg_thomas', chapterSlug: 'base_game', en: 'Meg Thomas', ja: 'メグ・トーマス' },
  { slug: 'claudette_morel', chapterSlug: 'base_game', en: 'Claudette Morel', ja: 'クローデット・モレル' },
  { slug: 'jake_park', chapterSlug: 'base_game', en: 'Jake Park', ja: 'ジェイク・パーク' },
  { slug: 'nea_karlsson', chapterSlug: 'chapter_1', en: 'Nea Karlsson', ja: 'ネア・カールソン' },
  { slug: 'laurie_strode', chapterSlug: 'chapter_2', en: 'Laurie Strode', ja: 'ローリー・ストロード' },
  { slug: 'ace_visconti', chapterSlug: 'chapter_3', en: 'Ace Visconti', ja: 'エース・ヴィスコンティ' },
  { slug: 'bill_overbeck', chapterSlug: 'paragraph_1', en: 'William "Bill" Overbeck', ja: 'ウィリアム・“ビル”・オーバーベック' },
  { slug: 'feng_min', chapterSlug: 'chapter_4', en: 'Feng Min', ja: 'フェン・ミン' },
  { slug: 'david_king', chapterSlug: 'chapter_5', en: 'David King', ja: 'デイビッド・キング' },
  { slug: 'quentin_smith', chapterSlug: 'chapter_6', en: 'Quentin Smith', ja: 'クエンティン・スミス' },
  { slug: 'david_tapp', chapterSlug: 'chapter_7', en: 'Detective David Tapp', ja: 'タップ刑事' },
  { slug: 'kate_denson', chapterSlug: 'chapter_8', en: 'Kate Denson', ja: 'ケイト・デンソン' },
  { slug: 'adam_francis', chapterSlug: 'chapter_9', en: 'Adam Francis', ja: 'アダム・フランシス' },
  { slug: 'jeff_johansen', chapterSlug: 'chapter_10', en: 'Jeff Johansen', ja: 'ジェフ・ヨハンセン' },
  { slug: 'jane_romero', chapterSlug: 'chapter_11', en: 'Jane Romero', ja: 'ジェーン・ロメロ' },
  { slug: 'ash_williams', chapterSlug: 'paragraph_3', en: 'Ashley J. Williams', ja: 'アッシュ・J・ウィリアムズ' },
  { slug: 'nancy_wheeler', chapterSlug: 'chapter_13', en: 'Nancy Wheeler', ja: 'ナンシー・ウィーラー' },
  { slug: 'steve_harrington', chapterSlug: 'chapter_13', en: 'Steve Harrington', ja: 'スティーブ・ハリントン' },
  { slug: 'yui_kimura', chapterSlug: 'chapter_14', en: 'Yui Kimura', ja: '木村 結衣' },
  { slug: 'zarina_kassir', chapterSlug: 'chapter_15', en: 'Zarina Kassir', ja: 'ザリーナ・カッシル' },
  { slug: 'cheryl_mason', chapterSlug: 'chapter_16', en: 'Cheryl Mason', ja: 'シェリル・メイソン' },
  { slug: 'felix_richter', chapterSlug: 'chapter_17', en: 'Felix Richter', ja: 'フェリックス・リクター' },
  { slug: 'elodie_rakoto', chapterSlug: 'chapter_18', en: 'Élodie Rakoto', ja: 'エロディ・ラコト' },
  { slug: 'yun_jin_lee', chapterSlug: 'chapter_19', en: 'Yun-Jin Lee', ja: 'リー・ユンジン' },
  { slug: 'jill_valentine', chapterSlug: 'chapter_20', en: 'Jill Valentine', ja: 'ジル・バレンタイン' },
  { slug: 'leon_s_kennedy', chapterSlug: 'chapter_20', en: 'Leon S. Kennedy', ja: 'レオン・S・ケネディ' },
  { slug: 'mikaela_reid', chapterSlug: 'paragraph_4', en: 'Mikaela Reid', ja: 'ミカエラ・リード' },
  { slug: 'jonah_vasquez', chapterSlug: 'chapter_22', en: 'Jonah Vasquez', ja: 'ジョナ・バスケス' },
  { slug: 'yoichi_asakawa', chapterSlug: 'chapter_23', en: 'Yoichi Asakawa', ja: '浅川 陽一' },
  { slug: 'haddie_kaur', chapterSlug: 'chapter_24', en: 'Haddie Kaur', ja: 'ハディ・カウル' },
  { slug: 'ada_wong', chapterSlug: 'chapter_25', en: 'Ada Wong', ja: 'エイダ・ウォン' },
  { slug: 'rebecca_chambers', chapterSlug: 'chapter_25', en: 'Rebecca Chambers', ja: 'レベッカ・チェンバース' },
  { slug: 'vittorio_toscano', chapterSlug: 'chapter_26', en: 'Vittorio Toscano', ja: 'ビットリオ・トスカーノ' },
  { slug: 'thalita_lyra', chapterSlug: 'chapter_27', en: 'Thalita Lyra', ja: 'タリータ・リーラ' },
  { slug: 'renato_lyra', chapterSlug: 'chapter_27', en: 'Renato Lyra', ja: 'レナート・リーラ' },
  { slug: 'gabriel_soma', chapterSlug: 'chapter_28', en: 'Gabriel Soma', ja: 'ガブリエル・ソーマ' },
  { slug: 'nicolas_cage', chapterSlug: 'paragraph_5', en: 'Nicolas Cage', ja: 'ニコラス・ケイジ' },
  { slug: 'ellen_ripley', chapterSlug: 'chapter_29', en: 'Ellen Ripley', ja: 'エレン・リプリー' },
  { slug: 'alan_wake', chapterSlug: 'paragraph_6', en: 'Alan Wake', ja: 'アラン・ウェイク' },
  { slug: 'sable_ward', chapterSlug: 'chapter_31', en: 'Sable Ward', ja: 'セーブル・ウォード' },
  { slug: 'aestri_yazar', chapterSlug: 'chapter_32', en: 'Aestri Yazar', ja: 'エストリ・ヤザール' },
  { slug: 'lara_croft', chapterSlug: 'paragraph_7', en: 'Lara Croft', ja: 'ララ・クロフト' },
  { slug: 'trevor_belmont', chapterSlug: 'chapter_33', en: 'Trevor Belmont', ja: 'トレバー・ベルモンド' },
  { slug: 'taurie_cain', chapterSlug: 'chapter_34', en: 'Taurie Cain', ja: 'トーリ・ケイン' },
];

export const SURVIVORS: Record<string, SurvivorEntity> = Object.fromEntries(
  SURVIVOR_SEEDS.map((seed) => {
    const chapter = CHAPTERS[seed.chapterSlug]!;
    return [
      seed.slug,
      {
        slug: seed.slug,
        chapterSlug: seed.chapterSlug,
        releaseDate: chapter.releaseDate,
        names: { en: seed.en, ja: seed.ja },
        legacyBbdId: seed.en,
        iconKey: `survivors/${seed.slug}.webp`,
      } satisfies SurvivorEntity,
    ];
  }),
);
