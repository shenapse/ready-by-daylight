/** Stops a production deployment that would go out incomplete. Run after `pnpm build:site`. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dist = path.join(root, 'apps/web/dist');
const icons = path.join(dist, 'game-icons');
const problems: string[] = [];

if (!fs.existsSync(path.join(dist, 'index.html'))) {
  problems.push('apps/web/dist has no build. Run `pnpm --filter @rbd/web build`.');
}

for (const file of ['index.html', 'llms.txt']) {
  if (!fs.existsSync(path.join(dist, 'docs', file))) {
    problems.push(`apps/web/dist/docs has no ${file}. Run \`pnpm build:site\`.`);
  }
}

// The icons are not in Git, so a fresh checkout builds without them and shows the fallback emblems.
const files = fs.existsSync(icons)
  ? fs.readdirSync(icons, { recursive: true, encoding: 'utf8' }).filter((file) => file.endsWith('.webp'))
  : [];
for (const category of ['killers', 'perks', 'items', 'item_addons', 'power_addons', 'offerings']) {
  if (!files.some((file) => file.split(path.sep)[0] === category)) {
    problems.push(`No game icons in ${category}/. Run \`pnpm assets:sync --from-dir ../dbd-assets\` and build again.`);
  }
}

const config = fs.readFileSync(path.join(root, 'apps/api/wrangler.jsonc'), 'utf8');
if (/"database_id":\s*"[0-]+"/.test(config)) {
  problems.push('apps/api/wrangler.jsonc still has the placeholder D1 database_id.');
}

if (problems.length > 0) {
  console.error('Not ready to deploy:');
  for (const problem of problems) console.error(`  - ${problem}`);
  process.exit(1);
}
console.log(`✓ Ready to deploy: web build with the documentation and ${files.length} game icons.`);
