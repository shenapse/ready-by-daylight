import { afterEach, describe, expect, it, vi } from 'vitest';
import { getCatalog } from '@rbd/catalog';
import type { BuildLoadout, BuildSlotRef, SurvivorSquadBuild } from '@rbd/core';
import {
  createEmptySurvivorSlot,
  createInitialBuild,
  DRAFT_STORAGE_KEY,
  loadDraftFromStorage,
  normalizeRoster,
  normalizeBuild,
  openBuild,
  saveDraftToStorage,
  switchBuildMode,
  updateRoster,
} from '../src/lib/buildState.js';
import {
  clearPlayer,
  getAddonAvailability,
  getEquippedSlugs,
  getPlayer,
  getSlotSlug,
  getSurvivors,
  getTeammateSelections,
  isPlayerEmpty,
  listLoadoutSlots,
  pickEntity,
  setPlayerLabel,
  setSlot,
  unequipSlot,
} from '../src/lib/loadout.js';

const survivorSlot = (
  survivorIndex: number,
  slotType: BuildSlotRef['slotType'],
  slotIndex?: number,
): BuildSlotRef => ({ role: 'survivor', survivorIndex, slotType, ...(slotIndex !== undefined && { slotIndex }) });
const perk = (slotIndex: number, survivorIndex = 0) => survivorSlot(survivorIndex, 'perk', slotIndex);

const PERKS = ['dead_hard', 'adrenaline', 'resilience', 'lithe'] as const;

function squad(...perks: (string | null)[][]): SurvivorSquadBuild {
  return normalizeBuild({
    mode: 'survivor_squad',
    survivors: perks.map((p) => ({ ...createEmptySurvivorSlot(), perks: p })),
  }) as SurvivorSquadBuild;
}

describe('build modes', () => {
  it('carries all Survivors and the killer between the two team modes', () => {
    const team = squad(['dead_hard'], ['lithe'], [], ['resilience']);
    team.againstKillerSlug = 'the_nurse';
    team.survivors[3]!.playerLabel = 'Dee';

    const match = switchBuildMode(team, 'full_squad');
    if (match.mode !== 'full_squad') throw new Error('expected full_squad');
    expect(match.killer.killerSlug).toBe('the_nurse');
    expect(match.survivors).toEqual(team.survivors);
    expect(switchBuildMode(match, 'survivor_squad')).toEqual(team);
  });

  it('carries the first Survivor and the opponent to and from Solo Survivor', () => {
    const team = squad(['dead_hard'], ['lithe']);
    team.againstKillerSlug = 'the_nurse';
    const solo = switchBuildMode(team, 'solo_survivor');
    expect(solo).toMatchObject({ againstKillerSlug: 'the_nurse', survivor: team.survivors[0] });
    expect(switchBuildMode(solo, 'survivor_squad')).toMatchObject({
      againstKillerSlug: 'the_nurse',
      survivors: [team.survivors[0], {}, {}, {}],
    });
    expect(switchBuildMode(createInitialBuild('solo_killer'), 'survivor_squad')).toMatchObject({
      againstKillerSlug: 'the_trapper',
    });
  });

  it('restores the players that a solo mode hides, with the changes made there', () => {
    const match = switchBuildMode(squad(['dead_hard'], ['lithe'], [], ['bond']), 'full_squad');
    if (match.mode !== 'full_squad') throw new Error('expected full_squad');
    match.killer.perks[0] = 'hex_ruin';
    const addon = Object.values(getCatalog().powerAddons).find(
      (a) => a.killerSlug === match.killer.killerSlug,
    )!.slug;
    match.killer.addons[0] = addon;
    const roster = updateRoster(normalizeRoster(null), match);

    const solo = switchBuildMode(match, 'solo_survivor', roster);
    if (solo.mode !== 'solo_survivor') throw new Error('expected solo_survivor');
    expect(switchBuildMode(solo, 'full_squad', roster)).toEqual(match);

    solo.survivor.perks[0] = 'resilience';
    solo.againstKillerSlug = 'the_nurse';
    const back = switchBuildMode(solo, 'full_squad', roster);
    expect(back).toMatchObject({
      killer: { killerSlug: 'the_nurse', perks: ['hex_ruin', null, null, null], addons: [null, null] },
    });
    if (back.mode !== 'full_squad') throw new Error('expected full_squad');
    expect(back.survivors.map((s) => s.perks[0])).toEqual(['resilience', 'lithe', null, 'bond']);

    const killer = switchBuildMode(match, 'solo_killer', roster);
    expect(switchBuildMode(killer, 'full_squad', roster)).toEqual(match);
  });

  it('opens a full match as its Survivor team and keeps the Killer loadout', () => {
    const match = switchBuildMode(squad(['dead_hard'], ['lithe']), 'full_squad');
    if (match.mode !== 'full_squad') throw new Error('expected full_squad');
    match.killer.killerSlug = 'the_nurse';
    match.killer.perks[0] = 'hex_ruin';

    const { build, roster } = openBuild(match, normalizeRoster(null));
    expect(build).toEqual({
      mode: 'survivor_squad',
      againstKillerSlug: 'the_nurse',
      survivors: match.survivors,
    });
    expect(switchBuildMode(build, 'solo_killer', roster)).toEqual({
      mode: 'solo_killer',
      killer: match.killer,
    });
  });

  it('drops the Survivor character that older drafts and Build Sheets contain', () => {
    const survivor = { ...createEmptySurvivorSlot('Dee'), survivorSlug: 'meg_thomas' };
    expect(normalizeBuild({ mode: 'solo_survivor', survivor })).toEqual({
      mode: 'solo_survivor',
      againstKillerSlug: null,
      survivor: createEmptySurvivorSlot('Dee'),
    });
  });

  it('fills a squad up to four Survivors', () => {
    expect(squad(['dead_hard']).survivors).toHaveLength(4);
  });

  describe('drafts', () => {
    afterEach(() => vi.unstubAllGlobals());

    it('restores a saved squad and ignores unknown modes', () => {
      const store = new Map<string, string>();
      vi.stubGlobal('window', {
        localStorage: {
          getItem: (key: string) => store.get(key) ?? null,
          setItem: (key: string, value: string) => store.set(key, value),
        },
      });
      const build = squad(['dead_hard'], ['lithe']);
      const roster = updateRoster(normalizeRoster(null), build);
      saveDraftToStorage({ title: 'Scrim', build, roster });
      expect(loadDraftFromStorage()).toEqual({ title: 'Scrim', build, roster });

      // Drafts saved before players were remembered.
      store.set(DRAFT_STORAGE_KEY, JSON.stringify({ title: 'Scrim', build }));
      expect(loadDraftFromStorage()).toMatchObject({ build, roster: normalizeRoster(null) });

      store.set(DRAFT_STORAGE_KEY, JSON.stringify({ title: 'x', build: { mode: 'duo' } }));
      expect(loadDraftFromStorage().build.mode).toBe('solo_killer');
    });
  });
});

describe('picking entities', () => {
  it('fills a whole perk set from one slot, then replaces the last one', () => {
    let state = { build: squad() as BuildLoadout, activeSlot: perk(2) };
    const visited: (number | undefined)[] = [];
    for (const slug of PERKS) {
      state = pickEntity(state.build, state.activeSlot, slug);
      visited.push(state.activeSlot.slotIndex);
    }
    // Wraps around to the empty slots before the first one.
    expect(visited).toEqual([3, 0, 1, 1]);
    expect(getSurvivors(state.build)[0]!.perks).toEqual([PERKS[2], PERKS[3], PERKS[0], PERKS[1]]);

    state = pickEntity(state.build, state.activeSlot, 'sprint_burst');
    expect(getSlotSlug(state.build, perk(1))).toBe('sprint_burst');
    expect(state.activeSlot).toEqual(perk(1));
  });

  it('unequips an entity the player already has and refills its slot next', () => {
    const result = pickEntity(squad([...PERKS]), perk(3), 'adrenaline');
    expect(getSurvivors(result.build)[0]!.perks).toEqual(['dead_hard', null, 'resilience', 'lithe']);
    expect(result.activeSlot).toEqual(perk(1));
  });

  it('keeps an empty active slot when another one is unequipped', () => {
    const result = pickEntity(squad(['dead_hard', 'lithe']), perk(2), 'dead_hard');
    expect(getEquippedSlugs(result.build, perk(2))).toEqual(new Set(['lithe']));
    expect(result.activeSlot).toEqual(perk(2));
  });

  it('removes every copy of an imported duplicate', () => {
    const result = pickEntity(squad(['lithe', 'lithe']), perk(1), 'lithe');
    expect(getSurvivors(result.build)[0]!.perks).toEqual([null, null, null, null]);
  });

  it('stays in the only slot of its kind', () => {
    const item = survivorSlot(0, 'item');
    const result = pickEntity(squad(), item, 'toolbox');
    expect(result.activeSlot).toEqual(item);
    expect(getSlotSlug(pickEntity(result.build, item, 'toolbox').build, item)).toBeNull();
  });

  it("doesn't leave the active category when another kind of slot is unequipped", () => {
    const build = setSlot(squad([...PERKS]), survivorSlot(0, 'item'), 'toolbox');
    expect(unequipSlot(build, perk(0), survivorSlot(0, 'item')).activeSlot).toEqual(perk(0));
  });

  it('drops add-ons that do not fit the new item or killer', () => {
    const addon = survivorSlot(0, 'addon', 0);
    const itemAddon = Object.values(getCatalog().itemAddons).find((a) => a.itemType === 'toolbox')!;
    let build = setSlot(squad(), survivorSlot(0, 'item'), 'toolbox');
    build = setSlot(build, addon, itemAddon.slug);
    const upgraded = setSlot(build, survivorSlot(0, 'item'), 'commodious_toolbox');
    expect(getSlotSlug(upgraded, addon)).toBe(itemAddon.slug);
    expect(getSlotSlug(setSlot(build, survivorSlot(0, 'item'), 'flashlight'), addon)).toBeNull();

    const powerAddon = Object.values(getCatalog().powerAddons)[0]!;
    const killer = { role: 'killer' } as const;
    let killerBuild = setSlot(createInitialBuild('solo_killer'), { ...killer, slotType: 'character' }, powerAddon.killerSlug);
    killerBuild = setSlot(killerBuild, { ...killer, slotType: 'addon', slotIndex: 1 }, powerAddon.slug);
    const other = Object.keys(getCatalog().killers).find((slug) => slug !== powerAddon.killerSlug)!;
    expect(getPlayer(setSlot(killerBuild, { ...killer, slotType: 'character' }, other), killer)).toMatchObject({
      killerSlug: other,
      addons: [null, null],
    });
  });

  it('knows when item add-ons cannot be chosen', () => {
    const player = { role: 'survivor', survivorIndex: 0 } as const;
    const firecracker = Object.values(getCatalog().items).find((i) => i.itemType === 'firecracker')!;
    const withItem = (slug: string) => setSlot(squad(), survivorSlot(0, 'item'), slug);
    expect(getAddonAvailability(squad(), player)).toBe('no_item');
    expect(getAddonAvailability(withItem('toolbox'), player)).toBe('available');
    expect(getAddonAvailability(withItem(firecracker.slug), player)).toBe('item_without_addons');
    expect(getAddonAvailability(createInitialBuild(), { role: 'killer' })).toBe('available');
  });

  it('lists an item slot for Survivors only', () => {
    expect(listLoadoutSlots({ role: 'survivor', survivorIndex: 1 })).toHaveLength(8);
    expect(listLoadoutSlots({ role: 'killer' }).map((s) => s.slotType)).not.toContain('item');
  });
});

describe('teammate selections', () => {
  it("lists the other Survivors by entity, without the player's own", () => {
    const team = squad(['lithe', 'resilience'], ['lithe'], [], ['dead_hard', 'lithe']);
    expect(getTeammateSelections(team, perk(0, 1))).toEqual(
      new Map([
        ['lithe', [0, 3]],
        ['resilience', [0]],
        ['dead_hard', [3]],
      ]),
    );
  });

  it('never applies to the Killer', () => {
    const match = switchBuildMode(squad(['lithe']), 'full_squad');
    expect(getTeammateSelections(match, { role: 'killer', slotType: 'perk', slotIndex: 0 }).size).toBe(0);
  });
});

describe('clearing a player', () => {
  it('empties one Survivor but keeps the name and the teammates', () => {
    const player = { role: 'survivor', survivorIndex: 1 } as const;
    let build: BuildLoadout = squad(['lithe'], ['dead_hard']);
    build = setSlot(build, survivorSlot(1, 'item'), 'toolbox');
    build = setPlayerLabel(build, player, 'Meg main');
    expect(isPlayerEmpty(build, player)).toBe(false);

    const cleared = clearPlayer(build, player);
    expect(getPlayer(cleared, player)).toEqual(createEmptySurvivorSlot('Meg main'));
    expect(getSurvivors(cleared)[0]).toEqual(getSurvivors(build)[0]);
    expect(isPlayerEmpty(cleared, player)).toBe(true);
  });

  it('keeps the Killer choice, which alone is nothing to clear', () => {
    const player = { role: 'killer' } as const;
    const empty = createInitialBuild('full_squad');
    expect(isPlayerEmpty(empty, player)).toBe(true);
    const build = setSlot(empty, { ...player, slotType: 'perk', slotIndex: 2 }, 'corrupt_intervention');
    expect(isPlayerEmpty(build, player)).toBe(false);
    expect(clearPlayer(build, player)).toEqual(empty);
  });
});
