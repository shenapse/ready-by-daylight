import { getCatalog, resolveEntityName, resolveLocalizedText, resolvePerkName, type Rarity } from '@rbd/catalog';
import {
  type AnyRuleset,
  type BuildLoadout,
  type BuildMode,
  type BuildSlotRef,
  type BuildViolation,
  type CompiledRuleset,
  compileRuleset,
  createStarterWorkspace,
  type EffectiveRules,
  type EffectiveScope,
  type KillerBuildSlot,
  type RuleCategory,
  type RuleProvenance,
  type RuleStatus,
  type SurvivorBuildSlot,
  groupPath,
  validateBuild,
} from '@rbd/core';
import type { BuildSheetBalancingContext } from '@rbd/sheet';
import type { BalancingSelection } from './types';

export const DRAFT_STORAGE_KEY = 'rbd:crafter:draft:v1';
export const DEFAULT_KILLER_SLUG = 'the_trapper';

/** The killer to open a ruleset with: one that may be played, so that nobody starts with a violation. */
export function defaultKillerSlug(ruleset: AnyRuleset | null): string {
  const playable = (slug: string) => getEntityRuleStatus(ruleset, 'killers', slug).status === 'allowed';
  if (playable(DEFAULT_KILLER_SLUG)) return DEFAULT_KILLER_SLUG;
  return Object.keys(getCatalog().killers).find(playable) ?? DEFAULT_KILLER_SLUG;
}

export interface StoredDraft {
  title: string;
  build: BuildLoadout;
  roster: Roster;
}

export function createEmptySurvivorSlot(label = ''): SurvivorBuildSlot {
  return {
    perks: [null, null, null, null],
    item: null,
    addons: [null, null],
    offering: null,
    playerLabel: label || undefined,
  };
}

export function createDefaultKillerSlot(killerSlug = DEFAULT_KILLER_SLUG): KillerBuildSlot {
  const catalog = getCatalog();
  const validSlug = catalog.killers[killerSlug]
    ? killerSlug
    : (Object.keys(catalog.killers)[0] ?? DEFAULT_KILLER_SLUG);
  return {
    killerSlug: validSlug,
    perks: [null, null, null, null],
    addons: [null, null],
    offering: null,
  };
}

const BUILD_MODES: readonly BuildMode[] = [
  'solo_killer',
  'solo_survivor',
  'survivor_squad',
  'full_squad',
];

export const MIN_SURVIVORS = 1;
export const MAX_SURVIVORS = 4;

export function clampSurvivorCount(count: number | undefined): number {
  if (typeof count !== 'number' || !Number.isFinite(count)) return MAX_SURVIVORS;
  return Math.max(MIN_SURVIVORS, Math.min(MAX_SURVIVORS, Math.trunc(count)));
}

/** Always returns four Survivors (used by Roster to remember hidden seats). */
function createFourSurvivors(
  survivors: readonly (Partial<SurvivorBuildSlot> | undefined)[] = [],
): SurvivorBuildSlot[] {
  return [0, 1, 2, 3].map((i) => normalizeSurvivorSlot(survivors[i]));
}

/** Preserves 1 to 4 configured Survivors; defaults an empty list to `fallbackCount` (4). */
function createSquad(
  survivors: readonly (Partial<SurvivorBuildSlot> | undefined)[] = [],
  fallbackCount = MAX_SURVIVORS,
): SurvivorBuildSlot[] {
  const count = survivors.length > 0 ? clampSurvivorCount(survivors.length) : clampSurvivorCount(fallbackCount);
  return Array.from({ length: count }, (_, i) => normalizeSurvivorSlot(survivors[i]));
}

export function createInitialBuild(mode: BuildMode = 'solo_killer', killerSlug?: string, survivorCount = MAX_SURVIVORS): BuildLoadout {
  switch (mode) {
    case 'solo_killer':
      return { mode, killer: createDefaultKillerSlot(killerSlug) };
    case 'solo_survivor':
      return { mode, againstKillerSlug: null, survivor: createEmptySurvivorSlot() };
    case 'survivor_squad':
      return { mode, againstKillerSlug: null, survivors: createSquad([], survivorCount) };
    case 'full_squad':
      return { mode, killer: createDefaultKillerSlot(killerSlug), survivors: createSquad([], survivorCount) };
  }
}

function padSlots(values: (string | null)[] | undefined, length: number): (string | null)[] {
  const result: (string | null)[] = [];
  for (let i = 0; i < length; i += 1) {
    result.push(values?.[i] ?? null);
  }
  return result;
}

/** A saved build may name a perk that the game has renamed since. */
function perkSlots(values: (string | null)[] | undefined): (string | null)[] {
  return padSlots(values, 4).map((slug) => (slug ? (resolvePerkName(getCatalog(), slug) ?? slug) : slug));
}

export function normalizeSurvivorSlot(slot: Partial<SurvivorBuildSlot> | undefined): SurvivorBuildSlot {
  return {
    perks: perkSlots(slot?.perks),
    item: slot?.item ?? null,
    addons: padSlots(slot?.addons, 2),
    offering: slot?.offering ?? null,
    playerLabel: slot?.playerLabel,
  };
}

export function normalizeKillerSlot(slot: Partial<KillerBuildSlot> | undefined): KillerBuildSlot {
  const fallback = createDefaultKillerSlot();
  return {
    killerSlug: slot?.killerSlug || fallback.killerSlug,
    perks: perkSlots(slot?.perks),
    addons: padSlots(slot?.addons, 2),
    offering: slot?.offering ?? null,
    playerLabel: slot?.playerLabel,
  };
}

export function normalizeBuild(build: BuildLoadout): BuildLoadout {
  switch (build.mode) {
    case 'solo_killer':
      return { mode: build.mode, killer: normalizeKillerSlot(build.killer) };
    case 'solo_survivor':
      return {
        mode: build.mode,
        againstKillerSlug: build.againstKillerSlug ?? null,
        survivor: normalizeSurvivorSlot(build.survivor),
      };
    case 'survivor_squad':
      return {
        mode: build.mode,
        againstKillerSlug: build.againstKillerSlug ?? null,
        survivors: createSquad(build.survivors),
      };
    case 'full_squad':
      return {
        mode: build.mode,
        killer: normalizeKillerSlot(build.killer),
        survivors: createSquad(build.survivors),
      };
  }
}

/** Every player's latest loadout, including those that the current mode doesn't show. */
export interface Roster {
  killer: KillerBuildSlot | null;
  /** Always four. */
  survivors: SurvivorBuildSlot[];
  /** Active team size (1..4) when returning to squad modes; defaults to 4. */
  survivorCount?: number;
  /** The Survivor side last showed a single build of a larger, unseen team. */
  wasPersonal?: true;
}

/**
 * How one Survivor is checked against team rules. `personal` (`solo_survivor`) is one player of a team
 * whose other seats are unseen and may still meet requirements. `team` (a `survivor_squad` of one) is
 * the whole team, which has to meet them alone. The Build Crafter only makes personal builds, but keeps
 * a team of one that was opened as it is.
 */
export type SoleCheck = 'personal' | 'team';

/** The two sides a player chooses from. Every build mode belongs to one. */
export type BuildSide = 'killer' | 'survivor';

export const getBuildSide = (build: BuildLoadout): BuildSide => (build.mode === 'solo_killer' ? 'killer' : 'survivor');

/** Null unless the build is a single Survivor without a Killer loadout. */
export function getSoleCheck(build: BuildLoadout): SoleCheck | null {
  if (build.mode === 'solo_survivor') return 'personal';
  return build.mode === 'survivor_squad' && build.survivors.length === 1 ? 'team' : null;
}

export function normalizeRoster(roster: Partial<Roster> | null | undefined): Roster {
  return {
    killer: roster?.killer ? normalizeKillerSlot(roster.killer) : null,
    survivors: createFourSurvivors(Array.isArray(roster?.survivors) ? roster.survivors : []),
    ...(roster?.survivorCount !== undefined && { survivorCount: clampSurvivorCount(roster.survivorCount) }),
    ...(roster?.wasPersonal === true && { wasPersonal: true as const }),
  };
}

/** The remembered players, updated with everyone who is in the build. */
export function updateRoster(roster: Roster, build: BuildLoadout): Roster {
  const shown =
    build.mode === 'solo_killer'
      ? []
      : build.mode === 'solo_survivor'
        ? [build.survivor]
        : build.survivors;
  const survivors = createFourSurvivors(roster.survivors.map((slot, i) => shown[i] ?? slot));
  const survivorCount =
    build.mode === 'survivor_squad' || build.mode === 'full_squad'
      ? clampSurvivorCount(build.survivors.length)
      : roster.survivorCount;
  const wasPersonal = build.mode === 'solo_survivor' || (build.mode === 'solo_killer' && roster.wasPersonal);
  const team = {
    ...(survivorCount !== undefined && survivorCount !== MAX_SURVIVORS && { survivorCount }),
    ...(wasPersonal && { wasPersonal: true as const }),
  };
  if (build.mode === 'solo_killer' || build.mode === 'full_squad') {
    return { killer: normalizeKillerSlot(build.killer), survivors, ...team };
  }

  // The opponent and the Killer are the same choice, and add-ons only fit their own killer.
  const opponent = build.againstKillerSlug;
  const { killer } = roster;
  if (!opponent || killer?.killerSlug === opponent) return { killer, survivors, ...team };
  const { powerAddons } = getCatalog();
  return {
    killer: normalizeKillerSlot({
      ...killer,
      killerSlug: opponent,
      addons: killer?.addons.map((a) => (a && powerAddons[a]?.killerSlug === opponent ? a : null)),
    }),
    survivors,
    ...team,
  };
}

/**
 * Adjusts the number of configured Survivors (1..4) while keeping hidden seats remembered in
 * `roster`, so that growing the team again restores their loadouts. `soleCheck` is how a team that
 * shrinks to one Survivor is checked. A build that already has the size stays as it is.
 */
export function setSurvivorCount(
  build: BuildLoadout,
  roster: Roster,
  nextCount: number,
  soleCheck: SoleCheck = 'personal',
): { build: BuildLoadout; roster: Roster } {
  const count = clampSurvivorCount(nextCount);
  const updated = updateRoster(roster, build);
  const nextRoster: Roster = {
    killer: updated.killer,
    survivors: updated.survivors,
    ...(count !== MAX_SURVIVORS && { survivorCount: count }),
  };
  const survivors = updated.survivors.slice(0, count);
  if (build.mode === 'solo_killer') return { build, roster: { ...nextRoster, ...(updated.wasPersonal && { wasPersonal: true }) } };
  if (build.mode === 'full_squad') return { build: { ...build, survivors }, roster: nextRoster };
  if (getSurvivorCount(build) === count) return { build, roster: nextRoster };
  const team: BuildLoadout = {
    mode: 'survivor_squad',
    againstKillerSlug: build.againstKillerSlug ?? null,
    survivors,
  };
  return { build: withSoleCheck(team, soleCheck), roster: nextRoster };
}

/** How many Survivors the build shows. */
function getSurvivorCount(build: BuildLoadout): number {
  if (build.mode === 'solo_killer') return 0;
  return build.mode === 'solo_survivor' ? 1 : build.survivors.length;
}

/** The same single Survivor under the other check. Other builds stay as they are. */
export function withSoleCheck(build: BuildLoadout, check: SoleCheck): BuildLoadout {
  if (build.mode === 'survivor_squad' && build.survivors.length === 1 && check === 'personal') {
    return { mode: 'solo_survivor', againstKillerSlug: build.againstKillerSlug, survivor: build.survivors[0]! };
  }
  if (build.mode === 'solo_survivor' && check === 'team') {
    return { mode: 'survivor_squad', againstKillerSlug: build.againstKillerSlug, survivors: [build.survivor] };
  }
  return build;
}

/**
 * Whether the two checks of a single Survivor disagree right now. Being the whole team only ever adds
 * unmet team requirements to what the personal check finds, so the number of violations tells.
 */
export function soleChecksDiffer(build: BuildLoadout, ruleset: AnyRuleset | null): boolean {
  if (!ruleset || !getSoleCheck(build)) return false;
  const [personal, team] = (['personal', 'team'] as const).map(
    (check) => validateBuild(withSoleCheck(build, check), ruleset, getCatalog()).violations.length,
  );
  return personal !== team;
}

/** Shows the other side. Survivors come back at the size, and in the mode, they were left with. */
export function switchBuildSide(
  build: BuildLoadout,
  roster: Roster,
  side: BuildSide,
  killerSlug?: string,
): { build: BuildLoadout; roster: Roster } {
  if (getBuildSide(build) === side) return { build, roster };
  const mode = side === 'killer' ? 'solo_killer' : roster.wasPersonal ? 'solo_survivor' : 'survivor_squad';
  return { build: switchBuildMode(build, mode, roster, killerSlug), roster: updateRoster(roster, build) };
}

/**
 * Swaps the killer the page chose by itself for one the ruleset allows. A killer with a loadout, or
 * any other killer than `chosen`, is the player's own choice and stays, violation or not.
 */
export function replaceDefaultKiller(build: BuildLoadout, chosen: string, ruleset: AnyRuleset | null): BuildLoadout {
  if (build.mode !== 'solo_killer' && build.mode !== 'full_squad') return build;
  const { killer } = build;
  const untouched = killer.killerSlug === chosen && ![...killer.perks, ...killer.addons, killer.offering].some(Boolean);
  if (!untouched || getEntityRuleStatus(ruleset, 'killers', chosen).status === 'allowed') return build;
  return { ...build, killer: { ...killer, killerSlug: defaultKillerSlug(ruleset) } };
}

/**
 * Changes the mode. `roster` brings back the players that the current mode doesn't show, and
 * `killerSlug` is the Killer when there was none.
 */
export function switchBuildMode(
  current: BuildLoadout,
  nextMode: BuildMode,
  roster: Roster = normalizeRoster(null),
  killerSlug?: string,
): BuildLoadout {
  if (current.mode === nextMode) return current;

  const { killer, survivors, survivorCount } = updateRoster(roster, current);
  const teamSurvivors = survivors.slice(0, clampSurvivorCount(survivorCount ?? MAX_SURVIVORS));
  const againstKillerSlug =
    current.mode === 'solo_survivor' || current.mode === 'survivor_squad'
      ? (current.againstKillerSlug ?? null)
      : current.killer.killerSlug;

  switch (nextMode) {
    case 'solo_killer':
      return { mode: nextMode, killer: killer ?? createDefaultKillerSlot(killerSlug) };
    case 'solo_survivor':
      return { mode: nextMode, againstKillerSlug, survivor: survivors[0]! };
    case 'survivor_squad':
      return { mode: nextMode, againstKillerSlug, survivors: teamSurvivors };
    case 'full_squad':
      return { mode: nextMode, killer: killer ?? createDefaultKillerSlot(killerSlug), survivors: teamSurvivors };
  }
}

/**
 * Prepares a saved build for the crafter, which has no full match mode: full matches open as
 * their Survivor team against that killer, and the roster keeps the Killer's loadout.
 */
export function openBuild(
  build: BuildLoadout,
  roster: Roster,
): { build: BuildLoadout; roster: Roster } {
  if (build.mode !== 'full_squad') return { build, roster };
  return {
    build: switchBuildMode(build, 'survivor_squad', roster),
    roster: updateRoster(roster, build),
  };
}

export function loadDraftFromStorage(): StoredDraft {
  const fallback: StoredDraft = {
    title: '',
    build: createInitialBuild('solo_killer'),
    roster: normalizeRoster(null),
  };
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(DRAFT_STORAGE_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<StoredDraft>;
    if (
      parsed &&
      parsed.build &&
      typeof parsed.build === 'object' &&
      'mode' in parsed.build &&
      BUILD_MODES.includes(parsed.build.mode)
    ) {
      return {
        title: typeof parsed.title === 'string' ? parsed.title : '',
        ...openBuild(normalizeBuild(parsed.build), normalizeRoster(parsed.roster)),
      };
    }
  } catch {
    // ignore corrupted draft
  }
  return fallback;
}

export function saveDraftToStorage(draft: StoredDraft): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(DRAFT_STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // ignore storage quota errors
  }
}

let cachedDemoRuleset: CompiledRuleset | null = null;

export function getDemoRuleset(): CompiledRuleset {
  if (cachedDemoRuleset) return cachedDemoRuleset;
  const files = createStarterWorkspace({
    slug: 'demo-league',
    name: 'Starter Competitive Ruleset (Demo)',
  });
  const compiled = compileRuleset(files);
  if (!compiled.ruleset) {
    throw new Error('Starter workspace failed to compile.');
  }
  cachedDemoRuleset = compiled.ruleset;
  return cachedDemoRuleset;
}

export function matchesSlotRef(a: BuildSlotRef, b: BuildSlotRef): boolean {
  if (a.role !== b.role) return false;
  if (a.slotType !== b.slotType) return false;
  if (a.role === 'survivor' && (a.survivorIndex ?? 0) !== (b.survivorIndex ?? 0)) return false;
  if (a.slotIndex !== undefined || b.slotIndex !== undefined) {
    return a.slotIndex === b.slotIndex;
  }
  return true;
}

export function getSlotViolations(
  violations: readonly BuildViolation[],
  target: BuildSlotRef,
): BuildViolation[] {
  return violations.filter(
    (v) =>
      matchesSlotRef(v.slotRef, target) ||
      Boolean(v.relatedSlotRefs?.some((ref) => matchesSlotRef(ref, target))),
  );
}

/** Violation parameters that hold internal identifiers, and where their player-facing names live. */
const VIOLATION_PARAM_LABELS = {
  role: 'crafter.role',
  itemType: 'explorer.itemType',
};

export function localizeViolation(
  t: (key: string, params?: Record<string, string | number>) => string,
  violation: BuildViolation,
): string {
  const params = { ...violation.i18nParams };
  for (const [param, labels] of Object.entries(VIOLATION_PARAM_LABELS)) {
    if (param in params) params[param] = t(`${labels}.${params[param]}`);
  }
  const translated = t(violation.i18nKey, params);
  return translated === violation.i18nKey ? violation.message : translated;
}

/**
 * Names the set of rules behind a violation, such as "General Rules".
 * Null for base game limits and when the organizer keeps the rule structure private.
 */
export function describeViolationSource(
  t: (key: string, params?: Record<string, string | number>) => string,
  violation: BuildViolation,
  ruleset: AnyRuleset | null,
  killerSlug: string | null,
  gameLocale: string,
): string | null {
  const layer = violation.provenance?.layer;
  switch (layer) {
    case 'pool':
    case 'general':
    case 'hotfix':
      return t(`crafter.violationSource.${layer}`);
    case 'group': {
      // A killer may be in several groups: the file says whose rule it is.
      const group = ruleset?.groups?.find(({ slug }) => groupPath(slug) === violation.provenance?.file);
      if (!group) return null;
      return t('crafter.violationSource.group', {
        group: resolveLocalizedText(group.name, gameLocale) || group.slug,
      });
    }
    case 'killer': {
      const killer = killerSlug ? getCatalog().killers[killerSlug] : undefined;
      if (!killer) return null;
      return t('crafter.violationSource.killer', { killer: resolveEntityName(killer, gameLocale) });
    }
    default:
      return null;
  }
}

export function resolveEffectiveScope(
  ruleset: AnyRuleset | null | undefined,
  killerSlug?: string | null,
): EffectiveScope | null {
  if (!ruleset) return null;
  if (killerSlug && ruleset.killers[killerSlug]) {
    return ruleset.killers[killerSlug]!;
  }
  if ('baseline' in ruleset && ruleset.baseline) {
    return ruleset.baseline;
  }
  return null;
}

/**
 * How many Survivors the ruleset allows for this matchup: the facing killer's limit, or the baseline
 * when no killer is set. Mirrors the validator, so a team size past this is what flags a violation.
 */
export function effectiveMaxSurvivors(ruleset: AnyRuleset | null | undefined, killerSlug?: string | null): number {
  const scope = resolveEffectiveScope(ruleset, killerSlug);
  return Math.min(MAX_SURVIVORS, scope?.teamConstraints.maxSurvivors ?? MAX_SURVIVORS);
}

export function getEntityRuleStatus(
  ruleset: AnyRuleset | null | undefined,
  category: RuleCategory | 'killers',
  slug: string,
  killerSlug?: string | null,
): { status: RuleStatus; provenance?: RuleProvenance } {
  if (!ruleset) return { status: 'allowed' };

  if (category === 'killers') {
    const killer = ruleset.killers[slug];
    if (!killer) return { status: 'allowed' };
    return { status: killer.status, provenance: killer.provenance };
  }

  const scope = resolveEffectiveScope(ruleset, killerSlug);
  if (!scope) return { status: 'allowed' };
  const effective: EffectiveRules | undefined = scope.rules[category];
  if (!effective) return { status: 'allowed' };

  const provenance = effective.provenance?.[slug];
  if (effective.outOfPool.includes(slug)) {
    return { status: 'out_of_pool', provenance };
  }
  if (effective.banned.includes(slug)) {
    return { status: 'banned', provenance };
  }
  return { status: 'allowed', provenance };
}

export function buildBalancingContext(
  selection: BalancingSelection,
  ruleset: AnyRuleset | null,
  locale: string,
  t: (key: string, params?: Record<string, string | number>) => string,
): BuildSheetBalancingContext | null {
  if (selection.kind === 'unrestricted' || !ruleset) return null;
  if (selection.kind === 'public') {
    return {
      orgSlug: selection.orgSlug,
      orgName: selection.orgName,
      rulesetSlug: selection.rulesetSlug,
      rulesetName: resolveLocalizedText(selection.rulesetName, locale) || selection.rulesetSlug,
      versionTag: selection.versionTag,
    };
  }
  if (selection.kind === 'event') {
    return {
      eventId: selection.eventId,
      orgName: t('events.sheetOwner'),
      rulesetSlug: selection.eventId,
      rulesetName: resolveLocalizedText(selection.eventName, locale) || selection.eventId,
      versionTag: t('events.revision', { revision: selection.revision }),
    };
  }
  if (selection.kind === 'sandbox') {
    return {
      orgSlug: 'local-sandbox',
      orgName: t('crafter.balancing.sandbox'),
      rulesetSlug: ruleset.slug,
      rulesetName: resolveLocalizedText(ruleset.name, locale) || ruleset.slug,
      versionTag: ruleset.version,
    };
  }
  return {
    orgSlug: 'demo',
    orgName: t('crafter.balancing.demo'),
    rulesetSlug: ruleset.slug,
    rulesetName: resolveLocalizedText(ruleset.name, locale) || ruleset.slug,
    versionTag: ruleset.version ?? 'v0.1.0',
  };
}

export function rarityBorderClass(rarity?: Rarity): string {
  switch (rarity) {
    case 'common':
      return 'border-amber-900/70';
    case 'uncommon':
      return 'border-yellow-600/70';
    case 'rare':
      return 'border-emerald-600/70';
    case 'very_rare':
      return 'border-purple-500/75';
    case 'ultra_rare':
      return 'border-rose-500/80';
    case 'event':
      return 'border-amber-400/80';
    default:
      return 'border-slate-700/80';
  }
}

export function rarityBadgeClass(rarity?: Rarity): string {
  switch (rarity) {
    case 'common':
      return 'bg-amber-950/70 text-amber-300 border-amber-800/60';
    case 'uncommon':
      return 'bg-yellow-950/70 text-yellow-300 border-yellow-700/60';
    case 'rare':
      return 'bg-emerald-950/70 text-emerald-300 border-emerald-700/60';
    case 'very_rare':
      return 'bg-purple-950/70 text-purple-300 border-purple-700/60';
    case 'ultra_rare':
      return 'bg-rose-950/70 text-rose-300 border-rose-700/60';
    case 'event':
      return 'bg-amber-950/70 text-amber-200 border-amber-500/60';
    default:
      return 'bg-slate-800/80 text-slate-300 border-slate-700';
  }
}

export function uint8ArrayToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function downloadText(content: string, filename: string, mimeType = 'text/plain;charset=utf-8'): void {
  downloadBlob(new Blob([content], { type: mimeType }), filename);
}
