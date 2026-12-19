import {
  type GameCatalog,
  type ItemType,
  type Rarity,
  getCatalog,
  resolveEntityName,
  resolveLocalizedText,
} from '@rbd/catalog';
import type {
  BuildMode,
  BuildSlotRef,
  BuildValidationResult,
  BuildViolation,
  KillerBuildSlot,
  SurvivorBuildSlot,
} from '@rbd/core';
import type {
  BuildSheetBalancingContext,
  BuildSheetComplianceStatus,
  BuildSheetMetadataPayload,
} from './png-codec.js';

export const SOLO_SHEET_WIDTH = 1200;
export const SOLO_SHEET_HEIGHT = 660;
export const FULL_SQUAD_SHEET_WIDTH = 1440;
export const FULL_SQUAD_SHEET_HEIGHT = 1120;
/** As wide as a full squad sheet, minus the Killer card and the section header below it. */
export const SURVIVOR_SQUAD_SHEET_HEIGHT = 914;
export const DEFAULT_PIXEL_RATIO = 2;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type SlotShape = 'diamond' | 'bevel_square' | 'hexagon' | 'shield';
export type SlotKind = 'character' | 'perk' | 'item' | 'addon' | 'offering';

export interface SlotVisualLayout {
  slotRef: BuildSlotRef;
  kind: SlotKind;
  shape: SlotShape;
  role: 'killer' | 'survivor';
  slug: string | null;
  displayName: string;
  monogram: string;
  rarity?: Rarity;
  itemType?: ItemType;
  iconKey?: string;
  isEmpty: boolean;
  hasViolation: boolean;
  violationMessages: string[];
  centerX: number;
  centerY: number;
  size: number;
  labelX: number;
  labelY: number;
  labelMaxWidth: number;
  labelAlign: 'center' | 'left';
}

export interface LoadoutRowLayout {
  id: string;
  role: 'killer' | 'survivor';
  survivorIndex?: number;
  bounds: Rect;
  sectionLabel: string;
  characterTitle: string;
  characterSubtitle?: string;
  characterSlot: SlotVisualLayout;
  characterTextBounds: {
    x: number;
    y: number;
    maxWidth: number;
    align: 'center' | 'left';
  };
  perksHeaderPos: { x: number; y: number; label: string };
  perkSlots: SlotVisualLayout[];
  dividerX: number;
  equipmentHeaders: Array<{ x: number; y: number; label: string }>;
  itemSlot?: SlotVisualLayout;
  addonSlots: SlotVisualLayout[];
  offeringSlot: SlotVisualLayout;
}

export interface BuildSheetHeaderLayout {
  bounds: Rect;
  eyebrow: string;
  title: string;
  modeChip: {
    label: string;
    color: string;
    bgColor: string;
    borderColor: string;
  };
  balancingChip: {
    label: string;
    isUnrestricted: boolean;
  };
  againstKillerChip?: {
    label: string;
  };
  compliancePill: {
    status: BuildSheetComplianceStatus;
    label: string;
    color: string;
    bgColor: string;
    borderColor: string;
    bounds: Rect;
  };
  metaRight: string;
}

export interface BuildSheetFooterLayout {
  bounds: Rect;
  violationsTitle: string;
  violationMessages: string[];
  timestampText: string;
  importHint: string;
}

export interface BuildSheetLayout {
  mode: BuildMode;
  locale: string;
  width: number;
  height: number;
  pixelRatio: number;
  physicalWidth: number;
  physicalHeight: number;
  accentColor: string;
  header: BuildSheetHeaderLayout;
  survivorsSectionHeader?: {
    x: number;
    y: number;
    width: number;
    label: string;
  };
  rows: LoadoutRowLayout[];
  footer: BuildSheetFooterLayout;
}

export interface BuildSheetLayoutOptions {
  catalog?: GameCatalog;
  locale?: string;
  pixelRatio?: number;
  validation?: BuildValidationResult | null;
}

interface SheetStrings {
  eyebrow: string;
  defaultTitle: Record<BuildMode, string>;
  modeChip: Record<BuildMode, string>;
  unrestricted: string;
  compliant: string;
  violationsLabel: (count: number) => string;
  killerLoadout: string;
  survivorLoadout: string;
  killerBadge: string;
  survivorSlotLabel: (num: number) => string;
  survivorsSection: string;
  anySurvivor: string;
  unknownEntity: string;
  perks: string;
  powerAddons: string;
  item: string;
  addons: string;
  offering: string;
  vsPrefix: string;
  emptySlot: string;
  violationsTitle: string;
  importHint: string;
}

const EN_STRINGS: SheetStrings = {
  eyebrow: 'READY BY DAYLIGHT  //  TACTICAL BUILD SHEET',
  defaultTitle: {
    solo_killer: 'Killer Build Sheet',
    solo_survivor: 'Survivor Build Sheet',
    full_squad: 'Full Squad Build Sheet',
    survivor_squad: 'Survivor Squad Build Sheet',
  },
  modeChip: {
    solo_killer: 'SOLO KILLER',
    solo_survivor: 'SOLO SURVIVOR',
    full_squad: 'FULL SQUAD',
    survivor_squad: 'SURVIVOR SQUAD',
  },
  unrestricted: 'UNRESTRICTED',
  compliant: 'COMPLIANT',
  violationsLabel: (count) => (count === 1 ? '1 VIOLATION' : `${count} VIOLATIONS`),
  killerLoadout: 'KILLER LOADOUT',
  survivorLoadout: 'SURVIVOR LOADOUT',
  killerBadge: 'KILLER',
  survivorSlotLabel: (num) => `SURVIVOR ${num}`,
  survivorsSection: 'SURVIVOR SQUAD (4)',
  anySurvivor: 'Any Survivor',
  unknownEntity: 'Unknown',
  perks: 'PERKS',
  powerAddons: 'POWER ADD-ONS',
  item: 'ITEM',
  addons: 'ADD-ONS',
  offering: 'OFFERING',
  vsPrefix: 'VS',
  emptySlot: 'Empty',
  violationsTitle: 'RULE VIOLATIONS',
  importHint: 'Drop this PNG onto Ready by Daylight to import & edit',
};

const JA_STRINGS: SheetStrings = {
  eyebrow: 'READY BY DAYLIGHT  //  ビルドシート',
  defaultTitle: {
    solo_killer: 'キラービルドシート',
    solo_survivor: 'サバイバービルドシート',
    full_squad: 'フルスクワッド ビルドシート',
    survivor_squad: 'サバイバーチーム ビルドシート',
  },
  modeChip: {
    solo_killer: 'ソロキラー',
    solo_survivor: 'ソロサバイバー',
    full_squad: 'フルマッチ',
    survivor_squad: 'サバイバーチーム',
  },
  unrestricted: '制限なし',
  compliant: 'ルール適合',
  violationsLabel: (count) => `${count}件の違反`,
  killerLoadout: 'キラーロードアウト',
  survivorLoadout: 'サバイバーロードアウト',
  killerBadge: 'キラー',
  survivorSlotLabel: (num) => `サバイバー ${num}`,
  survivorsSection: 'サバイバーチーム (4)',
  anySurvivor: 'サバイバー指定なし',
  unknownEntity: '不明',
  perks: 'パーク',
  powerAddons: 'パワーアドオン',
  item: 'アイテム',
  addons: 'アドオン',
  offering: 'オファリング',
  vsPrefix: '対',
  emptySlot: '空き',
  violationsTitle: 'ルール違反',
  importHint: 'このPNGをReady by Daylightにドロップして編集',
};

export function getSheetStrings(locale: string): SheetStrings {
  const normalized = locale.toLowerCase();
  if (normalized === 'ja' || normalized.startsWith('ja-')) {
    return JA_STRINGS;
  }
  return EN_STRINGS;
}

export function buildSlotMonogram(slug: string | null, label?: string): string {
  if (!slug && (!label || label.trim().length === 0)) return '—';
  const source = (label && label.trim().length > 0 ? label.trim() : slug ?? '')
    .replace(/^the[\s_]+/i, '')
    .replace(/^(hex|boon|scourge[\s_]+hook|teamwork|invocation)[\s:_]+/i, '')
    .replace(/^(呪術|恵み|悶絶のフック)[\s:：]+/, '');

  if (/[^\x00-\x7f]/.test(source)) {
    const cleaned = source.replace(/[\s・:：\-_「」『』（）()]/g, '');
    return cleaned.slice(0, 2) || (slug ?? '??').slice(0, 2).toUpperCase();
  }

  const words = source
    .split(/[\s_\-:']+/)
    .map((w) => w.replace(/[^a-zA-Z0-9]/g, ''))
    .filter(Boolean);

  if (words.length >= 2) {
    return words
      .slice(0, 3)
      .map((w) => w[0]!.toUpperCase())
      .join('');
  }
  const single = words[0] ?? (slug ?? '').replace(/[^a-zA-Z0-9]/g, '');
  return single.slice(0, 3).toUpperCase() || '??';
}

function slotRefKey(ref: BuildSlotRef): string {
  return `${ref.role}:${ref.survivorIndex ?? ''}:${ref.slotType}:${ref.slotIndex ?? ''}`;
}

function indexViolationsBySlot(
  violations: readonly BuildViolation[] | undefined,
): Map<string, string[]> {
  const map = new Map<string, string[]>();
  if (!violations) return map;

  const push = (ref: BuildSlotRef, message: string) => {
    const key = slotRefKey(ref);
    const list = map.get(key);
    if (list) {
      if (!list.includes(message)) list.push(message);
    } else {
      map.set(key, [message]);
    }
  };

  for (const violation of violations) {
    push(violation.slotRef, violation.message);
    if (violation.relatedSlotRefs) {
      for (const related of violation.relatedSlotRefs) {
        push(related, violation.message);
      }
    }
  }
  return map;
}

function formatBalancingLabel(
  balancing: BuildSheetBalancingContext | null | undefined,
  strings: SheetStrings,
): { label: string; isUnrestricted: boolean } {
  if (!balancing) {
    return { label: strings.unrestricted, isUnrestricted: true };
  }
  const org = balancing.orgName || balancing.orgSlug;
  const ruleset = balancing.rulesetName || balancing.rulesetSlug;
  const base = org ? `${org} / ${ruleset}` : ruleset;
  const version = balancing.versionTag ? ` @ ${balancing.versionTag}` : '';
  return { label: `${base}${version}`, isUnrestricted: false };
}

function formatTimestamp(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return iso;
  }
  const yyyy = parsed.getUTCFullYear();
  const mm = String(parsed.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(parsed.getUTCDate()).padStart(2, '0');
  const hh = String(parsed.getUTCHours()).padStart(2, '0');
  const mi = String(parsed.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${mi} UTC`;
}

function getComplianceColors(status: BuildSheetComplianceStatus): {
  color: string;
  bgColor: string;
  borderColor: string;
} {
  switch (status) {
    case 'compliant':
      return {
        color: '#10b981',
        bgColor: 'rgba(16, 185, 129, 0.16)',
        borderColor: '#10b981',
      };
    case 'violations':
      return {
        color: '#ef4444',
        bgColor: 'rgba(239, 68, 68, 0.18)',
        borderColor: '#ef4444',
      };
    case 'unrestricted':
    default:
      return {
        color: '#94a3b8',
        bgColor: 'rgba(100, 116, 139, 0.18)',
        borderColor: '#64748b',
      };
  }
}

function getModeChipColors(mode: BuildMode): {
  color: string;
  bgColor: string;
  borderColor: string;
} {
  switch (mode) {
    case 'solo_killer':
      return {
        color: '#fca5a5',
        bgColor: 'rgba(239, 68, 68, 0.14)',
        borderColor: 'rgba(239, 68, 68, 0.45)',
      };
    case 'solo_survivor':
      return {
        color: '#7dd3fc',
        bgColor: 'rgba(56, 189, 248, 0.14)',
        borderColor: 'rgba(56, 189, 248, 0.45)',
      };
    case 'full_squad':
      return {
        color: '#fcd34d',
        bgColor: 'rgba(245, 158, 11, 0.14)',
        borderColor: 'rgba(245, 158, 11, 0.45)',
      };
    case 'survivor_squad':
      return {
        color: '#5eead4',
        bgColor: 'rgba(45, 212, 191, 0.14)',
        borderColor: 'rgba(45, 212, 191, 0.45)',
      };
  }
}

function resolvePerkSlot(
  slug: string | null | undefined,
  slotRef: BuildSlotRef,
  role: 'killer' | 'survivor',
  catalog: GameCatalog,
  locale: string,
  strings: SheetStrings,
  violationMap: Map<string, string[]>,
  geom: { centerX: number; centerY: number; size: number; labelY: number; labelMaxWidth: number },
): SlotVisualLayout {
  const cleanSlug = slug ?? null;
  const entity = cleanSlug ? catalog.perks[cleanSlug] : undefined;
  const displayName = cleanSlug
    ? entity
      ? resolveEntityName(entity, locale)
      : cleanSlug
    : strings.emptySlot;
  const violationMessages = violationMap.get(slotRefKey(slotRef)) ?? [];

  return {
    slotRef,
    kind: 'perk',
    shape: 'diamond',
    role,
    slug: cleanSlug,
    displayName,
    monogram: cleanSlug ? buildSlotMonogram(cleanSlug, displayName) : '',
    iconKey: entity?.iconKey,
    isEmpty: cleanSlug === null,
    hasViolation: violationMessages.length > 0,
    violationMessages,
    centerX: geom.centerX,
    centerY: geom.centerY,
    size: geom.size,
    labelX: geom.centerX,
    labelY: geom.labelY,
    labelMaxWidth: geom.labelMaxWidth,
    labelAlign: 'center',
  };
}

function resolvePowerAddonSlot(
  slug: string | null | undefined,
  slotRef: BuildSlotRef,
  catalog: GameCatalog,
  locale: string,
  strings: SheetStrings,
  violationMap: Map<string, string[]>,
  geom: { centerX: number; centerY: number; size: number; labelY: number; labelMaxWidth: number },
): SlotVisualLayout {
  const cleanSlug = slug ?? null;
  const entity = cleanSlug ? catalog.powerAddons[cleanSlug] : undefined;
  const displayName = cleanSlug
    ? entity
      ? resolveEntityName(entity, locale)
      : cleanSlug
    : strings.emptySlot;
  const violationMessages = violationMap.get(slotRefKey(slotRef)) ?? [];

  return {
    slotRef,
    kind: 'addon',
    shape: 'bevel_square',
    role: 'killer',
    slug: cleanSlug,
    displayName,
    monogram: cleanSlug ? buildSlotMonogram(cleanSlug, displayName) : '',
    rarity: entity?.rarity,
    iconKey: entity?.iconKey,
    isEmpty: cleanSlug === null,
    hasViolation: violationMessages.length > 0,
    violationMessages,
    centerX: geom.centerX,
    centerY: geom.centerY,
    size: geom.size,
    labelX: geom.centerX,
    labelY: geom.labelY,
    labelMaxWidth: geom.labelMaxWidth,
    labelAlign: 'center',
  };
}

function resolveItemSlot(
  slug: string | null | undefined,
  slotRef: BuildSlotRef,
  catalog: GameCatalog,
  locale: string,
  strings: SheetStrings,
  violationMap: Map<string, string[]>,
  geom: { centerX: number; centerY: number; size: number; labelY: number; labelMaxWidth: number },
): SlotVisualLayout {
  const cleanSlug = slug ?? null;
  const entity = cleanSlug ? catalog.items[cleanSlug] : undefined;
  const displayName = cleanSlug
    ? entity
      ? resolveEntityName(entity, locale)
      : cleanSlug
    : strings.emptySlot;
  const violationMessages = violationMap.get(slotRefKey(slotRef)) ?? [];

  return {
    slotRef,
    kind: 'item',
    shape: 'bevel_square',
    role: 'survivor',
    slug: cleanSlug,
    displayName,
    monogram: cleanSlug ? buildSlotMonogram(cleanSlug, displayName) : '',
    rarity: entity?.rarity,
    itemType: entity?.itemType,
    iconKey: entity?.iconKey,
    isEmpty: cleanSlug === null,
    hasViolation: violationMessages.length > 0,
    violationMessages,
    centerX: geom.centerX,
    centerY: geom.centerY,
    size: geom.size,
    labelX: geom.centerX,
    labelY: geom.labelY,
    labelMaxWidth: geom.labelMaxWidth,
    labelAlign: 'center',
  };
}

function resolveItemAddonSlot(
  slug: string | null | undefined,
  slotRef: BuildSlotRef,
  catalog: GameCatalog,
  locale: string,
  strings: SheetStrings,
  violationMap: Map<string, string[]>,
  geom: { centerX: number; centerY: number; size: number; labelY: number; labelMaxWidth: number },
): SlotVisualLayout {
  const cleanSlug = slug ?? null;
  const entity = cleanSlug ? catalog.itemAddons[cleanSlug] : undefined;
  const displayName = cleanSlug
    ? entity
      ? resolveEntityName(entity, locale)
      : cleanSlug
    : strings.emptySlot;
  const violationMessages = violationMap.get(slotRefKey(slotRef)) ?? [];

  return {
    slotRef,
    kind: 'addon',
    shape: 'bevel_square',
    role: 'survivor',
    slug: cleanSlug,
    displayName,
    monogram: cleanSlug ? buildSlotMonogram(cleanSlug, displayName) : '',
    rarity: entity?.rarity,
    itemType: entity?.itemType,
    iconKey: entity?.iconKey,
    isEmpty: cleanSlug === null,
    hasViolation: violationMessages.length > 0,
    violationMessages,
    centerX: geom.centerX,
    centerY: geom.centerY,
    size: geom.size,
    labelX: geom.centerX,
    labelY: geom.labelY,
    labelMaxWidth: geom.labelMaxWidth,
    labelAlign: 'center',
  };
}

function resolveOfferingSlot(
  slug: string | null | undefined,
  slotRef: BuildSlotRef,
  role: 'killer' | 'survivor',
  catalog: GameCatalog,
  locale: string,
  strings: SheetStrings,
  violationMap: Map<string, string[]>,
  geom: { centerX: number; centerY: number; size: number; labelY: number; labelMaxWidth: number },
): SlotVisualLayout {
  const cleanSlug = slug ?? null;
  const entity = cleanSlug ? catalog.offerings[cleanSlug] : undefined;
  const displayName = cleanSlug
    ? entity
      ? resolveEntityName(entity, locale)
      : cleanSlug
    : strings.emptySlot;
  const violationMessages = violationMap.get(slotRefKey(slotRef)) ?? [];

  return {
    slotRef,
    kind: 'offering',
    shape: 'hexagon',
    role,
    slug: cleanSlug,
    displayName,
    monogram: cleanSlug ? buildSlotMonogram(cleanSlug, displayName) : '',
    rarity: entity?.rarity,
    iconKey: entity?.iconKey,
    isEmpty: cleanSlug === null,
    hasViolation: violationMessages.length > 0,
    violationMessages,
    centerX: geom.centerX,
    centerY: geom.centerY,
    size: geom.size,
    labelX: geom.centerX,
    labelY: geom.labelY,
    labelMaxWidth: geom.labelMaxWidth,
    labelAlign: 'center',
  };
}

function buildSoloKillerRow(
  slot: KillerBuildSlot,
  catalog: GameCatalog,
  locale: string,
  strings: SheetStrings,
  violationMap: Map<string, string[]>,
): LoadoutRowLayout {
  const bounds: Rect = { x: 36, y: 164, width: 1128, height: 348 };
  const killerEntity = catalog.killers[slot.killerSlug];
  const killerName = killerEntity
    ? resolveEntityName(killerEntity, locale)
    : slot.killerSlug || strings.unknownEntity;
  const powerName = killerEntity
    ? resolveLocalizedText(killerEntity.powerNames, locale, 'en')
    : undefined;
  const charRef: BuildSlotRef = { role: 'killer', slotType: 'character' };
  const charViolations = violationMap.get(slotRefKey(charRef)) ?? [];

  const characterSlot: SlotVisualLayout = {
    slotRef: charRef,
    kind: 'character',
    shape: 'shield',
    role: 'killer',
    slug: slot.killerSlug || null,
    displayName: killerName,
    monogram: buildSlotMonogram(slot.killerSlug, killerName),
    iconKey: killerEntity?.iconKey,
    isEmpty: !slot.killerSlug,
    hasViolation: charViolations.length > 0,
    violationMessages: charViolations,
    centerX: 128,
    centerY: 294,
    size: 108,
    labelX: 128,
    labelY: 368,
    labelMaxWidth: 170,
    labelAlign: 'center',
  };

  const perkCentersX = [302, 428, 554, 680];
  const perkSlots = perkCentersX.map((centerX, index) =>
    resolvePerkSlot(
      slot.perks[index],
      { role: 'killer', slotType: 'perk', slotIndex: index },
      'killer',
      catalog,
      locale,
      strings,
      violationMap,
      { centerX, centerY: 302, size: 62, labelY: 366, labelMaxWidth: 116 },
    ),
  );

  const addonCentersX = [842, 954];
  const addonSlots = addonCentersX.map((centerX, index) =>
    resolvePowerAddonSlot(
      slot.addons[index],
      { role: 'killer', slotType: 'addon', slotIndex: index },
      catalog,
      locale,
      strings,
      violationMap,
      { centerX, centerY: 302, size: 68, labelY: 366, labelMaxWidth: 104 },
    ),
  );

  const offeringSlot = resolveOfferingSlot(
    slot.offering,
    { role: 'killer', slotType: 'offering' },
    'killer',
    catalog,
    locale,
    strings,
    violationMap,
    { centerX: 1084, centerY: 302, size: 72, labelY: 366, labelMaxWidth: 112 },
  );

  return {
    id: 'killer',
    role: 'killer',
    bounds,
    sectionLabel: slot.playerLabel
      ? `${strings.killerLoadout}  ·  ${slot.playerLabel}`
      : strings.killerLoadout,
    characterTitle: killerName,
    characterSubtitle: powerName,
    characterSlot,
    characterTextBounds: { x: 128, y: 368, maxWidth: 172, align: 'center' },
    perksHeaderPos: { x: 256, y: 224, label: strings.perks },
    perkSlots,
    dividerX: 758,
    equipmentHeaders: [
      { x: 796, y: 224, label: strings.powerAddons },
      { x: 1040, y: 224, label: strings.offering },
    ],
    addonSlots,
    offeringSlot,
  };
}

function buildSoloSurvivorRow(
  slot: SurvivorBuildSlot,
  catalog: GameCatalog,
  locale: string,
  strings: SheetStrings,
  violationMap: Map<string, string[]>,
): LoadoutRowLayout {
  const bounds: Rect = { x: 36, y: 164, width: 1128, height: 348 };
  const survivorEntity = slot.survivorSlug ? catalog.survivors[slot.survivorSlug] : undefined;
  const survivorName = slot.survivorSlug
    ? survivorEntity
      ? resolveEntityName(survivorEntity, locale)
      : slot.survivorSlug
    : strings.anySurvivor;
  const charRef: BuildSlotRef = { role: 'survivor', survivorIndex: 0, slotType: 'character' };
  const charViolations = violationMap.get(slotRefKey(charRef)) ?? [];

  const characterSlot: SlotVisualLayout = {
    slotRef: charRef,
    kind: 'character',
    shape: 'shield',
    role: 'survivor',
    slug: slot.survivorSlug ?? null,
    displayName: survivorName,
    monogram: buildSlotMonogram(slot.survivorSlug ?? 'survivor', survivorName),
    iconKey: survivorEntity?.iconKey,
    isEmpty: !slot.survivorSlug,
    hasViolation: charViolations.length > 0,
    violationMessages: charViolations,
    centerX: 128,
    centerY: 294,
    size: 108,
    labelX: 128,
    labelY: 368,
    labelMaxWidth: 170,
    labelAlign: 'center',
  };

  const perkCentersX = [292, 412, 532, 652];
  const perkSlots = perkCentersX.map((centerX, index) =>
    resolvePerkSlot(
      slot.perks[index],
      { role: 'survivor', survivorIndex: 0, slotType: 'perk', slotIndex: index },
      'survivor',
      catalog,
      locale,
      strings,
      violationMap,
      { centerX, centerY: 302, size: 60, labelY: 366, labelMaxWidth: 112 },
    ),
  );

  const itemSlot = resolveItemSlot(
    slot.item,
    { role: 'survivor', survivorIndex: 0, slotType: 'item' },
    catalog,
    locale,
    strings,
    violationMap,
    { centerX: 808, centerY: 302, size: 64, labelY: 366, labelMaxWidth: 96 },
  );

  const addonCentersX = [904, 990];
  const addonSlots = addonCentersX.map((centerX, index) =>
    resolveItemAddonSlot(
      slot.addons[index],
      { role: 'survivor', survivorIndex: 0, slotType: 'addon', slotIndex: index },
      catalog,
      locale,
      strings,
      violationMap,
      { centerX, centerY: 302, size: 54, labelY: 366, labelMaxWidth: 82 },
    ),
  );

  const offeringSlot = resolveOfferingSlot(
    slot.offering,
    { role: 'survivor', survivorIndex: 0, slotType: 'offering' },
    'survivor',
    catalog,
    locale,
    strings,
    violationMap,
    { centerX: 1094, centerY: 302, size: 66, labelY: 366, labelMaxWidth: 104 },
  );

  return {
    id: 'survivor-0',
    role: 'survivor',
    survivorIndex: 0,
    bounds,
    sectionLabel: slot.playerLabel
      ? `${strings.survivorLoadout}  ·  ${slot.playerLabel}`
      : strings.survivorLoadout,
    characterTitle: survivorName,
    characterSubtitle: slot.playerLabel,
    characterSlot,
    characterTextBounds: { x: 128, y: 368, maxWidth: 172, align: 'center' },
    perksHeaderPos: { x: 248, y: 224, label: strings.perks },
    perkSlots,
    dividerX: 734,
    equipmentHeaders: [
      { x: 774, y: 224, label: strings.item },
      { x: 874, y: 224, label: strings.addons },
      { x: 1054, y: 224, label: strings.offering },
    ],
    itemSlot,
    addonSlots,
    offeringSlot,
  };
}

function buildFullSquadKillerRow(
  slot: KillerBuildSlot,
  catalog: GameCatalog,
  locale: string,
  strings: SheetStrings,
  violationMap: Map<string, string[]>,
): LoadoutRowLayout {
  const bounds: Rect = { x: 36, y: 142, width: 1368, height: 164 };
  const killerEntity = catalog.killers[slot.killerSlug];
  const killerName = killerEntity
    ? resolveEntityName(killerEntity, locale)
    : slot.killerSlug || strings.unknownEntity;
  const powerName = killerEntity
    ? resolveLocalizedText(killerEntity.powerNames, locale, 'en')
    : undefined;
  const charRef: BuildSlotRef = { role: 'killer', slotType: 'character' };
  const charViolations = violationMap.get(slotRefKey(charRef)) ?? [];

  const centerY = bounds.y + 72;
  const labelY = bounds.y + 122;

  const characterSlot: SlotVisualLayout = {
    slotRef: charRef,
    kind: 'character',
    shape: 'shield',
    role: 'killer',
    slug: slot.killerSlug || null,
    displayName: killerName,
    monogram: buildSlotMonogram(slot.killerSlug, killerName),
    iconKey: killerEntity?.iconKey,
    isEmpty: !slot.killerSlug,
    hasViolation: charViolations.length > 0,
    violationMessages: charViolations,
    centerX: 98,
    centerY: bounds.y + 84,
    size: 72,
    labelX: 150,
    labelY: bounds.y + 78,
    labelMaxWidth: 162,
    labelAlign: 'left',
  };

  const perkCentersX = [398, 532, 666, 800];
  const perkSlots = perkCentersX.map((centerX, index) =>
    resolvePerkSlot(
      slot.perks[index],
      { role: 'killer', slotType: 'perk', slotIndex: index },
      'killer',
      catalog,
      locale,
      strings,
      violationMap,
      { centerX, centerY, size: 48, labelY, labelMaxWidth: 124 },
    ),
  );

  const addonCentersX = [988, 1126];
  const addonSlots = addonCentersX.map((centerX, index) =>
    resolvePowerAddonSlot(
      slot.addons[index],
      { role: 'killer', slotType: 'addon', slotIndex: index },
      catalog,
      locale,
      strings,
      violationMap,
      { centerX, centerY, size: 54, labelY, labelMaxWidth: 124 },
    ),
  );

  const offeringSlot = resolveOfferingSlot(
    slot.offering,
    { role: 'killer', slotType: 'offering' },
    'killer',
    catalog,
    locale,
    strings,
    violationMap,
    { centerX: 1296, centerY, size: 58, labelY, labelMaxWidth: 132 },
  );

  return {
    id: 'killer',
    role: 'killer',
    bounds,
    sectionLabel: slot.playerLabel
      ? `${strings.killerBadge}  ·  ${slot.playerLabel}`
      : strings.killerBadge,
    characterTitle: killerName,
    characterSubtitle: powerName,
    characterSlot,
    characterTextBounds: { x: 150, y: bounds.y + 78, maxWidth: 164, align: 'left' },
    perksHeaderPos: { x: 356, y: bounds.y + 22, label: strings.perks },
    perkSlots,
    dividerX: 886,
    equipmentHeaders: [
      { x: 942, y: bounds.y + 22, label: strings.powerAddons },
      { x: 1256, y: bounds.y + 22, label: strings.offering },
    ],
    addonSlots,
    offeringSlot,
  };
}

function buildSquadSurvivorRow(
  slot: SurvivorBuildSlot,
  survivorIndex: number,
  rowY: number,
  catalog: GameCatalog,
  locale: string,
  strings: SheetStrings,
  violationMap: Map<string, string[]>,
): LoadoutRowLayout {
  const bounds: Rect = { x: 36, y: rowY, width: 1368, height: 150 };
  const survivorEntity = slot.survivorSlug ? catalog.survivors[slot.survivorSlug] : undefined;
  const survivorName = slot.survivorSlug
    ? survivorEntity
      ? resolveEntityName(survivorEntity, locale)
      : slot.survivorSlug
    : strings.anySurvivor;
  const defaultLabel = strings.survivorSlotLabel(survivorIndex + 1);
  const displayPlayerLabel = slot.playerLabel?.trim() || defaultLabel;

  const charRef: BuildSlotRef = { role: 'survivor', survivorIndex, slotType: 'character' };
  const charViolations = violationMap.get(slotRefKey(charRef)) ?? [];

  const centerY = rowY + 62;
  const labelY = rowY + 110;

  const characterSlot: SlotVisualLayout = {
    slotRef: charRef,
    kind: 'character',
    shape: 'shield',
    role: 'survivor',
    slug: slot.survivorSlug ?? null,
    displayName: survivorName,
    monogram: buildSlotMonogram(slot.survivorSlug ?? `S${survivorIndex + 1}`, survivorName),
    iconKey: survivorEntity?.iconKey,
    isEmpty: !slot.survivorSlug,
    hasViolation: charViolations.length > 0,
    violationMessages: charViolations,
    centerX: 94,
    centerY: rowY + 76,
    size: 62,
    labelX: 142,
    labelY: rowY + 70,
    labelMaxWidth: 168,
    labelAlign: 'left',
  };

  const perkCentersX = [398, 532, 666, 800];
  const perkSlots = perkCentersX.map((centerX, index) =>
    resolvePerkSlot(
      slot.perks[index],
      { role: 'survivor', survivorIndex, slotType: 'perk', slotIndex: index },
      'survivor',
      catalog,
      locale,
      strings,
      violationMap,
      { centerX, centerY, size: 46, labelY, labelMaxWidth: 124 },
    ),
  );

  const itemSlot = resolveItemSlot(
    slot.item,
    { role: 'survivor', survivorIndex, slotType: 'item' },
    catalog,
    locale,
    strings,
    violationMap,
    { centerX: 958, centerY, size: 52, labelY, labelMaxWidth: 102 },
  );

  const addonCentersX = [1068, 1172];
  const addonSlots = addonCentersX.map((centerX, index) =>
    resolveItemAddonSlot(
      slot.addons[index],
      { role: 'survivor', survivorIndex, slotType: 'addon', slotIndex: index },
      catalog,
      locale,
      strings,
      violationMap,
      { centerX, centerY, size: 46, labelY, labelMaxWidth: 96 },
    ),
  );

  const offeringSlot = resolveOfferingSlot(
    slot.offering,
    { role: 'survivor', survivorIndex, slotType: 'offering' },
    'survivor',
    catalog,
    locale,
    strings,
    violationMap,
    { centerX: 1304, centerY, size: 54, labelY, labelMaxWidth: 128 },
  );

  return {
    id: `survivor-${survivorIndex}`,
    role: 'survivor',
    survivorIndex,
    bounds,
    sectionLabel: displayPlayerLabel,
    characterTitle: survivorName,
    characterSubtitle: slot.playerLabel ? defaultLabel : undefined,
    characterSlot,
    characterTextBounds: { x: 142, y: rowY + 70, maxWidth: 168, align: 'left' },
    perksHeaderPos: { x: 356, y: rowY + 18, label: strings.perks },
    perkSlots,
    dividerX: 886,
    equipmentHeaders: [
      { x: 924, y: rowY + 18, label: strings.item },
      { x: 1036, y: rowY + 18, label: strings.addons },
      { x: 1264, y: rowY + 18, label: strings.offering },
    ],
    itemSlot,
    addonSlots,
    offeringSlot,
  };
}

/** Always four rows; seats missing from the build are drawn empty. */
function buildSquadSurvivorRows(
  survivors: readonly SurvivorBuildSlot[],
  firstRowY: number,
  catalog: GameCatalog,
  locale: string,
  strings: SheetStrings,
  violationMap: Map<string, string[]>,
): LoadoutRowLayout[] {
  return Array.from({ length: 4 }, (_, i) => {
    const slot: SurvivorBuildSlot = survivors[i] ?? {
      survivorSlug: null,
      perks: [null, null, null, null],
      item: null,
      addons: [null, null],
      offering: null,
    };
    return buildSquadSurvivorRow(slot, i, firstRowY + i * 160, catalog, locale, strings, violationMap);
  });
}

/**
 * Computes deterministic logical and physical layout geometry for a Dead by Daylight
 * tactical build sheet for every build mode.
 */
export function computeBuildSheetLayout(
  payload: BuildSheetMetadataPayload,
  options: BuildSheetLayoutOptions = {},
): BuildSheetLayout {
  const catalog = options.catalog ?? getCatalog();
  const locale = options.locale ?? payload.locale ?? 'en';
  const pixelRatio = options.pixelRatio ?? DEFAULT_PIXEL_RATIO;
  const strings = getSheetStrings(locale);
  const mode = payload.build.mode;

  const isSquad = mode === 'full_squad' || mode === 'survivor_squad';
  const width = isSquad ? FULL_SQUAD_SHEET_WIDTH : SOLO_SHEET_WIDTH;
  const height =
    mode === 'full_squad'
      ? FULL_SQUAD_SHEET_HEIGHT
      : mode === 'survivor_squad'
        ? SURVIVOR_SQUAD_SHEET_HEIGHT
        : SOLO_SHEET_HEIGHT;
  const physicalWidth = Math.round(width * pixelRatio);
  const physicalHeight = Math.round(height * pixelRatio);

  const violationMap = indexViolationsBySlot(options.validation?.violations);

  // Header
  const headerBounds: Rect = isSquad
    ? { x: 36, y: 24, width: 1368, height: 104 }
    : { x: 36, y: 28, width: 1128, height: 118 };

  const title = payload.title?.trim() || strings.defaultTitle[mode];
  const modeChip = {
    label: strings.modeChip[mode],
    ...getModeChipColors(mode),
  };
  const balancingChip = formatBalancingLabel(payload.balancing, strings);

  let againstKillerChip: { label: string } | undefined;
  if ('againstKillerSlug' in payload.build && payload.build.againstKillerSlug) {
    const opp = catalog.killers[payload.build.againstKillerSlug];
    const oppName = opp
      ? resolveEntityName(opp, locale)
      : payload.build.againstKillerSlug;
    againstKillerChip = { label: `${strings.vsPrefix} ${oppName}` };
  }

  const complianceStatus = payload.compliance.status;
  const complianceColors = getComplianceColors(complianceStatus);
  const complianceLabel =
    complianceStatus === 'compliant'
      ? strings.compliant
      : complianceStatus === 'violations'
        ? strings.violationsLabel(payload.compliance.violationCount)
        : strings.unrestricted;

  const pillWidth = 248;
  const pillHeight = 44;
  const compliancePill = {
    status: complianceStatus,
    label: complianceLabel,
    ...complianceColors,
    bounds: {
      x: headerBounds.x + headerBounds.width - pillWidth,
      y: headerBounds.y + 18,
      width: pillWidth,
      height: pillHeight,
    },
  };

  const hashSuffix = payload.balancing?.contentHash
    ? `  ·  #${payload.balancing.contentHash.slice(0, 8)}`
    : '';
  const metaRight = `${locale.toUpperCase()}${hashSuffix}`;

  const header: BuildSheetHeaderLayout = {
    bounds: headerBounds,
    eyebrow: strings.eyebrow,
    title,
    modeChip,
    balancingChip,
    againstKillerChip,
    compliancePill,
    metaRight,
  };

  // Rows
  const rows: LoadoutRowLayout[] = [];
  let survivorsSectionHeader: BuildSheetLayout['survivorsSectionHeader'];

  if (payload.build.mode === 'solo_killer') {
    rows.push(buildSoloKillerRow(payload.build.killer, catalog, locale, strings, violationMap));
  } else if (payload.build.mode === 'solo_survivor') {
    rows.push(buildSoloSurvivorRow(payload.build.survivor, catalog, locale, strings, violationMap));
  } else if (payload.build.mode === 'survivor_squad') {
    rows.push(
      ...buildSquadSurvivorRows(payload.build.survivors, 142, catalog, locale, strings, violationMap),
    );
  } else {
    rows.push(
      buildFullSquadKillerRow(payload.build.killer, catalog, locale, strings, violationMap),
    );
    survivorsSectionHeader = {
      x: 36,
      y: 320,
      width: 1368,
      label: strings.survivorsSection,
    };
    rows.push(
      ...buildSquadSurvivorRows(payload.build.survivors, 348, catalog, locale, strings, violationMap),
    );
  }

  // Footer
  const footerBounds: Rect = isSquad
    ? { x: 36, y: height - 126, width: 1368, height: 102 }
    : { x: 36, y: 530, width: 1128, height: 102 };

  const rawSummary =
    payload.compliance.summaryMessages && payload.compliance.summaryMessages.length > 0
      ? payload.compliance.summaryMessages
      : (options.validation?.violations.map((v) => v.message) ?? []);
  const violationMessages =
    payload.compliance.violationCount > 0 ? rawSummary.slice(0, 4) : [];

  const footer: BuildSheetFooterLayout = {
    bounds: footerBounds,
    violationsTitle: strings.violationsTitle,
    violationMessages,
    timestampText: formatTimestamp(payload.createdAt),
    importHint: strings.importHint,
  };

  return {
    mode,
    locale,
    width,
    height,
    pixelRatio,
    physicalWidth,
    physicalHeight,
    accentColor: complianceColors.color,
    header,
    survivorsSectionHeader,
    rows,
    footer,
  };
}
