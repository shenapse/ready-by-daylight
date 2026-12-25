/**
 * Puts the built documentation site into the web build, where the Worker serves it at /docs/.
 * Run after both builds: the web build empties its output directory.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'apps/docs/dist');
const web = path.join(root, 'apps/web/dist');
const target = path.join(web, 'docs');

for (const dir of [source, web]) {
  if (!fs.existsSync(path.join(dir, 'index.html'))) {
    throw new Error(`${path.relative(root, dir)} has no build. Run \`pnpm build:site\`.`);
  }
}

fs.rmSync(target, { recursive: true, force: true });
fs.cpSync(source, target, { recursive: true });

// The app's Content-Security-Policy blocks what the documentation needs: Starlight's few inline
// scripts, allowed by their hashes, and WebAssembly for its search. Search engines may index it.
const hashes = new Set<string>();
for (const file of fs.readdirSync(source, { recursive: true, encoding: 'utf8' })) {
  if (!file.endsWith('.html')) continue;
  const html = fs.readFileSync(path.join(source, file), 'utf8');
  for (const [, attributes, script] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
    if (/\ssrc=/.test(attributes!)) continue;
    hashes.add(`'sha256-${createHash('sha256').update(script!).digest('base64')}'`);
  }
}
const csp = [
  "default-src 'self'",
  `script-src 'self' 'wasm-unsafe-eval' ${[...hashes].sort().join(' ')}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
  "form-action 'self'",
].join('; ');
const rule = `  Content-Security-Policy: ${csp}`;
// Cloudflare ignores longer lines, which would leave the pages without a policy.
if (rule.length > 2000) throw new Error('The Content-Security-Policy of /docs/* is over 2,000 characters.');

// Starts from the source file, so that running this twice does not add the rules twice.
const headers = fs.readFileSync(path.join(root, 'apps/web/public/_headers'), 'utf8').trimEnd();
fs.writeFileSync(
  path.join(web, '_headers'),
  `${headers}\n\n/docs/*\n  ! Content-Security-Policy\n${rule}\n  ! X-Robots-Tag\n`,
);
console.log('✓ Copied the documentation to apps/web/dist/docs.');
