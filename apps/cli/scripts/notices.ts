import fs from 'node:fs';
import path from 'node:path';

interface BundledPackage {
  name: string;
  version: string;
  license: string;
  dir: string;
}

/** The npm package a bundled file belongs to, or null for this repository's own code. */
function packageOf(file: string): BundledPackage | null {
  const parts = file.split(/[\\/]/);
  const index = parts.lastIndexOf('node_modules');
  if (index < 0) return null;
  const nameLength = parts[index + 1]?.startsWith('@') ? 2 : 1;
  const dir = parts.slice(0, index + 1 + nameLength).join(path.sep);
  const manifest = path.join(dir, 'package.json');
  if (!fs.existsSync(manifest)) return null;
  const { name, version, license } = JSON.parse(fs.readFileSync(manifest, 'utf8')) as Omit<BundledPackage, 'dir'>;
  return { name, version, license, dir };
}

/**
 * Writes the licenses of all bundled dependencies, which most of them require of copies. Returns how
 * many there are. Fails for a package that names no license, so that nobody ships one by accident.
 */
export function writeNotices(sources: Iterable<string>, target: string): number {
  const packages = new Map<string, BundledPackage>();
  for (const file of sources) {
    const found = packageOf(file);
    if (found) packages.set(`${found.name}@${found.version}`, found);
  }
  const sections = [...packages.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([id, { license, dir }]) => {
      if (typeof license !== 'string') throw new Error(`${id} names no license`);
      const texts = fs
        .readdirSync(dir)
        .filter((file) => /^(?:licen[cs]e|copying|notice)(?:[.-].*)?$/i.test(file))
        .sort()
        .map((file) => fs.readFileSync(path.join(dir, file), 'utf8').trim());
      return [`${id} (${license})`, ...texts].join('\n\n');
    });
  const rule = `\n\n${'-'.repeat(80)}\n\n`;
  fs.writeFileSync(
    target,
    `@ready-by-daylight/cli contains code of the following packages.${rule}${sections.join(rule)}\n`,
  );
  return packages.size;
}
