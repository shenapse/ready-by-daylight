/** Checks that every place has the same version and that the pending changesets follow the policy. */
import { changesetProblems, consistencyProblems, failOn, nextVersion, productVersion, readChangesets, wantsNpm } from './lib.ts';

const version = productVersion();
const changesets = readChangesets();
failOn([...consistencyProblems(), ...changesetProblems(changesets, version)], 'Not ready to release:');
console.log(`✓ Version ${version} everywhere`);
if (changesets.length > 0) {
  console.log(
    `✓ ${changesets.length} changesets lead to ${nextVersion(version, changesets)}, ${wantsNpm(changesets) ? 'which goes to npm' : 'which does not go to npm unless an earlier version still has to'}`,
  );
}
