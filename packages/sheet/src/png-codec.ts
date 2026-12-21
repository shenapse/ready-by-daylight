import type { BuildLoadout, KillerBuildSlot, SurvivorBuildSlot } from '@rbd/core';
import { unzlibSync, zlibSync } from 'fflate';

export const SHEET_METADATA_KEYWORD = 'rbd:build.v1';
export const SHEET_METADATA_KEYWORD_PREFIX = 'rbd:build';

/** Standard 8-byte PNG file signature (`\x89PNG\r\n\x1a\n`). */
export const PNG_SIGNATURE = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);

export type BuildSheetComplianceStatus = 'unrestricted' | 'compliant' | 'violations';

export interface BuildSheetBalancingContext {
  orgSlug?: string;
  orgName?: string;
  eventId?: string;
  rulesetSlug: string;
  rulesetName?: string;
  versionTag?: string;
  contentHash?: string;
}

export interface BuildSheetComplianceSummary {
  status: BuildSheetComplianceStatus;
  violationCount: number;
  summaryMessages?: string[];
}

export interface BuildSheetMetadataPayload {
  schemaVersion: 1;
  createdAt: string; // ISO-8601
  locale: string;
  title?: string;
  build: BuildLoadout;
  balancing?: BuildSheetBalancingContext | null;
  compliance: BuildSheetComplianceSummary;
}

export type PngCodecErrorCode =
  | 'INVALID_SIGNATURE'
  | 'TRUNCATED_CHUNK'
  | 'INVALID_CHUNK_TYPE'
  | 'MISSING_IEND'
  | 'CRC_MISMATCH'
  | 'CORRUPT_METADATA'
  | 'INVALID_SCHEMA';

export class PngCodecError extends Error {
  readonly code: PngCodecErrorCode;

  constructor(code: PngCodecErrorCode, message: string) {
    super(message);
    this.name = 'PngCodecError';
    this.code = code;
  }
}

export interface PngChunk {
  /** 4-character ASCII chunk type (e.g. `IHDR`, `iTXt`, `IDAT`, `IEND`). */
  type: string;
  /** Raw chunk payload bytes (excluding length, type, and CRC). */
  data: Uint8Array;
  /** Unsigned 32-bit IEEE 802.3 CRC32 over `[type + data]`. */
  crc: number;
}

export interface ParsePngChunksOptions {
  /** Verify the CRC32 of every chunk and throw `PngCodecError('CRC_MISMATCH')` if invalid. */
  verifyCrc?: boolean;
}

const textEncoder = new TextEncoder();
const textDecoderStrict = new TextDecoder('utf-8', { fatal: true });

// ---------------------------------------------------------------------------
// IEEE 802.3 CRC32
// ---------------------------------------------------------------------------

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i += 1) {
  let c = i;
  for (let bit = 0; bit < 8; bit += 1) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

/**
 * Computes standard IEEE 802.3 CRC32 over a byte array.
 * Optionally accepts a previous CRC32 value to stream multiple buffers.
 */
export function crc32(data: Uint8Array, previousCrc = 0): number {
  let crc = (previousCrc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < data.length; i += 1) {
    const byte = data[i]!;
    crc = (CRC32_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8)) >>> 0;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

export function computePngChunkCrc(typeBytes: Uint8Array, data: Uint8Array): number {
  const afterType = crc32(typeBytes, 0);
  return crc32(data, afterType);
}

// ---------------------------------------------------------------------------
// Low-level PNG Chunk Parsing & Serialization
// ---------------------------------------------------------------------------

export function hasPngSignature(bytes: Uint8Array): boolean {
  if (bytes.length < PNG_SIGNATURE.length) return false;
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }
  return true;
}

function encodeAscii(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code > 0x7f) {
      throw new PngCodecError('INVALID_CHUNK_TYPE', `Expected ASCII string, got non-ASCII char at index ${i}.`);
    }
    out[i] = code;
  }
  return out;
}

function decodeAscii(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += String.fromCharCode(bytes[i]!);
  }
  return out;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset]! << 24) |
      (bytes[offset + 1]! << 16) |
      (bytes[offset + 2]! << 8) |
      bytes[offset + 3]!) >>>
    0
  );
}

function writeUint32BE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = (value >>> 24) & 0xff;
  target[offset + 1] = (value >>> 16) & 0xff;
  target[offset + 2] = (value >>> 8) & 0xff;
  target[offset + 3] = value & 0xff;
}

function isValidChunkTypeBytes(bytes: Uint8Array, offset: number): boolean {
  for (let i = 0; i < 4; i += 1) {
    const b = bytes[offset + i]!;
    const isUpper = b >= 0x41 && b <= 0x5a;
    const isLower = b >= 0x61 && b <= 0x7a;
    if (!isUpper && !isLower) return false;
  }
  return true;
}

export function parsePngChunks(
  pngBytes: Uint8Array,
  options: ParsePngChunksOptions = {},
): PngChunk[] {
  if (!hasPngSignature(pngBytes)) {
    throw new PngCodecError('INVALID_SIGNATURE', 'Input bytes do not start with a valid PNG signature.');
  }

  const chunks: PngChunk[] = [];
  let offset = PNG_SIGNATURE.length;

  while (offset < pngBytes.length) {
    if (offset + 12 > pngBytes.length) {
      throw new PngCodecError(
        'TRUNCATED_CHUNK',
        `Truncated PNG chunk header at byte offset ${offset}.`,
      );
    }

    const length = readUint32BE(pngBytes, offset);
    if (length > 0x7fffffff || offset + 12 + length > pngBytes.length) {
      throw new PngCodecError(
        'TRUNCATED_CHUNK',
        `PNG chunk at offset ${offset} declares length ${length}, exceeding file size ${pngBytes.length}.`,
      );
    }

    const typeOffset = offset + 4;
    if (!isValidChunkTypeBytes(pngBytes, typeOffset)) {
      throw new PngCodecError(
        'INVALID_CHUNK_TYPE',
        `Invalid PNG chunk type bytes at offset ${typeOffset}.`,
      );
    }

    const typeBytes = pngBytes.subarray(typeOffset, typeOffset + 4);
    const type = decodeAscii(typeBytes);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const data = pngBytes.slice(dataStart, dataEnd);
    const crc = readUint32BE(pngBytes, dataEnd);

    if (options.verifyCrc) {
      const expected = computePngChunkCrc(typeBytes, data);
      if (expected !== crc) {
        throw new PngCodecError(
          'CRC_MISMATCH',
          `CRC32 mismatch for PNG chunk "${type}" (expected 0x${expected.toString(16)}, got 0x${crc.toString(16)}).`,
        );
      }
    }

    chunks.push({ type, data, crc });
    offset = dataEnd + 4;

    if (type === 'IEND') {
      break;
    }
  }

  return chunks;
}

export function createPngChunk(type: string, data: Uint8Array): PngChunk {
  if (type.length !== 4) {
    throw new PngCodecError('INVALID_CHUNK_TYPE', `PNG chunk type must be 4 ASCII chars, got "${type}".`);
  }
  const typeBytes = encodeAscii(type);
  if (!isValidChunkTypeBytes(typeBytes, 0)) {
    throw new PngCodecError('INVALID_CHUNK_TYPE', `PNG chunk type must contain ASCII letters, got "${type}".`);
  }
  const crc = computePngChunkCrc(typeBytes, data);
  return { type, data, crc };
}

export function serializePngChunks(chunks: readonly PngChunk[]): Uint8Array {
  let totalLength = PNG_SIGNATURE.length;
  for (const chunk of chunks) {
    totalLength += 12 + chunk.data.length;
  }

  const out = new Uint8Array(totalLength);
  out.set(PNG_SIGNATURE, 0);

  let offset = PNG_SIGNATURE.length;
  for (const chunk of chunks) {
    const typeBytes = encodeAscii(chunk.type);
    const crc = computePngChunkCrc(typeBytes, chunk.data);

    writeUint32BE(out, offset, chunk.data.length);
    out.set(typeBytes, offset + 4);
    out.set(chunk.data, offset + 8);
    writeUint32BE(out, offset + 8 + chunk.data.length, crc);
    offset += 12 + chunk.data.length;
  }

  return out;
}

// ---------------------------------------------------------------------------
// Keyword & iTXt Encoding / Decoding
// ---------------------------------------------------------------------------

function readTextChunkKeyword(data: Uint8Array): string | null {
  const nullIndex = data.indexOf(0);
  if (nullIndex <= 0) return null;
  return decodeAscii(data.subarray(0, nullIndex));
}

function encodeCompressedItxtData(keyword: string, text: string): Uint8Array {
  const keywordBytes = encodeAscii(keyword);
  const utf8Bytes = textEncoder.encode(text);
  const compressed = zlibSync(utf8Bytes, { level: 6 });

  // Format: keyword + 0x00 + compressionFlag(1) + compressionMethod(0)
  //         + languageTag("") + 0x00 + translatedKeyword("") + 0x00 + compressedText
  const out = new Uint8Array(keywordBytes.length + 1 + 2 + 2 + compressed.length);
  let pos = 0;
  out.set(keywordBytes, pos);
  pos += keywordBytes.length;
  out[pos++] = 0x00; // keyword null terminator
  out[pos++] = 0x01; // compressionFlag = 1 (compressed)
  out[pos++] = 0x00; // compressionMethod = 0 (zlib/deflate)
  out[pos++] = 0x00; // empty languageTag null terminator
  out[pos++] = 0x00; // empty translatedKeyword null terminator
  out.set(compressed, pos);
  return out;
}

function decodeItxtData(data: Uint8Array): { keyword: string; text: string } {
  const kwEnd = data.indexOf(0);
  if (kwEnd <= 0) {
    throw new PngCodecError('CORRUPT_METADATA', 'iTXt chunk is missing a valid null-terminated keyword.');
  }
  const keyword = decodeAscii(data.subarray(0, kwEnd));

  if (kwEnd + 3 > data.length) {
    throw new PngCodecError('CORRUPT_METADATA', `iTXt chunk "${keyword}" is truncated before compression flags.`);
  }

  const compressionFlag = data[kwEnd + 1]!;
  const compressionMethod = data[kwEnd + 2]!;
  if (compressionFlag !== 0 && compressionFlag !== 1) {
    throw new PngCodecError(
      'CORRUPT_METADATA',
      `iTXt chunk "${keyword}" has unsupported compression flag ${compressionFlag}.`,
    );
  }
  if (compressionFlag === 1 && compressionMethod !== 0) {
    throw new PngCodecError(
      'CORRUPT_METADATA',
      `iTXt chunk "${keyword}" has unsupported compression method ${compressionMethod}.`,
    );
  }

  const langStart = kwEnd + 3;
  const langEnd = data.indexOf(0, langStart);
  if (langEnd === -1) {
    throw new PngCodecError('CORRUPT_METADATA', `iTXt chunk "${keyword}" is missing language tag terminator.`);
  }

  const translatedStart = langEnd + 1;
  const translatedEnd = data.indexOf(0, translatedStart);
  if (translatedEnd === -1) {
    throw new PngCodecError('CORRUPT_METADATA', `iTXt chunk "${keyword}" is missing translated keyword terminator.`);
  }

  const payloadBytes = data.subarray(translatedEnd + 1);
  let utf8Bytes: Uint8Array;
  if (compressionFlag === 1) {
    try {
      utf8Bytes = unzlibSync(payloadBytes);
    } catch (err) {
      throw new PngCodecError(
        'CORRUPT_METADATA',
        `Failed to decompress zlib payload in "${keyword}" iTXt chunk: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  } else {
    utf8Bytes = payloadBytes;
  }

  try {
    return {
      keyword,
      text: textDecoderStrict.decode(utf8Bytes),
    };
  } catch (err) {
    throw new PngCodecError(
      'CORRUPT_METADATA',
      `Invalid UTF-8 text in "${keyword}" iTXt chunk: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

// ---------------------------------------------------------------------------
// Schema Validation
// ---------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNullableStringArray(value: unknown): value is (string | null)[] {
  return Array.isArray(value) && value.every((item) => item === null || typeof item === 'string');
}

function isOptionalNullableString(value: unknown): value is string | null | undefined {
  return value === undefined || value === null || typeof value === 'string';
}

function isValidKillerSlot(value: unknown): value is KillerBuildSlot {
  if (!isRecord(value)) return false;
  return (
    typeof value.killerSlug === 'string' &&
    isNullableStringArray(value.perks) &&
    isNullableStringArray(value.addons) &&
    isOptionalNullableString(value.offering) &&
    (value.playerLabel === undefined || typeof value.playerLabel === 'string')
  );
}

function isValidSurvivorSlot(value: unknown): value is SurvivorBuildSlot {
  if (!isRecord(value)) return false;
  return (
    isNullableStringArray(value.perks) &&
    isOptionalNullableString(value.item) &&
    isNullableStringArray(value.addons) &&
    isOptionalNullableString(value.offering) &&
    (value.playerLabel === undefined || typeof value.playerLabel === 'string')
  );
}

function isValidBuildLoadout(value: unknown): value is BuildLoadout {
  if (!isRecord(value) || typeof value.mode !== 'string') return false;
  switch (value.mode) {
    case 'solo_killer':
      return isValidKillerSlot(value.killer);
    case 'solo_survivor':
      return isOptionalNullableString(value.againstKillerSlug) && isValidSurvivorSlot(value.survivor);
    case 'full_squad':
      return (
        isValidKillerSlot(value.killer) &&
        Array.isArray(value.survivors) &&
        value.survivors.every((s) => isValidSurvivorSlot(s))
      );
    case 'survivor_squad':
      return (
        isOptionalNullableString(value.againstKillerSlug) &&
        Array.isArray(value.survivors) &&
        value.survivors.every((s) => isValidSurvivorSlot(s))
      );
    default:
      return false;
  }
}

function validateMetadataPayload(value: unknown): BuildSheetMetadataPayload {
  if (!isRecord(value)) {
    throw new PngCodecError('INVALID_SCHEMA', 'Build sheet metadata payload must be a JSON object.');
  }
  if (value.schemaVersion !== 1) {
    throw new PngCodecError(
      'INVALID_SCHEMA',
      `Unsupported build sheet metadata schemaVersion: ${String(value.schemaVersion)}.`,
    );
  }
  if (typeof value.createdAt !== 'string' || value.createdAt.length === 0) {
    throw new PngCodecError('INVALID_SCHEMA', 'Build sheet metadata requires a non-empty createdAt string.');
  }
  if (typeof value.locale !== 'string' || value.locale.length === 0) {
    throw new PngCodecError('INVALID_SCHEMA', 'Build sheet metadata requires a non-empty locale string.');
  }
  if (value.title !== undefined && typeof value.title !== 'string') {
    throw new PngCodecError('INVALID_SCHEMA', 'Build sheet metadata title must be a string when present.');
  }
  if (!isValidBuildLoadout(value.build)) {
    throw new PngCodecError('INVALID_SCHEMA', 'Build sheet metadata contains an invalid build loadout.');
  }

  if (value.balancing !== undefined && value.balancing !== null) {
    if (!isRecord(value.balancing) || typeof value.balancing.rulesetSlug !== 'string') {
      throw new PngCodecError(
        'INVALID_SCHEMA',
        'Build sheet metadata balancing context must be null or contain a string rulesetSlug.',
      );
    }
    const optionalBalancingFields = [
      'orgSlug',
      'orgName',
      'eventId',
      'rulesetName',
      'versionTag',
      'contentHash',
    ] as const;
    for (const field of optionalBalancingFields) {
      const v = value.balancing[field];
      if (v !== undefined && typeof v !== 'string') {
        throw new PngCodecError(
          'INVALID_SCHEMA',
          `Build sheet metadata balancing.${field} must be a string when present.`,
        );
      }
    }
  }

  if (!isRecord(value.compliance)) {
    throw new PngCodecError('INVALID_SCHEMA', 'Build sheet metadata requires a compliance object.');
  }
  const status = value.compliance.status;
  if (status !== 'unrestricted' && status !== 'compliant' && status !== 'violations') {
    throw new PngCodecError(
      'INVALID_SCHEMA',
      `Invalid build sheet compliance status: ${String(status)}.`,
    );
  }
  if (
    typeof value.compliance.violationCount !== 'number' ||
    !Number.isInteger(value.compliance.violationCount) ||
    value.compliance.violationCount < 0
  ) {
    throw new PngCodecError(
      'INVALID_SCHEMA',
      'Build sheet metadata compliance.violationCount must be a non-negative integer.',
    );
  }
  if (
    value.compliance.summaryMessages !== undefined &&
    (!Array.isArray(value.compliance.summaryMessages) ||
      !value.compliance.summaryMessages.every((m) => typeof m === 'string'))
  ) {
    throw new PngCodecError(
      'INVALID_SCHEMA',
      'Build sheet metadata compliance.summaryMessages must be an array of strings when present.',
    );
  }

  return value as unknown as BuildSheetMetadataPayload;
}

// ---------------------------------------------------------------------------
// Public API: Embed & Extract
// ---------------------------------------------------------------------------

/**
 * Embeds compressed JSON `BuildSheetMetadataPayload` inside a standard PNG `iTXt`
 * chunk (`rbd:build.v1`) immediately before `IEND`.
 *
 * Strips any pre-existing `iTXt` or `tEXt` chunks whose keyword begins with `rbd:build`.
 */
export function embedBuildMetadataInPng(
  pngBytes: Uint8Array,
  payload: BuildSheetMetadataPayload,
): Uint8Array {
  validateMetadataPayload(payload);

  const chunks = parsePngChunks(pngBytes);
  const iendIndex = chunks.findIndex((chunk) => chunk.type === 'IEND');
  if (iendIndex === -1) {
    throw new PngCodecError('MISSING_IEND', 'Input PNG is missing an IEND chunk.');
  }

  const filtered: PngChunk[] = [];
  for (let i = 0; i < iendIndex; i += 1) {
    const chunk = chunks[i]!;
    if (chunk.type === 'iTXt' || chunk.type === 'tEXt') {
      const keyword = readTextChunkKeyword(chunk.data);
      if (keyword !== null && keyword.startsWith(SHEET_METADATA_KEYWORD_PREFIX)) {
        continue;
      }
    }
    filtered.push(chunk);
  }

  const itxtData = encodeCompressedItxtData(SHEET_METADATA_KEYWORD, JSON.stringify(payload));
  const metadataChunk = createPngChunk('iTXt', itxtData);
  const iendChunk = chunks[iendIndex]!;

  filtered.push(metadataChunk, iendChunk);
  return serializePngChunks(filtered);
}

/**
 * Extracts and validates `BuildSheetMetadataPayload` from a PNG's `iTXt` chunk (`rbd:build.v1`).
 *
 * - Returns `null` without throwing if `pngBytes` is not a valid PNG or contains no `rbd:build.v1` chunk.
 * - Throws `PngCodecError` if an `rbd:build.v1` chunk exists but fails CRC, decompression, UTF-8, JSON, or schema validation.
 */
export function extractBuildMetadataFromPng(
  pngBytes: Uint8Array,
): BuildSheetMetadataPayload | null {
  if (!hasPngSignature(pngBytes)) {
    return null;
  }

  let chunks: PngChunk[];
  try {
    chunks = parsePngChunks(pngBytes);
  } catch {
    return null;
  }

  const target = chunks.find((chunk) => {
    if (chunk.type !== 'iTXt') return false;
    return readTextChunkKeyword(chunk.data) === SHEET_METADATA_KEYWORD;
  });

  if (!target) {
    return null;
  }

  const expectedCrc = computePngChunkCrc(encodeAscii('iTXt'), target.data);
  if (expectedCrc !== target.crc) {
    throw new PngCodecError(
      'CRC_MISMATCH',
      `CRC32 mismatch on "${SHEET_METADATA_KEYWORD}" iTXt chunk (expected 0x${expectedCrc.toString(16)}, got 0x${target.crc.toString(16)}).`,
    );
  }

  const { text } = decodeItxtData(target.data);

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new PngCodecError(
      'CORRUPT_METADATA',
      `Invalid JSON in "${SHEET_METADATA_KEYWORD}" iTXt chunk: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  return validateMetadataPayload(parsed);
}
