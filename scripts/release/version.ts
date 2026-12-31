/**
 * Turns the pending changesets into the next version. The Release PR runs this; to see the result
 * locally, run `pnpm release:version` and undo it with Git.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  addNpmNote,
  changesetProblems,
  CLI,
  consistencyProblems,
  failOn,
  git,
  missingFromNpm,
  nextVersion,
  productVersion,
  read,
  readChangesets,
  type ReleaseRecord,
  ROOT,
  setCodeVersion,
  taggedVersions,
  VERSION_FILE,
  wantsNpm,
} from './lib.ts';

/** Nearly everything here is in the npm package. The web app is left out: many of its pages are not in the Studio. */
const CLI_SOURCES = ['apps/cli', 'apps/sandbox/src', 'packages/catalog', 'packages/core/src', 'packages/mcp/src', 'packages/sheet/src'];

const before = productVersion();
const changesets = readChangesets();
if (changesets.length === 0) failOn(['There are no changesets in .changeset/'], 'Nothing to release:');
failOn([...consistencyProblems(), ...changesetProblems(changesets, before)], 'Not ready to release:');
// A version can be passed over: production may get the next one before it, or its publication failed.
const missing = await missingFromNpm(read('CHANGELOG.md'));
const record: ReleaseRecord = { version: nextVersion(before, changesets), npm: wantsNpm(changesets) || missing !== undefined };

const write = (file: string, text: string): void => fs.writeFileSync(path.join(ROOT, file), text);
execFileSync(process.execPath, [path.join(ROOT, 'node_modules/@changesets/cli/bin.js'), 'version'], { cwd: ROOT, stdio: 'inherit' });
write(VERSION_FILE, setCodeVersion(read(VERSION_FILE), record.version));
write('release.json', `${JSON.stringify(record, null, 2)}\n`);
write('CHANGELOG.md', addNpmNote(read('CHANGELOG.md'), record));
write('apps/cli/CHANGELOG.md', addNpmNote(read('apps/cli/CHANGELOG.md'), record).replace('\nNo changes in this release.\n', ''));
failOn(consistencyProblems(), 'The new version is not the same everywhere:');

if (!record.npm) {
  // Not `before`, which may have no tag because production has not got it yet.
  const [released] = taggedVersions();
  const tag = `v${released}`;
  const changed = released ? git(['diff', '--name-only', tag, 'HEAD', '--', ...CLI_SOURCES]).split('\n').filter(Boolean) : [];
  if (changed.length > 0) {
    console.log(
      `::warning title=${CLI} is left out::No changeset names it, but ${changed.length} files of the package changed since ${tag}, such as ${changed[0]}`,
    );
  }
}
console.log(`✓ ${before} → ${record.version}, npm: ${record.npm ? 'yes' : 'no'}${missing ? `, as it does not have ${missing}` : ''}`);
