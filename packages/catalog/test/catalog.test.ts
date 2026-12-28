import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  ITEM_TYPES,
  RARITIES,
  SUPPORTED_GAME_LOCALES,
  buildIconManifest,
  findClosestEntitySlugs,
  getCatalog,
  getEntitySvgDataUri,
  getLocaleDictionary,
  renderEntityIconSvg,
  resolveEntityName,
  resolveLegacyBbdSlug,
  resolveLocalizedText,
  searchCatalog,
  validateCatalogLocales,
} from '../src/index.js';
import {
  copyDbdAsset,
  dbdAssetCandidates,
  needsDbdAsset,
  planDbdAssetCopy,
} from '../src/scripts/dbd-assets.js';

describe('@rbd/catalog — master game catalog integrity', () => {
  const catalog = getCatalog();

  it('contains rich competitive Dead by Daylight game entities', () => {
    expect(Object.keys(catalog.chapters).length).toBeGreaterThanOrEqual(35);
    expect(Object.keys(catalog.killers).length).toBeGreaterThanOrEqual(38);
    expect(Object.keys(catalog.survivors).length).toBeGreaterThanOrEqual(30);
    expect(Object.keys(catalog.perks).length).toBeGreaterThanOrEqual(150);
    expect(Object.keys(catalog.items).length).toBeGreaterThanOrEqual(18);
    expect(Object.keys(catalog.itemAddons).length).toBeGreaterThanOrEqual(45);
    expect(Object.keys(catalog.powerAddons).length).toBeGreaterThanOrEqual(200);
    expect(Object.keys(catalog.offerings).length).toBeGreaterThanOrEqual(35);
    expect(Object.keys(catalog.maps).length).toBeGreaterThanOrEqual(35);
  });

  it('is locked to the 2026.9.30 game data from dbd-assets', () => {
    expect(catalog.version).toBe('2026.9.30');
    expect(catalog.versions).toEqual(['2026.9.30']);
    // The Slasher came with the Jason chapter, the latest chapter by then is Chorus of Sin.
    expect(catalog.killers.the_slasher).toMatchObject({ chapterSlug: 'jason', powerNames: { en: 'Omnipresent Evil' } });
    expect(catalog.killers.the_slasher!.names.ja).toBeTruthy();
    expect(catalog.powerAddons.coroner_s_coffee?.killerSlug).toBe('the_slasher');
    expect(Object.values(catalog.chapters).at(-1)).toMatchObject({ slug: 'chorus_of_sin', releaseDate: '2026-08-25' });
    // Released later, on 2026-11-24
    expect(catalog.killers.the_terrifier).toBeUndefined();
    expect(catalog.perks.will_to_live).toMatchObject({ role: 'survivor', names: { en: 'Will to Live' } });
    expect(catalog.maps.dead_sands?.names.en).toBe('Dead Sands');
  });

  it('has strictly monotonic chapter ordering and valid YYYY-MM-DD release dates', () => {
    const chapters = Object.values(catalog.chapters).sort((a, b) => a.order - b.order);
    expect(chapters[0]?.slug).toBe('base_game');
    expect(chapters[0]?.order).toBe(0);
    expect(chapters[0]?.releaseDate).toBe('2016-06-14');

    const seenOrders = new Set<number>();
    for (const ch of chapters) {
      expect(seenOrders.has(ch.order)).toBe(false);
      seenOrders.add(ch.order);
      expect(ch.releaseDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    expect(catalog.chapters.chapter_34).toBeDefined();
  });

  it('maintains 100% referential integrity for chapterSlug, killerSlug, and ownerSlug', () => {
    const chapterSlugs = new Set(Object.keys(catalog.chapters));
    const killerSlugs = new Set(Object.keys(catalog.killers));
    const survivorSlugs = new Set(Object.keys(catalog.survivors));

    for (const killer of Object.values(catalog.killers)) {
      expect(chapterSlugs.has(killer.chapterSlug), `killer ${killer.slug}`).toBe(true);
      expect(killer.releaseDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }

    for (const survivor of Object.values(catalog.survivors)) {
      expect(chapterSlugs.has(survivor.chapterSlug), `survivor ${survivor.slug}`).toBe(true);
    }

    for (const perk of Object.values(catalog.perks)) {
      expect(chapterSlugs.has(perk.chapterSlug), `perk ${perk.slug}`).toBe(true);
      if (perk.ownerSlug) {
        if (perk.role === 'killer') {
          expect(killerSlugs.has(perk.ownerSlug), `perk ${perk.slug} owner ${perk.ownerSlug}`).toBe(
            true,
          );
        } else {
          expect(
            survivorSlugs.has(perk.ownerSlug),
            `perk ${perk.slug} owner ${perk.ownerSlug}`,
          ).toBe(true);
        }
      }
    }

    for (const item of Object.values(catalog.items)) {
      expect(chapterSlugs.has(item.chapterSlug), `item ${item.slug}`).toBe(true);
      expect(ITEM_TYPES).toContain(item.itemType);
      expect(RARITIES).toContain(item.rarity);
    }

    for (const addon of Object.values(catalog.itemAddons)) {
      expect(chapterSlugs.has(addon.chapterSlug), `itemAddon ${addon.slug}`).toBe(true);
      expect(ITEM_TYPES).toContain(addon.itemType);
    }

    for (const addon of Object.values(catalog.powerAddons)) {
      expect(chapterSlugs.has(addon.chapterSlug), `powerAddon ${addon.slug}`).toBe(true);
      expect(killerSlugs.has(addon.killerSlug), `powerAddon ${addon.slug}`).toBe(true);
    }

    for (const offering of Object.values(catalog.offerings)) {
      expect(chapterSlugs.has(offering.chapterSlug), `offering ${offering.slug}`).toBe(true);
    }

    for (const map of Object.values(catalog.maps)) {
      expect(chapterSlugs.has(map.chapterSlug), `map ${map.slug}`).toBe(true);
    }
  });

  it('provides power add-ons across all standard rarities for every killer', () => {
    const standardRarities = ['common', 'uncommon', 'rare', 'very_rare', 'ultra_rare'] as const;
    for (const killer of Object.values(catalog.killers)) {
      const killerAddons = Object.values(catalog.powerAddons).filter(
        (a) => a.killerSlug === killer.slug,
      );
      expect(killerAddons.length, `${killer.slug} should have power add-ons`).toBeGreaterThanOrEqual(
        5,
      );
      for (const rarity of standardRarities) {
        expect(
          killerAddons.some((a) => a.rarity === rarity),
          `${killer.slug} missing ${rarity} add-on`,
        ).toBe(true);
      }
    }
  });

  it('includes all flagship schema entities referenced in balancing docs', () => {
    const requiredKillers = [
      'the_nurse',
      'the_blight',
      'the_spirit',
      'the_artist',
      'the_hillbilly',
      'the_huntress',
      'the_mastermind',
      'the_trapper',
      'the_wraith',
      'the_skull_merchant',
    ];
    for (const slug of requiredKillers) {
      expect(catalog.killers[slug], `killer ${slug}`).toBeDefined();
    }

    const requiredPerks = [
      'dead_hard',
      'sprint_burst',
      'lithe',
      'balanced_landing',
      'adrenaline',
      'unbreakable',
      'deliverance',
      'off_the_record',
      'borrowed_time',
      'for_the_people',
      'buckle_up',
      'prove_thyself',
      'streetwise',
      'scourge_hook_pain_resonance',
      'grim_embrace',
      'pop_goes_the_weasel',
      'corrupt_intervention',
      'no_holds_barred',
      'eruption',
      'hex_no_one_escapes_death',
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
    ];
    for (const slug of requiredPerks) {
      expect(catalog.perks[slug], `perk ${slug}`).toBeDefined();
    }

    expect(catalog.powerAddons.plaid_flannel?.killerSlug).toBe('the_nurse');
    expect(catalog.powerAddons.wooden_horse?.killerSlug).toBe('the_nurse');
    expect(catalog.powerAddons.white_nit_comb?.killerSlug).toBe('the_nurse');
    expect(catalog.powerAddons.metal_spoon?.killerSlug).toBe('the_nurse');
    expect(catalog.maps.coal_tower_1).toBeDefined();
    expect(catalog.maps.coal_tower_2).toBeDefined();
    expect(catalog.maps.wrecker_s_yard).toBeDefined();
  });
});

describe('@rbd/catalog — multi-language localization', () => {
  const catalog = getCatalog();

  it('validates all 14 SUPPORTED_GAME_LOCALES with zero malformed or unknown keys', () => {
    const report = validateCatalogLocales();
    expect(report.errors).toEqual([]);
    expect(report.valid).toBe(true);
    expect(report.totalEntities).toBeGreaterThan(500);

    for (const locale of SUPPORTED_GAME_LOCALES) {
      expect(report.locales[locale]).toBeDefined();
      expect(getLocaleDictionary(locale)).toBeDefined();
    }

    expect(report.locales.en.percentage).toBe(100);
    expect(report.locales.ja.percentage).toBe(100);
  });

  it('resolves authentic Japanese and fallback localized names cleanly', () => {
    expect(resolveEntityName(catalog.killers.the_nurse!, 'ja')).toBe('ナース');
    expect(resolveEntityName(catalog.perks.dead_hard!, 'ja')).toBe('デッド・ハード');
    expect(resolveEntityName(catalog.perks.scourge_hook_pain_resonance!, 'ja')).toBe(
      '悶絶のフック：共鳴する苦痛',
    );
    expect(resolveEntityName(catalog.killers.the_nurse!, 'fr')).toBe("L'Infirmière");
    expect(resolveEntityName(catalog.perks.dead_hard!, 'zh-Hans')).toBe('钢筋铁骨');
    // Fallback to English when a specific locale omits a rare entity
    expect(resolveEntityName(catalog.powerAddons.plaid_flannel!, 'th')).toBe('Plaid Flannel');
    // LocalizedText string & regional subtag fallback
    expect(resolveLocalizedText('Plain note', 'ja')).toBe('Plain note');
    expect(resolveLocalizedText({ en: 'Hi', ja: 'こんにちは' }, 'ja-JP')).toBe('こんにちは');
  });
});

describe('@rbd/catalog — multilingual fuzzy search & closest slug helper', () => {
  it('matches English queries with punctuation normalization and ranking', () => {
    const painRes = searchCatalog('pain resonance', { category: 'perk' });
    expect(painRes[0]?.slug).toBe('scourge_hook_pain_resonance');

    const deja = searchCatalog('deja vu', { category: 'perk' });
    expect(deja[0]?.slug).toBe('deja_vu');

    const wesker = searchCatalog('wesker', { category: 'killer' });
    expect(wesker[0]?.slug).toBe('the_mastermind');
  });

  it('matches Japanese katakana/hiragana queries ignoring middle dot punctuation', () => {
    const dh = searchCatalog('デッドハード', { category: 'perk', locale: 'ja' });
    expect(dh[0]?.slug).toBe('dead_hard');
    expect(dh[0]?.displayName).toBe('デッド・ハード');

    // Hiragana input matching Katakana name
    const dhHira = searchCatalog('でっどはーど', { category: 'perk', locale: 'ja' });
    expect(dhHira[0]?.slug).toBe('dead_hard');

    const nurseJa = searchCatalog('ナース', { category: 'killer', locale: 'ja' });
    expect(nurseJa[0]?.slug).toBe('the_nurse');
  });

  it('respects category, role, killerSlug, itemType, and limit filters', () => {
    const killerPerks = searchCatalog('', { category: 'perk', role: 'killer', limit: 15 });
    expect(killerPerks.length).toBe(15);
    expect(killerPerks.every((r) => r.category === 'perk' && r.role === 'killer')).toBe(true);

    const nurseAddons = searchCatalog('breath', {
      category: 'power_addon',
      killerSlug: 'the_nurse',
    });
    expect(nurseAddons.length).toBeGreaterThanOrEqual(3);
    expect(nurseAddons.every((r) => r.killerSlug === 'the_nurse')).toBe(true);

    const medkitAddons = searchCatalog('', { category: 'item_addon', itemType: 'med_kit' });
    expect(medkitAddons.length).toBeGreaterThanOrEqual(10);
    expect(medkitAddons.every((r) => r.itemType === 'med_kit')).toBe(true);
  });

  it('suggests closest canonical slugs for typos and aliases via findClosestEntitySlugs', () => {
    expect(findClosestEntitySlugs('ded_hard', 'perk')[0]).toBe('dead_hard');
    expect(findClosestEntitySlugs('the_wesker', 'killer')[0]).toBe('the_mastermind');
    expect(findClosestEntitySlugs('coaltower1', 'map')[0]).toBe('coal_tower_1');
    expect(findClosestEntitySlugs('jolt', 'perk')[0]).toBe('surge');
  });
});

describe('@rbd/catalog — legacy Balanced-by-Daylight resolver', () => {
  it('resolves legacy killer names, numeric IDs, and aliases', () => {
    expect(resolveLegacyBbdSlug('killer', 'The Trapper')).toBe('the_trapper');
    expect(resolveLegacyBbdSlug('killer', 3)).toBe('the_nurse');
    expect(resolveLegacyBbdSlug('killer', 'the_wesker')).toBe('the_mastermind');
    expect(resolveLegacyBbdSlug('killer', 'The Onryo')).toBe('the_onryo');
  });

  it('resolves legacy perk IDs, renames, and display names', () => {
    expect(resolveLegacyBbdSlug('perk', '34')).toBe('dead_hard');
    expect(resolveLegacyBbdSlug('perk', 220)).toBe('scourge_hook_pain_resonance');
    expect(resolveLegacyBbdSlug('perk', '151')).toBe('no_holds_barred');
    expect(resolveLegacyBbdSlug('perk', 'Deadlock')).toBe('no_holds_barred');
    expect(resolveLegacyBbdSlug('perk', 'No Holds Barred')).toBe('no_holds_barred');
    expect(resolveLegacyBbdSlug('perk', 'jolt')).toBe('surge');
    expect(resolveLegacyBbdSlug('perk', 'ruin')).toBe('hex_ruin');
    expect(resolveLegacyBbdSlug('perk', 'Barbecue & Chili')).toBe('barbecue_and_chili');
  });

  it('resolves legacy items, item addons, power addons, offerings, and maps', () => {
    expect(resolveLegacyBbdSlug('item', 7)).toBe('camping_aid_kit');
    expect(resolveLegacyBbdSlug('item', 14)).toBe('worn_out_tools');
    expect(resolveLegacyBbdSlug('item_addon', 11, { itemType: 'med_kit' })).toBe('gel_dressings');
    expect(resolveLegacyBbdSlug('item_addon', 10, { itemType: 'toolbox' })).toBe('brand_new_part');
    expect(resolveLegacyBbdSlug('power_addon', 62, { killerSlug: 'the_nurse' })).toBe(
      'plaid_flannel',
    );
    expect(resolveLegacyBbdSlug('power_addon', 418)).toBe('compound_thirty_three');
    expect(resolveLegacyBbdSlug('offering', 'Vigo_s_blueprint')).toBe('vigo_s_blueprint');
    expect(resolveLegacyBbdSlug('offering', 16, { role: 'killer' })).toBe('ebony_memento_mori');
    expect(resolveLegacyBbdSlug('offering', 4, { role: 'survivor' })).toBe('shroud_of_binding');
    expect(resolveLegacyBbdSlug('map', '0')).toBe('coal_tower_1');
    expect(resolveLegacyBbdSlug('map', '42')).toBe('coal_tower_2');
    expect(resolveLegacyBbdSlug('map', 'Coal Tower II')).toBe('coal_tower_2');
    expect(resolveLegacyBbdSlug('map', "Wrecker's Yard")).toBe('wrecker_s_yard');
  });
});

describe('@rbd/catalog — procedural SVG icons & asset manifest', () => {
  it('renders distinct valid XML-escaped SVGs for every entity category', () => {
    const perkSvg = renderEntityIconSvg({
      category: 'perk',
      slug: 'dead_hard',
      role: 'survivor',
      label: 'Dead Hard',
    });
    expect(perkSvg).toContain('<svg ');
    expect(perkSvg).toContain('rotate(45 32 32)');
    expect(perkSvg).toContain('</svg>');

    const addonSvg = renderEntityIconSvg({
      category: 'item_addon',
      slug: 'gel_dressings',
      rarity: 'ultra_rare',
      itemType: 'med_kit',
      label: 'Gel & <Dressings>',
    });
    expect(addonSvg).toContain('#e11d48');
    expect(addonSvg).toContain('&amp;');
    expect(addonSvg).not.toContain('<Dressings>');

    const offeringSvg = renderEntityIconSvg({
      category: 'offering',
      slug: 'sacrificial_ward',
      rarity: 'rare',
    });
    expect(offeringSvg).toContain('#16a34a');
    expect(offeringSvg).toContain('polygon points="32,4 56,18 56,46 32,60 8,46 8,18"');

    const killerSvg = renderEntityIconSvg({
      category: 'killer',
      slug: 'the_nurse',
      label: 'The Nurse',
    });
    expect(killerSvg).toContain('<path d="M32 5 L54 13');

    const dataUri = getEntitySvgDataUri({
      category: 'perk',
      slug: 'scourge_hook_pain_resonance',
      role: 'killer',
    });
    expect(dataUri.startsWith('data:image/svg+xml;utf8,')).toBe(true);
  });

  it('builds a complete icon manifest covering all catalog entities', () => {
    const manifest = buildIconManifest();
    expect(manifest.total).toBeGreaterThan(500);
    expect(manifest.byCategory.perk.dead_hard).toBe('perks/survivor/dead_hard.webp');
    expect(manifest.killerPortraits.the_nurse).toBe('killers/portrait/the_nurse.webp');
    expect(manifest.byCategory.power_addon.plaid_flannel).toBe(
      'power_addons/the_nurse/plaid_flannel.webp',
    );
  });

  it('maps catalog entries to dbd-assets files', () => {
    const { entries } = buildIconManifest();
    const candidates = (category: string, slug: string) =>
      dbdAssetCandidates(
        entries.find((e) => e.category === category && e.slug === slug)!,
        getCatalog(),
        { killer: {}, survivor: { babysitter: 'guardian' } },
      );

    expect(candidates('killer', 'the_nurse')).toEqual(['killers/icon/the-nurse.webp']);
    expect(candidates('killer_portrait', 'the_nurse')).toEqual([
      'killers/portrait/the-nurse.webp',
    ]);
    expect(candidates('perk', 'babysitter')).toEqual(['perks/survivor/guardian.webp']);
    expect(candidates('perk', 'knock_out')).toEqual([
      'perks/killer/knockout.webp',
      'perks/killer/knock-out.webp',
    ]);
    expect(candidates('item', 'camping_aid_kit')).toEqual([
      'items/med-kit/variants/camping-aid-kit.webp',
    ]);
    expect(candidates('power_addon', 'plaid_flannel')).toEqual([
      'powers/the-nurse/addons/plaid-flannel.webp',
    ]);
  });

  it('finds PNG icons in dbd-assets and converts them to WebP', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rbd-assets-'));
    try {
      const source = path.join(dir, 'images/items/map/icon.png');
      await fs.mkdir(path.dirname(source), { recursive: true });
      await fs.mkdir(path.join(dir, 'data/entities'), { recursive: true });
      for (const role of ['killer', 'survivor']) {
        await fs.writeFile(path.join(dir, `data/entities/perks-${role}.json`), '{}');
      }
      // A frame on the flattened background, with the same gray inside it
      const square = (size: number, background: string) =>
        sharp({ create: { width: size, height: size, channels: 3, background } }).png();
      await square(9, '#101010')
        .composite([
          { input: await square(5, '#123456').toBuffer() },
          { input: await square(1, '#101010').toBuffer() },
        ])
        .toFile(source);

      const { entries } = buildIconManifest();
      const entry = entries.find((e) => e.category === 'item' && e.slug === 'map')!;
      const plan = await planDbdAssetCopy(dir, [entry], getCatalog());
      expect(plan).toEqual({ found: [{ entry, source }], missing: [] });

      const target = path.join(dir, 'out', entry.iconPath);
      await copyDbdAsset(source, target);
      expect((await sharp(target).metadata()).format).toBe('webp');
      const { data } = await sharp(target).raw().toBuffer({ resolveWithObject: true });
      const alphaAt = (x: number, y: number) => data[(y * 9 + x) * 4 + 3];
      expect([alphaAt(0, 0), alphaAt(2, 2), alphaAt(4, 4)]).toEqual([0, 255, 255]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('finds the picture of a renamed perk where dbd-assets says it is', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rbd-renamed-'));
    try {
      await fs.mkdir(path.join(dir, 'data/entities'), { recursive: true });
      await fs.mkdir(path.join(dir, 'images/perks/killer'), { recursive: true });
      const renamed = {
        'gaining-steam': {
          renamed_from: [{ slug: 'batteries-included', name: 'Batteries Included' }],
          image_slug: 'batteries-included',
        },
      };
      await fs.writeFile(path.join(dir, 'data/entities/perks-killer.json'), JSON.stringify(renamed));
      await fs.writeFile(path.join(dir, 'data/entities/perks-survivor.json'), '{}');
      const source = path.join(dir, 'images/perks/killer/batteries-included.webp');
      await fs.writeFile(source, '');
      const entry = buildIconManifest().entries.find((e) => e.slug === 'gaining_steam')!;
      expect(await planDbdAssetCopy(dir, [entry], getCatalog())).toEqual({ found: [{ entry, source }], missing: [] });
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('crops the transparent margins of Killer portraits', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'rbd-portrait-'));
    try {
      const source = path.join(dir, 'portrait.webp');
      const figure = await sharp({
        create: { width: 6, height: 8, channels: 4, background: '#a03020ff' },
      }).png().toBuffer();
      await sharp({ create: { width: 20, height: 40, channels: 4, background: '#00000000' } })
        .composite([{ input: figure, left: 7, top: 25 }])
        .webp({ lossless: true })
        .toFile(source);

      const target = path.join(dir, 'out/killers/portrait/the_good_guy.webp');
      await copyDbdAsset(source, target, 'killer_portrait');
      const { width, height } = await sharp(target).metadata();
      expect([width, height]).toEqual([6, 8]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it('skips survivors, maps and event entities when syncing dbd-assets', () => {
    const { entries } = buildIconManifest();
    const needed = entries.filter((e) => needsDbdAsset(e, getCatalog()));
    const slugs = needed.map((e) => e.slug);

    expect(needed.some((e) => e.category === 'survivor' || e.category === 'map')).toBe(false);
    expect(slugs).not.toContain('winter_party_starter');
    expect(slugs).not.toContain('refined_serum');
    expect(slugs).toContain('camping_aid_kit');
    const firecracker = needed.find((e) => e.slug === 'chinese_firecracker')!;
    expect(dbdAssetCandidates(firecracker, getCatalog())[0]).toBe('items/firecracker/icon.webp');
  });
});
