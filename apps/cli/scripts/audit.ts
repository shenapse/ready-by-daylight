import { createHash } from 'node:crypto';

/*
 * What may be in the npm package. Dead by Daylight's images must never be, not even when the
 * developer who builds it has synced them into apps/web/public. So this is a list of what is
 * allowed, and the contents are checked as well as the names.
 */

/** The project's own marks, the only images allowed. Each must equal its file in apps/web/public. */
export const BRAND_FILES = ['logo.svg', 'favicon.svg', 'favicon-32.png', 'apple-touch-icon.png'] as const;

/** Paths in the package, relative to its root. */
const ALLOWED: readonly RegExp[] = [
  /^package\.json$/,
  /^README\.md$/,
  /^LICENSE$/,
  /^THIRD_PARTY_NOTICES\.txt$/,
  /^dist\/cli\.mjs$/,
  /^dist\/studio\/index\.html$/,
  /^dist\/studio\/assets\/[\w.-]+\.(?:js|css)$/,
];

const REQUIRED = [
  'package.json',
  'README.md',
  'LICENSE',
  'THIRD_PARTY_NOTICES.txt',
  'dist/cli.mjs',
  'dist/studio/index.html',
  ...BRAND_FILES.map((file) => `dist/studio/${file}`),
];

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

/** Image formats by their first bytes. Text files never start like this. */
function imageFormat(bytes: Uint8Array): string | undefined {
  const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.length, 16)).toString('latin1');
  if (head.startsWith('\x89PNG')) return 'PNG';
  if (head.startsWith('RIFF') && head.slice(8, 12) === 'WEBP') return 'WebP';
  if (head.startsWith('\xff\xd8\xff')) return 'JPEG';
  if (head.startsWith('GIF8')) return 'GIF';
  if (head.slice(4, 8) === 'ftyp') return 'AVIF or HEIF';
  return undefined;
}

/** Problems with the files of a package, by path relative to its root. Empty when it may be published. */
export function auditPackage(
  files: ReadonlyMap<string, Uint8Array>,
  brand: ReadonlyMap<string, Uint8Array>,
): string[] {
  const problems: string[] = [];
  for (const path of REQUIRED) {
    if (!files.has(path)) problems.push(`${path} is missing`);
  }
  if (![...files.keys()].some((path) => /^dist\/studio\/assets\/.+\.js$/.test(path))) {
    problems.push('dist/studio/assets has no script');
  }
  for (const [path, bytes] of files) {
    const mark = BRAND_FILES.find((file) => path === `dist/studio/${file}`);
    if (mark) {
      const original = brand.get(mark);
      if (!original || sha256(original) !== sha256(bytes)) problems.push(`${path} differs from apps/web/public/${mark}`);
      continue;
    }
    if (!ALLOWED.some((pattern) => pattern.test(path))) {
      problems.push(`${path} is not on the list of allowed files`);
      continue;
    }
    // The sample league adapts another league's rules. Its description names that league.
    if (Buffer.from(bytes).toString('utf8').includes('DBD League')) problems.push(`${path} includes the sample league`);
    const format = imageFormat(bytes);
    if (format) problems.push(`${path} is a ${format} image`);
    const text = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString('latin1');
    // The generated emblems are SVG and made at run time. An embedded bitmap has no business here.
    if (/data:image\/(?!svg\+xml)[\w.+-]+;base64,[A-Za-z0-9+/]{16}/.test(text)) problems.push(`${path} embeds a bitmap image`);
  }
  return problems;
}
