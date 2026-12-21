import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CATALOG } from '../data/catalog.js';
import {
  buildIconManifest,
  type IconManifest,
  type IconManifestEntry,
} from '../manifest.js';
import { copyDbdAsset, planDbdAssetCopy } from './dbd-assets.js';

export { buildIconManifest, type IconManifest, type IconManifestEntry };

interface CliArgs {
  dryRun: boolean;
  manifestOnly: boolean;
  outDir: string;
  fromUrl?: string;
  fromDir?: string;
  help: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = {
    dryRun: false,
    manifestOnly: false,
    outDir: path.resolve(process.cwd(), 'apps/web/public/game-icons'),
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--dry-run') {
      args.dryRun = true;
    } else if (token === '--manifest-only') {
      args.manifestOnly = true;
    } else if (token === '--help' || token === '-h') {
      args.help = true;
    } else if (token === '--out' && argv[i + 1]) {
      args.outDir = path.resolve(process.cwd(), argv[i + 1]!);
      i += 1;
    } else if (token?.startsWith('--out=')) {
      args.outDir = path.resolve(process.cwd(), token.slice('--out='.length));
    } else if (token === '--from-url' && argv[i + 1]) {
      args.fromUrl = argv[i + 1]!.replace(/\/+$/, '');
      i += 1;
    } else if (token?.startsWith('--from-url=')) {
      args.fromUrl = token.slice('--from-url='.length).replace(/\/+$/, '');
    } else if (token === '--from-dir' && argv[i + 1]) {
      args.fromDir = path.resolve(process.cwd(), argv[i + 1]!);
      i += 1;
    } else if (token?.startsWith('--from-dir=')) {
      args.fromDir = path.resolve(process.cwd(), token.slice('--from-dir='.length));
    }
  }

  return args;
}

async function runCli(argv: string[]): Promise<void> {
  const args = parseArgs(argv);

  if (args.help) {
    console.log(
      [
        'Usage: tsx packages/catalog/src/scripts/sync-assets.ts [options]',
        '',
        'Options:',
        '  --out <dir>         Output directory (default: ./apps/web/public/game-icons)',
        '  --manifest-only     Write manifest.json without downloading icons',
        '  --from-url <url>    Optional base URL to fetch WebP icon files from',
        '  --from-dir <dir>    Copy icons from a shenapse/dbd-assets checkout (PNG -> WebP)',
        '  --dry-run           Print planned output without writing files',
        '  -h, --help          Show help',
      ].join('\n'),
    );
    return;
  }

  const manifest = buildIconManifest(CATALOG);
  const manifestPath = path.join(args.outDir, 'manifest.json');
  const copyPlan =
    args.fromDir && !args.manifestOnly
      ? await planDbdAssetCopy(args.fromDir, manifest.entries, CATALOG)
      : undefined;

  if (args.dryRun) {
    console.log(`[dry-run] Catalog version: ${manifest.catalogVersion}`);
    console.log(`[dry-run] Would write manifest (${manifest.total} entries) -> ${manifestPath}`);
    if (args.fromUrl && !args.manifestOnly) {
      console.log(`[dry-run] Would sync WebP assets from: ${args.fromUrl}`);
    }
    if (copyPlan) {
      console.log(
        `[dry-run] Would copy ${copyPlan.found.length} assets from: ${args.fromDir} (${copyPlan.missing.length} unavailable)`,
      );
    }
    return;
  }

  await fs.mkdir(args.outDir, { recursive: true });
  await fs.writeFile(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`Wrote icon manifest (${manifest.total} entries) -> ${manifestPath}`);

  if (copyPlan) {
    for (const { entry, source } of copyPlan.found) {
      await copyDbdAsset(source, path.join(args.outDir, entry.iconPath), entry.category);
    }
    console.log(
      `Asset copy complete: ${copyPlan.found.length} copied, ${copyPlan.missing.length} unavailable.`,
    );
    for (const entry of copyPlan.missing) {
      console.log(`  missing ${entry.category}: ${entry.name} (${entry.slug})`);
    }
  }

  if (args.fromUrl && !args.manifestOnly) {
    let downloaded = 0;
    let skipped = 0;
    let failed = 0;
    const concurrency = 8;

    for (let i = 0; i < manifest.entries.length; i += concurrency) {
      const batch = manifest.entries.slice(i, i + concurrency);
      await Promise.all(
        batch.map(async (entry) => {
          const targetPath = path.join(args.outDir, entry.iconPath);
          try {
            await fs.access(targetPath);
            skipped += 1;
            return;
          } catch {
            // File does not exist yet
          }

          const url = `${args.fromUrl}/${entry.iconPath}`;
          try {
            const res = await fetch(url);
            if (!res.ok) {
              failed += 1;
              return;
            }
            const buf = Buffer.from(await res.arrayBuffer());
            await fs.mkdir(path.dirname(targetPath), { recursive: true });
            await fs.writeFile(targetPath, buf);
            downloaded += 1;
          } catch {
            failed += 1;
          }
        }),
      );
    }

    console.log(
      `Asset sync complete: ${downloaded} downloaded, ${skipped} cached, ${failed} unavailable.`,
    );
  }
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  runCli(process.argv.slice(2)).catch((err) => {
    console.error('Asset sync failed:', err);
    process.exitCode = 1;
  });
}
