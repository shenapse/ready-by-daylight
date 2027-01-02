import { runtimeEnvironment, validateBuild } from '@rbd/core';
import { zlibSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  type BuildSheetMetadataPayload,
  type Canvas2DContextLike,
  type CanvasImageSourceLike,
  type CanvasLike,
  PngCodecError,
  SHEET_METADATA_KEYWORD,
  SHEET_DISPLAY_RANGES,
  SERVICE_HOST,
  SHEET_WIDTH,
  SLOT_GAP_RATIOS,
  SLOT_SIZE_RATIOS,
  type SlotVisualLayout,
  buildSlotMonogram,
  computeBuildSheetLayout,
  crc32,
  createPngChunk,
  embedBuildMetadataInPng,
  extractBuildMetadataFromPng,
  getSheetLoreIconKey,
  getSheetStrings,
  normalizeSheetDisplay,
  parsePngChunks,
  readBuildSheetFromBlob,
  renderBuildSheetPng,
  renderBuildSheetToContext,
  serializePngChunks,
  suggestBuildSheetFilename,
} from '../src/index.js';

// ---------------------------------------------------------------------------
// Fixtures & Helpers
// ---------------------------------------------------------------------------

/** Synthesizes a valid minimal 1x1 RGBA binary PNG with valid IHDR, IDAT, and IEND chunks. */
function createMinimalValidPng(): Uint8Array {
  // IHDR: 1x1, bit depth 8, color type 6 (RGBA), compression 0, filter 0, interlace 0
  const ihdrData = new Uint8Array([
    0x00, 0x00, 0x00, 0x01, // width = 1
    0x00, 0x00, 0x00, 0x01, // height = 1
    0x08, // bit depth = 8
    0x06, // color type = RGBA
    0x00, // compression = deflate
    0x00, // filter = adaptive
    0x00, // interlace = none
  ]);

  // 1 scanline: filter byte 0 + 1 RGBA pixel (#0f172aff)
  const rawScanline = new Uint8Array([0x00, 0x0f, 0x17, 0x2a, 0xff]);
  const idatData = zlibSync(rawScanline);

  return serializePngChunks([
    createPngChunk('IHDR', ihdrData),
    createPngChunk('IDAT', idatData),
    createPngChunk('IEND', new Uint8Array(0)),
  ]);
}

function createTextBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

interface RecordedTextDraw {
  text: string;
  x: number;
  y: number;
  fillStyle: unknown;
  font: string;
}

class MockCanvas2DContext implements Canvas2DContextLike {
  fillStyle: string | object = '#000000';
  strokeStyle: string | object = '#000000';
  lineWidth = 1;
  globalAlpha = 1;
  font = '12px sans-serif';
  textAlign = 'left';
  textBaseline = 'alphabetic';

  readonly texts: RecordedTextDraw[] = [];
  readonly scales: Array<[number, number]> = [];
  readonly rotations: number[] = [];
  readonly drawnImages: Array<{ image: unknown; dx: number; dy: number; dw: number; dh: number }> = [];
  private readonly stack: Array<{
    fillStyle: string | object;
    strokeStyle: string | object;
    lineWidth: number;
    globalAlpha: number;
    font: string;
    textAlign: string;
    textBaseline: string;
  }> = [];

  save(): void {
    this.stack.push({
      fillStyle: this.fillStyle,
      strokeStyle: this.strokeStyle,
      lineWidth: this.lineWidth,
      globalAlpha: this.globalAlpha,
      font: this.font,
      textAlign: this.textAlign,
      textBaseline: this.textBaseline,
    });
  }

  restore(): void {
    const prev = this.stack.pop();
    if (prev) {
      this.fillStyle = prev.fillStyle;
      this.strokeStyle = prev.strokeStyle;
      this.lineWidth = prev.lineWidth;
      this.globalAlpha = prev.globalAlpha;
      this.font = prev.font;
      this.textAlign = prev.textAlign;
      this.textBaseline = prev.textBaseline;
    }
  }

  scale(x: number, y: number): void {
    this.scales.push([x, y]);
  }

  translate(_x: number, _y: number): void {}

  rotate(angle: number): void {
    this.rotations.push(angle);
  }

  beginPath(): void {}
  closePath(): void {}
  moveTo(_x: number, _y: number): void {}
  lineTo(_x: number, _y: number): void {}
  arc(_x: number, _y: number, _r: number, _s: number, _e: number): void {}
  quadraticCurveTo(_cpx: number, _cpy: number, _x: number, _y: number): void {}
  clip(): void {}
  fill(): void {}
  stroke(): void {}
  fillRect(_x: number, _y: number, _w: number, _h: number): void {}
  strokeRect(_x: number, _y: number, _w: number, _h: number): void {}
  setLineDash(_segments: number[]): void {}

  createLinearGradient(_x0: number, _y0: number, _x1: number, _y1: number) {
    return { addColorStop(_offset: number, _color: string) {} };
  }

  fillText(text: string, x: number, y: number): void {
    this.texts.push({
      text,
      x,
      y,
      fillStyle: this.fillStyle,
      font: this.font,
    });
  }

  measureText(text: string): { readonly width: number } {
    const match = /(\d+(?:\.\d+)?)px/.exec(this.font);
    const px = match ? Number(match[1]) : 12;
    let width = 0;
    for (const ch of text) {
      width += /[^\x00-\x7f]/.test(ch) ? px * 0.95 : px * 0.56;
    }
    return { width };
  }

  drawImage(image: unknown, dx: number, dy: number, dw: number, dh: number): void {
    this.drawnImages.push({ image, dx, dy, dw, dh });
  }

  allTextJoined(): string {
    return this.texts.map((t) => t.text).join(' ');
  }
}

// Compile-time structural compatibility check with real DOM contexts
const _assertBrowserCanvasCompat = (
  ctx2d: CanvasRenderingContext2D,
  offscreen2d: OffscreenCanvasRenderingContext2D,
): Canvas2DContextLike[] => [ctx2d, offscreen2d];
void _assertBrowserCanvasCompat;

const SOLO_KILLER_PAYLOAD: BuildSheetMetadataPayload = {
  schemaVersion: 1,
  createdAt: '2026-12-19T14:30:00.000Z',
  locale: 'en',
  title: 'Trapper Finals Set 1',
  build: {
    mode: 'solo_killer',
    killer: {
      killerSlug: 'the_trapper',
      perks: ['hex_ruin', 'barbecue_and_chili', 'agitation', 'brutal_strength'],
      addons: ['iridescent_stone', 'trapper_bag'],
      offering: 'ebony_memento_mori',
      playerLabel: 'Kuro',
    },
  },
  balancing: {
    orgSlug: 'dbd-league',
    orgName: 'DbD Competitive League',
    rulesetSlug: 'season-12',
    rulesetName: 'Season 12 Main',
    versionTag: 'v1.4.2',
    contentHash: '9f86d081884c7d65',
  },
  compliance: {
    status: 'compliant',
    violationCount: 0,
  },
};

const SOLO_SURVIVOR_PAYLOAD: BuildSheetMetadataPayload = {
  schemaVersion: 1,
  createdAt: '2026-12-19T15:00:00.000Z',
  locale: 'en',
  build: {
    mode: 'solo_survivor',
    againstKillerSlug: 'the_wraith',
    survivor: {
      perks: ['dead_hard', 'unbreakable', 'decisive_strike', 'prove_thyself'],
      item: 'ranger_med_kit',
      addons: ['styptic_agent', 'gauze_roll'],
      offering: 'sacrificial_ward',
      playerLabel: 'Runner #1',
    },
  },
  balancing: null,
  compliance: {
    status: 'unrestricted',
    violationCount: 0,
  },
};

const SURVIVOR_SQUAD_JA_PAYLOAD: BuildSheetMetadataPayload = {
  schemaVersion: 1,
  createdAt: '2026-12-19T16:45:00.000Z',
  locale: 'ja',
  title: '決勝戦マッチA — トラッパー対策',
  build: {
    mode: 'survivor_squad',
    againstKillerSlug: 'the_trapper',
    survivors: [
      {
        perks: ['dead_hard', 'unbreakable', 'deliverance', 'resilience'],
        item: 'ranger_med_kit',
        addons: ['gauze_roll', 'bandages'],
        offering: 'escape_cake',
        playerLabel: 'プレイヤーA',
      },
      {
        perks: ['sprint_burst', 'adrenaline', 'off_the_record', 'bond'],
        item: 'commodious_toolbox',
        addons: ['wire_spool', 'socket_swivels'],
        offering: 'bloody_party_streamers',
        playerLabel: 'プレイヤーB',
      },
      {
        perks: ['lithe', 'windows_of_opportunity', 'botany_knowledge', 'kindred'],
        item: 'sport_flashlight',
        addons: ['battery', 'tir_optic'],
        offering: 'sacrificial_ward',
        playerLabel: 'プレイヤーC',
      },
      {
        perks: ['balanced_landing', 'decisive_strike', 'iron_will', 'hope'],
        item: 'emergency_med_kit',
        addons: ['surgical_suture', 'self_adherent_wrap'],
        offering: null,
        playerLabel: 'プレイヤーD',
      },
    ],
  },
  balancing: {
    orgSlug: 'jp-league',
    orgName: '日本大会リーグ',
    rulesetSlug: 'winter-cup',
    rulesetName: 'ウィンターカップ',
    versionTag: 'v2.0.0',
  },
  compliance: {
    status: 'violations',
    violationCount: 2,
    summaryMessages: [
      'Dead Hard is banned in this ruleset.',
      'Med-Kit team cap exceeded (2 / 1).',
    ],
  },
};

if (SURVIVOR_SQUAD_JA_PAYLOAD.build.mode !== 'survivor_squad') throw new Error('Expected survivor_squad fixture');
const SQUAD_SURVIVORS = SURVIVOR_SQUAD_JA_PAYLOAD.build.survivors;

const SURVIVOR_SQUAD_PAYLOAD: BuildSheetMetadataPayload = {
  ...SOLO_SURVIVOR_PAYLOAD,
  build: { mode: 'survivor_squad', againstKillerSlug: 'the_wraith', survivors: SQUAD_SURVIVORS },
};

// ---------------------------------------------------------------------------
// 1. PNG iTXt Metadata Chunk Codec Tests
// ---------------------------------------------------------------------------

describe('PNG iTXt metadata codec', () => {
  it('computes standard IEEE 802.3 CRC32 check vector', () => {
    expect(crc32(createTextBytes('123456789'))).toBe(0xcbf43926);
  });

  it('round-trips solo_killer, solo_survivor, and Japanese survivor_squad payloads losslessly', () => {
    const basePng = createMinimalValidPng();

    for (const payload of [SOLO_KILLER_PAYLOAD, SOLO_SURVIVOR_PAYLOAD, SURVIVOR_SQUAD_JA_PAYLOAD]) {
      const embedded = embedBuildMetadataInPng(basePng, payload);

      // Every chunk in output PNG must pass strict CRC32 verification
      const chunks = parsePngChunks(embedded, { verifyCrc: true });
      expect(chunks[0]?.type).toBe('IHDR');
      expect(chunks[chunks.length - 1]?.type).toBe('IEND');

      // iTXt chunk must be inserted immediately before IEND
      const itxtChunk = chunks[chunks.length - 2];
      expect(itxtChunk?.type).toBe('iTXt');

      // Verify compressed iTXt header flags (compressionFlag = 1, compressionMethod = 0)
      const nullIdx = itxtChunk!.data.indexOf(0);
      expect(new TextDecoder().decode(itxtChunk!.data.subarray(0, nullIdx))).toBe(
        SHEET_METADATA_KEYWORD,
      );
      expect(itxtChunk!.data[nullIdx + 1]).toBe(1);
      expect(itxtChunk!.data[nullIdx + 2]).toBe(0);

      // Extract & deep-compare
      const extracted = extractBuildMetadataFromPng(embedded);
      expect(extracted).toEqual(payload);
    }
  });

  it('round-trips survivor_squad payloads and rejects malformed ones', () => {
    const embed = (build: unknown) =>
      embedBuildMetadataInPng(createMinimalValidPng(), {
        ...SURVIVOR_SQUAD_PAYLOAD,
        build,
      } as BuildSheetMetadataPayload);
    const survivors = SQUAD_SURVIVORS;
    for (const build of [
      SURVIVOR_SQUAD_PAYLOAD.build,
      { mode: 'survivor_squad', againstKillerSlug: null, survivors },
      { mode: 'survivor_squad', survivors: [] },
    ]) {
      expect(extractBuildMetadataFromPng(embed(build))?.build).toEqual(build);
    }
    for (const build of [
      { mode: 'survivor_squad' },
      { mode: 'survivor_squad', againstKillerSlug: 1, survivors },
      { mode: 'survivor_squad', survivors: [{ perks: 'dead_hard', addons: [] }] },
      // Both sides in one build
      { mode: 'full_squad', killer: { killerSlug: 'the_trapper', perks: [], addons: [] }, survivors },
    ]) {
      expect(() => extractBuildMetadataFromPng(embed(build))).toThrow(PngCodecError);
    }
  });

  it('replaces existing rbd:build iTXt/tEXt chunks without duplication while preserving unrelated chunks', () => {
    const baseChunks = parsePngChunks(createMinimalValidPng(), { verifyCrc: true });
    const authorText = createPngChunk('tEXt', createTextBytes('Author\0ReadyByDaylight'));
    const legacyBuildText = createPngChunk('tEXt', createTextBytes('rbd:build.v0\0legacy'));
    const withExtra = serializePngChunks([
      baseChunks[0]!,
      authorText,
      legacyBuildText,
      baseChunks[1]!,
      baseChunks[2]!,
    ]);

    const firstEmbed = embedBuildMetadataInPng(withExtra, SOLO_KILLER_PAYLOAD);
    const secondEmbed = embedBuildMetadataInPng(firstEmbed, SOLO_SURVIVOR_PAYLOAD);

    const chunks = parsePngChunks(secondEmbed, { verifyCrc: true });
    const rbdChunks = chunks.filter((c) => {
      if (c.type !== 'iTXt' && c.type !== 'tEXt') return false;
      const kwEnd = c.data.indexOf(0);
      const kw = kwEnd > 0 ? new TextDecoder().decode(c.data.subarray(0, kwEnd)) : '';
      return kw.startsWith('rbd:build');
    });

    expect(rbdChunks).toHaveLength(1);
    expect(rbdChunks[0]?.type).toBe('iTXt');

    // Unrelated Author tEXt chunk should still be preserved
    const authorChunk = chunks.find(
      (c) => c.type === 'tEXt' && new TextDecoder().decode(c.data).startsWith('Author\0'),
    );
    expect(authorChunk).toBeDefined();

    expect(extractBuildMetadataFromPng(secondEmbed)).toEqual(SOLO_SURVIVOR_PAYLOAD);
  });

  it('extracts uncompressed iTXt chunks (compressionFlag === 0)', () => {
    const baseChunks = parsePngChunks(createMinimalValidPng(), { verifyCrc: true });
    const kwBytes = createTextBytes(SHEET_METADATA_KEYWORD);
    const jsonBytes = createTextBytes(JSON.stringify(SOLO_KILLER_PAYLOAD));
    const uncompressedData = new Uint8Array(kwBytes.length + 1 + 2 + 2 + jsonBytes.length);
    let pos = 0;
    uncompressedData.set(kwBytes, pos);
    pos += kwBytes.length;
    uncompressedData[pos++] = 0x00; // keyword terminator
    uncompressedData[pos++] = 0x00; // compressionFlag = 0 (uncompressed)
    uncompressedData[pos++] = 0x00; // compressionMethod = 0
    uncompressedData[pos++] = 0x00; // languageTag terminator
    uncompressedData[pos++] = 0x00; // translatedKeyword terminator
    uncompressedData.set(jsonBytes, pos);

    const pngWithUncompressed = serializePngChunks([
      baseChunks[0]!,
      baseChunks[1]!,
      createPngChunk('iTXt', uncompressedData),
      baseChunks[2]!,
    ]);

    expect(extractBuildMetadataFromPng(pngWithUncompressed)).toEqual(SOLO_KILLER_PAYLOAD);
  });

  it('round-trips optional temporary eventId in balancing context', () => {
    const payload: BuildSheetMetadataPayload = {
      ...SOLO_KILLER_PAYLOAD,
      balancing: {
        eventId: 'evt_abc123XYZ789',
        rulesetSlug: 'evt_abc123XYZ789',
        rulesetName: 'Weekend Custom Cup',
        versionTag: 'rev-2',
      },
    };
    const embedded = embedBuildMetadataInPng(createMinimalValidPng(), payload);
    expect(extractBuildMetadataFromPng(embedded)).toEqual(payload);
  });

  it('returns null without throwing on plain PNGs without metadata or non-PNG bytes', () => {
    expect(extractBuildMetadataFromPng(createMinimalValidPng())).toBeNull();
    expect(extractBuildMetadataFromPng(createTextBytes('not a png file at all'))).toBeNull();
    expect(extractBuildMetadataFromPng(new Uint8Array(0))).toBeNull();
    // Truncated PNG header only
    expect(
      extractBuildMetadataFromPng(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00])),
    ).toBeNull();
  });

  it('throws PngCodecError when embedding into invalid PNG or extracting corrupt rbd:build.v1 chunk', () => {
    expect(() => embedBuildMetadataInPng(createTextBytes('bad'), SOLO_KILLER_PAYLOAD)).toThrow(
      PngCodecError,
    );

    // PNG missing IEND
    const validChunks = parsePngChunks(createMinimalValidPng());
    const missingIend = serializePngChunks(validChunks.slice(0, 2));
    expect(() => embedBuildMetadataInPng(missingIend, SOLO_KILLER_PAYLOAD)).toThrow(PngCodecError);

    // Corrupt CRC inside embedded rbd:build.v1 chunk
    const embedded = embedBuildMetadataInPng(createMinimalValidPng(), SOLO_KILLER_PAYLOAD);
    const badCrc = embedded.slice();
    // Corrupt last byte of iTXt CRC (located 12 bytes before end, since IEND is 12 bytes)
    const crcByteIndex = badCrc.length - 13;
    badCrc[crcByteIndex] = (badCrc[crcByteIndex]! ^ 0xff) & 0xff;
    expect(() => extractBuildMetadataFromPng(badCrc)).toThrow(PngCodecError);

    // Corrupt JSON payload with valid chunk CRC
    const kwBytes = createTextBytes(SHEET_METADATA_KEYWORD);
    const badJsonBytes = zlibSync(createTextBytes('{"schemaVersion": 999}'));
    const badSchemaItxt = new Uint8Array(kwBytes.length + 5 + badJsonBytes.length);
    badSchemaItxt.set(kwBytes, 0);
    badSchemaItxt[kwBytes.length] = 0;
    badSchemaItxt[kwBytes.length + 1] = 1;
    badSchemaItxt[kwBytes.length + 2] = 0;
    badSchemaItxt[kwBytes.length + 3] = 0;
    badSchemaItxt[kwBytes.length + 4] = 0;
    badSchemaItxt.set(badJsonBytes, kwBytes.length + 5);

    const pngWithBadSchema = serializePngChunks([
      validChunks[0]!,
      validChunks[1]!,
      createPngChunk('iTXt', badSchemaItxt),
      validChunks[2]!,
    ]);
    expect(() => extractBuildMetadataFromPng(pngWithBadSchema)).toThrow(PngCodecError);
  });
});

// ---------------------------------------------------------------------------
// 2. Layout Computation & Canvas 2D Infographic Renderer Tests
// ---------------------------------------------------------------------------

describe('Build sheet layout and Canvas 2D renderer', () => {
  const drawnTexts = (
    payload: BuildSheetMetadataPayload,
    options?: Parameters<typeof renderBuildSheetToContext>[2],
  ): string[] => {
    const ctx = new MockCanvas2DContext();
    renderBuildSheetToContext(ctx, payload, options);
    return ctx.texts.map(({ text }) => text);
  };

  it('draws only the title, balancing, nickname, monograms and footer by default', () => {
    const ctx = new MockCanvas2DContext();
    const layout = renderBuildSheetToContext(ctx, SOLO_KILLER_PAYLOAD);
    expect([layout.physicalWidth, layout.physicalHeight]).toEqual([layout.width * 2, layout.height * 2]);
    expect(ctx.scales).toContainEqual([2, 2]);
    // Rotated 45° diamond perks drawn
    expect(ctx.rotations.some((r) => Math.abs(r - Math.PI / 4) < 1e-6)).toBe(true);

    const row = layout.rows[0]!;
    const slots = [row.characterSlot!, ...row.perkSlots, ...row.addonSlots, row.offeringSlot];
    expect(ctx.texts.map(({ text }) => text).sort()).toEqual(
      [
        'Trapper Finals Set 1',
        'DbD Competitive League / Season 12 Main @ v1.4.2',
        'Kuro',
        ...slots.map((slot) => slot.monogram),
        '2026-12-19 14:30 UTC',
        'Drop this PNG onto the site to import & edit',
        SERVICE_HOST,
        'Ready by Daylight',
      ].sort(),
    );
  });

  it('has the sizes and gaps that it gives to Build Watch and Build Gallery', () => {
    for (const payload of [SOLO_KILLER_PAYLOAD, SOLO_SURVIVOR_PAYLOAD]) {
      // The Killer's shield takes room from the row, so the gaps are whole only with the portrait beside it.
      const [row] = computeBuildSheetLayout(payload, { showLore: true }).rows;
      const { perkSlots, dividerX, offeringDividerX, itemSlot, addonSlots, offeringSlot } = row!;
      // A perk's size is the side of its diamond, which is drawn from tip to tip.
      const perk = perkSlots[0]!.size * Math.SQRT2;
      const sizes = SLOT_SIZE_RATIOS;
      const gaps = SLOT_GAP_RATIOS;
      const left = ({ centerX, size }: { centerX: number; size: number }) => centerX - size / 2;
      const right = ({ centerX, size }: { centerX: number; size: number }) => centerX + size / 2;
      expect(perkSlots[1]!.centerX - perkSlots[0]!.centerX).toBeCloseTo(perk * (1 + gaps.perk));
      expect(dividerX - perkSlots[3]!.centerX).toBeCloseTo(perk * (0.5 + gaps.group));
      expect(left(itemSlot ?? addonSlots[0]!) - dividerX).toBeCloseTo(perk * gaps.group);
      if (itemSlot) {
        expect(itemSlot.size).toBeCloseTo(perk * sizes.item);
        expect(left(addonSlots[0]!) - right(itemSlot)).toBeCloseTo(perk * gaps.itemAddon);
      }
      expect(addonSlots[0]!.size).toBeCloseTo(perk * (itemSlot ? sizes.addon : sizes.powerAddon));
      expect(left(addonSlots[1]!) - right(addonSlots[0]!)).toBeCloseTo(perk * (itemSlot ? gaps.addon : gaps.powerAddon));
      expect(offeringDividerX - right(addonSlots[1]!)).toBeCloseTo(perk * gaps.group);
      expect(left(offeringSlot) - offeringDividerX).toBeCloseTo(perk * gaps.group);
      expect(offeringSlot.size).toBeCloseTo(perk * sizes.offering);
      expect(right(offeringSlot)).toBeLessThan(row!.bounds.x + row!.bounds.width);
    }
  });

  it('tells by size and by distance what belongs together', () => {
    const { item, addon, powerAddon } = SLOT_SIZE_RATIOS;
    const gaps = SLOT_GAP_RATIOS;
    // An item leads its add-ons. The add-ons of a power are peers, larger than an item and smaller than a perk.
    expect(addon).toBeLessThan(item);
    expect(item).toBeLessThan(powerAddon);
    expect(powerAddon).toBeLessThan(1);
    expect(gaps.addon).toBeLessThan(gaps.itemAddon);
    expect(gaps.powerAddon).toBeLessThanOrEqual(gaps.perk);
    expect(gaps.powerAddon).toBeGreaterThan(gaps.perk * 0.8);
  });

  it('keeps the icons of a Killer with a shield in the row, and apart at the largest perks', () => {
    const [row] = computeBuildSheetLayout(SOLO_KILLER_PAYLOAD, {
      display: { perkIconScale: SHEET_DISPLAY_RANGES.perkIconScale.max },
    }).rows;
    const { characterSlot, perkSlots, offeringSlot, bounds } = row!;
    const diagonal = perkSlots[0]!.size * Math.SQRT2;
    expect(perkSlots[0]!.centerX - diagonal / 2).toBeGreaterThan(characterSlot!.centerX + characterSlot!.size / 2);
    expect(perkSlots[1]!.centerX - perkSlots[0]!.centerX).toBeGreaterThan(diagonal);
    expect(offeringSlot.centerX + offeringSlot.size / 2).toBeLessThan(bounds.x + bounds.width);
  });

  it('shows a portrait for the Killer only, and the nickname of every player', () => {
    for (const [payload, portraits, nicknames] of [
      [SOLO_KILLER_PAYLOAD, ['the_trapper'], ['Kuro']],
      [SURVIVOR_SQUAD_JA_PAYLOAD, [undefined, undefined, undefined, undefined], ['プレイヤーA', 'プレイヤーB', 'プレイヤーC', 'プレイヤーD']],
    ] as const) {
      const ctx = new MockCanvas2DContext();
      const layout = renderBuildSheetToContext(ctx, payload);
      expect(layout.rows.map((row) => row.characterSlot?.slug)).toEqual(portraits);
      expect(ctx.texts.map(({ text }) => text)).toEqual(expect.arrayContaining([...nicknames]));
    }
  });

  it.each(['en', 'ja'])('draws no placeholder texts for empty slots or a missing balancing (%s)', (locale) => {
    const texts = drawnTexts({
      ...SURVIVOR_SQUAD_PAYLOAD,
      locale,
      build: { mode: 'survivor_squad', againstKillerSlug: 'the_wraith', survivors: [] },
    }, { display: { showPerkNames: true, showEquipmentNames: true } });
    // The last three are the footer.
    expect(texts.slice(0, -3)).toEqual(['Ready by Daylight']);
  });

  it('keeps the balancing name at the top right when there are violations', () => {
    const validation = validateBuild({
      mode: 'survivor_squad',
      survivors: [...SQUAD_SURVIVORS.slice(0, 3), { perks: ['hope', 'hope'], addons: [] }],
    });
    const payload: BuildSheetMetadataPayload = {
      ...SURVIVOR_SQUAD_PAYLOAD,
      balancing: SOLO_KILLER_PAYLOAD.balancing,
      compliance: { status: 'violations', violationCount: 1, summaryMessages: ['Hope is equipped twice.'] },
    };
    const ctx = new MockCanvas2DContext();
    const layout = renderBuildSheetToContext(ctx, payload, { validation });

    const { bounds } = layout.header;
    const balancing = ctx.texts.find(({ x, y }) => x === bounds.x + bounds.width && y < bounds.y + bounds.height)!;
    expect(balancing.text).toBe('DbD Competitive League / Season 12 Main @ v1.4.2');
    expect(layout.rows.map((row) => row.perkSlots.filter((slot) => slot.hasViolation).length)).toEqual([0, 0, 0, 2]);
    // One on each perk, and one before the balancing name.
    expect(ctx.texts.filter(({ text }) => text === '!')).toHaveLength(3);
    expect(ctx.allTextJoined()).toContain('Hope is equipped twice.');
    expect(layout.footer.violationsBox).toBeDefined();
    expect(computeBuildSheetLayout(SURVIVOR_SQUAD_PAYLOAD).footer.violationsBox).toBeUndefined();
  });

  it('lists every violation once, however many there are', () => {
    const messages = ['One.', 'Two.', 'Three.', 'Two.', 'Four.', 'Too many Med-Kits.'];
    const ctx = new MockCanvas2DContext();
    const layout = renderBuildSheetToContext(ctx, {
      ...SURVIVOR_SQUAD_PAYLOAD,
      compliance: { status: 'violations', violationCount: messages.length, summaryMessages: messages },
    });
    const { violationMessages, violationsBox } = layout.footer;
    expect(violationMessages).toEqual(['One.', 'Two.', 'Three.', 'Four.', 'Too many Med-Kits.']);
    const last = ctx.texts.find(({ text }) => text.includes('Too many Med-Kits.'))!;
    expect(last.y).toBeLessThan(violationsBox!.y + violationsBox!.height);
  });

  it('draws the logo as outlines where the canvas has curves, and writes the site address', () => {
    const fills: unknown[] = [];
    const ctx = new (class extends MockCanvas2DContext {
      bezierCurveTo(): void {}
      override fill(): void {
        fills.push(this.fillStyle);
      }
    })();
    const layout = renderBuildSheetToContext(ctx, SOLO_SURVIVOR_PAYLOAD);
    const texts = ctx.texts.map(({ text }) => text);
    expect(texts).not.toContain('Ready by Daylight');
    expect(texts).toContain(SERVICE_HOST);
    // "by" is held back in gray.
    expect(fills).toContain('#94a3b8');

    const { bounds, brand } = layout.header;
    expect(brand.bounds.x + brand.bounds.width / 2).toBe(bounds.x + bounds.width / 2);
    expect(brand.wordmark.x + brand.wordmark.width).toBeCloseTo(brand.bounds.x + brand.bounds.width);
    expect(layout.footer.serviceHost).toBe(SERVICE_HOST);
  });

  it('gives the header a 64px mark beside the name, centered as one', () => {
    const { header, rows, lore } = computeBuildSheetLayout(SOLO_KILLER_PAYLOAD, { showLore: true });
    const { bounds, brand } = header;
    expect(bounds).toMatchObject({ y: 24, height: 64 });
    expect(brand.markSize).toBe(64);
    expect(brand.bounds).toMatchObject({ y: 24, height: 64 });
    expect(brand.wordmark.x - brand.bounds.x).toBeCloseTo(64 + 16);
    expect(brand.wordmark.width).toBeCloseTo(291.55);
    expect(brand.wordmark.y + brand.wordmark.height / 2).toBeCloseTo(56);
    expect(brand.bounds.x + brand.bounds.width / 2).toBeCloseTo(bounds.x + bounds.width / 2);
    // The portrait starts just below the header.
    expect(lore!.clip.y).toBe(bounds.y + bounds.height + 4);
    expect(rows[0]!.bounds.y).toBeGreaterThanOrEqual(104);
    expect(computeBuildSheetLayout(SOLO_KILLER_PAYLOAD).rows[0]!.bounds.y).toBe(104);
  });

  describe('brand images', () => {
    const logo = { width: 512, height: 512, name: 'logo' } as unknown as CanvasImageSourceLike;
    const favicon = { width: 512, height: 512, name: 'favicon' } as unknown as CanvasImageSourceLike;
    /** Has curves, so that the name is drawn as outlines, as in browsers. */
    class CurvesContext extends MockCanvas2DContext {
      readonly translations: Array<[number, number]> = [];
      bezierCurveTo(): void {}
      override translate(x: number, y: number): void {
        this.translations.push([x, y]);
      }
    }

    it('draws the logo in the header, and the favicon right before the site address', () => {
      const ctx = new CurvesContext();
      const { header, footer } = renderBuildSheetToContext(ctx, SOLO_SURVIVOR_PAYLOAD, {
        brandImages: { logo, favicon },
      });
      expect(ctx.drawnImages).toHaveLength(2);
      const [mark, small] = ctx.drawnImages;
      expect(mark).toMatchObject({ image: logo, dy: 24, dw: 64, dh: 64 });
      expect(mark!.dx).toBeCloseTo(header.brand.bounds.x);
      expect(ctx.translations.some(([x]) => Math.abs(x - header.brand.wordmark.x) < 1e-6)).toBe(true);

      expect(small).toMatchObject({ image: favicon, dw: 22, dh: 22 });
      const host = ctx.texts.find(({ text }) => text === SERVICE_HOST)!;
      ctx.font = host.font;
      expect(small!.dx + 22 + 8).toBeCloseTo(host.x - ctx.measureText(SERVICE_HOST).width);
      expect(small!.dy + 11).toBeCloseTo(host.y);
      expect(small!.dy).toBeCloseTo(footer.bounds.y);
      // The import hint, right-aligned, ends before the mark.
      const hint = ctx.texts.find(({ text }) => text === footer.importHint)!;
      expect(hint.x).toBeCloseTo(small!.dx - 16);
    });

    it('centers the name alone, and leaves no gap in the footer, without them', () => {
      const ctx = new CurvesContext();
      const { header, footer } = renderBuildSheetToContext(ctx, SOLO_SURVIVOR_PAYLOAD);
      expect(ctx.drawnImages).toEqual([]);
      const nameX = header.bounds.x + (header.bounds.width - header.brand.wordmark.width) / 2;
      expect(ctx.translations.some(([x]) => Math.abs(x - nameX) < 1e-6)).toBe(true);
      const host = ctx.texts.find(({ text }) => text === SERVICE_HOST)!;
      const hint = ctx.texts.find(({ text }) => text === footer.importHint)!;
      ctx.font = host.font;
      expect(hint.x).toBeCloseTo(host.x - ctx.measureText(SERVICE_HOST).width - 16);
    });
  });

  it('shortens a long title and ruleset name so that they do not overlap the centered logo', () => {
    const ctx = new MockCanvas2DContext();
    const logo = { width: 512, height: 512 } as unknown as CanvasImageSourceLike;
    renderBuildSheetToContext(ctx, {
      ...SOLO_KILLER_PAYLOAD,
      title: 'Long title '.repeat(20),
      balancing: { rulesetSlug: 'long', rulesetName: 'Very Long Ruleset Name '.repeat(20) },
    }, { brandImages: { logo } });
    const widthOf = (entry: (typeof ctx.texts)[number]) => {
      ctx.font = entry.font;
      return ctx.measureText(entry.text).width;
    };
    const title = ctx.texts.find(({ text }) => text.startsWith('Long title'))!;
    const balancing = ctx.texts.find(({ text }) => text.startsWith('Very Long'))!;
    const service = ctx.texts.find(({ text }) => text === 'Ready by Daylight')!;
    // The mark sits left of the name, and both are centered together.
    const brandRight = service.x + widthOf(service);
    const brandLeft = SHEET_WIDTH - brandRight;
    expect(service.x - brandLeft).toBeCloseTo(64 + 16);
    expect(ctx.drawnImages[0]!.dx).toBeCloseTo(brandLeft);
    expect(title.x + widthOf(title)).toBeLessThan(brandLeft);
    expect(brandRight).toBeLessThan(balancing.x - widthOf(balancing));
  });

  it("draws the brand's marks in the header and the footer of every sheet", () => {
    const image = { width: 512, height: 512 } as unknown as CanvasImageSourceLike;
    for (const payload of [SOLO_KILLER_PAYLOAD, SOLO_SURVIVOR_PAYLOAD, SURVIVOR_SQUAD_PAYLOAD, SURVIVOR_SQUAD_JA_PAYLOAD]) {
      const ctx = new MockCanvas2DContext();
      renderBuildSheetToContext(ctx, payload, { brandImages: { logo: image, favicon: image } });
      expect(ctx.drawnImages.map(({ dw, dh }) => [dw, dh])).toEqual([[64, 64], [22, 22]]);
    }
  });

  it('shows the address of the site on every sheet, and shortens the import hint before it', () => {
    for (const payload of [SOLO_KILLER_PAYLOAD, SOLO_SURVIVOR_PAYLOAD, SURVIVOR_SQUAD_PAYLOAD, SURVIVOR_SQUAD_JA_PAYLOAD]) {
      const ctx = new MockCanvas2DContext();
      const layout = renderBuildSheetToContext(ctx, payload);
      const widthOf = (entry: (typeof ctx.texts)[number]) => {
        ctx.font = entry.font;
        return ctx.measureText(entry.text).width;
      };
      const host = ctx.texts.find(({ text }) => text === SERVICE_HOST)!;
      const hint = ctx.texts.find(({ text }) => /Drop this PNG|このPNG/.test(text))!;
      const { bounds } = layout.footer;
      expect(host.x).toBe(bounds.x + bounds.width);
      expect(hint.x).toBeLessThan(host.x - widthOf(host));
      expect(drawnTexts(payload, { display: { showImportHint: false } })).toContain(SERVICE_HOST);
    }
  });

  it('tells a single build of a larger team from a whole team of one', () => {
    if (SOLO_SURVIVOR_PAYLOAD.build.mode !== 'solo_survivor') throw new Error('Expected solo_survivor fixture');
    const { survivor } = SOLO_SURVIVOR_PAYLOAD.build;
    // Without an opponent there is no portrait either.
    const personal: BuildSheetMetadataPayload = { ...SOLO_SURVIVOR_PAYLOAD, build: { mode: 'solo_survivor', survivor } };
    const team: BuildSheetMetadataPayload = { ...SOLO_SURVIVOR_PAYLOAD, build: { mode: 'survivor_squad', survivors: [survivor] } };
    for (const locale of ['en', 'ja']) {
      const { personalCheck, teamOfOne } = getSheetStrings(locale);
      expect(drawnTexts({ ...personal, locale })).toContain(personalCheck);
      expect(drawnTexts({ ...team, locale })).toContain(teamOfOne);
      expect(drawnTexts({ ...team, locale })).not.toContain(personalCheck);
    }
    for (const payload of [SOLO_KILLER_PAYLOAD, SURVIVOR_SQUAD_PAYLOAD, SURVIVOR_SQUAD_JA_PAYLOAD]) {
      expect(computeBuildSheetLayout(payload).header.checkLabel).toBe('');
    }
  });

  it('shows perk names and equipment names independently', () => {
    const perkOnly = drawnTexts(SOLO_SURVIVOR_PAYLOAD, { display: { showPerkNames: true } }).join(' ');
    expect(perkOnly).toContain('Dead Hard');
    expect(perkOnly).not.toContain('Med-Kit');
    const equipmentOnly = drawnTexts(SOLO_SURVIVOR_PAYLOAD, { display: { showEquipmentNames: true } }).join(' ');
    expect(equipmentOnly).toContain('Styptic');
    expect(equipmentOnly).not.toContain('Dead Hard');
    expect(`${perkOnly} ${equipmentOnly}`).not.toMatch(/Dwight|Wraith/);

    const japanese = drawnTexts(SURVIVOR_SQUAD_JA_PAYLOAD, { display: { showPerkNames: true } });
    expect(japanese).toContain('デッド・ハード');
  });

  it.each([
    [false, false],
    [true, false],
    [false, true],
  ])('centers icons without names in their row (perk names: %s, equipment names: %s)', (showPerkNames, showEquipmentNames) => {
    for (const payload of [SOLO_KILLER_PAYLOAD, SURVIVOR_SQUAD_JA_PAYLOAD]) {
      const { rows } = computeBuildSheetLayout(payload, {
        display: { showPerkNames, showEquipmentNames, showNicknames: false },
      });
      for (const { bounds, ...row } of rows) {
        const unnamed = [
          ...(row.characterSlot ? [row.characterSlot] : []),
          ...(showPerkNames ? [] : row.perkSlots),
          ...(showEquipmentNames ? [] : [...(row.itemSlot ? [row.itemSlot] : []), ...row.addonSlots, row.offeringSlot]),
        ];
        for (const slot of unnamed) {
          expect(slot.centerY).toBeCloseTo(bounds.y + bounds.height / 2);
        }
      }
    }
  });

  it('applies the font size to the names', () => {
    const ctx = new MockCanvas2DContext();
    renderBuildSheetToContext(ctx, SOLO_SURVIVOR_PAYLOAD, {
      display: { showPerkNames: true, nameFontSize: 20 },
    });
    expect(ctx.texts.find(({ text }) => text === 'Dead Hard')?.font).toContain(' 20px ');
  });

  it('hides the nicknames and the import hint independently, but never the service name', () => {
    for (const payload of [SOLO_KILLER_PAYLOAD, SURVIVOR_SQUAD_JA_PAYLOAD]) {
      const all = drawnTexts(payload);
      const nicknames = all.filter((text) => /^(Kuro|プレイヤー.)$/.test(text));
      const hints = all.filter((text) => /Drop this PNG|このPNG/.test(text));
      expect(nicknames).toHaveLength(payload === SOLO_KILLER_PAYLOAD ? 1 : 4);
      expect(hints).toHaveLength(1);
      expect(all).toContain('Ready by Daylight');
      const without = (hidden: string[]) => all.filter((text) => !hidden.includes(text)).sort();
      expect(drawnTexts(payload, { display: { showNicknames: false } }).sort()).toEqual(without(nicknames));
      expect(drawnTexts(payload, { display: { showImportHint: false } }).sort()).toEqual(without(hints));
    }
  });

  it('applies the nickname size to the Killer and the Survivors', () => {
    for (const [payload, nickname] of [
      [SOLO_KILLER_PAYLOAD, 'Kuro'],
      [SURVIVOR_SQUAD_JA_PAYLOAD, 'プレイヤーA'],
    ] as const) {
      const ctx = new MockCanvas2DContext();
      renderBuildSheetToContext(ctx, payload, { display: { nicknameFontSize: 20 } });
      expect(ctx.texts.find(({ text }) => text === nickname)?.font).toContain(' 20px ');
    }
  });

  // Every setting at its extremes, in every build mode
  const { nameFontSize, nicknameFontSize, perkIconScale } = SHEET_DISPLAY_RANGES;
  const displays = [[false, false], [true, false], [false, true], [true, true]].flatMap(([perkNames, equipmentNames]) =>
    (['min', 'max'] as const).flatMap((fontSize) =>
      [perkIconScale.min, 100, perkIconScale.max].map((iconScale) => ({
        showPerkNames: perkNames,
        showEquipmentNames: equipmentNames,
        nameFontSize: nameFontSize[fontSize],
        nicknameFontSize: nicknameFontSize[fontSize],
        perkIconScale: iconScale,
      })),
    ),
  );
  it.each([SOLO_KILLER_PAYLOAD, SOLO_SURVIVOR_PAYLOAD, SURVIVOR_SQUAD_PAYLOAD, SURVIVOR_SQUAD_JA_PAYLOAD])(
    'keeps everything inside its card without overlaps ($build.mode)',
    (payload) => {
      for (const display of displays) {
        const ctx = new MockCanvas2DContext();
        const layout = renderBuildSheetToContext(ctx, payload, { display });
        expect(layout.width).toBe(SHEET_WIDTH);

        let previousEnd = layout.header.bounds.y + layout.header.bounds.height;
        for (const { bounds, ...row } of layout.rows) {
          expect(bounds.y).toBeGreaterThan(previousEnd);
          previousEnd = bounds.y + bounds.height;

          const slots = [row.characterSlot, ...row.perkSlots, row.itemSlot, ...row.addonSlots, row.offeringSlot]
            .filter((slot): slot is SlotVisualLayout => slot !== undefined);
          let previousRight = bounds.x;
          for (const slot of slots) {
            const halfHeight = (slot.shape === 'diamond' ? slot.size * Math.SQRT2 : slot.size) / 2;
            const { label } = slot;
            let halfWidth = halfHeight;
            if (label) {
              ctx.font = `600 ${label.fontSize}px sans-serif`;
              halfWidth = Math.max(halfWidth, ...label.lines.map((line) => ctx.measureText(line).width / 2));
              expect(label.y).toBeGreaterThanOrEqual(slot.centerY + halfHeight);
              expect(label.y + label.lines.length * label.lineHeight).toBeLessThanOrEqual(previousEnd);
            }
            expect(slot.centerX - halfWidth).toBeGreaterThan(previousRight);
            previousRight = slot.centerX + halfWidth;
            const { nickname } = row;
            expect(slot.centerY - halfHeight).toBeGreaterThan(
              nickname ? nickname.y + nickname.lineHeight : bounds.y,
            );
            expect(slot.centerY + halfHeight).toBeLessThan(previousEnd);
          }
          expect(previousRight).toBeLessThan(bounds.x + bounds.width);
        }
        expect(layout.footer.bounds.y).toBeGreaterThan(previousEnd);
        expect(layout.footer.bounds.y + layout.footer.bounds.height).toBeLessThan(layout.height);
      }
    },
  );

  it('normalizes display settings from untrusted sources', () => {
    const defaults = {
      showPerkNames: false,
      showEquipmentNames: false,
      showNicknames: true,
      showImportHint: true,
      nameFontSize: 16,
      nicknameFontSize: 14,
      perkIconScale: 100,
    };
    for (const value of [null, 'x', [], { showPerkNames: 'yes', nameFontSize: '20', perkIconScale: NaN }]) {
      expect(normalizeSheetDisplay(value)).toEqual(defaults);
    }
    expect(normalizeSheetDisplay({ showPerkNames: true, nameFontSize: 999, perkIconScale: 1 })).toEqual({
      ...defaults,
      showPerkNames: true,
      nameFontSize: nameFontSize.max,
      perkIconScale: perkIconScale.min,
    });
  });

  it('draws preloaded icons when supplied via options.icons', () => {
    const ctx = new MockCanvas2DContext();
    const fakeIcon = { width: 64, height: 64 } as unknown as CanvasImageSourceLike;
    renderBuildSheetToContext(ctx, SOLO_KILLER_PAYLOAD, {
      icons: {
        'killers/the_trapper.webp': fakeIcon,
        'perks/killer/hex_ruin.webp': fakeIcon,
        'offerings/ebony_memento_mori.webp': fakeIcon,
      },
    });
    expect(ctx.drawnImages.length).toBe(3);
  });

  describe('Killer portrait', () => {
    const portrait = { width: 512, height: 1000 } as unknown as CanvasImageSourceLike;
    const withPortrait = (payload: BuildSheetMetadataPayload) => {
      const ctx = new MockCanvas2DContext();
      const iconKey = getSheetLoreIconKey(payload.build)!;
      const layout = renderBuildSheetToContext(ctx, payload, { icons: { [iconKey]: portrait } });
      return { ctx, layout };
    };

    it('picks the played or faced Killer, and none without one or for unknown Killers', () => {
      expect(getSheetLoreIconKey(SOLO_KILLER_PAYLOAD.build)).toBe('killers/portrait/the_trapper.webp');
      expect(getSheetLoreIconKey(SOLO_SURVIVOR_PAYLOAD.build)).toBe('killers/portrait/the_wraith.webp');
      expect(getSheetLoreIconKey(SURVIVOR_SQUAD_PAYLOAD.build)).toBe('killers/portrait/the_wraith.webp');
      expect(
        getSheetLoreIconKey({ mode: 'solo_survivor', againstKillerSlug: null, survivor: SQUAD_SURVIVORS[0]! }),
      ).toBeNull();
      expect(
        getSheetLoreIconKey({ ...SOLO_KILLER_PAYLOAD.build, killer: { killerSlug: 'the_nobody', perks: [], addons: [] } } as BuildSheetMetadataPayload['build']),
      ).toBeNull();
    });

    it('keeps the plain layout until the portrait has loaded', () => {
      const layout = renderBuildSheetToContext(new MockCanvas2DContext(), SOLO_KILLER_PAYLOAD);
      expect(layout.lore).toBeUndefined();
      expect(layout.width).toBe(SHEET_WIDTH);
    });

    it('puts the Killer beside their own build instead of the shield, in a taller and wider sheet', () => {
      const plain = renderBuildSheetToContext(new MockCanvas2DContext(), SOLO_KILLER_PAYLOAD);
      const { ctx, layout } = withPortrait(SOLO_KILLER_PAYLOAD);
      const row = layout.rows[0]!;

      expect(layout.lore).toMatchObject({ relation: 'player', tag: 'PLAYING AS', killerSlug: 'the_trapper' });
      expect(row.characterSlot).toBeUndefined();
      expect(layout.height).toBeGreaterThan(plain.height + 80);
      expect(layout.width).toBeGreaterThan(SHEET_WIDTH);
      // The rows keep their size, right of the portrait.
      expect(row.perkSlots[0]!.size).toBe(plain.rows[0]!.perkSlots[0]!.size);
      expect(row.bounds.x).toBeGreaterThanOrEqual(layout.lore!.clip.width);
      expect(row.bounds.x + row.bounds.width).toBe(layout.width - 36);
      expect(row.offeringSlot.centerX + row.offeringSlot.size / 2).toBeLessThan(row.bounds.x + row.bounds.width);
      expect(ctx.drawnImages[0]).toMatchObject({ dw: 330, dh: 330 * (1000 / 512) });
      expect(ctx.texts.map(({ text }) => text)).toEqual(expect.arrayContaining(['PLAYING AS', layout.lore!.killerName]));
    });

    it('shows the faced Killer beside a solo Survivor and a Survivor squad', () => {
      const solo = withPortrait(SOLO_SURVIVOR_PAYLOAD).layout;
      expect(solo.lore).toMatchObject({ relation: 'opponent', tag: 'VS', killerSlug: 'the_wraith' });

      const squad = withPortrait({ ...SURVIVOR_SQUAD_PAYLOAD, locale: 'ja' }).layout;
      expect(squad.lore).toMatchObject({ relation: 'opponent', tag: '対戦キラー' });
      expect(squad.rows).toHaveLength(4);
      const first = squad.rows[0]!;
      const last = squad.rows[3]!;
      // The whole Killer, beside all four rows.
      expect(squad.lore!.clip.y + squad.lore!.clip.height).toBe(last.bounds.y + last.bounds.height);
      expect(squad.lore!.image.y).toBeLessThan(first.bounds.y);
      expect(squad.width).toBe(first.bounds.x + first.bounds.width + 36);
    });

    it('keeps a short figure at the top of the column', () => {
      const ctx = new MockCanvas2DContext();
      const short = { width: 484, height: 571 } as unknown as CanvasImageSourceLike;
      const layout = renderBuildSheetToContext(ctx, SURVIVOR_SQUAD_PAYLOAD, {
        icons: { 'killers/portrait/the_wraith.webp': short },
      });
      const { clip, image } = layout.lore!;
      const drawn = ctx.drawnImages[0]!;
      expect(drawn.dh).toBeCloseTo((image.width * 571) / 484);
      expect(drawn.dy).toBe(image.y);
      expect(drawn.dy + drawn.dh).toBeLessThan(clip.y + clip.height);
    });

    it('renders 1 to 3 survivor rows when fewer than 4 survivors are configured and marks excess survivor rows', () => {
      const threeSurvivors: BuildSheetMetadataPayload = {
        ...SURVIVOR_SQUAD_PAYLOAD,
        build: {
          mode: 'survivor_squad',
          againstKillerSlug: 'the_wraith',
          survivors: SQUAD_SURVIVORS.slice(0, 3),
        },
      };
      const layout3 = renderBuildSheetToContext(new MockCanvas2DContext(), threeSurvivors);
      expect(layout3.rows).toHaveLength(3);
      expect(layout3.rows.map((r) => r.survivorIndex)).toEqual([0, 1, 2]);

      const ctx = new MockCanvas2DContext();
      const layout4 = renderBuildSheetToContext(ctx, SURVIVOR_SQUAD_PAYLOAD, {
        validation: {
          isValid: false,
          mode: 'survivor_squad',
          violations: [
            {
              code: 'too_many_survivors',
              message: 'Max 3 Survivors allowed.',
              i18nKey: 'violation.too_many_survivors',
              i18nParams: { count: 4, limit: 3 },
              slotRef: { role: 'survivor', survivorIndex: 3, slotType: 'character' },
              entitySlugs: [],
            },
          ],
        },
      });
      expect(layout4.rows).toHaveLength(4);
      expect(layout4.rows[2]!.hasViolation).toBeFalsy();
      expect(layout4.rows[3]!.hasViolation).toBe(true);
    });
  });
});

// ---------------------------------------------------------------------------
// 3. Browser Helpers (`renderBuildSheetPng` & `readBuildSheetFromBlob`)
// ---------------------------------------------------------------------------

describe('Browser PNG export and import helpers', () => {
  it('names survivor_squad files after the opponent', () => {
    expect(suggestBuildSheetFilename(SURVIVOR_SQUAD_PAYLOAD)).toBe('rbd-survivor-squad-vs-the-wraith-20261219.png');
    expect(
      suggestBuildSheetFilename({ ...SURVIVOR_SQUAD_PAYLOAD, build: { mode: 'survivor_squad', survivors: [] } }),
    ).toBe('rbd-survivor-squad-20261219.png');
  });

  it('renders via canvas factory, embeds metadata, and re-imports from Blob/ArrayBuffer/Uint8Array', async () => {
    const mockCtx = new MockCanvas2DContext();
    const fakePng = createMinimalValidPng();

    const createCanvas = (width: number, height: number): CanvasLike => ({
      width,
      height,
      getContext: (id) => (id === '2d' ? mockCtx : null),
      toBlob: (cb, type) => {
        const copy = new Uint8Array(fakePng.byteLength);
        copy.set(fakePng);
        cb(new Blob([copy], { type: type ?? 'image/png' }));
      },
    });

    const brandImage = { width: 512, height: 512 } as unknown as CanvasImageSourceLike;
    const requestedIcons: string[] = [];
    const result = await renderBuildSheetPng({
      build: SOLO_KILLER_PAYLOAD.build,
      loadIcon: async (iconKey) => {
        requestedIcons.push(iconKey);
        return iconKey.startsWith('perks/')
          ? ({ width: 64, height: 64 } as unknown as CanvasImageSourceLike)
          : undefined;
      },
      loadBrandImages: async () => ({ logo: brandImage, favicon: brandImage }),
      title: SOLO_KILLER_PAYLOAD.title,
      locale: 'en',
      createdAt: SOLO_KILLER_PAYLOAD.createdAt,
      balancing: SOLO_KILLER_PAYLOAD.balancing,
      environment: runtimeEnvironment(),
      createCanvas,
    });

    expect(requestedIcons).toContain('killers/the_trapper.webp');
    expect(requestedIcons).toContain('killers/portrait/the_trapper.webp');
    expect(mockCtx.drawnImages.filter(({ image }) => image === brandImage).map(({ dw }) => dw)).toEqual([64, 22]);
    expect(mockCtx.drawnImages.filter(({ image }) => image !== brandImage).length).toBe(
      requestedIcons.filter((iconKey) => iconKey.startsWith('perks/')).length,
    );
    expect(result.filename).toBe('rbd-trapper-finals-set-1-20261219.png');
    expect(result.metadata.compliance).toEqual({ status: 'compliant', violationCount: 0 });
    expect(result.metadata.environment).toEqual(runtimeEnvironment());
    expect(result.blob.type).toBe('image/png');
    expect(result.bytes.length).toBeGreaterThan(fakePng.length);

    // Re-import via Blob, ArrayBuffer, and Uint8Array
    expect(await readBuildSheetFromBlob(result.blob)).toEqual(result.metadata);
    expect(await readBuildSheetFromBlob(result.bytes)).toEqual(result.metadata);
    const copiedBytes = new Uint8Array(result.bytes.byteLength);
    copiedBytes.set(result.bytes);
    expect(await readBuildSheetFromBlob(copiedBytes.buffer)).toEqual(result.metadata);
  });
});

describe('wording per language', () => {
  it('takes the exact language, then the base language, then English', () => {
    expect(getSheetStrings('ja-JP')).toBe(getSheetStrings('ja'));
    expect(getSheetStrings('ja')).not.toBe(getSheetStrings('en'));
    expect(getSheetStrings('fr')).toBe(getSheetStrings('en'));
  });

  it.each([
    ['the_nurse', undefined, 'NUR'],
    ['hex_ruin', 'Hex: Ruin', 'RUI'],
    ['scourge_hook_pain_resonance', undefined, 'PR'],
    ['hex_ruin', '呪術：破滅', '破滅'],
    ['scourge_hook_pain_resonance', '悶絶のフック：共鳴する苦痛', '共鳴'],
  ])('leaves articles and kinds of perks out of the monogram of %s (%s)', (slug, label, monogram) => {
    expect(buildSlotMonogram(slug, label)).toBe(monogram);
  });
});
