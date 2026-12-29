import {
  type GameCatalog,
  type ItemType,
  type Rarity,
  getCatalog,
  killerPortraitPath,
  lookupLocale,
  resolveEntityName,
} from '@rbd/catalog';
import type {
  BuildMode,
  BuildSlotRef,
  BuildValidationResult,
  BuildViolation,
  BuildViolationCode,
  KillerBuildSlot,
  SurvivorBuildSlot,
} from '@rbd/core';
import type {
  BuildSheetBalancingContext,
  BuildSheetComplianceStatus,
  BuildSheetMetadataPayload,
} from './png-codec.js';
import { BRAND_WORDMARK } from './brand.js';
import { type TextMeasurer, createTextEstimator, makeFont, wrapText } from './text.js';

export const SHEET_WIDTH = 1440;
export const DEFAULT_PIXEL_RATIO = 2;
/** Shown on every sheet, in every language. */
export const SERVICE_NAME = 'Ready by Daylight';
/** Where the site is, as printed on every sheet. */
export const SERVICE_HOST = 'ready-by-daylight.shena47.workers.dev';

const MARGIN_X = 36;
const ROW_WIDTH = SHEET_WIDTH - MARGIN_X * 2;
const HEADER_Y = 24;
const HEADER_HEIGHT = 64;
/** The logo in the header: the mark, then the wordmark at this size per em. */
const BRAND_MARK_SIZE = 64;
const BRAND_GAP = 16;
const BRAND_WORDMARK_EM = 34;
/** The line at the bottom with the site's address, as high as the small mark before it. */
const FOOTER_LINE_HEIGHT = 22;
const FIRST_ROW_Y = 104;
const ROW_PADDING = 14;
const ROW_GAP = 10;

const PORTRAIT_CENTER_X = 114;
const PORTRAIT_SIZE = 100;
/** Nicknames get their own line above the icons, where even long and large ones fit. */
const NICKNAME_INSET_X = 20;
const NICKNAME_GAP = 4;

/** The widest that a name below a perk or below other equipment gets, if its neighbors leave that much. */
const PERK_COLUMN_WIDTH = 168;
const EQUIPMENT_COLUMN_WIDTH = 126;
/** Kept free between the names of two neighbors. */
const LABEL_SPACING = 8;
/** Tip to tip, at 100 %. */
const PERK_DIAGONAL = 164;
const ITEM_SIZE = 105;
/** Of an item: smaller than it, because the item leads and its add-ons follow. */
const ADDON_SIZE = 96;
/** Of a power: its two add-ons are peers and all there is to it, so they are larger than an item. */
const POWER_ADDON_SIZE = 134;
const OFFERING_SIZE = 118;

/** Between two perks. */
const PERK_GAP = 22;
/** At each side of a line between the perks, the item or power with its add-ons, and the offering. */
const GROUP_GAP = 31;
/** From an item to its first add-on: always more than between the add-ons, which stay close. */
const ITEM_ADDON_GAP = 29;
const ADDON_GAP = 12;
/** Between the add-ons of a power: about as far apart as perks. */
const POWER_ADDON_GAP = 20;

/** Where the first perk starts, at its left tip: in a row of its own, and after the Killer's shield. */
const ROW_START_X = 80;
const SHIELD_ROW_START_X = 186;
/** Left free at the end of a row. */
const ROW_END_INSET = 22;

/**
 * Relative to the perks. Their diamond fills less of its box than the other icons do, so these
 * make all of them look alike in size. Build Watch and Build Gallery use them too.
 */
export const SLOT_SIZE_RATIOS = {
  item: ITEM_SIZE / PERK_DIAGONAL,
  addon: ADDON_SIZE / PERK_DIAGONAL,
  powerAddon: POWER_ADDON_SIZE / PERK_DIAGONAL,
  offering: OFFERING_SIZE / PERK_DIAGONAL,
} as const;

/**
 * The room between the icons of a row, relative to the perks as well. Build Watch and Build Gallery
 * spread their rows up to this.
 */
export const SLOT_GAP_RATIOS = {
  perk: PERK_GAP / PERK_DIAGONAL,
  group: GROUP_GAP / PERK_DIAGONAL,
  itemAddon: ITEM_ADDON_GAP / PERK_DIAGONAL,
  addon: ADDON_GAP / PERK_DIAGONAL,
  powerAddon: POWER_ADDON_GAP / PERK_DIAGONAL,
} as const;

interface RowPlaces {
  perkCenters: number[];
  dividerX: number;
  itemCenter?: number;
  addonSize: number;
  addonCenters: number[];
  offeringDividerX: number;
  offeringCenter: number;
  endX: number;
}

/**
 * Where the icons of a row stand, from the left tip of the first perk. With `maxEndX`, all gaps
 * shrink alike until the row ends there: the Killer's shield takes room that the row was drawn for.
 */
function placeRowSlots(role: 'killer' | 'survivor', startX: number, maxEndX = Infinity): RowPlaces {
  const isKiller = role === 'killer';
  const addonSize = isKiller ? POWER_ADDON_SIZE : ADDON_SIZE;
  const icons = 4 * PERK_DIAGONAL + (isKiller ? 0 : ITEM_SIZE) + 2 * addonSize + OFFERING_SIZE;
  const gaps = 3 * PERK_GAP + 4 * GROUP_GAP + (isKiller ? POWER_ADDON_GAP : ITEM_ADDON_GAP + ADDON_GAP);
  const fit = Math.min(1, (maxEndX - startX - icons) / gaps);
  let x = startX;
  /** The center of the next icon, after this much room. */
  const next = (gap: number, size: number): number => {
    x += gap * fit + size;
    return x - size / 2;
  };
  const line = (): number => {
    x += GROUP_GAP * fit;
    return x;
  };
  const perkCenters = [0, 1, 2, 3].map((i) => next(i === 0 ? 0 : PERK_GAP, PERK_DIAGONAL));
  const dividerX = line();
  const itemCenter = isKiller ? undefined : next(GROUP_GAP, ITEM_SIZE);
  const addonCenters = [
    next(isKiller ? GROUP_GAP : ITEM_ADDON_GAP, addonSize),
    next(isKiller ? POWER_ADDON_GAP : ADDON_GAP, addonSize),
  ];
  const offeringDividerX = line();
  const offeringCenter = next(GROUP_GAP, OFFERING_SIZE);
  return { perkCenters, dividerX, itemCenter, addonSize, addonCenters, offeringDividerX, offeringCenter, endX: x };
}

/** A Killer's row without the shield is as wide as its icons need, and so narrower than the others. */
const KILLER_ROW_WIDTH = placeRowSlots('killer', ROW_START_X).endX + ROW_END_INSET - MARGIN_X;

const LABEL_GAP = 6;
const LABEL_MAX_LINES = 3;

/**
 * Width of the column for the Killer's portrait, left of the rows. The sheet gets that much wider,
 * so that the rows keep their size.
 */
const LORE_COLUMN_WIDTH = { solo: 260, squad: 340 } as const;
/** A single row is centered in a band this high, where the upper body of the Killer fits. */
const LORE_SOLO_BAND_HEIGHT = 300;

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
  // The largest still leaves the perks of the narrowest row apart.
  perkIconScale: { min: 55, max: 105, step: 5 },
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
  hasViolation?: boolean;
  violationMessages?: string[];
  characterSlot?: SlotVisualLayout;
  /** The player's nickname, if any, at the top left of the row. */
  nickname?: SlotLabelLayout;
  perkSlots: SlotVisualLayout[];
  /** The line between the perks and the item or power. */
  dividerX: number;
  /** The line before the offering. */
  offeringDividerX: number;
  itemSlot?: SlotVisualLayout;
  addonSlots: SlotVisualLayout[];
  offeringSlot: SlotVisualLayout;
}

export interface BuildSheetHeaderLayout {
  bounds: Rect;
  serviceName: string;
  /** The logo, centered in the header: the mark in a square at the left, the wordmark after it. */
  brand: { bounds: Rect; markSize: number; wordmark: Rect };
  /** The build's title. Empty if it has none. */
  title: string;
  /** Tells a single build of a larger team from a whole team of one. Empty on other sheets. */
  checkLabel: string;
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
  /** The last line, with everything below the violations, at the bottom of `bounds`. */
  lineHeight: number;
  /** Of the small mark before the site's address. */
  markSize: number;
  /** The site's address, always shown. */
  serviceHost: string;
  /** Empty if hidden. */
  importHint: string;
}

/** The Killer's full-body portrait in a column left of the rows, with their name below it. */
export interface SheetLoreLayout {
  killerSlug: string;
  /** Of the portrait, for `icons`. */
  iconKey: string;
  /** `player` on the Killer's own build, `opponent` when the Survivors face them. */
  relation: 'player' | 'opponent';
  /** Above the name, such as PLAYING AS. */
  tag: string;
  killerName: string;
  /** The Killer may not be played or faced. */
  hasViolation: boolean;
  violationMessages: string[];
  /** Nothing of the portrait is drawn outside. */
  clip: Rect;
  /** Drawn at this width, keeping its aspect ratio, from this top left corner. */
  image: { x: number; y: number; width: number };
  /** The portrait fades out from here to the right edge of `clip`. */
  fadeStartX: number;
  /** The portrait fades out from here to the bottom of `clip`. */
  fadeStartY: number;
  nameplate: {
    x: number;
    /** Of the name's last line. */
    bottom: number;
    maxWidth: number;
    tagFontSize: number;
    /** Long names are drawn smaller, down to `minNameFontSize`, then shortened. */
    nameFontSize: number;
    minNameFontSize: number;
  };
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
  /** Only with `showLore`, on the sheets of a single build and of a Survivor squad facing a Killer. */
  lore?: SheetLoreLayout;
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
  /**
   * Makes room for the Killer's portrait (see `getSheetLoreIconKey`). Set it only once the portrait
   * has loaded: without it the sheet keeps its plain layout.
   */
  showLore?: boolean;
}

export interface SheetStrings {
  violationsTitle: string;
  importHint: string;
  /** On the sheet of one Survivor whose teammates are not part of it. */
  personalCheck: string;
  /** On the sheet of a team that has one Survivor. */
  teamOfOne: string;
  lorePlayer: string;
  loreOpponent: string;
  /** Articles that monograms leave out at the start of a name. */
  articles: readonly string[];
  /** Kinds of perks that monograms leave out at the start of a name, as in "Hex: Ruin". */
  perkPrefixes: readonly string[];
}

const EN_STRINGS: SheetStrings = {
  violationsTitle: 'RULE VIOLATIONS',
  importHint: 'Drop this PNG onto the site to import & edit',
  personalCheck: 'Individual build · teammates not shown',
  teamOfOne: 'Whole team of 1',
  lorePlayer: 'PLAYING AS',
  loreOpponent: 'VS',
  articles: ['the'],
  perkPrefixes: ['hex', 'boon', 'scourge hook', 'teamwork', 'invocation'],
};

const JA_STRINGS: SheetStrings = {
  violationsTitle: 'ルール違反',
  importHint: 'このPNGをサイトにドロップして編集',
  personalCheck: '個人ビルド・味方は未表示',
  teamOfOne: '1人チーム全体',
  lorePlayer: '使用キラー',
  loreOpponent: '対戦キラー',
  articles: [],
  perkPrefixes: ['呪術', '恵み', '悶絶のフック'],
};

const SHEET_STRINGS: Record<string, SheetStrings> = { en: EN_STRINGS, ja: JA_STRINGS };

export function getSheetStrings(locale: string): SheetStrings {
  return lookupLocale(SHEET_STRINGS, locale) ?? EN_STRINGS;
}

/** Matches any of the words at the start of a name, with what separates them from the rest. */
function leadingWords(words: readonly string[], separators: string): RegExp {
  const patterns = words.map((word) =>
    word
      .split(' ')
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('[\\s_]+'),
  );
  return new RegExp(`^(?:${patterns.join('|')})[${separators}]+`, 'i');
}

// Of every language, since a slot can be labelled in another language than the sheet.
const ALL_STRINGS = Object.values(SHEET_STRINGS);
const LEADING_ARTICLE = leadingWords(ALL_STRINGS.flatMap(({ articles }) => articles), '\\s_');
const LEADING_PERK_PREFIX = leadingWords(ALL_STRINGS.flatMap(({ perkPrefixes }) => perkPrefixes), '\\s:：_');

export function buildSlotMonogram(slug: string | null, label?: string): string {
  if (!slug && (!label || label.trim().length === 0)) return '—';
  const source = (label && label.trim().length > 0 ? label.trim() : slug ?? '')
    .replace(LEADING_ARTICLE, '')
    .replace(LEADING_PERK_PREFIX, '');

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

const REQUIREMENT_SHORTAGE_CODES: ReadonlySet<BuildViolationCode> = new Set([
  'killer_required_missing',
  'killer_required_any_missing',
  'survivor_required_missing',
  'survivor_required_any_missing',
]);

/**
 * A "requirement shortage": the build is missing an entity the ruleset requires. When no open
 * perk or add-on slot is free to point at, the validator targets the player's `character` slot.
 * Such a violation is not the fault of whatever occupies that slot — a Killer is not "wrong" for
 * being themselves — so it is surfaced at the card/row level instead of as a red border on the
 * Killer's portrait.
 */
export function isRequirementShortage(violation: Pick<BuildViolation, 'code'>): boolean {
  return REQUIREMENT_SHORTAGE_CODES.has(violation.code);
}

interface SlotViolationEntry {
  /** Every message at this slot, de-duplicated, in order. */
  messages: string[];
  /** Messages whose red highlight belongs on the slot itself (bans, over-capacity). */
  blocking: string[];
  /** Requirement-shortage messages, shown at the card/row level, never on the `character` slot. */
  shortage: string[];
}

function indexViolationsBySlot(
  violations: readonly BuildViolation[] | undefined,
): Map<string, SlotViolationEntry> {
  const map = new Map<string, SlotViolationEntry>();
  if (!violations) return map;

  const push = (ref: BuildSlotRef, message: string, shortage: boolean) => {
    const key = slotRefKey(ref);
    let entry = map.get(key);
    if (!entry) {
      entry = { messages: [], blocking: [], shortage: [] };
      map.set(key, entry);
    }
    if (!entry.messages.includes(message)) entry.messages.push(message);
    const bucket = shortage ? entry.shortage : entry.blocking;
    if (!bucket.includes(message)) bucket.push(message);
  };

  for (const violation of violations) {
    const shortage = isRequirementShortage(violation);
    push(violation.slotRef, violation.message, shortage);
    if (violation.relatedSlotRefs) {
      for (const related of violation.relatedSlotRefs) {
        push(related, violation.message, shortage);
      }
    }
  }
  return map;
}

/**
 * The messages that mark a slot as violating. The `character` slot stands for the whole player, so
 * a requirement shortage there is shown at the row level, not as a red border on the portrait; a
 * free perk or add-on slot still highlights, since it points at where the missing entity would go.
 */
function slotViolationMessages(entry: SlotViolationEntry | undefined, kind: SlotKind): string[] {
  if (!entry) return [];
  return kind === 'character' ? entry.blocking : entry.messages;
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

/** The same loadout can pass one check and fail the other, so the sheet says which one it had. */
function getCheckLabel(build: BuildSheetMetadataPayload['build'], strings: SheetStrings): string {
  if (build.mode === 'solo_survivor') return strings.personalCheck;
  return build.mode === 'survivor_squad' && build.survivors.length === 1 ? strings.teamOfOne : '';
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
      return '#f43f5e';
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
  violationMap: Map<string, SlotViolationEntry>;
  display: BuildSheetDisplayOptions;
  measurer: TextMeasurer;
  /** Width of the portrait column left of the rows, 0 without one. */
  loreWidth: number;
}

/** The slots of a row, whose vertical positions are still relative to the center of the icons. */
function buildRow(
  slot: KillerBuildSlot | SurvivorBuildSlot,
  player: { role: 'killer' | 'survivor'; survivorIndex?: number },
  { catalog, locale, violationMap, display, measurer, loreWidth }: RowContext,
): LoadoutRowLayout {
  const isKiller = 'killerSlug' in slot;
  // The portrait column shows the Killer, so their row leaves out the shield and moves left.
  const showShield = isKiller && loreWidth === 0;
  const shiftX = loreWidth;
  const rowX = MARGIN_X + loreWidth;
  const rowWidth = isKiller && !showShield ? KILLER_ROW_WIDTH : ROW_WIDTH;
  const places = showShield
    ? placeRowSlots('killer', SHIELD_ROW_START_X, MARGIN_X + ROW_WIDTH - ROW_END_INSET)
    : placeRowSlots(player.role, ROW_START_X);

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
    const violationMessages = slotViolationMessages(violationMap.get(slotRefKey(slotRef)), kind);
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
      centerX: centerX + shiftX,
      centerY: 0,
      size,
    };
  };

  const perkDiagonal = (PERK_DIAGONAL * display.perkIconScale) / 100;
  const characterSlot = showShield
    ? resolveSlot('character', slot.killerSlug, PORTRAIT_CENTER_X, PORTRAIT_SIZE)
    : undefined;
  const perkSlots = places.perkCenters.map((x, i) =>
    resolveSlot('perk', slot.perks[i], x, perkDiagonal / Math.SQRT2, i),
  );
  const itemSlot =
    places.itemCenter === undefined || isKiller ? undefined : resolveSlot('item', slot.item, places.itemCenter, ITEM_SIZE);
  const addonSlots = places.addonCenters.map((x, i) => resolveSlot('addon', slot.addons[i], x, places.addonSize, i));
  const offeringSlot = resolveSlot('offering', slot.offering, places.offeringCenter, OFFERING_SIZE);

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
  const centers = [...perkSlots, ...equipmentSlots].map(({ centerX }) => centerX);
  /** Names of neighbors never meet: none is wider than the way to the nearest icon. */
  const nearest = (target: SlotVisualLayout): number =>
    Math.min(...centers.filter((x) => x !== target.centerX).map((x) => Math.abs(x - target.centerX)));
  const named = [
    ...(display.showPerkNames ? perkSlots : []),
    ...(display.showEquipmentNames ? equipmentSlots : []),
  ];
  for (const target of named) {
    addLabel(target, target.displayName, {
      // Right below its own icon: the tip of a perk's diamond, otherwise the bottom edge.
      top: (target.shape === 'diamond' ? perkDiagonal : target.size) / 2 + LABEL_GAP,
      fontSize: display.nameFontSize,
      maxWidth: Math.min(target.kind === 'perk' ? PERK_COLUMN_WIDTH : EQUIPMENT_COLUMN_WIDTH, nearest(target)) - LABEL_SPACING,
      maxLines: LABEL_MAX_LINES,
    });
  }
  const playerLabel = display.showNicknames ? (slot.playerLabel?.trim() ?? '') : '';
  let nickname: SlotLabelLayout | undefined;
  if (playerLabel) {
    measurer.font = makeFont(600, display.nicknameFontSize);
    nickname = {
      lines: wrapText(measurer, playerLabel, rowWidth - NICKNAME_INSET_X * 2, 1),
      x: rowX + NICKNAME_INSET_X,
      y: 0,
      fontSize: display.nicknameFontSize,
      lineHeight: getLineHeight(display.nicknameFontSize),
    };
  }

  // The `character` slot stands for the whole player. A Survivor has no portrait drawn, so every
  // character violation marks the row. A Killer keeps bans on the portrait, so only a requirement
  // shortage — which has no portrait of its own to blame — marks the Killer's row.
  const characterEntry = violationMap.get(
    slotRefKey(
      isKiller
        ? { role: 'killer', slotType: 'character' }
        : { role: 'survivor', survivorIndex: player.survivorIndex, slotType: 'character' },
    ),
  );
  const rowViolations = characterEntry
    ? isKiller
      ? characterEntry.shortage
      : characterEntry.messages
    : [];

  return {
    id: isKiller ? 'killer' : `survivor-${player.survivorIndex}`,
    ...player,
    bounds: { x: rowX, y: 0, width: rowWidth, height: 0 },
    ...(rowViolations.length > 0 && { hasViolation: true, violationMessages: rowViolations }),
    characterSlot,
    nickname,
    perkSlots,
    dividerX: places.dividerX + shiftX,
    offeringDividerX: places.offeringDividerX + shiftX,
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

function getRowSlots(row: LoadoutRowLayout): SlotVisualLayout[] {
  return [...(row.characterSlot ? [row.characterSlot] : []), ...row.perkSlots, ...getEquipmentSlots(row)];
}

function shiftRow(row: LoadoutRowLayout, dy: number): void {
  row.bounds.y += dy;
  moveSlots(getRowSlots(row), dy);
  if (row.nickname) row.nickname.y += dy;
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
    if (i > 0) y += ROW_GAP;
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
  const survivorRow = (slot: SurvivorBuildSlot, survivorIndex: number) =>
    buildRow(slot, { role: 'survivor', survivorIndex }, context);

  switch (build.mode) {
    case 'solo_killer':
      return [buildRow(build.killer, { role: 'killer' }, context)];
    case 'solo_survivor':
      return [survivorRow(build.survivor, 0)];
    case 'survivor_squad':
      // Draws the configured 1..4 rows; an empty list still draws one blank row.
      return Array.from({ length: Math.max(1, Math.min(4, build.survivors.length)) }, (_, i) =>
        survivorRow(build.survivors[i] ?? EMPTY_SURVIVOR, i),
      );
  }
}

/** The Killer drawn beside the rows: the one played, or the one the Survivors face. */
function getLoreKiller(
  build: BuildSheetMetadataPayload['build'],
): { slug: string; relation: SheetLoreLayout['relation']; kind: 'solo' | 'squad' } | null {
  switch (build.mode) {
    case 'solo_killer':
      return { slug: build.killer.killerSlug, relation: 'player', kind: 'solo' };
    case 'solo_survivor':
      return build.againstKillerSlug
        ? { slug: build.againstKillerSlug, relation: 'opponent', kind: 'solo' }
        : null;
    case 'survivor_squad':
      return build.againstKillerSlug
        ? { slug: build.againstKillerSlug, relation: 'opponent', kind: 'squad' }
        : null;
  }
}

/**
 * The portrait to load for a sheet, as an `iconKey`. Null when the sheet has no place for one, or
 * the Killer is unknown.
 */
export function getSheetLoreIconKey(
  build: BuildSheetMetadataPayload['build'],
  catalog: GameCatalog = getCatalog(),
): string | null {
  const killer = getLoreKiller(build);
  return killer && Object.hasOwn(catalog.killers, killer.slug) ? killerPortraitPath(killer.slug) : null;
}

function buildLore(
  killer: NonNullable<ReturnType<typeof getLoreKiller>>,
  band: { top: number; bottom: number },
  { catalog, locale, violationMap, loreWidth }: RowContext,
): SheetLoreLayout {
  const strings = getSheetStrings(locale);
  const isSolo = killer.kind === 'solo';
  const columnRight = MARGIN_X + loreWidth;
  const clipTop = HEADER_Y + HEADER_HEIGHT + 4;
  // A requirement shortage is surfaced on the Killer's row, not as a red portrait: the Killer is
  // not at fault for a perk the team forgot. Only bans and the like mark the portrait.
  const violationMessages = violationMap.get(slotRefKey({ role: 'killer', slotType: 'character' }))?.blocking ?? [];
  return {
    killerSlug: killer.slug,
    iconKey: killerPortraitPath(killer.slug),
    relation: killer.relation,
    tag: killer.relation === 'player' ? strings.lorePlayer : strings.loreOpponent,
    killerName: resolveEntityName(catalog.killers[killer.slug]!, locale),
    hasViolation: violationMessages.length > 0,
    violationMessages,
    clip: { x: 0, y: clipTop, width: columnRight, height: band.bottom - clipTop },
    // A single row leaves room for the upper body, a squad for the whole Killer.
    image: isSolo
      ? { x: 0, y: HEADER_Y + HEADER_HEIGHT - 4, width: 330 }
      : { x: 4, y: band.top - 12, width: columnRight - 4 },
    fadeStartX: Math.round(columnRight * (isSolo ? 0.55 : 0.62)),
    fadeStartY: band.bottom - (isSolo ? 120 : 110),
    nameplate: {
      x: MARGIN_X + 4,
      bottom: band.bottom - 10,
      maxWidth: loreWidth - 8,
      tagFontSize: 14,
      nameFontSize: isSolo ? 30 : 34,
      minNameFontSize: 20,
    },
  };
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

  const catalog = options.catalog ?? getCatalog();
  const loreKiller =
    options.showLore && getSheetLoreIconKey(payload.build, catalog) ? getLoreKiller(payload.build) : null;
  const loreWidth = loreKiller ? LORE_COLUMN_WIDTH[loreKiller.kind] : 0;
  const context: RowContext = {
    catalog,
    locale,
    violationMap: indexViolationsBySlot(options.validation?.violations),
    display,
    measurer: options.measurer ?? createTextEstimator(),
    loreWidth,
  };
  const rows = buildRows(payload.build, context);
  let rowsEnd = placeRows(rows, display);

  let lore: SheetLoreLayout | undefined;
  if (loreKiller) {
    const effectiveLore = rows.length === 1 ? { ...loreKiller, kind: 'solo' as const } : loreKiller;
    if (effectiveLore.kind === 'solo') {
      // The row sits in the middle of a band where the Killer's upper body fits.
      const extra = FIRST_ROW_Y + LORE_SOLO_BAND_HEIGHT - rowsEnd;
      if (extra > 0) {
        for (const row of rows) shiftRow(row, Math.round(extra / 2));
        rowsEnd += extra;
      }
    }
    lore = buildLore(effectiveLore, { top: FIRST_ROW_Y, bottom: rowsEnd }, context);
  }
  // The row of a Killer without the shield is narrower than those of Survivors, and the sheet with it.
  const contentRight = Math.max(...rows.map(({ bounds }) => bounds.x + bounds.width));
  const width = loreWidth ? contentRight + MARGIN_X : SHEET_WIDTH;
  const contentWidth = width - MARGIN_X * 2;

  const rawSummary =
    payload.compliance.summaryMessages && payload.compliance.summaryMessages.length > 0
      ? payload.compliance.summaryMessages
      : (options.validation?.violations.map((v) => v.message) ?? []);
  // All of them: team rules come last, and a cut-off list would hide them. Players who break the same
  // rule share a line.
  const violationMessages = payload.compliance.violationCount > 0 ? [...new Set(rawSummary)] : [];
  const footerY = rowsEnd + 18;
  const violationsBox: Rect | undefined =
    violationMessages.length > 0
      ? {
          x: MARGIN_X,
          y: footerY,
          width: contentWidth,
          // Two messages per line
          height: 32 + Math.ceil(violationMessages.length / 2) * 18,
        }
      : undefined;
  const footerBounds: Rect = {
    x: MARGIN_X,
    y: footerY,
    width: contentWidth,
    height: (violationsBox ? violationsBox.height + 12 : 0) + FOOTER_LINE_HEIGHT,
  };

  const wordmarkScale = BRAND_WORDMARK_EM / 100;
  const wordmarkWidth = BRAND_WORDMARK.box.width * wordmarkScale;
  const wordmarkHeight = BRAND_WORDMARK.box.height * wordmarkScale;
  const brandWidth = BRAND_MARK_SIZE + BRAND_GAP + wordmarkWidth;
  const brandX = MARGIN_X + (contentWidth - brandWidth) / 2;
  const headerCenterY = HEADER_Y + HEADER_HEIGHT / 2;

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
      bounds: { x: MARGIN_X, y: HEADER_Y, width: contentWidth, height: HEADER_HEIGHT },
      serviceName: SERVICE_NAME,
      brand: {
        bounds: { x: brandX, y: headerCenterY - BRAND_MARK_SIZE / 2, width: brandWidth, height: BRAND_MARK_SIZE },
        markSize: BRAND_MARK_SIZE,
        wordmark: {
          x: brandX + BRAND_MARK_SIZE + BRAND_GAP,
          y: headerCenterY - wordmarkHeight / 2,
          width: wordmarkWidth,
          height: wordmarkHeight,
        },
      },
      title: payload.title?.trim() ?? '',
      checkLabel: getCheckLabel(payload.build, strings),
      balancingLabel: formatBalancingLabel(payload.balancing),
    },
    ...(lore && { lore }),
    rows,
    footer: {
      bounds: footerBounds,
      violationsBox,
      violationsTitle: strings.violationsTitle,
      violationMessages,
      timestampText: formatTimestamp(payload.createdAt),
      lineHeight: FOOTER_LINE_HEIGHT,
      markSize: FOOTER_LINE_HEIGHT,
      serviceHost: SERVICE_HOST,
      importHint: display.showImportHint ? strings.importHint : '',
    },
  };
}
