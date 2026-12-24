import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export const DBD_ASSETS_REPO = 'shenapse/dbd-assets';
export const DBD_ASSETS_DEFAULT_REF = 'main';

export interface DbdAssetsCheckout {
  /** Directory that holds `data/`, `docs/` and `images/`. */
  dir: string;
  /** Commit the files come from, when known. */
  commit: string;
}

/**
 * Downloads the repository from GitHub as a tarball and unpacks it. The files are never read as code,
 * and the directory is new and empty, so nothing in it is picked up by an interpreter or build tool.
 */
export async function fetchDbdAssets(ref = DBD_ASSETS_DEFAULT_REF): Promise<DbdAssetsCheckout> {
  const response = await fetch(`https://api.github.com/repos/${DBD_ASSETS_REPO}/tarball/${encodeURIComponent(ref)}`, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'ready-by-daylight-catalog-sync' },
    redirect: 'follow',
  });
  if (!response.ok) {
    throw new Error(`Could not download ${DBD_ASSETS_REPO}@${ref} from GitHub: HTTP ${response.status}`);
  }

  const work = await fs.mkdtemp(path.join(os.tmpdir(), 'dbd-assets-'));
  const archive = path.join(work, 'archive.tar.gz');
  const target = path.join(work, 'checkout');
  await fs.mkdir(target);
  await fs.writeFile(archive, Buffer.from(await response.arrayBuffer()));
  await run('tar', ['-xzf', archive, '-C', target, '--strip-components=1']);

  // The archive's top folder is named `<owner>-<repo>-<short sha>`, which `--strip-components` dropped.
  const names = (await run('tar', ['-tzf', archive])).stdout.split('\n');
  const top = names[0]?.split('/')[0] ?? '';
  const commit = /-([0-9a-f]{7,40})$/.exec(top)?.[1] ?? ref;
  return { dir: target, commit };
}

/** Uses a local checkout instead of downloading one. */
export async function localDbdAssets(dir: string): Promise<DbdAssetsCheckout> {
  const commit = await run('git', ['-C', dir, 'rev-parse', '--short=7', 'HEAD']).then(
    ({ stdout }) => stdout.trim(),
    () => 'local',
  );
  return { dir, commit };
}

export interface DbdAssetsOptions {
  /** A local checkout. Without it, the repository is downloaded from GitHub. */
  fromDir?: string;
  ref?: string;
}

export function openDbdAssets(options: DbdAssetsOptions = {}): Promise<DbdAssetsCheckout> {
  return options.fromDir ? localDbdAssets(options.fromDir) : fetchDbdAssets(options.ref);
}

export async function removeDbdAssets(checkout: DbdAssetsCheckout, downloaded: boolean): Promise<void> {
  if (downloaded) await fs.rm(path.dirname(checkout.dir), { recursive: true, force: true });
}
