import { describe, expect, it } from 'vitest';
import {
  type BalancingFileMap,
  compileProjectFiles,
  createStarterWorkspace,
  mutateGroup,
  mutateKillerSettings,
  mutateManifest,
  mutatePoolEntries,
  mutateRarityBan,
  MutationError,
} from '../src/index.js';

describe('mutatePoolEntries', () => {
  const files = {
    'pool.yaml': `# Our pool
disabled_killers:
  - the_nurse      # too strong
  - the_trapper

include_perks: [dead_hard]
`,
  };

  it('changes single entries and keeps the others with their comments', () => {
    const next = mutatePoolEntries(files, {
      add: { disabledKillers: ['the_blight'] },
      remove: { disabledKillers: ['the_trapper'], includePerks: ['dead_hard'] },
    });
    expect(next['pool.yaml']).toContain('# Our pool');
    expect(next['pool.yaml']).toContain('  - the_nurse      # too strong\n  - the_blight');
    expect(next['pool.yaml']).not.toContain('the_trapper');
    expect(next['pool.yaml']).not.toContain('dead_hard');
    expect(files['pool.yaml']).toContain('the_trapper');
  });

  it('changes nothing when the entries are as wanted already', () => {
    expect(mutatePoolEntries(files, { add: { disabledKillers: ['the_nurse'] }, remove: { disabledMaps: ['coal_tower_1'] } })).toEqual(files);
  });

  it('removes unknown slugs that are listed, and refuses those that are not', () => {
    const typo = { 'pool.yaml': 'disabled_killers: [the_nurze]\nmaps: { blacklist: [nowhere] }\n' };
    const cleaned = mutatePoolEntries(typo, { remove: { disabledKillers: ['the_nurze'], disabledMaps: ['nowhere'] } })['pool.yaml'];
    expect(cleaned).not.toMatch(/nurze|nowhere/);
    const refused = (remove: object) => {
      try {
        mutatePoolEntries(typo, { remove });
      } catch (error) {
        return error;
      }
    };
    expect(refused({ disabledKillers: ['the_nruse'] })).toMatchObject({ code: 'unknown_slug', suggestions: expect.arrayContaining(['the_nurse']) });
    expect(refused({ disabledItems: ['dead_hard'] })).toMatchObject({ code: 'unknown_slug' });
    expect(refused({ disabledMaps: ['nowhere_else'] })).toMatchObject({ code: 'unknown_slug' });
    expect(() => mutatePoolEntries(files, { add: { disabledKillers: ['the_nurze'] } })).toThrow(MutationError);
  });
});

describe('mutateManifest', () => {
  it('renames a copied ruleset and keeps the rest of the manifest', () => {
    const files = { 'manifest.yaml': '# Identity\nschema_version: 3\nslug: old # the address\nname: { en: "Old", ja: "旧" }\n' };
    expect(mutateManifest(files, { slug: 'new-cup', name: 'New: Cup' })['manifest.yaml']).toBe(
      '# Identity\nschema_version: 3\nslug: new-cup # the address\nname: "New: Cup"\n',
    );
    expect(() => mutateManifest(files, { slug: 'New Cup' })).toThrow(MutationError);
  });
});

describe('mutateManifest for a copied sample', () => {
  it('drops the description and the permission to download, with their comments', () => {
    const files = {
      'manifest.yaml': 'slug: old\ndescription:\n  en: "Old"\n\n# What visitors see\nvisibility:\n  show_groups: true\n  allow_data_download: true   # anyone may copy it\n',
    };
    const text = mutateManifest(files, { description: null, allowDataDownload: null })['manifest.yaml']!;
    expect(text).toBe('slug: old\n\n# What visitors see\nvisibility:\n  show_groups: true\n');
    expect(mutateManifest({ 'manifest.yaml': 'slug: old\n' }, { description: null, allowDataDownload: null })['manifest.yaml']).toBe('slug: old\n');
  });
});

describe('single exclusive groups', () => {
  const exclusiveOf = (files: Record<string, string>) => compileProjectFiles({ slug: 'cup', personal: true }, files).ruleset!.exclusiveGroups;

  it('change without touching the others', () => {
    let files = createStarterWorkspace({ slug: 'cup' });
    for (const groupSlug of ['x', 'y']) files = mutateGroup(files, { groupSlug, action: 'create' });
    const update = (exclusiveWith: { add?: string[]; remove?: string[] }) =>
      (files = mutateGroup(files, { groupSlug: 'x', action: 'update', exclusiveWith }));
    expect(exclusiveOf(update({ add: ['y'] }))).toEqual([['s-tier', 'a-tier', 'b-tier'], ['y', 'x']]);
    expect(exclusiveOf(update({ add: ['s-tier'] }))?.slice(1).map((set) => set.toSorted())).toEqual(expect.arrayContaining([['x', 'y'], ['s-tier', 'x']]));
    expect(exclusiveOf(update({ remove: ['y'] }))).toEqual([['s-tier', 'a-tier', 'b-tier'], ['s-tier', 'x']]);
    expect(() => update({ add: ['x'] })).toThrow(/exclusive with itself/);
    expect(() => update({ add: ['typo'] })).toThrow(MutationError);
  });
});

describe('single banned rarities', () => {
  const nurse = (files: BalancingFileMap, action: 'ban' | 'unban', rarity: 'rare' | 'ultra_rare') =>
    mutateRarityBan(files, { scope: { kind: 'killer', killerSlug: 'the_nurse' }, category: 'killer_power_addons', action, rarities: [rarity] });

  it('are added and removed one by one, with the exceptions of the others', () => {
    const file = 'killers/the_nurse.yaml';
    const one = nurse({}, 'ban', 'rare');
    expect(one[file]).toContain('ban_rarities: [rare]');
    const two = nurse(one, 'ban', 'ultra_rare');
    expect(two[file]).toContain('ban_rarities: [rare, ultra_rare]');
    expect(nurse(two, 'ban', 'rare')).toEqual(two);
    expect(nurse(two, 'unban', 'rare')[file]).toContain('ban_rarities: [ultra_rare]');
    expect(nurse({}, 'unban', 'rare')).toEqual({});
    const commented = { [file]: 'killer: the_nurse\npower_addons:\n  ban_rarities:\n    - rarity: rare   # why\n      except:\n        - slug: spasmodic_breath\n' };
    const added = nurse(commented, 'ban', 'ultra_rare')[file];
    expect(added).toBe(`${commented[file]}    - ultra_rare\n`);
  });

  it('hold for item add-ons in any file, and go with their exceptions', () => {
    const scope = { kind: 'general' } as const;
    const category = 'survivor_item_addons';
    const start = { 'general.yaml': 'survivor:\n  item_addons:\n    ban_rarities:\n      - uncommon # Cheap\n      - rarity: ultra_rare\n        except:\n          - slug: gel_dressings\n' };
    const more = mutateRarityBan(start, { scope, category, action: 'ban', rarities: ['uncommon', 'rare'] });
    expect(more['general.yaml']).toBe(`${start['general.yaml']}      - rare\n`);
    expect(mutateRarityBan(more, { scope, category, action: 'unban', rarities: ['ultra_rare', 'rare'] })['general.yaml']).toBe('survivor:\n  item_addons:\n    ban_rarities:\n      - uncommon # Cheap\n');
    expect(() => mutateRarityBan({}, { scope, category: 'killer_power_addons', action: 'ban', rarities: ['rare'] })).toThrow(MutationError);
  });
});

describe('single maps of a killer', () => {
  const file = 'killers/the_nurse.yaml';
  const catalogMaps = ['family_residence', 'dead_dawg_saloon'];

  it('start and extend the list, but never end it', () => {
    const one = mutateKillerSettings({}, 'the_nurse', { addMaps: [catalogMaps[0]!] });
    const two = mutateKillerSettings(one, 'the_nurse', { addMaps: [catalogMaps[1]!] });
    expect(two[file]).toMatch(new RegExp(`maps:\\n\\s*- ${catalogMaps[0]}\\n\\s*- ${catalogMaps[1]}`));
    expect(mutateKillerSettings(two, 'the_nurse', { removeMaps: [catalogMaps[1]!] })).toEqual(one);
    expect(() => mutateKillerSettings(two, 'the_nurse', { removeMaps: catalogMaps })).toThrow(/last allowed map/);
    expect(mutateKillerSettings(one, 'the_nurse', { addMaps: [catalogMaps[1]!], removeMaps: [catalogMaps[0]!] })[file]).toContain(catalogMaps[1]);
    expect(mutateKillerSettings(two, 'the_nurse', { maps: null })[file]).not.toContain('maps');
  });

  it('leave a killer without a list alone', () => {
    const files = mutateKillerSettings({}, 'the_nurse', { disabled: true });
    expect(mutateKillerSettings(files, 'the_nurse', { removeMaps: catalogMaps })).toEqual(files);
  });
});

describe('compileProjectFiles', () => {
  it('reports another slug in the manifest for organizations only', () => {
    const files = createStarterWorkspace({ slug: 'other', name: 'Cup' });
    const codes = (personal: boolean) => compileProjectFiles({ slug: 'cup', personal }, files).diagnostics.map(({ code }) => code);
    expect(codes(false)).toContain('file_name_mismatch');
    expect(codes(true)).not.toContain('file_name_mismatch');
    expect(compileProjectFiles({ slug: 'cup', personal: true }, files).ruleset?.slug).toBe('cup');
  });
});
