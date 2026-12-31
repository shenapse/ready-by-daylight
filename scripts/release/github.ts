/**
 * The two steps of a release on GitHub, each of which does nothing if it is already done.
 *
 *   node scripts/release/github.ts tag <version> <commit>        # before npm: fixes the commit
 *   node scripts/release/github.ts release <version> <commit>    # last: announces the release
 */
import { compareVersions, findRelease, git, github, releaseNotes, requireProduction, taggedVersions } from './lib.ts';

interface Ref {
  object: { type: string; sha: string };
}

requireProduction();
const [step, version, commit] = process.argv.slice(2);
if ((step !== 'tag' && step !== 'release') || !version || !/^[0-9a-f]{40}$/.test(commit ?? '')) {
  throw new Error('Usage: github.ts tag|release <version> <commit>');
}
const tag = `v${version}`;

async function taggedCommit(): Promise<string | undefined> {
  let object = (await github<Ref>('GET', `git/ref/tags/${tag}`))?.object;
  if (object?.type === 'tag') object = (await github<Ref>('GET', `git/tags/${object.sha}`))?.object;
  return object?.sha;
}

const existing = await taggedCommit();
if (existing !== undefined && existing !== commit) throw new Error(`${tag} is already the tag of ${existing}, not of ${commit}`);

if (step === 'tag') {
  if (!existing) {
    // An old run that is repeated must not release a version that was passed over.
    const newer = taggedVersions().find((other) => compareVersions(other, version) > 0);
    if (newer) throw new Error(`v${newer} exists, so the older ${tag} is not released any more`);
    await github('POST', 'git/refs', { ref: `refs/tags/${tag}`, sha: commit });
  }
  console.log(`✓ ${tag} is ${commit}${existing ? ' (it already was)' : ''}`);
} else {
  // GitHub would otherwise create the tag at the newest commit.
  if (!existing) throw new Error(`${tag} does not exist`);
  let release = await findRelease(tag);
  if (!release) {
    const changelog = git(['show', `${commit}:CHANGELOG.md`]);
    const body = await releaseNotes(changelog, version, async (other) => (await findRelease(`v${other}`)) !== undefined);
    if (!body) throw new Error(`CHANGELOG.md has no text for ${version}`);
    release = await github<{ html_url: string }>('POST', 'releases', {
      tag_name: tag,
      name: tag,
      body,
      make_latest: String(taggedVersions().every((other) => compareVersions(other, version) <= 0)),
    });
  }
  console.log(`✓ ${release!.html_url}`);
}
