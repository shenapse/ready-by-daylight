import { strToU8, zipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { BUNDLE_LIMITS, BundleError, createStarterWorkspace, packBundleZip, unpackBundleZip } from '../src/index.js';
import { catalog, compile, MANIFEST, workspace } from './fixture.js';

const zip = (files: Record<string, string | Uint8Array>) =>
  zipSync(Object.fromEntries(Object.entries(files).map(([path, data]) => [path, typeof data === 'string' ? strToU8(data) : data])));

function codeOf(action: () => unknown): string | undefined {
  try {
    action();
  } catch (error) {
    if (error instanceof BundleError) return error.code;
    throw error;
  }
  return undefined;
}

describe('ZIP bundles', () => {
  const files = workspace({ 'groups/assignment.yaml': 'groups: [] # コメント\n', 'changelog/v1.md': '# 変更' });

  it('round-trips files and is deterministic', () => {
    const bytes = packBundleZip(files);
    expect(unpackBundleZip(bytes)).toEqual(files);
    expect(packBundleZip(Object.fromEntries(Object.entries(files).reverse()))).toEqual(bytes);
  });

  it('accepts a zipped folder and ignores archiver metadata', () => {
    const bytes = zip({
      'league/manifest.yaml': MANIFEST,
      'league/general.yaml': '{}',
      'league/.DS_Store': new Uint8Array([0xff, 0xfe]),
      '__MACOSX/league/._manifest.yaml': new Uint8Array([0xff]),
    });
    expect(unpackBundleZip(bytes)).toEqual({ 'manifest.yaml': MANIFEST, 'general.yaml': '{}' });
  });

  it.each([
    '../evil.yaml',
    'groups/../../evil.yaml',
    '..\\evil.yaml',
    '/etc/passwd',
    'C:\\evil.yaml',
    '\\\\server\\share',
    'a\u0000.yaml',
    'groups/__proto__',
  ])('rejects the unsafe path %j', (path) => {
    expect(codeOf(() => unpackBundleZip(zip({ 'manifest.yaml': MANIFEST, [path]: 'x' })))).toBe('unsafe_path');
    expect(codeOf(() => packBundleZip({ 'manifest.yaml': MANIFEST, [path]: 'x' }))).toBe('unsafe_path');
  });

  it('rejects paths that collide after normalization', () => {
    expect(codeOf(() => unpackBundleZip(zip({ 'manifest.yaml': MANIFEST, './manifest.yaml': 'x' })))).toBe('duplicate_path');
  });

  it('rejects content that is not UTF-8', () => {
    const bytes = zip({ 'manifest.yaml': MANIFEST, 'general.yaml': new Uint8Array([0xc3, 0x28]) });
    expect(codeOf(() => unpackBundleZip(bytes))).toBe('invalid_encoding');
  });

  it('enforces size and count limits', () => {
    const big = 'x'.repeat(BUNDLE_LIMITS.maxFileBytes);
    expect(codeOf(() => unpackBundleZip(zip({ 'manifest.yaml': MANIFEST, 'a.md': `${big}x` })))).toBe('file_too_large');
    const many = Object.fromEntries(Array.from({ length: 17 }, (_, i) => [`${i}.md`, big]));
    expect(codeOf(() => unpackBundleZip(zip({ 'manifest.yaml': MANIFEST, ...many })))).toBe('bundle_too_large');
    const tiny = Object.fromEntries(Array.from({ length: BUNDLE_LIMITS.maxFiles }, (_, i) => [`${i}.md`, '']));
    expect(codeOf(() => unpackBundleZip(zip({ 'manifest.yaml': MANIFEST, ...tiny })))).toBe('too_many_files');
  });

  it('rejects bundles without a manifest and files that are not ZIPs', () => {
    expect(codeOf(() => unpackBundleZip(zip({ 'general.yaml': '{}' })))).toBe('missing_manifest');
    expect(codeOf(() => unpackBundleZip(zip({ 'a/manifest.yaml': MANIFEST, 'b/general.yaml': '' })))).toBe('missing_manifest');
    expect(codeOf(() => packBundleZip({ 'general.yaml': '{}' }))).toBe('missing_manifest');
    expect(codeOf(() => unpackBundleZip(strToU8('not a zip')))).toBe('invalid_zip');
    expect(codeOf(() => unpackBundleZip(new Uint8Array()))).toBe('invalid_zip');
  });
});

describe('createStarterWorkspace', () => {
  it('compiles without diagnostics', () => {
    const ruleset = compile(createStarterWorkspace({ slug: 'cup-2026', name: 'The "Big" Cup: 2026', catalogVersion: catalog.version }));
    expect(ruleset).toMatchObject({ slug: 'cup-2026', name: 'The "Big" Cup: 2026', version: 'v0.1.0' });
    expect(ruleset.groups).toHaveLength(3);
  });

  it('rejects slugs that are not file-safe', () => {
    expect(() => createStarterWorkspace({ slug: 'My Cup' })).toThrow(/Invalid ruleset slug/);
  });
});
