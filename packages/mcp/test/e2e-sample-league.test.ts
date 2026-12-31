import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  type BalancingFileMap,
  type CompiledRuleset,
  compileRuleset,
  createStarterWorkspace,
  entryReasons,
  normalizeFileMap,
  reviewPublication,
  type ScopeRules,
} from '@rbd/core';
import { describe, expect, it } from 'vitest';
import { changedPaths, formatPublicationReview, handleMcpJsonRpc, LOCAL_MCP_PROFILE, type McpWorkspace, type WorkspaceSnapshot } from '../src/index.js';

/*
 * What an organizer's agent does with a real league, through JSON-RPC alone. `examples/sample-league`
 * is only ever read: every edit happens in memory.
 */

const root = fileURLToPath(new URL('../../../examples/sample-league/', import.meta.url));
const league: BalancingFileMap = Object.freeze(
  Object.fromEntries(
    readdirSync(root, { recursive: true, encoding: 'utf8' })
      .filter((path) => /\.(yaml|md)$/.test(path))
      .map((path) => [path.replaceAll('\\', '/'), readFileSync(root + path, 'utf8')]),
  ),
);

/** Diagnostics that call for a change. The league itself repeats one ban, which is only noted. */
const problems = (diagnostics: readonly { severity: string }[]) => diagnostics.filter(({ severity }) => severity !== 'info');

/** A host in memory that, like the sandbox, keeps the last ruleset that compiled. */
function open(initial: BalancingFileMap = league) {
  let files = normalizeFileMap(initial);
  let revision = 1;
  const baselineRuleset = compileRuleset(files).ruleset;
  let lastGoodRuleset = baselineRuleset;
  const snapshot = (): WorkspaceSnapshot => {
    const compileResult = compileRuleset(files);
    lastGoodRuleset = compileResult.ruleset ?? lastGoodRuleset;
    return { dirPath: 'memory://league', files, compileResult, lastGoodRuleset, baselineRuleset, revision, updatedAt: new Date(0).toISOString() };
  };
  const workspace: McpWorkspace = {
    refresh: async () => snapshot(),
    applyMutation: async (mutator) => {
      const next = normalizeFileMap(mutator(files));
      const changedFiles = changedPaths(files, next);
      files = next;
      revision += 1;
      return { changedFiles, snapshot: snapshot() };
    },
  };

  let id = 0;
  const rpc = async (method: string, params: unknown = {}): Promise<any> => {
    const response = (await handleMcpJsonRpc({ jsonrpc: '2.0', id: ++id, method, params }, workspace)) as any;
    expect(response).toMatchObject({ jsonrpc: '2.0', id });
    if (response.error) throw new Error(response.error.message);
    return response.result;
  };
  /** The JSON a tool answers with; fails the test when the tool reports an error. */
  const call = async (name: string, args: unknown = {}): Promise<any> => {
    const { isError, content } = await rpc('tools/call', { name, arguments: args });
    if (isError) throw new Error(`${name}: ${content[0].text}`);
    return JSON.parse(content[0].text);
  };
  /** The error a tool reports; fails the test when it succeeds. */
  const refused = async (name: string, args: unknown): Promise<any> => {
    const { isError, content } = await rpc('tools/call', { name, arguments: args });
    expect(isError, `${name} should refuse ${JSON.stringify(args)}`).toBe(true);
    return JSON.parse(content[0].text);
  };
  /** An edit that must leave the workspace without errors or warnings. */
  const edit = async (type: string, input: unknown): Promise<any> => {
    const result = await call(`mutate_${type}`, input);
    expect({ ...result, diagnostics: problems(result.diagnostics) }, type).toMatchObject({ ok: true, diagnostics: [] });
    return result;
  };
  const read = async (uri: string): Promise<string> => (await rpc('resources/read', { uri })).contents[0].text;
  /** Someone edits a file by hand, outside MCP. */
  const editByHand = (path: string, text: string) => {
    files = { ...files, [path]: text };
    revision += 1;
  };
  return { rpc, call, refused, edit, read, editByHand, files: () => files };
}

type Session = ReturnType<typeof open>;
type Operation = { type: string; input: Record<string, unknown> };

const GENERAL = { kind: 'general' };
const group = (groupSlug: string) => ({ kind: 'group', groupSlug });
const killer = (killerSlug: string) => ({ kind: 'killer', killerSlug });
const text = (organizerText: string) => ({ organizerText });
const slugsOf = (list: { slug: string }[]) => list.map(({ slug }) => slug);

// ---------------------------------------------------------------------------
// Expressiveness
// ---------------------------------------------------------------------------

/** The mutate_* calls that write the rules of one file. */
function authorScope(scope: object, { rules, teamConstraints, ...rest }: ScopeRules): Operation[] {
  const operations: Operation[] = [];
  const add = (type: string, input: Record<string, unknown>) => operations.push({ type, input: { scope, ...input } });
  for (const [category, block] of Object.entries(rules)) {
    if (block.list === 'whitelist') add('rule_list', { category, list: 'whitelist', slugs: block.whitelist });
    if (block.list === 'blacklist') add('rule_list', { category, list: 'blacklist', slugs: slugsOf(block.blacklist) });
    if (block.banRarities.length > 0) add('rarity_ban', { category, action: 'ban', rarities: block.banRarities.map(({ rarity }) => rarity) });
    const except = (restriction: object, { killer, group }: { killer?: string; group?: string }) =>
      add('rule_exception', { category, restriction, action: 'add', ...(killer ? { target: { killer } } : group ? { target: { group } } : {}) });
    for (const { slug, except: exceptions } of block.blacklist) for (const target of exceptions) except({ kind: 'blacklist', slug }, target);
    for (const { slug, ...target } of block.whitelistExceptions) except({ kind: 'whitelist', slug }, target);
    for (const { rarity, except: exceptions } of block.banRarities) for (const { slug, ...target } of exceptions) except({ kind: 'rarity', rarity, slug }, target);
  }
  const combos = [
    [rest.survivorCombos, { role: 'survivor' }],
    [rest.survivorTeamCombos, { role: 'survivor', teamWide: true }],
    [rest.killerCombos, { role: 'killer' }],
  ] as const;
  for (const [list, kind] of combos) {
    for (const { perks: combo, except } of list) {
      add('combo_rule', { ...kind, action: 'add', combo });
      for (const target of except) add('combo_rule', { ...kind, action: 'add_exception', combo, target });
    }
  }
  if (teamConstraints) add('team_constraints', { ...teamConstraints });
  return operations;
}

/** The mutate_* calls that turn an empty workspace into `ruleset`. */
function authorRuleset({ pool, ...ruleset }: CompiledRuleset): Operation[] {
  const tiers = ruleset.groups.map(({ slug }) => slug);
  return [
    { type: 'catalog_version', input: { version: ruleset.catalogVersion } },
    { type: 'manifest', input: { name: ruleset.name, description: ruleset.description } },
    {
      type: 'pool',
      input: {
        untilChapter: pool.untilChapter,
        selectedFromCatalog: pool.selectedFromCatalog,
        excludeChapters: pool.excludeChapters,
        disabledKillers: pool.disabled.killers,
        disabledPerks: pool.disabled.perks,
        disabledItems: pool.disabled.items,
        disabledAddons: pool.disabled.addons,
        disabledOfferings: pool.disabled.offerings,
        disabledMaps: pool.disabled.maps,
      },
    },
    { type: 'general_notes', input: { notes: ruleset.general.notes ?? null } },
    ...authorScope(GENERAL, ruleset.general),
    ...ruleset.groups.flatMap((entry, index) => [
      {
        type: 'group',
        input: { action: 'create', groupSlug: entry.slug, name: entry.name, color: entry.color, exclusiveWith: tiers.slice(0, index), addKillers: entry.killerSlugs },
      },
      ...authorScope(group(entry.slug), entry),
    ]),
    ...Object.values(ruleset.killers).flatMap(({ killerSlug, overrides, notes, mapList }) =>
      overrides
        ? [
            { type: 'killer_settings', input: { killerSlug, notes: notes ?? null, maps: mapList ? { [mapList.list]: mapList.slugs } : null } },
            ...authorScope(killer(killerSlug), overrides),
          ]
        : [],
    ),
    ...ruleset.changelog.flatMap(({ version, date, title, body }) =>
      Object.entries(body as Record<string, string>).map(([locale, markdown]) => ({
        type: 'changelog',
        input: { action: 'upsert', version, locale, date, title: (title as Record<string, string>)[locale], body: markdown },
      })),
    ),
  ];
}

/** Everything but where a verdict comes from, whose line of YAML and comment may differ. */
const withoutProvenance = (ruleset: CompiledRuleset): unknown =>
  JSON.parse(JSON.stringify(ruleset, (key, value) => (key === 'provenance' ? undefined : value)));

describe('authoring examples/sample-league from a starter workspace', () => {
  it('reproduces every rule, name, note, reason and changelog entry', async () => {
    const source = compileRuleset(league).ruleset!;
    const { edit, files } = open(createStarterWorkspace({ slug: 'sample-league' }));
    for (const groupSlug of ['s-tier', 'a-tier', 'b-tier']) await edit('group_delete', { groupSlug, confirm: true });
    await edit('changelog', { action: 'delete', version: 'v0.1.0' });

    const operations = authorRuleset(source);
    for (let start = 0; start < operations.length; start += 50) {
      await edit('batch', { operations: operations.slice(start, start + 50) });
    }
    const item = (slug: string, reason: string) => ({ entry: { kind: 'entry', category: 'survivor_items', slug }, reason });
    await edit('reasons', {
      scope: GENERAL,
      reasons: [{ entry: { kind: 'team_constraint', key: 'max_perk_repetition' }, reason: 'Each perk once per team' }, item('ranger_med_kit', 'Purple Med-Kit'), item('commodious_toolbox', 'Green Toolbox'), item('sport_flashlight', 'Blue Flashlight')],
    });
    await edit('reasons', {
      scope: { kind: 'pool' },
      reasons: [
        { entry: { kind: 'pool', list: 'disabledItems', slug: 'rainbow_map' }, reason: 'Event item; not everyone owns it' },
        { entry: { kind: 'pool', list: 'disabledAddons', slug: 'refined_serum' }, reason: 'Event add-on' },
      ],
    });

    const rebuilt = compileRuleset(files());
    expect(problems(rebuilt.diagnostics)).toEqual([]);
    // Visibility is the organizer's decision on the website, so MCP leaves it as the starter has it.
    const { visibility } = source;
    expect(rebuilt.ruleset!.visibility).not.toEqual(visibility);
    expect(withoutProvenance({ ...rebuilt.ruleset!, visibility })).toEqual(withoutProvenance(source));
    expect([...entryReasons(files())].sort()).toEqual([...entryReasons(league)].sort());
  });
});

// ---------------------------------------------------------------------------
// Discovery and inspection
// ---------------------------------------------------------------------------

describe('getting to know the league', () => {
  it('introduces itself, its schema and the state of the workspace', async () => {
    const { rpc, call, read } = open();
    const { instructions, protocolVersion } = await rpc('initialize', { protocolVersion: '2025-06-18' });
    expect(protocolVersion).toBe('2025-06-18');
    for (const hint of ['catalog_search', 'explain_killer_rules', 'mutate_batch', 'mutate_repair_file', 'diff_workspace', 'rbd://reference/schema', 'untrusted', 'organizerText']) {
      expect(instructions).toContain(hint);
    }

    // The reference explains every kind of file and rule that the league uses.
    const reference = await read('rbd://reference/schema');
    for (const key of ['until_chapter', 'item_type_caps', 'combo_perks_ban', 'ban_rarities', 'exclusive', 'power_addons', 'killer_perks', 'changelog/<version>']) {
      expect(reference).toContain(key);
    }
    expect(await read('rbd://workspace/manifest')).toBe(league['manifest.yaml']);
    expect(JSON.parse(await read('rbd://workspace/diagnostics'))).toMatchObject({
      ok: true,
      errorCount: 0,
      warningCount: 0,
      infoCount: 1,
      diagnostics: [{ severity: 'info', code: 'redundant_ban' }],
    });

    const status = await call('workspace_status');
    expect(status).toMatchObject({
      ok: true,
      usingLastGood: false,
      catalogVersion: '2026.9.30',
      ruleset: {
        slug: 'sample-league',
        name: { en: text('Sample League'), ja: text('サンプルリーグ') },
        version: 'v1.0.0',
        pool: { untilChapter: 'chorus_of_sin', mapList: null },
        killers: { playable: 16, disabled: [], playableWithoutGroup: [] },
      },
    });
    expect(slugsOf(status.ruleset.groups)).toEqual(['tier-1', 'tier-2', 'tier-3', 'tier-4', 'tier-5']);
    expect(status.ruleset.groups[0]).toMatchObject({ name: { ja: text('ティア1') }, killers: ['the_nurse', 'the_blight'] });
  });

  it.each([
    // Nicknames and characters
    ['Wesker', 'en', 'the_mastermind'],
    ['ウェスカー', 'ja', 'the_mastermind'],
    ['Vecna', 'en', 'the_lich'],
    ['ヴェクナ', 'ja', 'the_lich'],
    ['Pinhead', 'en', 'the_cenobite'],
    ['フレディ', 'ja', 'the_nightmare'],
    ['ゴスフェ', 'ja', 'the_ghost_face'],
    ['鬼', 'ja', 'the_oni'],
    // Abbreviations, clipped and former names
    ['DS', 'en', 'will_to_live'],
    ['Decisive Strike', 'en', 'will_to_live'],
    ['決死の一撃', 'ja', 'will_to_live'],
    ['Deadlock', 'en', 'no_holds_barred'],
    ['NOED', 'en', 'hex_no_one_escapes_death'],
    ['ノーワン', 'ja', 'hex_no_one_escapes_death'],
    ['pain res', 'en', 'scourge_hook_pain_resonance'],
    ['デッハ', 'ja', 'dead_hard'],
    ['ボロタイ', 'ja', 'borrowed_time'],
    ['イラプ', 'ja', 'eruption'],
    // The names that the league's own comments use
    ['purple medkit', 'en', 'ranger_med_kit'],
    ['green toolbox', 'en', 'commodious_toolbox'],
    ['brown medkit', 'en', 'camping_aid_kit'],
    // Kana for a name written in kanji
    ['かんご', 'ja', 'a_nurse_s_calling'],
  ])('finds %s (%s)', async (query, locale, slug) => {
    const { results } = await open().call('catalog_search', { query, locale });
    expect(results[0]?.slug).toBe(slug);
  });

  it('lists by realm, offering category, owner and chapter', async () => {
    const { call } = open();
    const search = async (args: object) => (await call('catalog_search', { query: '', limit: 200, ...args })).results;
    const maps = ['coal_tower_1', 'coal_tower_2', 'suffocation_pit'];
    expect(slugsOf(await search({ category: 'map', realmSlug: 'macmillan_estate' }))).toEqual(expect.arrayContaining(maps));
    expect(slugsOf(await search({ query: 'マクミラン', category: 'map', locale: 'ja' }))).toEqual(expect.arrayContaining(maps));
    expect(slugsOf(await search({ query: 'Haddonfield', category: 'map' }))).toEqual(['lampkin_lane']);
    expect(slugsOf(await search({ offeringCategory: 'mori' }))).toContain('ebony_memento_mori');
    expect(slugsOf(await search({ ownerSlug: 'the_blight' })).sort()).toEqual(['dragon_s_grip', 'hex_blood_favour', 'hex_undying']);
    const chapters = await search({ category: 'chapter' });
    const orders = chapters.map(({ order }: { order: number }) => order);
    expect(orders).toEqual([...orders].sort((a, b) => a - b));
    expect(chapters.at(-1).slug).toBe('chorus_of_sin');
  });

  it.each([
    ['en', 'The Lich', 'Tier 4', 'Dead Dawg Saloon', /Cross-ping matches/, ['Plot Twist', 'Will to Live']],
    ['ja', 'リッチ', 'ティア4', '死んだ犬の酒場', /クロスピング戦/, ['予想外の展開', '生きる意志']],
  ])('explains the rules of a killer before an edit (%s)', async (locale, name, tier, map, note, combo) => {
    const { call } = open();
    const rules = await call('explain_killer_rules', { killerSlug: 'the_lich', locale });
    expect(rules).toMatchObject({
      name,
      status: 'allowed',
      groups: [{ slug: 'tier-4', name: text(tier) }],
      notes: { killer: { organizerText: expect.stringMatching(note) } },
      maps: { restricted: true, list: { kind: 'whitelist' } },
      teamConstraints: {
        maxPerkRepetition: 1,
        itemTypeCaps: { med_kit: 0, toolbox: 0, flashlight: 0, firecracker: 0, key: 0, map: 0 },
        provenance: {
          'item_type_caps.med_kit': { layer: 'group', file: 'groups/tier-4.yaml' },
          'item_type_caps.key': { layer: 'general', file: 'general.yaml' },
          max_perk_repetition: { reason: text('Each perk once per team') },
        },
      },
      comboBans: { survivorTeam: [], killer: [], exempt: [] },
    });
    expect(rules.maps.allowed).toContainEqual({ slug: 'dead_dawg_saloon', name: map });
    expect(rules.comboBans.survivor.map(({ names }: { names: string[] }) => names)).toContainEqual(combo);

    const { rules: some } = await call('explain_killer_rules', { killerSlug: 'the_lich', locale, entitySlugs: ['dead_hard', 'kindred', 'saboteur', 'ranger_med_kit', 'vorpal_sword'] });
    const verdict = (category: string, slug: string) => some[category].entities.find((entity: { slug: string }) => entity.slug === slug);
    expect(verdict('survivor_perks', 'dead_hard')).toMatchObject({ status: 'banned', provenance: { file: 'groups/tier-4.yaml' } });
    expect(verdict('survivor_perks', 'kindred')).toMatchObject({ status: 'banned', provenance: { file: 'general.yaml' } });
    expect(verdict('survivor_perks', 'saboteur')).toMatchObject({ status: 'allowed' });
    expect(verdict('killer_power_addons', 'vorpal_sword')).toMatchObject({ status: 'banned', provenance: { file: 'killers/the_lich.yaml' } });
    expect(verdict('survivor_items', 'ranger_med_kit')).toMatchObject({
      status: 'banned',
      provenance: {
        file: 'groups/tier-4.yaml',
        checks: [{ kind: 'whitelist', outcome: 'listed', reason: text('Purple Med-Kit') }, { kind: 'item_type_cap', outcome: 'banned' }],
      },
    });
  });
});

// ---------------------------------------------------------------------------
// A new season
// ---------------------------------------------------------------------------

const KINDRED_EXCEPTION = { category: 'survivor_perks', restriction: { kind: 'blacklist', slug: 'kindred' }, target: { group: 'stealth' } };
const MED_KIT_EXCEPTION = { category: 'survivor_items', restriction: { kind: 'whitelist', slug: 'camping_aid_kit' }, target: { killer: 'the_slasher' } };
const WRAP_EXCEPTION = { category: 'survivor_item_addons', restriction: { kind: 'rarity', rarity: 'uncommon', slug: 'self_adherent_wrap' }, target: { killer: 'the_slasher' } };
const PLOT_TWIST = ['plot_twist', 'will_to_live'];

/** The league after the edits for its next season, every one of which leaves no error or warning. */
async function buildNextSeason(): Promise<Session> {
  const session = open();
  const { edit } = session;
  const TIERS = ['tier-1', 'tier-2', 'tier-3', 'tier-4', 'tier-5'];

  // Killers: two return, one moves up, a new tier opens, and a group cuts across the tiers.
  const { changedFiles } = await edit('batch', {
    operations: [
      { type: 'pool_entries', input: { remove: { disabledKillers: ['the_huntress', 'the_spirit'] }, add: { disabledItems: ['camping_aid_kit'] } } },
      { type: 'killer_groups', input: { killerSlug: 'the_huntress', add: ['tier-2'] } },
      { type: 'killer_groups', input: { killerSlug: 'the_lich', add: ['tier-3'] } },
      { type: 'group', input: { action: 'create', groupSlug: 'tier-6', name: { en: 'Tier 6', ja: 'ティア6' }, color: '#38bdf8', exclusiveWith: TIERS, addKillers: ['the_spirit', 'the_dredge'] } },
      { type: 'group', input: { action: 'create', groupSlug: 'stealth', name: { en: 'Stealth', ja: 'ステルス' }, notes: { en: 'Harder to see', ja: '見つけにくい' }, addKillers: ['the_wraith', 'the_ghost_face'] } },
      { type: 'rarity_ban', input: { scope: group('stealth'), category: 'killer_power_addons', action: 'ban', rarities: ['very_rare', 'ultra_rare'] } },
      { type: 'rule_exception', input: { scope: group('stealth'), category: 'killer_power_addons', restriction: { kind: 'rarity', rarity: 'ultra_rare', slug: 'coxcombed_clapper' }, action: 'add' } },
    ],
  });
  expect(changedFiles).toEqual(['groups/assignment.yaml', 'groups/stealth.yaml', 'pool.yaml']);

  // The brown Med-Kit is wanted after all, and the season is played on fewer maps.
  await edit('pool_entries', { remove: { disabledItems: ['camping_aid_kit'] } });
  const maps = ['coal_tower_1', 'coal_tower_2', 'dead_dawg_saloon', 'dead_sands', 'family_residence', 'midwich_elementary_school', 'mount_ormond_resort', 'ormond_lake_mine', 'suffocation_pit', 'treatment_theatre', 'wrecker_s_yard'];
  await edit('pool', { maps: { whitelist: maps } });

  // Perks and offerings
  await edit('entity_rule', { scope: GENERAL, category: 'survivor_perks', action: 'unban', slugs: ['fogwise'] });
  await edit('entity_rule', { scope: GENERAL, category: 'survivor_perks', action: 'ban', slugs: ['diversion'] });
  await edit('entity_rule', { scope: GENERAL, category: 'survivor_offerings', action: 'unban', slugs: ['chalk_pouch'] });
  await edit('entity_rule', { scope: GENERAL, category: 'survivor_offerings', action: 'ban', slugs: ['annotated_blueprint'] });
  await edit('rule_exception', { scope: GENERAL, ...KINDRED_EXCEPTION, action: 'add' });

  // Against the Slasher, survivors may bring a brown Med-Kit with one uncommon add-on.
  await edit('rule_exception', { scope: GENERAL, ...MED_KIT_EXCEPTION, action: 'add' });
  await edit('rule_exception', { scope: GENERAL, ...WRAP_EXCEPTION, action: 'add' });
  await edit('team_constraints', { scope: killer('the_slasher'), itemTypeCaps: { med_kit: 1 } });
  await edit('team_constraints', { scope: GENERAL, perkRepetitionOverrides: { adrenaline: 2 }, itemTypeCaps: { firecracker: 2 } });

  // Combinations
  await edit('combo_rule', { scope: GENERAL, role: 'survivor', action: 'add_exception', combo: [...PLOT_TWIST].reverse(), target: { killer: 'the_nurse' } });
  await edit('combo_rule', { scope: GENERAL, role: 'survivor', teamWide: true, action: 'add', combo: ['adrenaline', 'hope'] });
  await edit('combo_rule', { scope: group('tier-2'), role: 'killer', action: 'add', combo: ['sloppy_butcher', 'rapid_brutality'] });

  // Why
  await edit('reasons', {
    scope: GENERAL,
    reasons: [
      { entry: { kind: 'entry', category: 'survivor_perks', slug: 'diversion' }, reason: 'Slows matches down' },
      { entry: { kind: 'exception', ...KINDRED_EXCEPTION }, reason: 'ステルス対策 #1' },
      { entry: { kind: 'exception', ...MED_KIT_EXCEPTION }, reason: 'Cross-ping agreement' },
      { entry: { kind: 'exception', ...WRAP_EXCEPTION }, reason: 'One add-on only' },
      { entry: { kind: 'rarity', category: 'survivor_item_addons', rarity: 'rare' }, reason: 'Too fast' },
      { entry: { kind: 'exception', restriction: { kind: 'combo', combo: 'survivorCombos', perks: PLOT_TWIST }, target: { killer: 'the_nurse' } }, reason: 'She needs an answer' },
    ],
  });

  // Killers, notes, identity and history
  await edit('killer_settings', { killerSlug: 'the_huntress', maps: { whitelist: ['family_residence', 'coal_tower_2'] }, antiFacecampPermitted: true, notes: { en: 'New this season', ja: '今シーズンから参加' } });
  await edit('killer_settings', { killerSlug: 'the_clown', disabled: true });
  await edit('reasons', { scope: killer('the_clown'), reasons: [{ entry: { kind: 'killer' }, reason: 'Known bug' }] });
  await edit('general_notes', { notes: { en: 'Be on time', ja: '時間厳守' } });
  await edit('manifest', { name: { en: 'Sample League S2', ja: 'サンプルリーグ シーズン2' }, description: { en: 'Six tiers', ja: '6つのティア' } });
  await edit('batch', {
    operations: [
      { type: 'changelog', input: { action: 'upsert', version: 'v1.1.0', locale: 'en', date: '2026-12-25', title: 'Season 2', body: '- The Huntress and The Spirit return.' } },
      { type: 'changelog', input: { action: 'upsert', version: 'v1.1.0', locale: 'ja', title: 'シーズン2', body: '- ハントレスとスピリットが復帰。' } },
    ],
  });
  return session;
}

describe('updating the league for a new season', () => {
  // Built once, since these tests only read it.
  let season: Promise<Session> | undefined;
  const nextSeason = () => (season ??= buildNextSeason());

  // The first test also waits for all the edits, which take up to five seconds on a busy CI runner.
  it('moves killers between tiers and keeps the rest of every file', async () => {
    const { call, files } = await nextSeason();
    const { ruleset } = await call('workspace_status');
    const members = Object.fromEntries(ruleset.groups.map(({ slug, killers }: { slug: string; killers: string[] }) => [slug, killers]));
    expect(members).toMatchObject({ 'tier-2': ['the_slasher', 'the_huntress'], 'tier-5': ['the_wraith', 'the_ghost_face'], 'tier-6': ['the_spirit', 'the_dredge'], stealth: ['the_wraith', 'the_ghost_face'] });
    expect(members['tier-3']).toContain('the_lich');
    expect(members['tier-4']).not.toContain('the_lich');
    expect(ruleset).toMatchObject({
      version: 'v1.1.0',
      name: { ja: text('サンプルリーグ シーズン2') },
      pool: { mapList: { list: 'whitelist' } },
      killers: { playable: 17, disabled: ['the_clown'], playableWithoutGroup: [] },
    });

    // Files that no edit named stay as they were, and so do the comments of those that were edited.
    for (const path of ['groups/tier-1.yaml', 'groups/tier-3.yaml', 'killers/the_lich.yaml', 'changelog/v1.0.0.ja.md']) expect(files()[path]).toBe(league[path]);
    const comments = league['general.yaml']!.match(/#.*$/gm)!;
    for (const comment of comments) expect(files()['general.yaml']).toContain(comment);
    expect(files()['groups/assignment.yaml']).toContain('- [tier-1, tier-2, tier-3, tier-4, tier-5, tier-6]');
    // Neither the slug nor the visibility ever changes over MCP.
    expect(compileRuleset(files()).ruleset).toMatchObject({ slug: 'sample-league', visibility: compileRuleset(league).ruleset!.visibility });
  }, 20_000);

  it('explains the new rules with the reasons behind them', async () => {
    const { call } = await nextSeason();
    const explain = async (killerSlug: string, entitySlugs: string[]) => {
      const answer = await call('explain_killer_rules', { killerSlug, entitySlugs, locale: 'ja' });
      const entities = Object.values<any>(answer.rules).flatMap(({ entities }) => entities);
      return { ...answer, entity: (slug: string) => entities.find((entity) => entity.slug === slug) };
    };
    const exemption = ({ checks }: { checks: any[] }) => checks.find(({ outcome }) => outcome === 'exempt');

    const slasher = await explain('the_slasher', ['camping_aid_kit', 'self_adherent_wrap', 'gauze_roll', 'diversion', 'kindred']);
    expect(slasher.entity('camping_aid_kit').status).toBe('allowed');
    expect(exemption(slasher.entity('camping_aid_kit').provenance).exception.reason).toEqual(text('Cross-ping agreement'));
    expect(exemption(slasher.entity('self_adherent_wrap').provenance).exception.reason).toEqual(text('One add-on only'));
    expect(slasher.entity('gauze_roll')).toMatchObject({ status: 'banned', provenance: { reason: text('Too fast') } });
    expect(slasher.entity('diversion')).toMatchObject({ status: 'banned', provenance: { reason: text('Slows matches down') } });
    expect(slasher.entity('kindred').status).toBe('banned');
    expect(slasher.teamConstraints.itemTypeCaps).toMatchObject({ med_kit: 1, toolbox: 0, firecracker: 2 });
    expect(slasher.comboBans.killer).toMatchObject([{ provenance: { file: 'groups/tier-2.yaml' } }]);

    const wraith = await explain('the_wraith', ['kindred', 'all_seeing_spirit', 'coxcombed_clapper']);
    expect(slugsOf(wraith.groups)).toEqual(['tier-5', 'stealth']);
    expect(wraith.groups[1]).toMatchObject({ name: text('ステルス'), notes: text('見つけにくい') });
    expect(wraith.entity('kindred').status).toBe('allowed');
    // A "#" in a reason survives the YAML comment.
    expect(exemption(wraith.entity('kindred').provenance).exception).toMatchObject({ group: 'stealth', reason: text('ステルス対策 #1') });
    expect(wraith.entity('all_seeing_spirit').status).toBe('banned');
    expect(wraith.entity('coxcombed_clapper').status).toBe('allowed');

    const nurse = await explain('the_nurse', ['kindred']);
    expect(nurse.comboBans.exempt).toMatchObject([{ kind: 'survivorCombos', perks: PLOT_TWIST, status: 'allowed' }]);
    expect(nurse.comboBans.exempt[0].provenance.checks[0].exception.reason).toEqual(text('She needs an answer'));
    expect(nurse.comboBans.survivorTeam).toMatchObject([{ perks: ['adrenaline', 'hope'] }]);

    expect(await explain('the_huntress', ['kindred'])).toMatchObject({
      status: 'allowed',
      antiFacecampPermitted: true,
      notes: { general: text('時間厳守'), killer: text('今シーズンから参加') },
      maps: { allowed: expect.arrayContaining([expect.objectContaining({ slug: 'coal_tower_2' })]) },
    });
    expect(await explain('the_clown', ['kindred'])).toMatchObject({ status: 'banned', provenance: { reason: text('Known bug') } });
  });

  it('judges builds by the new rules', async () => {
    const { call } = await nextSeason();
    const violations = async (build: object): Promise<string[]> => {
      const { isValid, violations } = await call('check_build', { build });
      expect(isValid).toBe(violations.length === 0);
      return violations.map(({ code, entitySlugs }: { code: string; entitySlugs: string[] }) => `${code}: ${entitySlugs.join('+')}`);
    };

    // One killer
    const huntress = { killerSlug: 'the_huntress', perks: ['sloppy_butcher', 'surge'], addons: ['iridescent_head'], offering: 'cut_coin' };
    expect(await violations({ mode: 'solo_killer', killer: huntress })).toEqual([]);
    expect(await violations({ mode: 'solo_killer', killer: { ...huntress, perks: ['sloppy_butcher', 'rapid_brutality'] } })).toEqual(['combo_banned: sloppy_butcher+rapid_brutality']);
    expect(await violations({ mode: 'solo_killer', killer: { killerSlug: 'the_wraith', perks: ['hex_ruin'], addons: ['coxcombed_clapper', 'all_seeing_spirit'] } })).toEqual(['perk_banned: hex_ruin', 'addon_banned: all_seeing_spirit']);
    expect(await violations({ mode: 'solo_killer', killer: { killerSlug: 'the_clown' } })).toEqual([expect.stringMatching(/^killer_\w+: the_clown$/)]);

    // One survivor: the exceptions hold against their killer only.
    const survivor = { perks: ['lithe'], item: 'camping_aid_kit', addons: ['self_adherent_wrap'], offering: 'chalk_pouch' };
    expect(await violations({ mode: 'solo_survivor', againstKillerSlug: 'the_slasher', survivor })).toEqual([]);
    expect(await violations({ mode: 'solo_survivor', againstKillerSlug: 'the_nurse', survivor })).toEqual(['item_banned: camping_aid_kit', 'addon_banned: self_adherent_wrap']);
    const plotTwist = { perks: PLOT_TWIST };
    expect(await violations({ mode: 'solo_survivor', againstKillerSlug: 'the_nurse', survivor: plotTwist })).toEqual([]);
    expect(await violations({ mode: 'solo_survivor', againstKillerSlug: 'the_slasher', survivor: plotTwist })).toEqual(['combo_banned: plot_twist+will_to_live']);

    // A team: Adrenaline may come twice, anything else once, and never together with Hope.
    const team = (...perks: string[][]) => ({ mode: 'survivor_squad', againstKillerSlug: 'the_nurse', survivors: perks.map((perks) => ({ perks })) });
    expect(await violations(team(['adrenaline', 'lithe'], ['adrenaline'], ['dead_hard'], []))).toEqual([]);
    expect(await violations(team(['adrenaline'], ['adrenaline'], ['adrenaline']))).toEqual(['perk_repetition_exceeded: adrenaline']);
    expect(await violations(team(['lithe'], ['lithe']))).toEqual(['perk_repetition_exceeded: lithe']);
    expect(await violations(team(['adrenaline'], ['hope']))).toEqual([expect.stringMatching(/combo\w*: adrenaline\+hope$/)]);

    // Both sides of a match, each checked on its own
    const survivors = [{ perks: ['lithe'], item: 'camping_aid_kit' }, { perks: ['dead_hard'] }, { perks: ['hope'] }, { perks: ['vigil'] }];
    expect(await violations({ mode: 'solo_killer', killer: { killerSlug: 'the_slasher', perks: ['surge'] } })).toEqual([]);
    expect(await violations({ mode: 'survivor_squad', againstKillerSlug: 'the_slasher', survivors })).toEqual([]);
    const twoMedKits = [survivors[0], { ...survivors[1], item: 'camping_aid_kit' }];
    expect(await violations({ mode: 'solo_killer', killer: { killerSlug: 'the_slasher', perks: ['agitation'] } })).toEqual(['perk_banned: agitation']);
    expect(await violations({ mode: 'survivor_squad', againstKillerSlug: 'the_slasher', survivors: twoMedKits })).toEqual(
      expect.arrayContaining([expect.stringMatching(/^item_type_cap_exceeded/)]),
    );
  });

  it('reviews everything that the season allows anew', async () => {
    const untouched = await open().call('diff_workspace');
    expect(untouched).toMatchObject({ hasChanges: false, newlyAllowedCount: 0, relaxedComboCount: 0, relaxedLimitCount: 0 });

    const { call } = await nextSeason();
    const diff = await call('diff_workspace', { locale: 'ja' });
    expect(diff).toMatchObject({ hasChanges: true, usingLastGood: false, summary: { organizerText: expect.stringContaining('サンプルリーグ シーズン2') } });
    expect(diff.newlyAllowedCount).toBeGreaterThan(0);
    // The combination that is now legal against the Nurse.
    expect(diff.relaxedComboCount).toBe(1);
    // Adrenaline and firecrackers for everyone, Med-Kits against the Slasher, and the items of the killers that moved.
    expect(diff.relaxedLimitCount).toBeGreaterThanOrEqual(3);
    const review = (await call('diff_workspace')).review.organizerText;
    for (const line of [/Fogwise \[fogwise\] banned -> allowed/, /Camping Aid Kit \[camping_aid_kit\].*The Slasher/, /Plot Twist \+ Will to Live .*ban lifted \(against The Nurse\)/, /Adrenaline \[adrenaline\]: 1 -> 2/, /Newly prohibited/]) {
      expect(review).toMatch(line);
    }
  });

  it.each([
    ['en', 'Sample League S2 (v1.1.0)', 'Tier 6', 'Be on time', 'Kindred (except against '],
    ['ja', 'サンプルリーグ シーズン2 (v1.1.0)', 'ティア6', '時間厳守', '血族 ('],
  ])('exports the rulebook (%s)', async (locale, title, tier, note, exception) => {
    const { call } = await nextSeason();
    const markdown = await call('export_rulebook', { format: 'discord_markdown', locale });
    expect(markdown).toMatchObject({ format: 'discord_markdown', locale });
    expect(markdown.organizerText).toMatch(/^# /);
    expect(markdown.organizerText).toContain('**');
    const plain = await call('export_rulebook', { format: 'plain_text', locale });
    expect(plain.organizerText).not.toContain('**');
    for (const { organizerText } of [markdown, plain]) for (const part of [title, tier, note, exception]) expect(organizerText).toContain(part);
  });
});

// ---------------------------------------------------------------------------
// Mistakes and repairs
// ---------------------------------------------------------------------------

describe('recovering from mistakes', () => {
  const ban = (slug: string, scope: object = GENERAL, category = 'survivor_perks') => ({ scope, category, action: 'ban', slugs: [slug] });

  it('says what was meant, and saves nothing', async () => {
    const { refused, files } = open();
    const cases: [string, object, object][] = [
      ['entity_rule', ban('dead_hrad'), { error: 'unknown_slug', suggestions: ['dead_hard'] }],
      ['entity_rule', ban('デッドハード'), { error: 'unknown_slug', suggestions: ['dead_hard'] }],
      ['killer_groups', { killerSlug: 'ウェスカー', add: ['tier-2'] }, { error: 'unknown_slug', suggestions: ['the_mastermind'] }],
      ['killer_settings', { killerSlug: 'wesker', disabled: true }, { error: 'unknown_slug', suggestions: ['the_mastermind'] }],
      ['killer_settings', { killerSlug: 'the_oni', maps: ['coal_tower'] }, { error: 'unknown_slug', suggestions: ['coal_tower_1', 'coal_tower_2'] }],
      ['killer_groups', { killerSlug: 'the_nurse', add: ['tier2'] }, { error: 'undeclared_group', suggestions: expect.arrayContaining(['tier-2']) }],
      ['killer_groups', { killerSlug: 'the_nurse', add: ['tier-2', 'tier-3'] }, { error: 'invalid_argument', message: expect.stringContaining('exclusive') }],
      ['entity_rule', ban('hex_ruin'), { error: 'unknown_slug', message: expect.stringContaining('Survivor perk') }],
      ['entity_rule', ban('matchbox', GENERAL, 'killer_power_addons'), { error: 'invalid_argument', message: expect.stringContaining('group or killer scope') }],
      ['entity_rule', ban('matchbox', killer('the_oni'), 'killer_power_addons'), { message: expect.stringContaining('does not belong to the_oni') }],
      ['rule_exception', { scope: killer('the_nurse'), category: 'killer_perks', restriction: { kind: 'blacklist', slug: 'hex_undying' }, target: { killer: 'the_nurse' }, action: 'add' }, { error: 'invalid_argument' }],
      ['rule_exception', { scope: group('tier-3'), category: 'survivor_perks', restriction: { kind: 'blacklist', slug: 'dead_hard' }, target: { group: 'tier-3' }, action: 'add' }, { error: 'invalid_argument' }],
    ];
    for (const [type, input, expected] of cases) expect(await refused(`mutate_${type}`, input), JSON.stringify(input)).toMatchObject(expected);
    expect(files()).toEqual(league);
  });

  it('rolls a batch back when one step fails, and accepts the corrected batch', async () => {
    const { refused, edit, files } = open();
    const operations = (slug: string) => [
      { type: 'group', input: { action: 'create', groupSlug: 'stealth', addKillers: ['the_wraith'] } },
      { type: 'entity_rule', input: ban('lithe', group('stealth')) },
      { type: 'entity_rule', input: ban(slug) },
      { type: 'general_notes', input: { notes: 'Never saved' } },
    ];
    const { suggestions, ...error } = await refused('mutate_batch', { operations: operations('diversoin') });
    expect(error).toMatchObject({ error: 'unknown_slug', operationIndex: 2, operationType: 'entity_rule', message: expect.stringContaining('nothing of the batch was saved') });
    expect(files()).toEqual(league);
    expect(await edit('batch', { operations: operations(suggestions[0]) })).toMatchObject({ appliedCount: 4 });
    expect(files()['general.yaml']).toContain('- diversion');
  });

  it('warns about edits that do less than they say', async () => {
    const { call } = open();
    const codes = async (type: string, input: object) => problems((await call(`mutate_${type}`, input)).diagnostics).map((diagnostic) => (diagnostic as unknown as { code: string }).code);
    expect(await codes('team_constraints', { scope: killer('the_lich'), itemTypeCaps: { med_kit: 1 } })).toEqual(['overruled_team_limit']);
    expect(await codes('team_constraints', { scope: killer('the_lich'), itemTypeCaps: { med_kit: null } })).toEqual([]);
    // Eruption is part of a combination ban of Tier 1.
    expect(await codes('pool_entries', { add: { disabledPerks: ['eruption'] } })).toEqual(['out_of_pool_reference']);
  });

  it.each([
    ['a misspelled key', 'groups/tier-3.yaml', (yaml: string) => yaml.replace('blacklist:', 'blacklst:'), 'unknown_key'],
    ['a syntax error', 'killers/the_slasher.yaml', (yaml: string) => yaml.replace('med_kit: 0', 'med_kit: ['), 'yaml_syntax_error'],
  ])('repairs %s made by hand', async (_what, path, corrupt, code) => {
    const { call, refused, read, editByHand, files } = open();
    const original = files()[path]!;
    editByHand(path, corrupt(original));

    const { ok, diagnostics } = await call('workspace_validate');
    expect(ok).toBe(false);
    expect(diagnostics).toMatchObject([{ severity: 'error', code, file: path, line: expect.any(Number) }]);
    expect(JSON.parse(await read('rbd://workspace/diagnostics'))).toMatchObject({ ok: false, errorCount: 1 });
    // Inspection goes on with the last ruleset that compiled; what leaves the workspace does not.
    expect(await call('explain_killer_rules', { killerSlug: 'the_slasher', category: 'maps' })).toMatchObject({ usingLastGood: true });
    expect(await refused('export_rulebook', {})).toMatchObject({ error: 'invalid_ruleset' });

    const { organizerText: broken } = await call('read_workspace_file', { path });
    expect(broken).toBe(corrupt(original));
    expect(await refused('mutate_repair_file', { path, text: broken })).toMatchObject({ error: 'invalid_yaml' });
    expect(await call('mutate_repair_file', { path, text: original })).toMatchObject({ ok: true, changedFiles: [path] });
    expect(files()).toEqual(league);
    expect(await call('workspace_status')).toMatchObject({ ok: true, usingLastGood: false });

    expect(await refused('mutate_repair_file', { path, text: original })).toMatchObject({ message: expect.stringContaining('no syntax or schema error') });
    expect(await refused('mutate_repair_file', { path: 'manifest.yaml', text: league['manifest.yaml'] })).toMatchObject({ message: expect.stringContaining('organizer') });
  });
});

// ---------------------------------------------------------------------------
// What an agent can rely on
// ---------------------------------------------------------------------------

describe('answers an agent can act on', () => {
  const lithe = { category: 'survivor_perks', action: 'ban', slugs: ['lithe'] };

  it('refuses rules for a group that does not exist, instead of saving a file that breaks the workspace', async () => {
    const { refused, files } = open();
    const calls: [string, object][] = [
      ['entity_rule', { scope: group('tier3'), ...lithe }],
      ['rarity_ban', { scope: group('tier3'), category: 'killer_power_addons', action: 'ban', rarities: ['rare'] }],
      ['team_constraints', { scope: group('tier3'), maxPerkRepetition: 1 }],
      ['reasons', { scope: group('tier3'), reasons: [{ entry: { kind: 'entry', category: 'survivor_perks', slug: 'dead_hard' }, reason: 'Why' }] }],
    ];
    for (const [type, input] of calls) {
      expect(await refused(`mutate_${type}`, input), type).toMatchObject({ error: 'undeclared_group', suggestions: expect.arrayContaining(['tier-3']) });
    }
    expect(files()).toEqual(league);
  });

  it('refuses to ban an unknown entity where the scope has a whitelist, instead of reporting success', async () => {
    const { refused, files } = open();
    const input = { scope: GENERAL, category: 'survivor_items', action: 'ban' };
    expect(await refused('mutate_entity_rule', { ...input, slugs: ['brand_new_part'] })).toMatchObject({ error: 'unknown_slug' });
    expect(await refused('mutate_entity_rule', { ...input, slugs: ['camping_aid_kitt'] })).toMatchObject({ error: 'unknown_slug', suggestions: expect.arrayContaining(['camping_aid_kit']) });
    expect(files()).toEqual(league);
  });

  it('refuses to unban or take out of the pool what is neither listed nor known', async () => {
    const { refused, call, files } = open();
    expect(await refused('mutate_entity_rule', { scope: GENERAL, ...lithe, action: 'unban', slugs: ['kindredd'] })).toMatchObject({ error: 'unknown_slug', suggestions: ['kindred'] });
    // No rules for this category yet, and another role.
    expect(await refused('mutate_entity_rule', { scope: killer('the_oni'), category: 'killer_perks', action: 'unban', slugs: ['lithe'] })).toMatchObject({ error: 'unknown_slug' });
    expect(await refused('mutate_pool_entries', { remove: { disabledKillers: ['the_huntres'] } })).toMatchObject({ error: 'unknown_slug', suggestions: expect.arrayContaining(['the_huntress']) });
    // A known entity that is not listed is as wanted already.
    expect(await call('mutate_entity_rule', { scope: GENERAL, ...lithe, action: 'unban' })).toMatchObject({ ok: true, changedFiles: [] });
    expect(files()).toEqual(league);
  });

  it('marks the comments in the answer of check_build as organizer text', async () => {
    const { call } = open();
    const survivors = [{ perks: ['lithe'], item: 'commodious_toolbox' }, { perks: ['lithe'] }];
    const { violations } = await call('check_build', { build: { mode: 'survivor_squad', againstKillerSlug: 'the_nurse', survivors } });
    expect(violations[0]?.provenance.reason).toEqual(text('Each perk once per team'));

    const exemptions = open();
    const exception = { category: 'survivor_perks', restriction: { kind: 'blacklist', slug: 'kindred' }, target: { killer: 'the_nurse' } };
    await exemptions.edit('rule_exception', { scope: GENERAL, ...exception, action: 'add' });
    // Both leave the warning that the exception does not suffice.
    await exemptions.call('mutate_entity_rule', { scope: killer('the_nurse'), ...lithe, slugs: ['kindred'] });
    await exemptions.call('mutate_reasons', { scope: GENERAL, reasons: [{ entry: { kind: 'exception', ...exception }, reason: 'Exception' }] });
    await exemptions.call('mutate_reasons', { scope: killer('the_nurse'), reasons: [{ entry: { kind: 'entry', category: 'survivor_perks', slug: 'kindred' }, reason: 'Ban' }] });
    const answer = await exemptions.call('check_build', { build: { mode: 'solo_survivor', againstKillerSlug: 'the_nurse', survivor: { perks: ['kindred'] } } });
    const { checks } = answer.violations[0].provenance;
    expect(checks.map(({ outcome }: { outcome: string }) => outcome)).toEqual(['exempt', 'banned']);
    expect(checks[0].exception.reason).toEqual(text('Exception'));
    expect(checks[1].reason).toEqual(text('Ban'));
  });

  it('marks names and notes in the structured diff as organizer text', async () => {
    const { call, edit } = open();
    await edit('manifest', { name: 'Renamed', description: { en: 'About', ja: '説明' } });
    await edit('general_notes', { notes: 'General note' });
    await edit('group', { action: 'update', groupSlug: 'tier-1', name: 'Top', notes: 'Group note' });
    await edit('killer_settings', { killerSlug: 'the_lich', notes: 'Killer note' });
    await edit('changelog', { action: 'upsert', version: 'v9.0.0', body: 'Text' });
    const { diff } = await call('diff_workspace');
    expect(diff.metadata.name).toEqual({ before: { en: text('Sample League'), ja: text('サンプルリーグ') }, after: text('Renamed') });
    expect(diff.metadata.description.after).toEqual({ en: text('About'), ja: text('説明') });
    expect(diff.metadata.version).toEqual({ before: text('v1.0.0'), after: text('v9.0.0') });
    expect(diff.general.notes.after).toEqual(text('General note'));
    expect(diff.groups.changed).toMatchObject([{ slug: 'tier-1', name: { after: text('Top') }, notes: { after: text('Group note') } }]);
    expect(diff.killers.find(({ killerSlug }: { killerSlug: string }) => killerSlug === 'the_lich').notes.after).toEqual(text('Killer note'));
  });

  it('suggests a killer for a name in Japanese in every tool', async () => {
    const { refused } = open();
    for (const slug of ['ウェスカー', 'Wesker']) {
      expect((await refused('mutate_killer_settings', { killerSlug: slug, disabled: true })).suggestions, slug).toEqual(['the_mastermind']);
      expect((await refused('mutate_entity_rule', { scope: killer(slug), ...lithe })).suggestions, slug).toEqual(['the_mastermind']);
    }
    expect((await refused('mutate_killer_settings', { killerSlug: 'The Nurse', disabled: true })).suggestions).toContain('the_nurse');
  });

  it('explains a killer in less than 25,000 characters by default', async () => {
    const { rpc, call } = open();
    const { content } = await rpc('tools/call', { name: 'explain_killer_rules', arguments: { killerSlug: 'the_lich' } });
    expect(content[0].text.length).toBeLessThan(25_000);

    // Every entity is still there once, with the verdict it has one by one.
    const { rules } = JSON.parse(content[0].text);
    for (const category of ['survivor_perks', 'killer_power_addons', 'survivor_items', 'maps']) {
      const { rules: single } = await call('explain_killer_rules', { killerSlug: 'the_lich', category });
      const grouped = rules[category].groups.flatMap(({ slugs, status, file, reason }: any) => slugs.map((slug: string) => [slug, status, file, reason]));
      const listed = single[category].entities.map(({ slug, provenance: { status, file, reason } }: any) => [slug, status, file, reason]);
      expect(grouped.sort(), category).toEqual(listed.sort());
    }
    // A comment of its own keeps an entry apart.
    expect(rules.survivor_items.groups).toContainEqual(
      expect.objectContaining({ checks: expect.arrayContaining([expect.objectContaining({ reason: text('Purple Med-Kit') })]), slugs: ['ranger_med_kit'] }),
    );
  });

  it('gives reasons to team limits and shows them where they decide', async () => {
    const { edit, call, refused, files } = open();
    const limit = (key: string, reason: string | null) => ({ entry: { kind: 'team_constraint', key }, reason });
    await edit('team_constraints', { scope: GENERAL, perkRepetitionOverrides: { will_to_live: 2 } });
    const before = files();
    await edit('reasons', { scope: GENERAL, reasons: [limit('max_perk_repetition', 'Variety'), limit('perk_repetition_overrides.DS', 'Anti-tunnel'), limit('item_type_caps.key', 'No escapes')] });
    await edit('reasons', { scope: group('tier-4'), reasons: [limit('item_type_caps.med_kit', 'No items')] });
    expect((await call('explain_killer_rules', { killerSlug: 'the_lich' })).teamConstraints.provenance).toMatchObject({
      max_perk_repetition: { reason: text('Variety') },
      'perk_repetition_overrides.will_to_live': { reason: text('Anti-tunnel') },
      'item_type_caps.key': { reason: text('No escapes') },
      'item_type_caps.med_kit': { file: 'groups/tier-4.yaml', reason: text('No items') },
    });
    await edit('reasons', { scope: GENERAL, reasons: [limit('max_perk_repetition', 'Each perk once per team'), limit('perk_repetition_overrides.will_to_live', null), limit('item_type_caps.key', null)] });
    // Only the space before the comment that was replaced differs.
    const unaligned = (yaml: string) => yaml.replace(/ +#/g, ' #');
    expect(unaligned(files()['general.yaml']!)).toBe(unaligned(before['general.yaml']!));

    expect(await refused('mutate_reasons', { scope: GENERAL, reasons: [limit('perk_repetition_overrides.lithe', 'Not set')] })).toMatchObject({ error: 'invalid_argument' });
    expect(await refused('mutate_reasons', { scope: GENERAL, reasons: [limit('item_type_caps.medkit', 'No such type')] })).toMatchObject({ error: 'invalid_request' });
  });

  it('names the baseline of a review, and keeps the acknowledgement of a publication to itself', async () => {
    const { call, edit, files } = open();
    await edit('entity_rule', { scope: GENERAL, ...lithe, action: 'unban', slugs: ['fogwise'] });
    const { acknowledgement } = reviewPublication(compileRuleset(league).ruleset!, compileRuleset(files()).ruleset!);
    expect(acknowledgement.required).toBe(true);
    const answer = await call('diff_workspace');
    expect(JSON.stringify(answer)).not.toContain(acknowledgement.token);
    const { organizerText } = answer.review;
    expect(organizerText).toContain(`Compared with the baseline v1.0.0: ${LOCAL_MCP_PROFILE.baseline}.`);
    expect(organizerText).not.toContain('live version');
    expect(organizerText).toContain('Publishing needs an acknowledgement');

    // Hosts that publish still get both.
    const review = reviewPublication(compileRuleset(league).ruleset!, compileRuleset(files()).ruleset!);
    expect(formatPublicationReview(review)).toMatch(/^Compared with the live version v1\.0\.0\.\n/);
    expect(formatPublicationReview(review)).toContain(acknowledgement.token);
    const ruling = { category: 'maps', slug: 'coal_tower_1', verdict: 'banned', dormant: false } as const;
    const told = formatPublicationReview({ ...review, hotfixRulings: [{ ...ruling, normal: 'none' }, { ...ruling, killer: 'the_newcomer', dormant: true, normal: 'matches' }] });
    expect(told).toContain('(in force; no killer meets it now)');
    expect(told).toContain('(dormant: the killer is not playable; the files say the same)');
  });

  it('edits rules beside an unknown key, which only a repair takes out', async () => {
    const { call, editByHand, files } = open();
    editByHand('general.yaml', `${files()['general.yaml']}unknown: 1\n`);
    const { ok, changedFiles, diagnostics } = await call('mutate_entity_rule', { scope: GENERAL, ...lithe });
    expect({ ok, changedFiles }).toEqual({ ok: false, changedFiles: ['general.yaml'] });
    expect(diagnostics).toMatchObject([{ code: 'unknown_key' }]);
  });
});
