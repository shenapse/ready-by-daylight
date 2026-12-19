import {
  type GameCatalog,
  type ItemType,
  type Rarity,
  getCatalog,
  resolveEntityName,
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
import { type TextMeasurer, createTextEstimator, makeFont, wrapText } from './text.js';

export const SHEET_WIDTH = 1440;
export const DEFAULT_PIXEL_RATIO = 2;
/** Shown on every sheet, in every language. */
export const SERVICE_NAME = 'Ready by Daylight';

const MARGIN_X = 36;
const ROW_WIDTH = SHEET_WIDTH - MARGIN_X * 2;
const HEADER_Y = 28;
const HEADER_HEIGHT = 44;
const FIRST_ROW_Y = 88;
const ROW_PADDING = 14;
const ROW_GAP = 10;
/** Between the Killer and the Survivors. */
const TEAM_GAP = 22;

const PORTRAIT_CENTER_X = 114;
const PORTRAIT_SIZE = 100;
/** Nicknames get their own line above the icons, where even long and large ones fit. */
const NICKNAME_INSET_X = 20;
const NICKNAME_GAP = 4;

const KILLER_PERK_CENTERS_X = [274, 442, 610, 778];
const SURVIVOR_PERK_CENTERS_X = [152, 338, 524, 710];
const PERK_COLUMN_WIDTH = 168;
/** Tip to tip, at 100 %. The largest allowed scale still fits the column. */
const PERK_DIAGONAL = 144;
const KILLER_DIVIDER_X = 876;
const SURVIVOR_DIVIDER_X = 827;

const ITEM_CENTER_X = 920;
const SURVIVOR_ADDON_CENTERS_X = [1057, 1194];
const SURVIVOR_OFFERING_CENTER_X = 1331;
const KILLER_ADDON_CENTERS_X = [1000, 1150];
const KILLER_OFFERING_CENTER_X = 1300;
const EQUIPMENT_COLUMN_WIDTH = 126;
const ITEM_SIZE = 92;
const ADDON_SIZE = 84;
const OFFERING_SIZE = 104;

const LABEL_GAP = 6;
const LABEL_MAX_LINES = 3;

export interface BuildSheetDisplayOptions {
  showPerkNames: boolean;
  /** Names of items, add-ons and offerings. */
  showEquipmentNames: boolean;
  /** The players' nicknames. */
  showNicknames: boolean;
  /** How to import the sheet. */
  showImportHint: boolean;
  /** Of perk and equipment names, in logical pixels of the 1440 px wide sheet. */
  nameFontSize: number;
  /** In logical pixels, like `nameFontSize`. */
  nicknameFontSize: number;
  /** Percentage. */
  perkIconScale: number;
}

export const SHEET_DISPLAY_RANGES = {
  nameFontSize: { min: 12, max: 22, step: 1 },
  nicknameFontSize: { min: 12, max: 32, step: 1 },
  perkIconScale: { min: 60, max: 115, step: 5 },
} as const;

/** The display settings that are either on or off. */
export type SheetDisplayToggle = {
  [K in keyof BuildSheetDisplayOptions]: BuildSheetDisplayOptions[K] extends boolean ? K : never;
}[keyof BuildSheetDisplayOptions];

export const DEFAULT_SHEET_DISPLAY: Readonly<BuildSheetDisplayOptions> = {
  showPerkNames: false,
  showEquipmentNames: false,
  showNicknames: true,
  showImportHint: true,
  nameFontSize: 16,
  nicknameFontSize: 14,
  perkIconScale: 100,
};

/** Accepts anything, such as stored settings, and returns settings that the layout supports. */
export function normalizeSheetDisplay(value: unknown): BuildSheetDisplayOptions {
  const input = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const flag = (key: SheetDisplayToggle): boolean => {
    const raw = input[key];
    return typeof raw === 'boolean' ? raw : DEFAULT_SHEET_DISPLAY[key];
  };
  const size = (key: keyof typeof SHEET_DISPLAY_RANGES): number => {
    const raw = input[key];
    if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_SHEET_DISPLAY[key];
    const { min, max } = SHEET_DISPLAY_RANGES[key];
    return Math.min(max, Math.max(min, raw));
  };
  return {
    showPerkNames: flag('showPerkNames'),
    showEquipmentNames: flag('showEquipmentNames'),
    showNicknames: flag('showNicknames'),
    showImportHint: flag('showImportHint'),
    nameFontSize: size('nameFontSize'),
    nicknameFontSize: size('nicknameFontSize'),
    perkIconScale: size('perkIconScale'),
  };
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type SlotShape = 'diamond' | 'bevel_square' | 'hexagon' | 'shield';
export type SlotKind = 'character' | 'perk' | 'item' | 'addon' | 'offering';

/** Centered below its slot, except for the left-aligned nicknames. */
export interface SlotLabelLayout {
  lines: string[];
  x: number;
  y: number;
  fontSize: number;
  lineHeight: number;
}

export interface SlotVisualLayout {
  slotRef: BuildSlotRef;
  kind: SlotKind;
  shape: SlotShape;
  role: 'killer' | 'survivor';
  slug: string | null;
  /** Empty for an empty slot. */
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
  /** Side length of a diamond, otherwise the height. */
  size: number;
  label?: SlotLabelLayout;
}

export interface LoadoutRowLayout {
  id: string;
  role: 'killer' | 'survivor';
  survivorIndex?: number;
  bounds: Rect;
  characterSlot?: SlotVisualLayout;
  /** The player's nickname, if any, at the top left of the row. */
  nickname?: SlotLabelLayout;
  perkSlots: SlotVisualLayout[];
  dividerX: number;
  itemSlot?: SlotVisualLayout;
  addonSlots: SlotVisualLayout[];
  offeringSlot: SlotVisualLayout;
}

export interface BuildSheetHeaderLayout {
  bounds: Rect;
  serviceName: string;
  /** The build's title. Empty if it has none. */
  title: string;
  /** Empty without a balancing. */
  balancingLabel: string;
}

export interface BuildSheetFooterLayout {
  bounds: Rect;
  /** Only present when there are violation messages. */
  violationsBox?: Rect;
  violationsTitle: string;
  violationMessages: string[];
  timestampText: string;
  /** Empty if hidden. */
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
  rows: LoadoutRowLayout[];
  footer: BuildSheetFooterLayout;
}

export interface BuildSheetLayoutOptions {
  catalog?: GameCatalog;
  locale?: string;
  pixelRatio?: number;
  validation?: BuildValidationResult | null;
  /** Omitted settings use `DEFAULT_SHEET_DISPLAY`. */
  display?: Partial<BuildSheetDisplayOptions>;
  /** Wraps names by their real width. Text widths are estimated without it. */
  measurer?: TextMeasurer;
}

interface SheetStrings {
  violationsTitle: string;
  importHint: string;
}

const EN_STRINGS: SheetStrings = {
  violationsTitle: 'RULE VIOLATIONS',
  importHint: 'Drop this PNG onto the site to import & edit',
};

const JA_STRINGS: SheetStrings = {
  violationsTitle: 'ルール違反',
  importHint: 'このPNGをサイトにドロップして編集',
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
): string {
  if (!balancing) return '';
  const org = balancing.orgName || balancing.orgSlug;
  const ruleset = balancing.rulesetName || balancing.rulesetSlug;
  const base = org ? `${org} / ${ruleset}` : ruleset;
  const version = balancing.versionTag ? ` @ ${balancing.versionTag}` : '';
  return `${base}${version}`;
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

function getAccentColor(status: BuildSheetComplianceStatus): string {
  switch (status) {
    case 'compliant':
      return '#10b981';
    case 'violations':
      return '#ef4444';
    case 'unrestricted':
    default:
      return '#94a3b8';
  }
}

const SLOT_SHAPES: Record<SlotKind, SlotShape> = {
  character: 'shield',
  perk: 'diamond',
  item: 'bevel_square',
  addon: 'bevel_square',
  offering: 'hexagon',
};

function findSlotEntity(
  catalog: GameCatalog,
  { role, slotType }: BuildSlotRef,
  slug: string,
):
  | { slug: string; names: Record<string, string>; iconKey?: string; rarity?: Rarity; itemType?: ItemType }
  | undefined {
  switch (slotType) {
    case 'character':
      return catalog.killers[slug];
    case 'perk':
      return catalog.perks[slug];
    case 'item':
      return catalog.items[slug];
    case 'addon':
      return role === 'killer' ? catalog.powerAddons[slug] : catalog.itemAddons[slug];
    case 'offering':
      return catalog.offerings[slug];
  }
}

function getLineHeight(fontSize: number): number {
  return Math.round(fontSize * 1.25);
}

interface RowContext {
  catalog: GameCatalog;
  locale: string;
  violationMap: Map<string, string[]>;
  display: BuildSheetDisplayOptions;
  measurer: TextMeasurer;
}

/** The slots of a row, whose vertical positions are still relative to the center of the icons. */
function buildRow(
  slot: KillerBuildSlot | SurvivorBuildSlot,
  player: { role: 'killer' | 'survivor'; survivorIndex?: number },
  { catalog, locale, violationMap, display, measurer }: RowContext,
): LoadoutRowLayout {
  const isKiller = 'killerSlug' in slot;

  const resolveSlot = (
    kind: SlotKind,
    slug: string | null | undefined,
    centerX: number,
    size: number,
    slotIndex?: number,
  ): SlotVisualLayout => {
    const slotRef: BuildSlotRef = {
      ...player,
      slotType: kind,
      ...(slotIndex !== undefined && { slotIndex }),
    };
    const entity = slug ? findSlotEntity(catalog, slotRef, slug) : undefined;
    const displayName = slug ? (entity ? resolveEntityName(entity, locale) : slug) : '';
    const violationMessages = violationMap.get(slotRefKey(slotRef)) ?? [];
    return {
      slotRef,
      kind,
      shape: SLOT_SHAPES[kind],
      role: player.role,
      slug: slug || null,
      displayName,
      monogram: slug ? buildSlotMonogram(slug, displayName) : '',
      rarity: entity?.rarity,
      itemType: entity?.itemType,
      iconKey: entity?.iconKey,
      isEmpty: !slug,
      hasViolation: violationMessages.length > 0,
      violationMessages,
      centerX,
      centerY: 0,
      size,
    };
  };

  const perkDiagonal = (PERK_DIAGONAL * display.perkIconScale) / 100;
  const characterSlot = isKiller
    ? resolveSlot('character', slot.killerSlug, PORTRAIT_CENTER_X, PORTRAIT_SIZE)
    : undefined;
  const perkSlots = (isKiller ? KILLER_PERK_CENTERS_X : SURVIVOR_PERK_CENTERS_X).map((x, i) =>
    resolveSlot('perk', slot.perks[i], x, perkDiagonal / Math.SQRT2, i),
  );
  const itemSlot = isKiller ? undefined : resolveSlot('item', slot.item, ITEM_CENTER_X, ITEM_SIZE);
  const addonSlots = (isKiller ? KILLER_ADDON_CENTERS_X : SURVIVOR_ADDON_CENTERS_X).map((x, i) =>
    resolveSlot('addon', slot.addons[i], x, ADDON_SIZE, i),
  );
  const offeringSlot = resolveSlot(
    'offering',
    slot.offering,
    isKiller ? KILLER_OFFERING_CENTER_X : SURVIVOR_OFFERING_CENTER_X,
    OFFERING_SIZE,
  );

  const addLabel = (
    target: SlotVisualLayout,
    text: string,
    options: { top: number; fontSize: number; maxWidth: number; maxLines: number },
  ) => {
    measurer.font = makeFont(600, options.fontSize);
    const lines = wrapText(measurer, text, options.maxWidth, options.maxLines);
    if (lines.length === 0) return;
    target.label = {
      lines,
      x: target.centerX,
      y: options.top,
      fontSize: options.fontSize,
      lineHeight: getLineHeight(options.fontSize),
    };
  };

  const equipmentSlots = [...(itemSlot ? [itemSlot] : []), ...addonSlots, offeringSlot];
  const named = [
    ...(display.showPerkNames ? perkSlots : []),
    ...(display.showEquipmentNames ? equipmentSlots : []),
  ];
  for (const target of named) {
    addLabel(target, target.displayName, {
      // Names line up, whatever the size of the icons above them.
      top: Math.max(perkDiagonal, OFFERING_SIZE) / 2 + LABEL_GAP,
      fontSize: display.nameFontSize,
      maxWidth: (target.kind === 'perk' ? PERK_COLUMN_WIDTH : EQUIPMENT_COLUMN_WIDTH) - 8,
      maxLines: LABEL_MAX_LINES,
    });
  }
  const playerLabel = display.showNicknames ? (slot.playerLabel?.trim() ?? '') : '';
  let nickname: SlotLabelLayout | undefined;
  if (playerLabel) {
    measurer.font = makeFont(600, display.nicknameFontSize);
    nickname = {
      lines: wrapText(measurer, playerLabel, ROW_WIDTH - NICKNAME_INSET_X * 2, 1),
      x: MARGIN_X + NICKNAME_INSET_X,
      y: 0,
      fontSize: display.nicknameFontSize,
      lineHeight: getLineHeight(display.nicknameFontSize),
    };
  }

  return {
    id: isKiller ? 'killer' : `survivor-${player.survivorIndex}`,
    ...player,
    bounds: { x: MARGIN_X, y: 0, width: ROW_WIDTH, height: 0 },
    characterSlot,
    nickname,
    perkSlots,
    dividerX: isKiller ? KILLER_DIVIDER_X : SURVIVOR_DIVIDER_X,
    itemSlot,
    addonSlots,
    offeringSlot,
  };
}

function getEquipmentSlots(row: LoadoutRowLayout): SlotVisualLayout[] {
  return [...(row.itemSlot ? [row.itemSlot] : []), ...row.addonSlots, row.offeringSlot];
}

/** Distance from the icon centers to the top and bottom of everything in these slots. */
function measureSlots(slots: readonly SlotVisualLayout[]): { above: number; below: number } {
  let above = 0;
  let below = 0;
  for (const { shape, size, label } of slots) {
    const half = (shape === 'diamond' ? size * Math.SQRT2 : size) / 2;
    above = Math.max(above, half);
    below = Math.max(below, half, label ? label.y + label.lines.length * label.lineHeight : 0);
  }
  return { above, below };
}

function moveSlots(slots: readonly SlotVisualLayout[], centerY: number): void {
  for (const slot of slots) {
    slot.centerY += centerY;
    if (slot.label) slot.label.y += centerY;
  }
}

/** Stacks the rows at one common height and returns where the last one ends. */
function placeRows(
  rows: readonly LoadoutRowLayout[],
  { showPerkNames, showEquipmentNames }: BuildSheetDisplayOptions,
): number {
  const getPortraitSlots = (row: LoadoutRowLayout) => (row.characterSlot ? [row.characterSlot] : []);
  const getPerkSlots = (row: LoadoutRowLayout) => row.perkSlots;
  // Each group is centered on its own, so that icons without names are in the middle of the row.
  // Perks and equipment line up with each other unless only one of them has names.
  const groups = (
    showPerkNames === showEquipmentNames
      ? [getPortraitSlots, (row: LoadoutRowLayout) => [...row.perkSlots, ...getEquipmentSlots(row)]]
      : [getPortraitSlots, getPerkSlots, getEquipmentSlots]
  ).map((getSlots) => ({ getSlots, ...measureSlots(rows.flatMap(getSlots)) }));
  // Reserved in every row, so that the icons of a group sit at the same height within their rows.
  const nicknameSpace = Math.max(
    0,
    ...rows.map(({ nickname }) => (nickname ? nickname.lineHeight + NICKNAME_GAP : 0)),
  );
  const iconsHeight = Math.max(...groups.map(({ above, below }) => above + below));
  const height = Math.ceil(nicknameSpace + iconsHeight + ROW_PADDING * 2);

  let y = FIRST_ROW_Y;
  rows.forEach((row, i) => {
    if (i > 0) y += rows[i - 1]!.role === row.role ? ROW_GAP : TEAM_GAP;
    row.bounds.y = y;
    row.bounds.height = height;
    for (const { getSlots, above, below } of groups) {
      const top = y + nicknameSpace + (height - nicknameSpace - above - below) / 2;
      moveSlots(getSlots(row), top + above);
    }
    if (row.nickname) row.nickname.y = y + ROW_PADDING;
    y += height;
  });
  return y;
}

const EMPTY_SURVIVOR: SurvivorBuildSlot = {
  perks: [null, null, null, null],
  item: null,
  addons: [null, null],
  offering: null,
};

function buildRows(build: BuildSheetMetadataPayload['build'], context: RowContext): LoadoutRowLayout[] {
  const killerRow = (slot: KillerBuildSlot) => buildRow(slot, { role: 'killer' }, context);
  const survivorRow = (slot: SurvivorBuildSlot, survivorIndex: number) =>
    buildRow(slot, { role: 'survivor', survivorIndex }, context);
  // Always four rows; seats missing from the build are drawn empty.
  const squadRows = (survivors: readonly SurvivorBuildSlot[]) =>
    Array.from({ length: 4 }, (_, i) => survivorRow(survivors[i] ?? EMPTY_SURVIVOR, i));

  switch (build.mode) {
    case 'solo_killer':
      return [killerRow(build.killer)];
    case 'solo_survivor':
      return [survivorRow(build.survivor, 0)];
    case 'survivor_squad':
      return squadRows(build.survivors);
    case 'full_squad':
      return [killerRow(build.killer), ...squadRows(build.survivors)];
  }
}

/**
 * Computes deterministic logical and physical layout geometry for a Dead by Daylight
 * build sheet for every build mode. The height follows from the rows and their content.
 */
export function computeBuildSheetLayout(
  payload: BuildSheetMetadataPayload,
  options: BuildSheetLayoutOptions = {},
): BuildSheetLayout {
  const locale = options.locale ?? payload.locale ?? 'en';
  const pixelRatio = options.pixelRatio ?? DEFAULT_PIXEL_RATIO;
  const strings = getSheetStrings(locale);
  const display = normalizeSheetDisplay(options.display);

  const rows = buildRows(payload.build, {
    catalog: options.catalog ?? getCatalog(),
    locale,
    violationMap: indexViolationsBySlot(options.validation?.violations),
    display,
    measurer: options.measurer ?? createTextEstimator(),
  });
  const rowsEnd = placeRows(rows, display);

  const rawSummary =
    payload.compliance.summaryMessages && payload.compliance.summaryMessages.length > 0
      ? payload.compliance.summaryMessages
      : (options.validation?.violations.map((v) => v.message) ?? []);
  const violationMessages =
    payload.compliance.violationCount > 0 ? rawSummary.slice(0, 4) : [];
  const footerY = rowsEnd + 14;
  const violationsBox: Rect | undefined =
    violationMessages.length > 0
      ? {
          x: MARGIN_X,
          y: footerY,
          width: ROW_WIDTH,
          // Two messages per line
          height: 32 + Math.ceil(violationMessages.length / 2) * 18,
        }
      : undefined;
  const footerBounds: Rect = {
    x: MARGIN_X,
    y: footerY,
    width: ROW_WIDTH,
    height: (violationsBox ? violationsBox.height + 12 : 0) + 16,
  };

  const width = SHEET_WIDTH;
  const height = footerBounds.y + footerBounds.height + 24;

  return {
    mode: payload.build.mode,
    locale,
    width,
    height,
    pixelRatio,
    physicalWidth: Math.round(width * pixelRatio),
    physicalHeight: Math.round(height * pixelRatio),
    accentColor: getAccentColor(payload.compliance.status),
    header: {
      bounds: { x: MARGIN_X, y: HEADER_Y, width: ROW_WIDTH, height: HEADER_HEIGHT },
      serviceName: SERVICE_NAME,
      title: payload.title?.trim() ?? '',
      balancingLabel: formatBalancingLabel(payload.balancing),
    },
    rows,
    footer: {
      bounds: footerBounds,
      violationsBox,
      violationsTitle: strings.violationsTitle,
      violationMessages,
      timestampText: formatTimestamp(payload.createdAt),
      importHint: display.showImportHint ? strings.importHint : '',
    },
  };
}
