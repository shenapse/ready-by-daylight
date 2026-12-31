import { execFileSync } from 'node:child_process';
import path from 'node:path';

/** The commit that is being built, with `-dirty` if anything Git does not ignore was changed. Empty without Git. */
export function buildCommit(cwd: string = process.cwd()): string {
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: path.resolve(cwd), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  try {
    const commit = git('rev-parse', 'HEAD');
    return git('status', '--porcelain') === '' ? commit : `${commit}-dirty`;
  } catch {
    return '';
  }
}

/** For the `define` option of esbuild and Vite. `packages/core/src/version.ts` reads it. */
export const commitDefine = (cwd?: string): Record<string, string> => ({
  __RBD_COMMIT__: JSON.stringify(buildCommit(cwd)),
});
