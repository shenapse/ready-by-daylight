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
  saveDraftToStorage,
  setSurvivorCount,
  switchBuildSide,
  switchBuildMode,
  updateRoster,
  withSoleCheck,
} from '../src/lib/buildState.js';
import {
  canSwapSlots,
  clearPlayer,
  getAddonAvailability,
  getEquippedSlugs,
  getPlayer,
  getSlotKey,
  getSlotSlug,
  getSurvivors,
  getTeammateSelections,
  isPlayerEmpty,
  listLoadoutSlots,
  parseSlotKey,
  hasOtherEmptySlot,
  pickEntity,
  revertStep,
  setPlayerLabel,
  setSlot,
  swapSlots,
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
    survivors: [0, 1, 2, 3].map((i) => ({ ...createEmptySurvivorSlot(), perks: perks[i] ?? [] })),
  }) as SurvivorSquadBuild;
}

describe('build modes', () => {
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

  it('restores the players that a mode hides, with the changes made meanwhile', () => {
    const team = { ...squad(['dead_hard'], ['lithe'], [], ['bond']), againstKillerSlug: 'the_trapper' };
    team.survivors[3]!.playerLabel = 'Dee';
    const killer = createInitialBuild('solo_killer', 'the_trapper');
    if (killer.mode !== 'solo_killer') throw new Error('expected solo_killer');
    killer.killer.perks[0] = 'hex_ruin';
    killer.killer.addons[0] = Object.values(getCatalog().powerAddons).find((a) => a.killerSlug === 'the_trapper')!.slug;
    const roster = updateRoster(updateRoster(normalizeRoster(null), killer), team);
    expect(switchBuildMode(team, 'solo_killer', roster)).toEqual(killer);
    expect(switchBuildMode(killer, 'survivor_squad', roster)).toEqual(team);

    const solo = switchBuildMode(team, 'solo_survivor', roster);
    if (solo.mode !== 'solo_survivor') throw new Error('expected solo_survivor');
    expect(switchBuildMode(solo, 'survivor_squad', roster)).toEqual(team);

    solo.survivor = { ...solo.survivor, perks: ['resilience', null, null, null] };
    solo.againstKillerSlug = 'the_nurse';
    const back = switchBuildMode(solo, 'survivor_squad', roster);
    expect(back).toMatchObject({ againstKillerSlug: 'the_nurse' });
    expect(getSurvivors(back).map((s) => s.perks[0])).toEqual(['resilience', 'lithe', null, 'bond']);
    // The opponent is also the Killer to play, whose add-ons have to fit.
    expect(switchBuildMode(solo, 'solo_killer', roster)).toMatchObject({
      killer: { killerSlug: 'the_nurse', perks: ['hex_ruin', null, null, null], addons: [null, null] },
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

  it('preserves 1 to 4 Survivors and remembers hidden seats when resizing', () => {
    const empty = normalizeBuild({ mode: 'survivor_squad', survivors: [] }) as SurvivorSquadBuild;
    expect(empty.survivors).toHaveLength(4);

    const three = normalizeBuild({
      mode: 'survivor_squad',
      survivors: [createEmptySurvivorSlot('A'), createEmptySurvivorSlot('B'), createEmptySurvivorSlot('C')],
    }) as SurvivorSquadBuild;
    expect(three.survivors).toHaveLength(3);

    const four = squad(['dead_hard'], ['lithe'], ['sprint_burst'], ['adrenaline']);
    const shrunk = setSurvivorCount(four, normalizeRoster(null), 2);
    expect(getSurvivors(shrunk.build)).toHaveLength(2);

    // Switching to solo_killer and back keeps the 2-survivor team size.
    const asKiller = switchBuildMode(shrunk.build, 'solo_killer', shrunk.roster);
    const backToTwo = switchBuildMode(asKiller, 'survivor_squad', shrunk.roster);
    expect(getSurvivors(backToTwo)).toHaveLength(2);

    // Growing back to 4 restores Survivor 3 and Survivor 4's perks from the roster.
    const grown = setSurvivorCount(backToTwo, shrunk.roster, 4);
    expect(getSurvivors(grown.build).map((s) => s.perks[0])).toEqual([
      'dead_hard',
      'lithe',
      'sprint_burst',
      'adrenaline',
    ]);
  });

  describe('one Survivor', () => {
    const start = () => ({
      build: { ...squad(['dead_hard'], ['lithe'], ['bond']), againstKillerSlug: 'the_nurse' } as BuildLoadout,
      roster: normalizeRoster(null),
    });
    const resize = ({ build, roster }: ReturnType<typeof start>, count: number) => setSurvivorCount(build, roster, count);

    it('is a personal build whenever the size is chosen', () => {
      const personal = resize(start(), 1);
      expect(personal.build).toMatchObject({ mode: 'solo_survivor', survivor: { perks: ['dead_hard', null, null, null] } });

      const grown = resize(personal, 3);
      expect(grown.build.mode).toBe('survivor_squad');
      expect(getSurvivors(grown.build).map((s) => s.perks[0])).toEqual(['dead_hard', 'lithe', 'bond']);
      expect(resize(grown, 1).build).toEqual(personal.build);
    });

    it('is a team only as long as an opened team of one keeps its size', () => {
      const opened = { build: withSoleCheck(resize(start(), 1).build, 'team'), roster: normalizeRoster(null) };
      expect(opened.build).toMatchObject({ mode: 'survivor_squad', survivors: [{ perks: ['dead_hard', null, null, null] }] });
      expect(resize(opened, 1).build).toEqual(opened.build);
      expect(resize(resize(opened, 2), 1).build).toEqual(withSoleCheck(opened.build, 'personal'));
    });

    it('is checked as asked where authors choose, or where the build has to stay a team', () => {
      const { build, roster } = start();
      const team = setSurvivorCount(build, roster, 1, 'team');
      expect(team.build).toMatchObject({ mode: 'survivor_squad', survivors: [{}] });
      const three = setSurvivorCount(team.build, team.roster, 3, 'team');
      expect(setSurvivorCount(three.build, three.roster, 1, 'team').build).toEqual(team.build);
    });

    it.each(['personal', 'team'] as const)('comes back from the Killer side with the same check (%s)', (check) => {
      const one = resize(start(), 1);
      const build = withSoleCheck(one.build, check);
      const killer = switchBuildSide(build, one.roster, 'killer');
      expect(killer.build.mode).toBe('solo_killer');
      // As after a reload.
      const roster = normalizeRoster(JSON.parse(JSON.stringify(killer.roster)));
      const back = switchBuildSide(killer.build, roster, 'survivor');
      expect(back.build).toEqual(build);
      expect(getSurvivors(resize(back, 2).build).map((s) => s.perks[0])).toEqual(['dead_hard', 'lithe']);
    });

    it('comes back as a team when the team was larger', () => {
      const three = resize(resize(start(), 1), 3);
      const killer = switchBuildSide(three.build, three.roster, 'killer');
      expect(switchBuildSide(killer.build, killer.roster, 'survivor').build).toEqual(three.build);
    });

    it('keeps the mode of saved builds of either kind', () => {
      const survivor = createEmptySurvivorSlot('Dee');
      for (const saved of [
        { mode: 'solo_survivor', survivor },
        { mode: 'survivor_squad', survivors: [survivor] },
      ] as BuildLoadout[]) {
        const opened = normalizeBuild(saved);
        expect(opened.mode).toBe(saved.mode);
        // Choosing the size it already has changes nothing.
        expect(setSurvivorCount(opened, normalizeRoster(null), 1).build).toEqual(opened);
      }
    });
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

      // A team of one is not turned into a personal build.
      const teamOfOne = { ...build, survivors: build.survivors.slice(0, 1) };
      saveDraftToStorage({ title: '', build: teamOfOne, roster });
      expect(loadDraftFromStorage().build).toEqual(teamOfOne);

      for (const mode of ['duo', 'full_squad']) {
        store.set(DRAFT_STORAGE_KEY, JSON.stringify({ title: 'x', build: { mode } }));
        expect(loadDraftFromStorage()).toMatchObject({ title: '', build: { mode: 'solo_killer' } });
      }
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

  it('knows when the active slot is the last one of its kind to fill', () => {
    expect(hasOtherEmptySlot(squad(['dead_hard', 'lithe']), perk(2))).toBe(true);
    expect(hasOtherEmptySlot(squad(['dead_hard', 'lithe', 'resilience']), perk(3))).toBe(false);
    // Other kinds of slots don't count.
    expect(hasOtherEmptySlot(squad([...PERKS]), perk(0))).toBe(false);
    expect(hasOtherEmptySlot(squad(), survivorSlot(0, 'item'))).toBe(false);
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

  describe('taking a pick back', () => {
    const pick = (build: BuildLoadout, activeSlot: BuildSlotRef, slug: string) => {
      const before = { build, activeSlot };
      return { before, after: pickEntity(build, activeSlot, slug) };
    };

    it('brings back what was replaced, and the slot', () => {
      const step = pick(squad([...PERKS]), perk(1), 'sprint_burst');
      const reverted = revertStep(step, step.after)!;
      expect(getSurvivors(reverted.build)[0]!.perks).toEqual([...PERKS]);
      expect(reverted.activeSlot).toEqual(perk(1));

      const advanced = pick(squad(['dead_hard']), perk(1), 'lithe');
      expect(advanced.after.activeSlot).toEqual(perk(2));
      expect(revertStep(advanced, advanced.after)).toEqual({ build: squad(['dead_hard']), activeSlot: perk(1) });
    });

    it('brings back the add-ons that went with the item', () => {
      const item = survivorSlot(0, 'item');
      const addon = survivorSlot(0, 'addon', 0);
      const itemAddon = Object.values(getCatalog().itemAddons).find((a) => a.itemType === 'toolbox')!;
      const build = setSlot(setSlot(squad(), item, 'toolbox'), addon, itemAddon.slug);
      const other = Object.values(getCatalog().items).find((i) => i.itemType !== 'toolbox')!;
      const step = pick(build, item, other.slug);
      expect(getSlotSlug(step.after.build, addon)).toBeNull();
      const reverted = revertStep(step, step.after)!;
      expect(getSlotSlug(reverted.build, item)).toBe('toolbox');
      expect(getSlotSlug(reverted.build, addon)).toBe(itemAddon.slug);
    });

    it('does not undo a later change with it', () => {
      const step = pick(squad(), perk(0), 'lithe');
      const { build, activeSlot } = step.after;
      expect(revertStep(step, { build: setPlayerLabel(build, { role: 'survivor', survivorIndex: 0 }, 'Meg'), activeSlot })).toBeNull();
      expect(revertStep(step, { build, activeSlot: perk(3) })).toBeNull();
      expect(revertStep(step, step.before)).toBeNull();
    });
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
    expect(getTeammateSelections(createInitialBuild('solo_killer'), { role: 'killer', slotType: 'perk', slotIndex: 0 }).size).toBe(0);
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
    const empty = createInitialBuild('solo_killer');
    expect(isPlayerEmpty(empty, player)).toBe(true);
    const build = setSlot(empty, { ...player, slotType: 'perk', slotIndex: 2 }, 'corrupt_intervention');
    expect(isPlayerEmpty(build, player)).toBe(false);
    expect(clearPlayer(build, player)).toEqual(empty);
  });
});

describe('swapping slots', () => {
  const { items, itemAddons } = getCatalog();
  const addonsOf = (item: string) =>
    Object.values(itemAddons).filter((a) => a.itemType === items[item]!.itemType).map((a) => a.slug);
  const [MEDKIT_ADDON, MEDKIT_ADDON_2] = addonsOf('first_aid_kit') as [string, string];
  const [TOOLBOX_ADDON] = addonsOf('worn_out_tools') as [string];
  const equip = (build: SurvivorSquadBuild, index: number, item: string, ...addons: string[]) =>
    Object.assign(build.survivors[index]!, { item, addons: [addons[0] ?? null, addons[1] ?? null] });

  it('trades perks within a Survivor and between Survivors, and moves them into empty slots', () => {
    const build = squad(['dead_hard', 'lithe'], ['adrenaline']);
    const within = swapSlots(build, perk(0), perk(1));
    expect(getPlayer(within, perk(0))!.perks).toEqual(['lithe', 'dead_hard', null, null]);
    const between = swapSlots(build, perk(0), perk(0, 1));
    expect(getSlotSlug(between, perk(0))).toBe('adrenaline');
    expect(getSlotSlug(between, perk(0, 1))).toBe('dead_hard');
    const moved = swapSlots(build, perk(1), perk(3, 2));
    expect(getSlotSlug(moved, perk(1))).toBeNull();
    expect(getSlotSlug(moved, perk(3, 2))).toBe('lithe');
  });

  it('refuses empty sources, other kinds of slots, and a second copy on one Survivor', () => {
    const build = squad(['dead_hard', 'lithe'], ['adrenaline', 'dead_hard']);
    expect(canSwapSlots(build, perk(2), perk(0))).toBe(false);
    expect(canSwapSlots(build, perk(0), perk(0))).toBe(false);
    expect(canSwapSlots(build, perk(0), survivorSlot(0, 'offering'))).toBe(false);
    expect(canSwapSlots(build, perk(0), perk(0, 1))).toBe(false);
    expect(canSwapSlots(build, perk(0), perk(1, 1))).toBe(true);
    expect(canSwapSlots(build, perk(1, 1), perk(1))).toBe(false);
    expect(swapSlots(build, perk(0), perk(0, 1))).toBe(build);
  });

  it('takes the add-ons along with an item', () => {
    const build = squad([], []);
    equip(build, 0, 'first_aid_kit', MEDKIT_ADDON);
    equip(build, 1, 'worn_out_tools', TOOLBOX_ADDON);
    const swapped = swapSlots(build, survivorSlot(0, 'item'), survivorSlot(1, 'item'));
    const [first, second, third] = getSurvivors(swapped);
    expect(first).toMatchObject({ item: 'worn_out_tools', addons: [TOOLBOX_ADDON, null] });
    expect(second).toMatchObject({ item: 'first_aid_kit', addons: [MEDKIT_ADDON, null] });
    expect(third).toMatchObject({ item: null });
    const moved = getSurvivors(swapSlots(build, survivorSlot(0, 'item'), survivorSlot(2, 'item')));
    expect(moved[0]).toMatchObject({ item: null, addons: [null, null] });
    expect(moved[2]).toMatchObject({ item: 'first_aid_kit', addons: [MEDKIT_ADDON, null] });
  });

  it('trades add-ons only between items of the same type', () => {
    const build = squad([], [], [], []);
    equip(build, 0, 'first_aid_kit', MEDKIT_ADDON);
    equip(build, 1, 'worn_out_tools');
    equip(build, 2, 'camping_aid_kit', MEDKIT_ADDON_2);
    const addon = (survivor: number, slot = 0) => survivorSlot(survivor, 'addon', slot);
    expect(canSwapSlots(build, addon(0), addon(1))).toBe(false);
    expect(canSwapSlots(build, addon(0), addon(3))).toBe(false);
    const swapped = getSurvivors(swapSlots(build, addon(0), addon(2)));
    expect(swapped[0]!.addons[0]).toBe(MEDKIT_ADDON_2);
    expect(swapped[2]!.addons[0]).toBe(MEDKIT_ADDON);
  });

  it('finds slots by key only when the build has them', () => {
    const team = squad([]);
    for (const slot of listLoadoutSlots({ role: 'survivor', survivorIndex: 3 })) {
      expect(parseSlotKey(team, getSlotKey(slot))).toEqual(slot);
    }
    const killerPerk = getSlotKey({ role: 'killer', slotType: 'perk', slotIndex: 1 });
    expect(parseSlotKey(team, killerPerk)).toBeNull();
    expect(parseSlotKey(createInitialBuild('solo_killer'), killerPerk)).not.toBeNull();
    expect(parseSlotKey(createInitialBuild('solo_survivor'), getSlotKey(perk(0, 1)))).toBeNull();
    expect(parseSlotKey(team, 'nonsense')).toBeNull();
  });
});
