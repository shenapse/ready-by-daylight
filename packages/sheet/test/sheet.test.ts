import { validateBuild } from '@rbd/core';
import { zlibSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import {
  type BuildSheetMetadataPayload,
  type Canvas2DContextLike,
  type CanvasImageSourceLike,
  type CanvasLike,
  FULL_SQUAD_SHEET_HEIGHT,
  FULL_SQUAD_SHEET_WIDTH,
  PngCodecError,
  SHEET_METADATA_KEYWORD,
  SOLO_SHEET_HEIGHT,
  SOLO_SHEET_WIDTH,
  SURVIVOR_SQUAD_SHEET_HEIGHT,
  computeBuildSheetLayout,
  crc32,
  createPngChunk,
  embedBuildMetadataInPng,
  extractBuildMetadataFromPng,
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
  readonly drawnImages: Array<{ dx: number; dy: number; dw: number; dh: number }> = [];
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

  drawImage(_image: unknown, dx: number, dy: number, dw: number, dh: number): void {
    this.drawnImages.push({ dx, dy, dw, dh });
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
      survivorSlug: 'dwight_fairfield',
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

const FULL_SQUAD_JA_PAYLOAD: BuildSheetMetadataPayload = {
  schemaVersion: 1,
  createdAt: '2026-12-19T16:45:00.000Z',
  locale: 'ja',
  title: '決勝戦マッチA — トラッパー編成',
  build: {
    mode: 'full_squad',
    killer: {
      killerSlug: 'the_trapper',
      perks: ['hex_ruin', 'barbecue_and_chili', 'agitation', 'sloppy_butcher'],
      addons: ['trapper_bag', 'honing_stone'],
      offering: 'survivor_pudding',
      playerLabel: '鬼プレイヤー',
    },
    survivors: [
      {
        survivorSlug: 'dwight_fairfield',
        perks: ['dead_hard', 'unbreakable', 'deliverance', 'resilience'],
        item: 'ranger_med_kit',
        addons: ['gauze_roll', 'bandages'],
        offering: 'escape_cake',
        playerLabel: '選手A',
      },
      {
        survivorSlug: 'meg_thomas',
        perks: ['sprint_burst', 'adrenaline', 'off_the_record', 'bond'],
        item: 'commodious_toolbox',
        addons: ['wire_spool', 'socket_swivels'],
        offering: 'bloody_party_streamers',
        playerLabel: '選手B',
      },
      {
        survivorSlug: 'feng_min',
        perks: ['lithe', 'windows_of_opportunity', 'botany_knowledge', 'kindred'],
        item: 'sport_flashlight',
        addons: ['battery', 'tir_optic'],
        offering: 'sacrificial_ward',
        playerLabel: '選手C',
      },
      {
        survivorSlug: 'yui_kimura',
        perks: ['balanced_landing', 'decisive_strike', 'iron_will', 'hope'],
        item: 'emergency_med_kit',
        addons: ['surgical_suture', 'self_adherent_wrap'],
        offering: null,
        playerLabel: '選手D',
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
      'Hex: Ruin is banned in this ruleset.',
      'Med-Kit team cap exceeded (2 / 1).',
    ],
  },
};

if (FULL_SQUAD_JA_PAYLOAD.build.mode !== 'full_squad') throw new Error('Expected full_squad fixture');
const SQUAD_SURVIVORS = FULL_SQUAD_JA_PAYLOAD.build.survivors;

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

  it('round-trips solo_killer, solo_survivor, and Japanese full_squad payloads losslessly', () => {
    const basePng = createMinimalValidPng();

    for (const payload of [SOLO_KILLER_PAYLOAD, SOLO_SURVIVOR_PAYLOAD, FULL_SQUAD_JA_PAYLOAD]) {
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
  it('computes expected dimensions and renders solo_killer compliant build (en)', () => {
    const layout = computeBuildSheetLayout(SOLO_KILLER_PAYLOAD);
    expect(layout.width).toBe(SOLO_SHEET_WIDTH);
    expect(layout.height).toBe(SOLO_SHEET_HEIGHT);
    expect(layout.physicalWidth).toBe(SOLO_SHEET_WIDTH * 2);
    expect(layout.physicalHeight).toBe(SOLO_SHEET_HEIGHT * 2);
    expect(layout.rows).toHaveLength(1);
    expect(layout.rows[0]?.perkSlots).toHaveLength(4);
    expect(layout.rows[0]?.addonSlots).toHaveLength(2);

    const ctx = new MockCanvas2DContext();
    renderBuildSheetToContext(ctx, SOLO_KILLER_PAYLOAD);

    expect(ctx.scales).toContainEqual([2, 2]);
    // Rotated 45° diamond perks drawn
    expect(ctx.rotations.some((r) => Math.abs(r - Math.PI / 4) < 1e-6)).toBe(true);

    const drawn = ctx.allTextJoined();
    expect(drawn).toContain('Trapper Finals Set 1');
    expect(drawn).toContain('SOLO KILLER');
    expect(drawn).toContain('DbD Competitive League / Season 12 Main @ v1.4.2');
    expect(drawn).toContain('COMPLIANT');
    expect(drawn).toContain('The Trapper');
    expect(drawn).toContain('Hex: Ruin');
    expect(drawn).toContain('Barbecue & Chilli');
    expect(drawn).toContain('Iridescent Stone');
    expect(drawn).toContain('Ebony Memento Mori');
    expect(drawn).toContain('Drop this PNG onto Ready by Daylight to import & edit');
  });

  it('renders solo_survivor unrestricted build with VS killer badge and item/addon slots (en)', () => {
    const ctx = new MockCanvas2DContext();
    const layout = renderBuildSheetToContext(ctx, SOLO_SURVIVOR_PAYLOAD);

    expect(layout.width).toBe(SOLO_SHEET_WIDTH);
    expect(layout.height).toBe(SOLO_SHEET_HEIGHT);
    expect(layout.rows[0]?.itemSlot?.slug).toBe('ranger_med_kit');
    expect(layout.header.againstKillerChip?.label).toBe('VS The Wraith');

    const drawn = ctx.allTextJoined();
    expect(drawn).toContain('Survivor Build Sheet');
    expect(drawn).toContain('SOLO SURVIVOR');
    expect(drawn).toContain('UNRESTRICTED');
    expect(drawn).toContain('VS The Wraith');
    expect(drawn).toContain('Dwight Fairfield');
    expect(drawn).toContain('Dead Hard');
    expect(drawn).toContain('Unbreakable');
    expect(drawn).toContain('Ranger Med-Kit');
    expect(drawn).toContain('Styptic Agent');
    expect(drawn).toContain('Sacrificial Ward');
  });

  it('renders full_squad build in Japanese (ja) with violation highlights and localized labels', () => {
    if (FULL_SQUAD_JA_PAYLOAD.build.mode !== 'full_squad') {
      throw new Error('Expected full_squad fixture');
    }
    // Run real @rbd/core validateBuild on a build with duplicate perk & wrong-killer add-on
    const buildWithBaseViolations = {
      ...FULL_SQUAD_JA_PAYLOAD.build,
      killer: {
        ...FULL_SQUAD_JA_PAYLOAD.build.killer,
        perks: ['hex_ruin', 'hex_ruin', 'agitation', 'sloppy_butcher'],
        addons: ['bone_clapper', 'honing_stone'], // bone_clapper belongs to The Wraith!
      },
    };
    const validation = validateBuild(buildWithBaseViolations, null, undefined, { locale: 'ja' });
    expect(validation.isValid).toBe(false);
    expect(validation.violations.length).toBeGreaterThanOrEqual(2);

    const payload: BuildSheetMetadataPayload = {
      ...FULL_SQUAD_JA_PAYLOAD,
      build: buildWithBaseViolations,
      compliance: {
        status: 'violations',
        violationCount: validation.violations.length,
        summaryMessages: validation.violations.map((v) => v.message),
      },
    };

    const ctx = new MockCanvas2DContext();
    const layout = renderBuildSheetToContext(ctx, payload, { validation });

    expect(layout.width).toBe(FULL_SQUAD_SHEET_WIDTH);
    expect(layout.height).toBe(FULL_SQUAD_SHEET_HEIGHT);
    expect(layout.rows).toHaveLength(5); // 1 Killer + 4 Survivors
    expect(layout.rows[0]?.perkSlots[0]?.hasViolation).toBe(true);
    expect(layout.rows[0]?.perkSlots[1]?.hasViolation).toBe(true);
    expect(layout.rows[0]?.addonSlots[0]?.hasViolation).toBe(true);

    const drawn = ctx.allTextJoined();
    expect(drawn).toContain('決勝戦マッチA — トラッパー編成');
    expect(drawn).toContain('フルマッチ');
    expect(drawn).toContain(`${validation.violations.length}件の違反`);
    expect(drawn).toContain('日本大会リーグ / ウィンターカップ @ v2.0.0');
    expect(drawn).toContain('トラッパー');
    expect(drawn).toContain('呪術：破滅');
    expect(drawn).toContain('デッド・ハード');
    expect(drawn).toContain('全力疾走');
    expect(drawn).toContain('しなやか');
    expect(drawn).toContain('スマートな着地');
    expect(drawn).toContain('このPNGをReady by Daylightにドロップして編集');
    // Violation exclamation badges rendered
    expect(ctx.texts.some((t) => t.text === '!')).toBe(true);
  });

  it('renders survivor_squad as four Survivor cards without a Killer card', () => {
    const validation = validateBuild({
      mode: 'survivor_squad',
      survivors: [...SQUAD_SURVIVORS.slice(0, 3), { perks: ['hope', 'hope'], addons: [] }],
    });
    const ctx = new MockCanvas2DContext();
    const layout = renderBuildSheetToContext(ctx, SURVIVOR_SQUAD_PAYLOAD, { validation });

    expect([layout.width, layout.height]).toEqual([FULL_SQUAD_SHEET_WIDTH, SURVIVOR_SQUAD_SHEET_HEIGHT]);
    expect(layout.rows.map(({ role, survivorIndex }) => [role, survivorIndex])).toEqual([
      ['survivor', 0],
      ['survivor', 1],
      ['survivor', 2],
      ['survivor', 3],
    ]);
    // Cards start right below the header and end above the footer, which stays on the sheet.
    const { header, footer, rows } = layout;
    expect(rows[0]!.bounds.y - (header.bounds.y + header.bounds.height)).toBeLessThan(20);
    expect(rows[3]!.bounds.y + rows[3]!.bounds.height).toBeLessThan(footer.bounds.y);
    expect(footer.bounds.y + footer.bounds.height).toBeLessThan(layout.height);
    expect(rows.map((row) => row.perkSlots.filter((slot) => slot.hasViolation).length)).toEqual([0, 0, 0, 2]);

    const drawn = ctx.allTextJoined();
    for (const text of ['Survivor Squad Build Sheet', 'SURVIVOR SQUAD', 'VS The Wraith', 'Yui Kimura']) {
      expect(drawn).toContain(text);
    }
    expect(drawn).not.toContain('KILLER');
  });

  it('renders an empty survivor_squad in Japanese without an opponent badge', () => {
    const ctx = new MockCanvas2DContext();
    const layout = renderBuildSheetToContext(ctx, {
      ...SURVIVOR_SQUAD_PAYLOAD,
      locale: 'ja',
      build: { mode: 'survivor_squad', survivors: [] },
    });
    expect(layout.rows).toHaveLength(4);
    expect(layout.rows.every((row) => row.characterSlot.isEmpty)).toBe(true);
    expect(layout.header.againstKillerChip).toBeUndefined();
    expect(ctx.allTextJoined()).toContain('サバイバーチーム ビルドシート');
  });

  it('keeps the opponent badge when the ruleset name is too long to fit', () => {
    const ctx = new MockCanvas2DContext();
    const layout = renderBuildSheetToContext(ctx, {
      ...SURVIVOR_SQUAD_PAYLOAD,
      balancing: { rulesetSlug: 'long', rulesetName: 'Very Long Ruleset Name '.repeat(20) },
    });
    const badge = ctx.texts.find(({ text }) => text === 'VS The Wraith')!;
    ctx.font = badge.font;
    expect(badge.x + ctx.measureText(badge.text).width).toBeLessThan(layout.header.compliancePill.bounds.x);
  });

  it('draws preloaded icons when supplied via options.icons', () => {
    const ctx = new MockCanvas2DContext();
    const fakeIcon = { width: 64, height: 64 } as unknown as CanvasImageSourceLike;
    renderBuildSheetToContext(ctx, SOLO_KILLER_PAYLOAD, {
      icons: {
        the_trapper: fakeIcon,
        hex_ruin: fakeIcon,
        ebony_memento_mori: fakeIcon,
      },
    });
    expect(ctx.drawnImages.length).toBe(3);
  });

  it('handles empty slots and renders compliance colors for compliant, violations, and unrestricted', () => {
    const compliantLayout = computeBuildSheetLayout(SOLO_KILLER_PAYLOAD);
    expect(compliantLayout.header.compliancePill.borderColor).toBe('#10b981');

    const unrestrictedLayout = computeBuildSheetLayout(SOLO_SURVIVOR_PAYLOAD);
    expect(unrestrictedLayout.header.compliancePill.borderColor).toBe('#64748b');

    const sparseWithViolation: BuildSheetMetadataPayload = {
      schemaVersion: 1,
      createdAt: '2026-12-19T18:00:00.000Z',
      locale: 'en',
      build: {
        mode: 'solo_survivor',
        survivor: {
          survivorSlug: null,
          perks: ['dead_hard', null, null, null],
          item: null,
          addons: [null, null],
          offering: null,
        },
      },
      balancing: {
        rulesetSlug: 'strict-rules',
        rulesetName: 'Strict Rules',
      },
      compliance: {
        status: 'violations',
        violationCount: 1,
        summaryMessages: ['Dead Hard is banned in this ruleset.'],
      },
    };

    const ctx = new MockCanvas2DContext();
    const violationLayout = renderBuildSheetToContext(ctx, sparseWithViolation);
    expect(violationLayout.header.compliancePill.borderColor).toBe('#ef4444');
    expect(violationLayout.header.compliancePill.label).toBe('1 VIOLATION');
    expect(violationLayout.rows[0]?.perkSlots[1]?.isEmpty).toBe(true);

    const drawn = ctx.allTextJoined();
    expect(drawn).toContain('1 VIOLATION');
    expect(drawn).toContain('Dead Hard is banned in this ruleset.');
    expect(drawn).toContain('Any Survivor');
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

    const result = await renderBuildSheetPng({
      build: SOLO_KILLER_PAYLOAD.build,
      title: SOLO_KILLER_PAYLOAD.title,
      locale: 'en',
      createdAt: SOLO_KILLER_PAYLOAD.createdAt,
      balancing: SOLO_KILLER_PAYLOAD.balancing,
      createCanvas,
    });

    expect(result.filename).toBe('rbd-trapper-finals-set-1-20261219.png');
    expect(result.metadata.compliance).toEqual({ status: 'compliant', violationCount: 0 });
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
