import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildIconManifest, getCatalog } from '../src/index.js';
import { needsDbdAsset } from '../src/scripts/dbd-assets.js';
import { createIconMatcher, type IconMatchContext } from '../src/scripts/icon-packs.js';

const match = createIconMatcher(getCatalog());

/** `category/slug`, followed by `:standing` unless it is the icon itself. */
function summarize(path: string, context?: IconMatchContext): string {
  const result = match(path, undefined, context);
  if (result.kind !== 'match') return result.kind;
  return result.targets
    .map(({ entry, standing }) => `${entry.category}/${entry.slug}${standing === 0 ? '' : `:${standing}`}`)
    .join(' ');
}

/**
 * Names of files in the game's icon folder, by public indexes from 2023 to 2026, and what they show.
 * docs/icon-packs.md says how the answers were checked against the game's own data.
 */
const GAME_FILES = readFileSync(new URL('./fixtures/game-icon-files.tsv', import.meta.url), 'utf8')
  .trimEnd()
  .split('\n')
  .map((line) => line.split('\t') as [path: string, expected: string]);

describe('file names of the game', () => {
  it('recognizes the real ones', () => {
    const inGame = { hasChapterFolders: true };
    expect(GAME_FILES.length).toBeGreaterThan(1900);
    for (const [path, expected] of GAME_FILES) expect(summarize(path, inGame), path).toBe(expected);
  });

  it('covers the icons that the app shows', () => {
    const covered = new Set(GAME_FILES.flatMap(([, expected]) => expected.split(' ').map((target) => target.split(':')[0])));
    const missing = buildIconManifest()
      .entries.filter((entry) => needsDbdAsset(entry, getCatalog()))
      .map(({ category, slug }) => `${category}/${slug}`)
      .filter((target) => !covered.has(target));
    // The newest entries have no file in these indexes, but may be recognized by name.
    expect(missing.length).toBeLessThan(30);
  });

  it('needs no folders and ignores case', () => {
    const nested = new Map<string, Set<string>>();
    for (const [path, expected] of GAME_FILES) {
      const file = path.split('/').at(-1)!.toUpperCase();
      nested.set(file, (nested.get(file) ?? new Set()).add(expected.replace(/:1\b/g, '')));
    }
    for (const [file, expected] of nested) {
      if (expected.size > 1) continue;
      const flat = summarize(file).replace(/:1\b/g, '');
      const [nestedMatch] = expected;
      if (nestedMatch === 'unknown' || nestedMatch === 'not-in-catalog') {
        // Without its folder, a file may lose the only hint at its category, but never gains a match.
        expect(flat, file).toMatch(/^(unknown|not-in-catalog)$/);
      } else if (flat !== 'ambiguous') expect(flat, file).toBe(nestedMatch);
    }
    const ambiguous = [...nested.keys()].filter((file) => summarize(file) === 'ambiguous');
    expect(ambiguous.sort()).toEqual([
      'ICONADDON_IRIDESCENTSEAL.PNG',
      'ICONADDON_JUMPROPE.PNG',
      'ICONADDON_MIRRORSHARDS.PNG',
      'ICONADDON_POCKETWATCH.PNG',
      'T_UI_ICONADDON_MIRRORSHARDS.PNG',
    ]);
  });

  it.each([
    ['iconPerks_DeadHard.png', 'perk/dead_hard'],
    ['a/b/ICONPERKS_deadhard.webp', 'perk/dead_hard'],
    ['iconAddon_coldDirt.png', 'power_addon/bffs'],
    ['iconAddon_nastyBlade.png', 'power_addon/stylish_sunglasses'],
    // A former name of another perk, but not what the game calls that file.
    ['IconPerks_SelfAware.png', 'perk/machine_learning'],
    ['iconAddon_chainsBloody.png', 'power_addon/begrimed_chains power_addon/begrimed_chains_hillbilly'],
    ['K22_charSelect_portrait.png', 'killer_portrait/the_twins:1 killer/the_twins:3'],
    ['T_K26_charSelect_portrait.png', 'killer_portrait/the_artist:1 killer/the_artist:3'],
    ['K34_TheYerkes_Portrait.png', 'killer_portrait/the_good_guy killer/the_good_guy:2'],
    // Numbered differently by the game and the wikis. The name decides.
    ['K05_TheHag_Portrait.png', 'killer_portrait/the_hag killer/the_hag:2'],
    ['K05_TheShape_Portrait.png', 'killer_portrait/the_shape killer/the_shape:2'],
    ['K05_charSelect_portrait.png', 'ambiguous'],
    // One picture is of another add-on in each folder.
    ['ItemAddons/Mali/iconAddon_IridescentSeal.png', 'power_addon/iridescent_seal'],
    ['ItemAddons/Wales/iconAddon_iridescentSeal.png', 'power_addon/iridescent_seal_of_metatron'],
    ['iconAddon_pocketWatch.png', 'ambiguous'],
    ['ItemAddons/iconAddon_pocketWatch.png', 'ambiguous'],
    ['iconPerks_ScourgeHookGiftOfPain.png', 'perk/scourge_hook_weeping_wounds:1'],
    ['Perks/NoLicense/iconPerks_fireUp.png', 'perk/fire_up:1'],
  ])('%s is %s', (path, expected) => {
    expect(summarize(path)).toBe(expected);
  });

  it.each([
    ['iconPowers_huntingHatchets.png', 'unknown'],
    ['iconStatusEffects_bleeding.png', 'unknown'],
    ['K22_storeBackground.png', 'unknown'],
    ['S22J_charSelect_portrait.png', 'unknown'],
    ['S24_charSelect_portrait_HUD.png', 'unknown'],
    ['iconItems_toolboxCommodious_-_Copy.png', 'not-in-catalog'],
    ['iconPerks_DeadHarder.png', 'not-in-catalog'],
    ['K99_TheNurses_Portrait.png', 'not-in-catalog'],
    ['K01_TheNewcomer_Portrait.png', 'not-in-catalog'],
  ])('does not take %s for an icon', (path, expected) => {
    expect(summarize(path)).toBe(expected);
  });
});

describe('category and slug', () => {
  it('recognizes every path of the manifest, also as PNG', () => {
    for (const { category, slug, iconPath } of buildIconManifest().entries) {
      expect(summarize(iconPath)).toBe(`${category}/${slug}`);
      expect(summarize(`My Pack/${iconPath.replace('.webp', '.PNG')}`)).toBe(`${category}/${slug}`);
    }
  });

  it.each([
    ['perks/dead_hard.png', 'perk/dead_hard'],
    ['Perks/dead-hard.png', 'perk/dead_hard'],
    ['killers/trapper.png', 'killer/the_trapper'],
    ['killers/portrait/trapper.png', 'killer_portrait/the_trapper'],
    ['items/firecracker.png', 'item/chinese_firecracker'],
    ['item_addons/gauze-roll.webp', 'item_addon/gauze_roll'],
    ['power_addons/nurse/plaid_flannel.png', 'power_addon/plaid_flannel'],
    ['power_addons/plaid_flannel.png', 'power_addon/plaid_flannel'],
    ['power_addons/dark_lord/pocket_watch.png', 'power_addon/pocket_watch_dark_lord'],
    ['power_addons/pocket_watch.png', 'ambiguous'],
    ['offerings/petrified_oak.png', 'offering/petrified_oak'],
    ['perks/killer/dead_hard.png', 'not-in-catalog'],
    ['perks/dead_harder.png', 'not-in-catalog'],
    ['dead_hard.png', 'unknown'],
  ])('%s is %s', (path, expected) => {
    expect(summarize(path)).toBe(expected);
  });

  it('can be told to look for one kind of names only', () => {
    expect(match('iconPerks_DeadHard.png', ['rbd']).kind).toBe('unknown');
    expect(match('perks/dead_hard.png', ['game']).kind).toBe('unknown');
  });
});
