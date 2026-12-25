import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getCatalog, type LocaleAliases, PERK_FORMER_NAMES, PERK_NAMES } from '../src/index.js';
import { validateLocaleAliases } from '../src/locales/index.js';
import { buildVocabulary, type GeneratedData } from '../src/scripts/sync-data.js';
import {
  formatAliases,
  mergeAliases,
  mergeLocaleNames,
  readingNotices,
  readVocabulary,
  type VocabularyEntities,
} from '../src/scripts/vocabulary-sync.js';

let dir: string;

beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'vocabulary-'));
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

const write = async (file: string, data: unknown) => {
  const target = path.join(dir, file);
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.writeFile(target, JSON.stringify(data));
};

const entities = (some: Partial<VocabularyEntities>): VocabularyEntities => ({
  chapters: [],
  killers: [],
  survivors: [],
  perks: [],
  items: [],
  itemAddons: [],
  powerAddons: [],
  offerings: [],
  maps: [],
  ...some,
});

const killers = entities({
  killers: [
    { slug: 'the_nurse', names: { en: 'The Nurse' } },
    { slug: 'the_hag', names: { en: 'The Hag' } },
  ],
});
const alias = (slug: string, text: string, locale = 'en') => ({ category: 'killer' as const, slug, locale, alias: text });

describe('reading the names of dbd-assets', () => {
  it('finds the entities of every section', async () => {
    const all: VocabularyEntities = {
      chapters: [
        { slug: 'chapter_1', names: { en: 'The Last Breath' } },
        { slug: 'chapter_3', names: { en: 'Of Flesh and Mud' } },
      ],
      killers: [{ slug: 'the_nurse', names: { en: 'The Nurse' } }],
      survivors: [{ slug: 'bill_overbeck', names: { en: 'William "Bill" Overbeck' } }],
      perks: [
        { slug: 'same_k', role: 'killer', names: { en: 'Same' } },
        { slug: 'same_s', role: 'survivor', names: { en: 'Same' } },
      ],
      items: [{ slug: 'toolbox', itemType: 'toolbox', names: { en: 'Toolbox' } }],
      itemAddons: [{ slug: 'scraps', itemType: 'toolbox', names: { en: 'Scraps' } }],
      powerAddons: [{ slug: 'bell', killerSlug: 'the_wraith', names: { en: 'A “Bell”' } }],
      offerings: [{ slug: 'cut_coin', names: { en: 'Cut Coin' } }],
      maps: [{ slug: 'asylum', names: { en: "Father's Asylum" } }],
    };
    const keys: Record<string, string[]> = {
      chapters: ['the-last-breath-chapter', 'of-flesh-and-mud'],
      killers: ['the-nurse'],
      survivors: ['william-bill-overbeck'],
      'perks-killer': ['same'],
      'perks-survivor': ['same'],
      'addons-item': ['toolbox/scraps'],
      'addons-power': ['the-wraith/a-bell'],
      offerings: ['cut-coin'],
      maps: ['father-s-asylum'],
    };
    for (const [file, slugs] of Object.entries(keys)) {
      await write(`data/entities/${file}.json`, Object.fromEntries(slugs.map((slug) => [slug, {}])));
      await write(`data/i18n/ko/${file}.json`, Object.fromEntries(slugs.map((slug) => [slug, `${file}:${slug}`])));
    }
    await write('data/entities/items.json', { toolbox: { variants: { toolbox: {} } } });
    await write('data/i18n/ko/items.json', { toolbox: 'the type' });
    await write('data/i18n/ko/item-variants.json', { 'toolbox/toolbox': 'the item' });
    await write('data/i18n/xx/killers.json', { 'the-nurse': 'x' });

    const { names, notices } = await readVocabulary(dir, all);
    expect(names).toEqual({
      ko: {
        chapters: { chapter_1: 'chapters:the-last-breath-chapter', chapter_3: 'chapters:of-flesh-and-mud' },
        killers: { the_nurse: 'killers:the-nurse' },
        survivors: { bill_overbeck: 'survivors:william-bill-overbeck' },
        perks: { same_k: 'perks-killer:same', same_s: 'perks-survivor:same' },
        items: { toolbox: 'the item' },
        itemAddons: { scraps: 'addons-item:toolbox/scraps' },
        powerAddons: { bell: 'addons-power:the-wraith/a-bell' },
        offerings: { cut_coin: 'offerings:cut-coin' },
        maps: { asylum: 'maps:father-s-asylum' },
      },
    });
    expect(notices).toEqual([expect.stringContaining('"xx"')]);
  });

  it('takes the name of a translation with aliases, and ignores blank ones', async () => {
    await write('data/entities/killers.json', { 'the-nurse': {}, 'the-hag': {} });
    await write('data/i18n/ja/killers.json', { 'the-nurse': { name: 'ナース', aliases: ['看護婦'] }, 'the-hag': ' ' });
    const { names, aliases } = await readVocabulary(dir, killers);
    expect(names.ja!.killers).toEqual({ the_nurse: 'ナース' });
    expect(aliases).toEqual([alias('the_nurse', '看護婦', 'ja')]);
  });
});

describe('merging names into a locale file', () => {
  it('updates and adds names, and keeps those dbd-assets does not have', () => {
    const { names, added, changed } = mergeLocaleNames(
      { killers: { the_hag: 'local', the_nurse: 'old' }, maps: {} },
      { killers: { the_nurse: 'new' } },
      killers,
    );
    expect(names.killers).toEqual({ the_nurse: 'new', the_hag: 'local' });
    expect(Object.keys(names.killers!)).toEqual(['the_nurse', 'the_hag']);
    expect([added, changed]).toEqual([0, 1]);
  });

  it('does not repeat generated entries, but updates one the file names', () => {
    const generated = { killers: new Set(['the_nurse', 'the_hag']) };
    const incoming = { killers: { the_nurse: 'new', the_hag: 'new' } };
    expect(mergeLocaleNames({ killers: { the_hag: 'old' } }, incoming, killers, generated).names.killers).toEqual({
      the_hag: 'new',
    });
  });
});

describe('reading the aliases of dbd-assets', () => {
  it('reads both lists, files per language and optional files, and reports the rest', async () => {
    await write('data/entities/killers.json', { 'the-nurse': {}, 'the-hag': {} });
    await write('data/entities/items.json', { toolbox: { variants: { toolbox: {} } } });
    await write('data/aliases/killers.json', {
      'the-nurse': { aliases: ['Sally'], abbreviations: ['N'] },
      'the-hag': 'Lisa',
      'the-nobody': { aliases: ['Nobody'] },
    });
    await write('data/aliases/items.json', { 'toolbox/toolbox': { aliases: ['Tools'] } });
    await write('data/aliases/ko/killers.json', { 'the-nurse': { aliases: ['샐리'] } });
    await write('data/aliases/xx/killers.json', {});
    await write('data/aliases/other.json', {});
    const { aliases, notices } = await readVocabulary(dir, {
      ...killers,
      items: [{ slug: 'toolbox', itemType: 'toolbox', names: { en: 'Toolbox' } }],
    });
    expect(aliases).toEqual([
      { category: 'item', slug: 'toolbox', locale: 'en', alias: 'Tools' },
      alias('the_nurse', 'Sally'),
      alias('the_nurse', 'N'),
      alias('the_nurse', '샐리', 'ko'),
    ]);
    expect(notices).toEqual([
      expect.stringContaining('"the-hag"'),
      expect.stringContaining('"the-nobody"'),
      expect.stringContaining('other.json'),
      expect.stringContaining('"xx"'),
    ]);
  });

  it('works without any alias files', async () => {
    expect(await readVocabulary(dir, killers)).toEqual({ names: {}, aliases: [], notices: [] });
  });
});

describe('merging aliases', () => {
  it('only adds, and leaves out what is there or repeats a name', () => {
    const current = { en: { killer: { the_nurse: ['local', 'sally_smithson'] } } };
    const incoming = [
      alias('the_nurse', 'Sally Smithson'),
      alias('the_nurse', 'the nurse'),
      alias('the_nurse', 'Sally'),
      alias('the_nurse', 'SALLY'),
      alias('the_hag', 'ハグ', 'ja'),
      alias('the_hag', '沼のハグ', 'ja'),
    ];
    const names = { ja: { killers: { the_hag: 'ハグ' } } };
    const { aliases, added, notices } = mergeAliases(current, incoming, killers, names);
    expect(aliases).toEqual({
      en: { killer: { the_nurse: ['local', 'sally_smithson', 'Sally'] } },
      ja: { killer: { the_hag: ['沼のハグ'] } },
    });
    expect([added, notices]).toEqual([2, []]);
    expect(current.en.killer.the_nurse).toHaveLength(2);
    expect(mergeAliases(aliases, incoming, killers, names)).toEqual({ aliases, added: 0, notices: [] });
  });

  it.each([
    ['an alias of another entity', alias('the_hag', 'Local!'), 'already means the_nurse'],
    ['the name of another entity', alias('the_hag', 'The Nurse'), 'already means the_nurse'],
    ['a recorded name of another entity', alias('the_hag', 'Fórmer'), 'already means the_nurse'],
  ])('skips %s with a notice', (_what, incoming, message) => {
    const current = { en: { killer: { the_nurse: ['local'] } } };
    const result = mergeAliases(current, [incoming], killers, {}, (_category, slug) =>
      slug === 'the_nurse' ? ['Former'] : [],
    );
    expect(result).toEqual({ aliases: current, added: 0, notices: [expect.stringContaining(message)] });
  });

  it('gives an alias of several entities to none of them, whatever the order', () => {
    const both = [alias('the_nurse', 'Witch'), alias('the_hag', 'witch')];
    for (const incoming of [both, [...both].reverse()]) {
      const { aliases, notices } = mergeAliases({ en: {} }, incoming, killers, {});
      expect(aliases).toEqual({ en: {} });
      expect(notices).toHaveLength(2);
    }
  });
});

describe('the files of the catalog', () => {
  const dataDir = fileURLToPath(new URL('../data', import.meta.url));
  const catalog = getCatalog();
  const readData = async (file: string) => JSON.parse(await fs.readFile(path.join(dataDir, file), 'utf8'));
  const build = async () => {
    const data = (await readData('dbd-assets.generated.json')) as GeneratedData;
    return buildVocabulary(dir, data, PERK_NAMES as Record<string, string[]>, PERK_FORMER_NAMES as never);
  };

  it('are written in the format the sync keeps', async () => {
    for (const file of await fs.readdir(path.join(dataDir, 'aliases'))) {
      const text = await fs.readFile(path.join(dataDir, 'aliases', file), 'utf8');
      expect(formatAliases(JSON.parse(text)), file).toBe(text);
    }
  });

  it('stay valid with hostile aliases, and never include the readings', async () => {
    await write('data/entities/killers.json', { 'the-nurse': {}, 'the-hag': {} });
    await write('data/entities/perks-survivor.json', { 'dead-hard': {}, 'sprint-burst': {} });
    await write('data/i18n/ko/killers.json', { 'the-nurse': '새 이름' });
    await write('data/aliases/killers.json', {
      'the-nurse': { aliases: ['Nurse', 'The Hag', 'wesker', 'Twice', 'Brand New Alias'] },
      'the-hag': { aliases: ['twice', '!!!'] },
    });
    await write('data/aliases/perks-survivor.json', { 'sprint-burst': { abbreviations: ['DH', 'Adrenaline'] } });
    await write('data/aliases/th/killers.json', { 'the-nurse': { aliases: ['ชื่อเล่น'] } });

    const { files, notices } = await build();
    expect(Object.keys(files).sort()).toEqual(['aliases/en.json', 'aliases/th.json', 'locales/ko.json']);
    const before = (await readData('aliases/en.json')) as LocaleAliases;
    const after = JSON.parse(files['aliases/en.json']!) as LocaleAliases;
    expect(after).toEqual({
      ...before,
      killer: { ...before.killer, the_nurse: [...before.killer!.the_nurse!, 'Brand New Alias'] },
    });
    expect(validateLocaleAliases(catalog, { en: after, th: JSON.parse(files['aliases/th.json']!) })).toEqual([]);
    const ko = JSON.parse(files['locales/ko.json']!);
    const koBefore = await readData('locales/ko.json');
    expect(ko).toEqual({ ...koBefore, killers: { ...koBefore.killers, the_nurse: '새 이름' } });
    expect(notices).toHaveLength(6);
  });

  it('are not written when nothing is new', async () => {
    expect(await build()).toMatchObject({ files: {}, notices: [] });
  });
});

describe('readings after names changed', () => {
  it('names the ones to remove and to add, in the sections the file covers', () => {
    const notices = readingNotices('ja', { 鬼: 'おに', 旧名: 'きゅうめい' }, { killers: ['鬼', '新名', 'ナース'], maps: ['地図'] });
    expect(notices).toEqual([expect.stringContaining('Remove "旧名"'), expect.stringContaining('Add a reading of "新名"')]);
  });
});
