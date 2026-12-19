import { getCatalog, resolveLocalizedText, type Rarity } from '@rbd/catalog';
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
} from '@rbd/core';
import type { BuildSheetBalancingContext } from '@rbd/sheet';
import type { BalancingSelection } from './types';

export const DRAFT_STORAGE_KEY = 'rbd:crafter:draft:v1';
export const DEFAULT_KILLER_SLUG = 'the_trapper';

export interface StoredDraft {
  title: string;
  build: BuildLoadout;
}

export function createEmptySurvivorSlot(label = ''): SurvivorBuildSlot {
  return {
    survivorSlug: null,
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

export function createInitialBuild(mode: BuildMode = 'solo_killer'): BuildLoadout {
  switch (mode) {
    case 'solo_killer':
      return {
        mode: 'solo_killer',
        killer: createDefaultKillerSlot(),
      };
    case 'solo_survivor':
      return {
        mode: 'solo_survivor',
        againstKillerSlug: null,
        survivor: createEmptySurvivorSlot(),
      };
    case 'full_squad':
      return {
        mode: 'full_squad',
        killer: createDefaultKillerSlot(),
        survivors: [
          createEmptySurvivorSlot(),
          createEmptySurvivorSlot(),
          createEmptySurvivorSlot(),
          createEmptySurvivorSlot(),
        ],
      };
  }
}

function padSlots(values: (string | null)[] | undefined, length: number): (string | null)[] {
  const result: (string | null)[] = [];
  for (let i = 0; i < length; i += 1) {
    result.push(values?.[i] ?? null);
  }
  return result;
}

export function normalizeSurvivorSlot(slot: Partial<SurvivorBuildSlot> | undefined): SurvivorBuildSlot {
  return {
    survivorSlug: slot?.survivorSlug ?? null,
    perks: padSlots(slot?.perks, 4),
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
    perks: padSlots(slot?.perks, 4),
    addons: padSlots(slot?.addons, 2),
    offering: slot?.offering ?? null,
    playerLabel: slot?.playerLabel,
  };
}

export function normalizeBuild(build: BuildLoadout): BuildLoadout {
  switch (build.mode) {
    case 'solo_killer':
      return {
        mode: 'solo_killer',
        killer: normalizeKillerSlot(build.killer),
      };
    case 'solo_survivor':
      return {
        mode: 'solo_survivor',
        againstKillerSlug: build.againstKillerSlug ?? null,
        survivor: normalizeSurvivorSlot(build.survivor),
      };
    case 'full_squad': {
      const survivors: SurvivorBuildSlot[] = [];
      for (let i = 0; i < 4; i += 1) {
        survivors.push(normalizeSurvivorSlot(build.survivors[i]));
      }
      return {
        mode: 'full_squad',
        killer: normalizeKillerSlot(build.killer),
        survivors,
      };
    }
  }
}

export function switchBuildMode(current: BuildLoadout, nextMode: BuildMode): BuildLoadout {
  if (current.mode === nextMode) return current;

  const existingKiller =
    current.mode === 'solo_killer'
      ? current.killer
      : current.mode === 'full_squad'
        ? current.killer
        : createDefaultKillerSlot(current.againstKillerSlug ?? DEFAULT_KILLER_SLUG);

  const existingFirstSurvivor =
    current.mode === 'solo_survivor'
      ? current.survivor
      : current.mode === 'full_squad'
        ? (current.survivors[0] ?? createEmptySurvivorSlot())
        : createEmptySurvivorSlot();

  if (nextMode === 'solo_killer') {
    return {
      mode: 'solo_killer',
      killer: normalizeKillerSlot(existingKiller),
    };
  }
  if (nextMode === 'solo_survivor') {
    return {
      mode: 'solo_survivor',
      againstKillerSlug:
        current.mode === 'solo_killer' || current.mode === 'full_squad'
          ? current.killer.killerSlug
          : null,
      survivor: normalizeSurvivorSlot(existingFirstSurvivor),
    };
  }
  return {
    mode: 'full_squad',
    killer: normalizeKillerSlot(existingKiller),
    survivors: [
      normalizeSurvivorSlot(existingFirstSurvivor),
      createEmptySurvivorSlot(),
      createEmptySurvivorSlot(),
      createEmptySurvivorSlot(),
    ],
  };
}

export function loadDraftFromStorage(): StoredDraft {
  const fallback: StoredDraft = {
    title: '',
    build: createInitialBuild('solo_killer'),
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
      (parsed.build.mode === 'solo_killer' ||
        parsed.build.mode === 'solo_survivor' ||
        parsed.build.mode === 'full_squad')
    ) {
      return {
        title: typeof parsed.title === 'string' ? parsed.title : '',
        build: normalizeBuild(parsed.build),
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
  if (selection.kind === 'sandbox') {
    return {
      orgSlug: 'local-sandbox',
      orgName: 'Local Sandbox',
      rulesetSlug: ruleset.slug,
      rulesetName: resolveLocalizedText(ruleset.name, locale) || ruleset.slug,
      versionTag: ruleset.version ?? 'workspace',
    };
  }
  return {
    orgSlug: 'demo',
    orgName: 'Ready by Daylight Demo',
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
