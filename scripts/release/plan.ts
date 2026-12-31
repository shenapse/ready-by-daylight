/**
 * Decides what a run of the Release workflow does. Reads Git, GitHub and npm, changes nothing, and
 * always starts from what exists, so running it again continues a release that stopped halfway.
 *
 * `RELEASE_BRANCH` is `main` or `production`. CI also runs this on pull requests to production, whose
 * merge commit shows what merging would do.
 */
import fs from 'node:fs';
import { decideMain, decideProduction, type Plan } from './decide.ts';
import {
  changelogEntry,
  changesetProblems,
  consistencyProblems,
  failOn,
  findRelease,
  git,
  missingFromNpm,
  nextVersion,
  npmVersions,
  parseReleaseRecord,
  productVersion,
  read,
  readChangesets,
  taggedVersions,
  wantsNpm,
} from './lib.ts';

const branch = process.env.RELEASE_BRANCH;
const requested = process.env.REQUESTED_VERSION || undefined;
if (branch !== 'main' && branch !== 'production') throw new Error(`Releases use main and production, not ${branch || 'an unnamed branch'}`);
if (branch === 'main' && requested !== undefined) throw new Error('main publishes nothing. Select the branch production in "Run workflow"');

const version = productVersion();
const changesets = readChangesets();
failOn([...consistencyProblems(), ...changesetProblems(changesets, version)], 'Not ready to release:');

const tag = `v${version}`;
const tagged = taggedVersions();
const state = { version, tagged, changesets: changesets.length };

/** A GitHub Release made by hand must not hide that npm lacks the version. */
const isReleased = async (): Promise<boolean> =>
  (await findRelease(tag)) !== undefined && (!parseReleaseRecord(read('release.json')).npm || (await npmVersions()).has(version));

/**
 * Along the first parents, which are the states that production really had. Starts at the merge that
 * brought this version, or at a later correction of release.json.
 */
function cleanCommit(): string | undefined {
  const start = git(['log', '-1', '--first-parent', '--format=%H', '--', 'release.json']);
  const later = git(['rev-list', '--first-parent', '--reverse', `${start}..HEAD`]).split('\n').filter(Boolean);
  return [start, ...later].find((commit) =>
    git(['ls-tree', '--name-only', commit, '.changeset/']).split('\n').every((file) => !file.endsWith('.md') || file === '.changeset/README.md'),
  );
}

const plan: Plan =
  branch === 'main'
    ? decideMain(state)
    : decideProduction({
        ...state,
        tagCommit: tagged.includes(version) ? git(['rev-list', '-n1', `refs/tags/${tag}`]) : undefined,
        released: await isReleased(),
        head: git(['rev-parse', 'HEAD']),
        cleanCommit: cleanCommit(),
        requested,
      });

const outputs: Record<string, string> = { action: plan.action, version };
let summary = plan.reason;
if (plan.action === 'release') {
  if (!git(['rev-list', '--first-parent', 'HEAD']).split('\n').includes(plan.commit)) {
    throw new Error(`${tag} would be ${plan.commit}, which was never the state of production`);
  }
  const record = parseReleaseRecord(git(['show', `${plan.commit}:release.json`]));
  if (record.version !== version) throw new Error(`${plan.commit} has version ${record.version}, not ${version}`);
  const changelog = git(['show', `${plan.commit}:CHANGELOG.md`]);
  if (!changelogEntry(changelog, version)) throw new Error(`CHANGELOG.md has no text for ${version}`);
  const missing = record.npm ? undefined : await missingFromNpm(changelog);
  if (missing) {
    throw new Error(`${version} is not for npm, but npm never got the changes of ${missing}. On main, set "npm": true in release.json and correct the npm line in CHANGELOG.md`);
  }
  Object.assign(outputs, { commit: plan.commit, npm: String(record.npm) });
  summary += `\n\n- Commit: ${plan.commit}\n- npm: ${record.npm ? 'yes' : 'no, this version is for the website only'}`;
} else if (plan.action === 'version-pr') {
  const npm = wantsNpm(changesets) || (await missingFromNpm(read('CHANGELOG.md'))) !== undefined;
  outputs.title = `Release v${nextVersion(version, changesets)} (${npm ? 'website and npm' : 'website only, not npm'})`;
  summary += `\n\n- ${outputs.title}`;
} else if (plan.warning) {
  console.log(`::warning title=Unreleased changes::${plan.warning}`);
  summary += `\n\n${plan.warning}`;
}

console.log(summary);
for (const [name, value] of Object.entries(outputs)) console.log(`${name}=${value}`);
if (process.env.GITHUB_OUTPUT) {
  fs.appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(outputs).map(([name, value]) => `${name}=${value}\n`).join(''));
}
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
