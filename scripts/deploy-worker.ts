/** `wrangler deploy` with the commit in the Worker, for GET /api/version. Only run through `pnpm deploy:production`. */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { commitDefine } from './build-commit.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const defines = Object.entries(commitDefine(root)).flatMap(([name, value]) => ['--define', `${name}:${value}`]);
// Without a shell, which would take the quotes away.
const { status, error } = spawnSync(
  process.execPath,
  [path.join(root, 'apps/api/node_modules/wrangler/bin/wrangler.js'), 'deploy', ...defines, ...process.argv.slice(2)],
  { cwd: path.join(root, 'apps/api'), stdio: 'inherit' },
);
if (error) throw error;
process.exitCode = status ?? 1;
