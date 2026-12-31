/**
 * Publishes the archive that an earlier job built and tried out, unless npm already has it.
 *
 *   node scripts/release/publish-npm.ts <archive.tgz> <version> <commit> [--dry-run]
 *
 * npm never lets a version be replaced. So a version that exists must have the same contents, and only
 * a clear "not found" from the registry counts as not published.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';
import { auditPackage, BRAND_FILES } from '../../apps/cli/scripts/audit.ts';
import { readTar } from '../../apps/cli/scripts/tar.ts';
import { CLI, compareVersions, failOn, npmFetch, npmVersions, requireProduction, ROOT } from './lib.ts';

requireProduction();
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const [file, version, commit] = args.filter((arg) => arg !== '--dry-run');
if (!file || !version || !commit) throw new Error('Usage: publish-npm.ts <archive.tgz> <version> <commit> [--dry-run]');
const archive = path.resolve(file);
/** The registry can take minutes to show a new version. */
const wait = Number(process.env.RBD_REGISTRY_WAIT_MS ?? 15_000);
const ATTEMPTS = 20;

// --- The archive -------------------------------------------------------------

const tar = gunzipSync(fs.readFileSync(archive));
const files = readTar(tar);
const text = (name: string): string => Buffer.from(files.get(name) ?? []).toString('utf8');
const brand = new Map(BRAND_FILES.map((name) => [name, fs.readFileSync(path.join(ROOT, 'apps/web/public', name))]));
const problems = auditPackage(files, brand);
const manifest = JSON.parse(text('package.json') || '{}') as { name?: string; version?: string };
if (manifest.name !== CLI || manifest.version !== version) problems.push(`It is ${manifest.name}@${manifest.version}, not ${CLI}@${version}`);
const cli = text('dist/cli.mjs');
if (!cli.includes(commit) || cli.includes(`${commit}-dirty`)) problems.push(`It was not built from an unchanged ${commit}`);
failOn(problems, `${archive} must not be published:`);

// --- The registry ------------------------------------------------------------

/** The contents that npm has for this version, without the compression, which may differ. */
async function published(): Promise<Buffer | undefined> {
  const url = (await npmVersions()).get(version!);
  if (!url) return undefined;
  const download = await npmFetch(url);
  if (!download.ok) throw new Error(`Cannot download ${url}: HTTP ${download.status}`);
  return gunzipSync(Buffer.from(await download.arrayBuffer()));
}

function requireSame(contents: Buffer): void {
  if (contents.equals(tar)) return;
  throw new Error(`npm has ${CLI}@${version} with other contents. Nothing was published. Find out where it came from before going on`);
}

const before = await published();
if (before) {
  requireSame(before);
  console.log(`✓ npm already has ${CLI}@${version} with the same contents`);
} else {
  // It would become the version that people install.
  const newer = [...(await npmVersions()).keys()].find((other) => compareVersions(other, version) > 0);
  if (newer) throw new Error(`npm already has the newer ${newer}, which includes ${version}. Nothing was published`);
  const [major, minor, patch] = execFileSync('npm', ['--version'], { encoding: 'utf8' }).trim().split('.').map(Number) as [number, number, number];
  if (major < 11 || (major === 11 && (minor < 5 || (minor === 5 && patch < 1)))) {
    throw new Error('Trusted publishing needs npm 11.5.1 or later');
  }
  const command = ['publish', archive, '--access', 'public', '--ignore-scripts', ...(dryRun ? ['--dry-run'] : [])];
  const { status } = spawnSync('npm', command, { stdio: 'inherit' });
  if (dryRun) {
    process.exitCode = status ?? 1;
  } else {
    // A failure can also mean that npm took it and the answer was lost, or that an earlier run did it.
    let after: Buffer | undefined;
    for (let attempt = 0; attempt < (status === 0 ? ATTEMPTS : 3) && !after; attempt += 1) {
      if (attempt > 0) await new Promise((done) => setTimeout(done, wait));
      after = await published();
    }
    if (!after) {
      throw new Error(
        status === 0
          ? 'npm accepted the package but does not show it yet. Run the failed jobs again in a few minutes'
          : 'npm publish failed. See "First release" in docs/releasing.md if the package or its trusted publisher does not exist yet',
      );
    }
    requireSame(after);
    console.log(`✓ npm has ${CLI}@${version}`);
  }
}
