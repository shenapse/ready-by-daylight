import { describe, expect, it } from 'vitest';
import { auditPackage, BRAND_FILES } from '../scripts/audit.js';

const bytes = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'latin1'));
const brand = new Map(BRAND_FILES.map((file) => [file as string, bytes(`\x89PNG ${file}`)]));

const complete = (extra: Record<string, string> = {}): Map<string, Uint8Array> =>
  new Map([
    ...['package.json', 'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.txt', 'dist/cli.mjs'].map(
      (path) => [path, bytes('text')] as const,
    ),
    ['dist/studio/index.html', bytes('<!doctype html>')] as const,
    ['dist/studio/assets/index-abc.js', bytes('const svg = "data:image/svg+xml;utf8,x"')] as const,
    ...BRAND_FILES.map((file) => [`dist/studio/${file}`, brand.get(file)!] as const),
    ...Object.entries(extra).map(([path, text]) => [path, bytes(text)] as const),
  ]);

describe('auditPackage', () => {
  it('accepts the built files and the brand marks', () => {
    expect(auditPackage(complete(), brand)).toEqual([]);
  });

  it('refuses game icons and any other file it does not know', () => {
    for (const path of [
      'dist/studio/game-icons/perks/killer/x.webp',
      'dist/studio/assets/nurse-abc.webp',
      'dist/studio/assets/index-abc.js.map',
      'dist/studio/new-logo.svg',
      '.env',
    ]) {
      expect(auditPackage(complete({ [path]: 'x' }), brand)).toEqual([`${path} is not on the list of allowed files`]);
    }
  });

  it('refuses images under an allowed name', () => {
    const path = 'dist/studio/assets/chunk.js';
    expect(auditPackage(complete({ [path]: 'RIFF1234WEBPVP8 ' }), brand)).toEqual([`${path} is a WebP image`]);
    expect(auditPackage(complete({ [path]: '\x89PNG\r\n\x1a\n' }), brand)).toEqual([`${path} is a PNG image`]);
    expect(auditPackage(complete({ [path]: `a="data:image/webp;base64,${'A'.repeat(40)}"` }), brand)).toEqual([
      `${path} embeds a bitmap image`,
    ]);
    expect(auditPackage(complete({ 'dist/studio/logo.svg': 'another' }), brand)).toEqual([
      'dist/studio/logo.svg differs from apps/web/public/logo.svg',
    ]);
  });

  it('refuses the sample league', () => {
    const path = 'dist/studio/assets/chunk.js';
    expect(auditPackage(complete({ [path]: 'Adapted from the rules of DBD League S11.' }), brand)).toEqual([
      `${path} includes the sample league`,
    ]);
  });

  it('refuses an incomplete package', () => {
    const files = complete();
    files.delete('LICENSE');
    files.delete('dist/studio/assets/index-abc.js');
    expect(auditPackage(files, brand)).toEqual(['LICENSE is missing', 'dist/studio/assets has no script']);
  });
});
