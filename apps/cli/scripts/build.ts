/**
 * Builds the npm package's contents: dist/cli.mjs, with every workspace package and dependency in it,
 * and dist/studio/, a build of the web app of its own. Runs before every `pack` and `publish`.
 *
 * apps/web/dist is neither read nor written, and apps/web/public is not copied as a whole, since a
 * developer's copy has the game's icons.
 */
import fs from 'node:fs';
import path from 'node:path';
import { build as bundle } from 'esbuild';
import { build as buildWeb, type Plugin } from 'vite';
import { commitDefine } from '../../../scripts/build-commit.js';
import { auditPackage, BRAND_FILES } from './audit.js';
import { writeNotices } from './notices.js';
import { packageDir, readBrandFiles, repoRoot } from './paths.js';

const dist = path.join(packageDir, 'dist');
const studio = path.join(dist, 'studio');
const web = path.join(repoRoot, 'apps/web');

/** Files that ended up in the bundles, for the licenses. */
const sources = new Set<string>();

fs.rmSync(dist, { recursive: true, force: true });

// --- The command -------------------------------------------------------------

const { metafile } = await bundle({
  entryPoints: [path.join(repoRoot, 'apps/sandbox/src/cli.ts')],
  outfile: path.join(dist, 'cli.mjs'),
  absWorkingDir: repoRoot,
  bundle: true,
  platform: 'node',
  target: 'node22',
  define: commitDefine(repoRoot),
  format: 'esm',
  // sharp is native, and npm installs it. The others are optional accelerators of `ws`.
  external: ['sharp', 'bufferutil', 'utf-8-validate'],
  // Some dependencies are CommonJS and call `require` for Node's own modules.
  banner: {
    js: "#!/usr/bin/env node\nimport { createRequire as __createRequire } from 'node:module';\nconst require = __createRequire(import.meta.url);",
  },
  legalComments: 'none',
  metafile: true,
  logLevel: 'warning',
});
fs.chmodSync(path.join(dist, 'cli.mjs'), 0o755);
for (const { inputs } of Object.values(metafile.outputs)) {
  for (const [file, { bytesInOutput }] of Object.entries(inputs)) {
    if (bytesInOutput > 0) sources.add(path.resolve(repoRoot, file));
  }
}

// --- The Studio --------------------------------------------------------------

// Vite puts every VITE_ variable into the code. Only these may reach the package.
for (const name of Object.keys(process.env)) {
  if (name.startsWith('VITE_')) delete process.env[name];
}
process.env.VITE_RBD_PACKAGED = '1';
process.env.VITE_DOCS_ORIGIN = 'https://ready-by-daylight.shena47.workers.dev';

const collectSources: Plugin = {
  name: 'rbd-collect-sources',
  generateBundle(_options, output) {
    for (const chunk of Object.values(output)) {
      if (chunk.type !== 'chunk') continue;
      for (const [id, { renderedLength }] of Object.entries(chunk.modules)) {
        const file = id.replace(/^\0/, '').replace(/\?.*$/, '');
        if (renderedLength > 0 && path.isAbsolute(file)) sources.add(file);
      }
    }
  },
};
await buildWeb({
  root: web,
  configFile: path.join(web, 'vite.config.ts'),
  mode: 'production',
  // Has no .env files, unlike a developer's apps/web.
  envDir: path.join(packageDir, 'scripts'),
  // The game's icons are in there. The brand's marks are copied one by one below.
  publicDir: false,
  build: { outDir: studio, emptyOutDir: true, sourcemap: false },
  plugins: [collectSources],
  logLevel: 'warn',
});
const brand = readBrandFiles();
for (const file of BRAND_FILES) fs.writeFileSync(path.join(studio, file), brand.get(file)!);

// --- Licenses ----------------------------------------------------------------

fs.copyFileSync(path.join(repoRoot, 'LICENSE'), path.join(packageDir, 'LICENSE'));
const packages = writeNotices(sources, path.join(packageDir, 'THIRD_PARTY_NOTICES.txt'));

// --- Check -------------------------------------------------------------------

// Everything in dist/, not only what "files" in package.json picks from it.
const files = new Map<string, Uint8Array>();
for (const name of ['package.json', 'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.txt']) {
  const file = path.join(packageDir, name);
  if (fs.existsSync(file)) files.set(name, fs.readFileSync(file));
}
for (const entry of fs.readdirSync(dist, { recursive: true, withFileTypes: true })) {
  if (entry.isDirectory()) continue;
  const file = path.join(entry.parentPath, entry.name);
  files.set(path.relative(packageDir, file).split(path.sep).join('/'), fs.readFileSync(file));
}
const problems = auditPackage(files, brand);
if (problems.length > 0) {
  fs.rmSync(dist, { recursive: true, force: true });
  throw new Error(`The package must not be published:\n${problems.map((problem) => `  - ${problem}`).join('\n')}`);
}
// To stderr: `npm pack --json` prints its result to standard output.
console.error(`✓ Built @ready-by-daylight/cli: ${files.size} files, no game images, licenses of ${packages} packages.`);
